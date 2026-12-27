"""Tests for ml/losses.py (torch-gated; skipped when PyTorch is absent)."""
from __future__ import annotations

import math

import numpy as np
import pytest

torch = pytest.importorskip("torch")

from ml.config import PED_DIMS, VOLUME_DIMS, VOLUME_EXTENTS, mean_cell_spacing  # noqa: E402
from ml.losses import (  # noqa: E402
    compute_losses,
    divergence_loss,
    gradient_loss,
    masked_loss,
    wall_band_loss,
)
from ml.normalize import Normalizer  # noqa: E402

NORM_STATS = {
    "protocol": "iid",
    "split": "train",
    "channels": {
        "velocity": {"mean": [0.5, 0.1, 0.0], "std": [1.0, 0.5, 0.25]},
        "cp": {"mean": 0.2, "std": 0.4},
        "ped_velocity": {"mean": [0.4, 0.0], "std": [0.8, 0.3]},
        "ped_cp": {"mean": 0.1, "std": 0.2},
    },
}


def _charbonnier(err, eps=1e-3):
    return math.sqrt(err * err + eps * eps) - eps


def _ones_scale(b=1):
    return torch.ones(b, 3, 1, 1, 1)


# ------------------------------------------------------------ masked_loss

def test_masked_loss_perfect_and_known_values():
    pred = torch.zeros(2, 3, 2, 2, 2)
    target = torch.ones(2, 3, 2, 2, 2)
    mask = torch.ones(2, 2, 2, 2, dtype=torch.bool)
    assert masked_loss(target, target, mask, "mse").item() == 0.0
    assert masked_loss(target, target, mask, "charbonnier").item() == 0.0
    eps = 1e-3
    assert masked_loss(pred, target, mask, "mse").item() == pytest.approx(1.0)
    assert masked_loss(pred, target, mask, "charbonnier", eps).item() == pytest.approx(
        _charbonnier(1.0, eps), abs=1e-6)
    # mask selects only voxel (0, 0, 0, 0), which is perfect -> error on
    # invalid voxels is ignored
    pred3 = torch.full((1, 3, 2, 2, 2), 100.0)
    pred3[0, :, 0, 0, 0] = 0.0
    target3 = torch.zeros(1, 3, 2, 2, 2)
    m3 = torch.zeros(1, 2, 2, 2, dtype=torch.bool)
    m3[0, 0, 0, 0] = True
    assert masked_loss(pred3, target3, m3, "mse").item() == 0.0
    # empty mask -> 0 and differentiable
    p = torch.randn(1, 3, 2, 2, 2, requires_grad=True)
    z = masked_loss(p, torch.zeros_like(p), torch.zeros(1, 2, 2, 2, dtype=torch.bool))
    assert z.item() == 0.0
    z.backward()
    assert p.grad is not None and p.grad.abs().sum() == 0
    with pytest.raises(ValueError):
        masked_loss(p, torch.zeros(1, 3, 2, 2, 1), m3)
    with pytest.raises(ValueError):
        masked_loss(p, torch.zeros_like(p), m3, mode="bogus")


def test_masked_loss_ped_broadcast_mask():
    pred = torch.zeros(1, 3, 4, 4)
    target = torch.ones(1, 3, 4, 4)
    mask = torch.ones(1, 4, 4, dtype=torch.bool)
    assert masked_loss(pred, target, mask, "mse").item() == pytest.approx(1.0)


# ------------------------------------------------------------ physics terms

def _coords3d():
    axes = []
    for (lo, hi), n in zip(VOLUME_EXTENTS, VOLUME_DIMS, strict=True):
        c = lo + (np.arange(n) + 0.5) * ((hi - lo) / n)
        axes.append(torch.tensor(c, dtype=torch.float32))
    return (axes[0].view(1, 1, -1, 1, 1),
            axes[1].view(1, 1, 1, -1, 1),
            axes[2].view(1, 1, 1, 1, -1))


def test_gradient_loss_zero_on_constant_and_expected_on_linear():
    eps = 1e-3
    u = torch.ones(1, 3) + 0.0
    u = torch.full((1, 3, *VOLUME_DIMS), 2.0)
    mask = torch.ones(1, *VOLUME_DIMS, dtype=torch.bool)
    assert gradient_loss(u, mask, _ones_scale(), None, eps=eps).item() == 0.0

    x, _, _ = _coords3d()
    u_lin = torch.zeros(1, 3, *VOLUME_DIMS)
    u_lin[:, 0:1] = x  # du_x/dx = 1 (dimensionless H units)
    h_mean = mean_cell_spacing()
    # one nonzero gradient entry out of 3 velocity components x 3 axes
    expected = _charbonnier(h_mean, eps) / 9.0
    assert gradient_loss(u_lin, mask, _ones_scale(), None, eps=eps).item() == pytest.approx(
        expected, rel=1e-4)

    # masking out stencils keeps the same constant value; all-invalid -> 0
    mask_half = mask.clone()
    mask_half[:, :40] = False
    assert gradient_loss(u_lin, mask_half, _ones_scale(), None, eps=eps).item() == pytest.approx(
        expected, rel=1e-4)
    assert gradient_loss(u_lin, torch.zeros_like(mask), _ones_scale(), None,
                         eps=eps).item() == 0.0


def test_gradient_loss_channel_rms_normalizes_each_component():
    eps = 1e-3
    mask = torch.ones(1, *VOLUME_DIMS, dtype=torch.bool)
    x, _, _ = _coords3d()
    u_lin = torch.zeros(1, 3, *VOLUME_DIMS)
    u_lin[:, 0:1] = x
    h_mean = mean_cell_spacing()
    # u_x gradient divided by its channel RMS 2.0; mean over 3 comps x 3 axes
    expected = _charbonnier(h_mean, eps) / 2.0 / 9.0
    got = gradient_loss(u_lin, mask, _ones_scale(), None, eps=eps,
                        channel_rms=torch.tensor([2.0, 0.5, 4.0]))
    assert got.item() == pytest.approx(expected, rel=1e-4)


def test_gradient_loss_uses_physical_mapping():
    mask = torch.ones(1, *VOLUME_DIMS, dtype=torch.bool)
    zero = torch.tensor([[-0.5, 2.0, -0.125]]).view(1, 3, 1, 1, 1)
    scale = torch.tensor([[2.0, 1.0, 4.0]]).view(1, 3, 1, 1, 1)
    # model-space value equal to the zero-velocity norm maps to physical u = 0
    pred = zero.expand(1, 3, *VOLUME_DIMS).clone()
    assert gradient_loss(pred, mask, scale, zero).item() == pytest.approx(0.0, abs=1e-6)


def test_wall_band_loss():
    eps = 1e-3
    mask = torch.ones(1, *VOLUME_DIMS, dtype=torch.bool)
    u = torch.zeros(1, 3, *VOLUME_DIMS)
    u[:, 0] = 1.0  # speed 1, constant
    band = mean_cell_spacing()
    sdf_band = torch.full((1, 1, *VOLUME_DIMS), 0.5 * band)
    sdf_far = torch.full((1, 1, *VOLUME_DIMS), 2.0 * band)
    zero = torch.zeros(1, 3, 1, 1, 1)
    expected = _charbonnier(1.0, eps)
    assert wall_band_loss(u, zero, mask, sdf_band, _ones_scale(), band,
                          eps=eps).item() == pytest.approx(expected, rel=1e-4)
    assert wall_band_loss(u, zero, mask, sdf_far, _ones_scale(), band,
                          eps=eps).item() == 0.0
    # zero velocity -> 0 in band
    assert wall_band_loss(torch.zeros_like(u), zero, mask, sdf_band,
                          _ones_scale(), band, eps=eps).item() == 0.0
    # partial band: average over band voxels only
    sdf_part = sdf_far.clone()
    sdf_part[:, :, :10] = 0.5 * band
    assert wall_band_loss(u, zero, mask, sdf_part, _ones_scale(), band,
                          eps=eps).item() == pytest.approx(expected, rel=1e-4)
    # (B, ...) sdf without channel dim also accepted
    assert wall_band_loss(u, zero, mask, sdf_band[:, 0], _ones_scale(), band,
                          eps=eps).item() == pytest.approx(expected, rel=1e-4)
    with pytest.raises(ValueError):
        wall_band_loss(u, zero, mask, torch.zeros(1, 1, 3, 3, 3), _ones_scale(), band)


def test_divergence_loss():
    eps = 1e-3
    mask = torch.ones(1, *VOLUME_DIMS, dtype=torch.bool)
    h_mean = mean_cell_spacing()
    # constant velocity -> divergence 0
    const = torch.zeros(1, 3, *VOLUME_DIMS)
    const[:, 0] = 1.0
    assert divergence_loss(const, mask, _ones_scale(), None, eps=eps).item() == pytest.approx(
        0.0, abs=1e-6)
    # u = (x, y, z) in H units -> div = 3, scaled by h_mean
    x, y, z = _coords3d()
    lin = torch.zeros(1, 3, *VOLUME_DIMS)
    lin[:, 0:1] = x
    lin[:, 1:2] = y
    lin[:, 2:3] = z
    expected = _charbonnier(3.0 * h_mean, eps)
    got = divergence_loss(lin, mask, _ones_scale(), None, eps=eps).item()
    assert got == pytest.approx(expected, rel=1e-4)
    # a hole in the mask excludes affected stencils but keeps the constant value
    holey = mask.clone()
    holey[:, 50, 30, 20] = False
    got_h = divergence_loss(lin, holey, _ones_scale(), None, eps=eps).item()
    assert got_h == pytest.approx(expected, rel=1e-4)
    # all-invalid -> 0
    assert divergence_loss(lin, torch.zeros_like(mask), _ones_scale(), None,
                           eps=eps).item() == 0.0
    # physical mapping: model-space zero-velocity norm -> physical 0 -> 0
    zero = torch.tensor([[-0.5, 2.0, -0.125]]).view(1, 3, 1, 1, 1)
    scale = torch.tensor([[2.0, 1.0, 4.0]]).view(1, 3, 1, 1, 1)
    pred = zero.expand(1, 3, *VOLUME_DIMS).clone()
    assert divergence_loss(pred, mask, scale, zero).item() == pytest.approx(0.0, abs=1e-6)


# ------------------------------------------------------------ compute_losses

def _make_batch(*, const_velocity=(1.0, 0.1, 0.0), cp=0.1):
    x = torch.zeros(1, 3, *VOLUME_DIMS)
    x[:, 0] = 1.0  # sdf: away from wall band
    mask = torch.ones(1, *VOLUME_DIMS, dtype=torch.bool)
    mask[:, :2, :2, :2] = False
    x[:, 1] = mask.float()
    x[:, 2] = 7.0  # log10Re
    y = torch.zeros(1, 4, *VOLUME_DIMS)
    for c, v in enumerate(const_velocity):
        y[:, c] = v * mask.float()
    y[:, 3] = cp * mask.float()
    ped_velocity = torch.zeros(1, 2, *PED_DIMS)
    ped_velocity[:, 0] = 1.0
    ped_velocity[:, 1] = 0.1
    ped_cp = torch.zeros(1, 1, *PED_DIMS)
    ped_cp[:, 0] = 0.1
    ped_mask = torch.ones(1, *PED_DIMS, dtype=torch.bool)
    batch = {
        "x": x, "y": y, "mask": mask,
        "ped_velocity": ped_velocity, "ped_cp": ped_cp, "ped_mask": ped_mask,
    }
    return batch


def _make_cfg(**overrides):
    from ml.config import TrainConfig
    base = dict(loss="charbonnier", charbonnier_eps=1e-3, lambda_data=1.0,
                lambda_grad=0.1, lambda_wall=0.01, lambda_div=0.01,
                lambda_ped=1.0)
    base.update(overrides)
    return TrainConfig(**base)


def test_compute_losses_zero_on_consistent_targets_and_weighting():
    norm = Normalizer(NORM_STATS)
    cfg = _make_cfg()
    batch = _make_batch()
    with torch.no_grad():
        target_y_norm = norm.normalize_y_t(batch["y"])
        ped_target = torch.cat([batch["ped_velocity"], batch["ped_cp"]], dim=1)
        target_ped_norm = norm.normalize_ped_t(ped_target)
    pred_vol = target_y_norm.clone().requires_grad_(True)
    pred_ped = target_ped_norm.clone().requires_grad_(True)
    losses = compute_losses(pred_vol, pred_ped, batch, norm, cfg)
    assert set(losses) == {"total", "data", "grad", "wall", "div", "ped"}
    for k, v in losses.items():
        assert torch.isfinite(v).all(), k
        assert v.item() == pytest.approx(0.0, abs=2e-6), k
    # gradient of total flows to both outputs
    losses["total"].backward()
    assert pred_vol.grad is not None and pred_ped.grad is not None

    # perturb pred -> nonzero data; total == weighted sum of parts
    with torch.no_grad():
        perturbed = target_y_norm.clone()
        perturbed[0, 0, 10, 10, 10] += 1.0
        perturbed[0, 3, 10, 10, 10] -= 0.5
        perturbed.requires_grad_(True)
    losses2 = compute_losses(perturbed, pred_ped.detach(), batch, norm, cfg)
    assert losses2["data"].item() > 0
    expected = (cfg.lambda_data * losses2["data"] + cfg.lambda_grad * losses2["grad"]
                + cfg.lambda_wall * losses2["wall"] + cfg.lambda_div * losses2["div"]
                + cfg.lambda_ped * losses2["ped"])
    assert losses2["total"].item() == pytest.approx(expected.item(), rel=1e-6)

    # custom weights are respected
    cfg_w = _make_cfg(lambda_data=2.0, lambda_grad=0.0, lambda_wall=0.0,
                      lambda_div=0.0, lambda_ped=0.5)
    losses3 = compute_losses(perturbed.detach(), pred_ped.detach(), batch,
                             norm, cfg_w)
    expected3 = (cfg_w.lambda_data * losses3["data"]
                 + cfg_w.lambda_ped * losses3["ped"])
    assert losses3["total"].item() == pytest.approx(expected3.item(), rel=1e-6)

    # no pedestrian head: ped term is zero and excluded from total
    losses4 = compute_losses(perturbed.detach(), None, batch, norm, cfg)
    assert losses4["ped"].item() == 0.0
    expected4 = (cfg.lambda_data * losses4["data"] + cfg.lambda_grad * losses4["grad"]
                 + cfg.lambda_wall * losses4["wall"] + cfg.lambda_div * losses4["div"])
    assert losses4["total"].item() == pytest.approx(expected4.item(), rel=1e-6)


def test_compute_losses_invalid_voxels_and_wall_band():
    norm = Normalizer(NORM_STATS)
    cfg = _make_cfg()
    batch = _make_batch()
    with torch.no_grad():
        target_y_norm = norm.normalize_y_t(batch["y"])
        ped_target = torch.cat([batch["ped_velocity"], batch["ped_cp"]], dim=1)
        target_ped_norm = norm.normalize_ped_t(ped_target)
    # huge error on invalid voxels must not reach the data term
    pred = target_y_norm.clone()
    pred[:, :, :2, :2, :2] = 1e3
    losses = compute_losses(pred, target_ped_norm, batch, norm, cfg)
    assert losses["data"].item() == pytest.approx(0.0, abs=1e-6)
    # constant velocity is div/grad-free; with sdf near the wall the wall term fires
    batch2 = _make_batch()
    batch2["x"][:, 0] = 0.01  # inside the wall band (band ~0.085)
    losses2 = compute_losses(target_y_norm, target_ped_norm, batch2, norm, cfg)
    assert losses2["wall"].item() > 0
    assert losses2["grad"].item() == pytest.approx(0.0, abs=1e-6)
    assert losses2["div"].item() == pytest.approx(0.0, abs=1e-6)
    assert losses2["total"].item() > 0


def test_compute_losses_unnormalized_ablation():
    norm = Normalizer(NORM_STATS, enabled=False)
    cfg = _make_cfg()
    batch = _make_batch(const_velocity=(0.0, 0.0, 0.0), cp=0.0)
    ped_target = torch.cat([batch["ped_velocity"], batch["ped_cp"]], dim=1)
    losses = compute_losses(batch["y"], ped_target, batch, norm, cfg)
    for k in ("data", "grad", "wall", "div", "ped", "total"):
        assert losses[k].item() == pytest.approx(0.0, abs=1e-6), k
