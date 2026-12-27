"""Tests for ml/model.py (torch-gated; skipped when PyTorch is absent)."""
from __future__ import annotations

import numpy as np
import pytest

torch = pytest.importorskip("torch")

from ml.config import PED_DIMS, VOLUME_EXTENTS, TrainConfig  # noqa: E402
from ml.metrics import sample_volume_at_points  # noqa: E402
from ml.model import (  # noqa: E402
    PedestrianHead,
    ResidualBlock3D,
    UNet3D,
    WccAeroNet,
    _norm_groups,
    _ped_grid_points,
    count_parameters,
    make_model,
    set_ped_base_affine,
    trilinear_sample,
)


def test_norm_groups():
    assert _norm_groups(16) == 8
    assert _norm_groups(8) == 8
    assert _norm_groups(12) == 6
    assert _norm_groups(4) == 4
    assert _norm_groups(7) == 7
    assert _norm_groups(1) == 1


def test_trilinear_sample_matches_numpy_sampler():
    rng = np.random.default_rng(0)
    dims = (16, 12, 8)
    vol_np = rng.normal(size=(2, 3) + dims).astype(np.float32)
    # random points inside + some far outside the extents (edge clamp)
    pts_np = np.empty((2, 30, 3), dtype=np.float32)
    for b in range(2):
        for a, (lo, hi) in enumerate(VOLUME_EXTENTS):
            pts_np[b, :, a] = rng.uniform(lo - 2.0, hi + 2.0, size=30)
    vol = torch.from_numpy(vol_np)
    pts = torch.from_numpy(pts_np)
    out = trilinear_sample(vol, pts)
    assert tuple(out.shape) == (2, 3, 30)
    for b in range(2):
        ref = sample_volume_at_points(vol_np[b], pts_np[b])
        assert np.allclose(out[b].numpy(), ref, atol=1e-4, rtol=1e-4)


def test_trilinear_sample_constant_and_grad_weights_sum_to_one():
    vol = torch.full((1, 2, 8, 6, 4), 3.5, dtype=torch.float32)
    pts = torch.tensor([[[0.0, 0.0, 1.0], [1.23, -0.4, 2.5]]])
    out = trilinear_sample(vol, pts)
    assert torch.allclose(out, torch.full_like(out, 3.5))
    # interior point: gradients w.r.t. the 8 surrounding voxels sum to 1
    v = torch.zeros(1, 1, 8, 6, 4, requires_grad=True)
    p = torch.tensor([[[0.31, 0.27, 1.43]]])  # interior cell
    y = trilinear_sample(v, p)
    y.sum().backward()
    assert v.grad is not None
    total = float(v.grad.sum())
    assert total == pytest.approx(1.0, abs=1e-5)
    assert torch.all(v.grad >= -1e-6)


def test_trilinear_sample_validation_and_single_cell_axis():
    vol = torch.zeros(1, 1, 4, 4, 4)
    with pytest.raises(ValueError):
        trilinear_sample(torch.zeros(1, 4, 4, 4), torch.zeros(1, 2, 3))
    with pytest.raises(ValueError):
        trilinear_sample(vol, torch.zeros(1, 2, 2))
    with pytest.raises(ValueError):
        trilinear_sample(vol, torch.zeros(2, 2, 3))  # batch mismatch
    # n == 1 along an axis: no NaN, returns the single cell value
    one = torch.full((1, 1, 1, 1, 1), 2.0)
    out = trilinear_sample(one, torch.tensor([[[0.0, 0.0, 0.0]]]))
    assert torch.allclose(out, torch.full_like(out, 2.0))


def test_residual_block_shape():
    blk = ResidualBlock3D(8)
    x = torch.randn(1, 8, 6, 5, 4)
    y = blk(x)
    assert y.shape == x.shape
    assert torch.isfinite(y).all()


def test_unet3d_shapes_mask_and_film():
    torch.manual_seed(0)
    net = UNet3D(in_ch=3, out_ch=4, base_width=4, levels=2,
                 blocks_per_level=1)
    x = torch.randn(1, 3, 16, 12, 8)
    x[:, 1] = 1.0
    x[:, 1, :2, :2, :2] = 0.0  # invalid/solid block
    with torch.no_grad():
        out, feats = net(x)
    assert tuple(out.shape) == (1, 4, 16, 12, 8)
    assert tuple(feats.shape) == (1, 4, 16, 12, 8)
    # prediction zeroed where mask == 0
    assert torch.allclose(out[:, :, :2, :2, :2], torch.zeros(1, 4, 2, 2, 2))

    # Re FiLM variant forwards, backprops, and its zero-init begins as identity
    film = UNet3D(in_ch=3, out_ch=4, base_width=4, levels=2,
                  blocks_per_level=1, re_film=True)
    assert film.re_mlp[2].weight.abs().sum() == 0
    xf = torch.randn(1, 3, 16, 12, 8, requires_grad=True)
    out_f, _ = film(xf)
    assert tuple(out_f.shape) == (1, 4, 16, 12, 8)
    out_f.sum().backward()
    assert film.re_mlp[2].weight.grad is not None
    assert torch.isfinite(film.re_mlp[2].weight.grad).all()


def test_wcc_aero_net_with_and_without_ped_head():
    cfg = TrainConfig(base_width=4, levels=2, blocks_per_level=1,
                      ped_width=8, ped_head=True)
    torch.manual_seed(0)
    model = make_model(cfg)
    assert isinstance(model, WccAeroNet)
    assert count_parameters(model) > 0
    x = torch.randn(1, 3, 16, 12, 8)
    x[:, 1] = 1.0
    z = torch.tensor([0.075])
    with torch.no_grad():
        res = model(x, ped_z_H=z)
    assert set(res) == {"volume", "ped"}
    assert tuple(res["volume"].shape) == (1, 4, 16, 12, 8)
    assert tuple(res["ped"].shape) == (1, 3) + tuple(PED_DIMS)

    # zero-init ped head == masked trilinear interpolation of the volume output
    head = model.ped
    assert isinstance(head, PedestrianHead)
    pts = _ped_grid_points(PED_DIMS, head.ped_extents, z,
                           device=x.device, dtype=torch.float32)
    base = trilinear_sample(res["volume"][:, [0, 1, 3]], pts)
    base = base.reshape(1, 3, *PED_DIMS)
    mask_f = trilinear_sample(x[:, 1:2], pts).reshape(1, 1, *PED_DIMS)
    assert torch.allclose(res["ped"], base * mask_f, atol=1e-4)

    # base affine maps volume model space -> ped model space before the residual
    set_ped_base_affine(head, [2.0, 3.0, 4.0], [0.5, -1.0, 2.0])
    with torch.no_grad():
        res_aff = model(x, ped_z_H=z)
    scale = torch.tensor([2.0, 3.0, 4.0]).view(1, 3, 1, 1)
    bias = torch.tensor([0.5, -1.0, 2.0]).view(1, 3, 1, 1)
    expected = (base * scale + bias) * mask_f
    assert torch.allclose(res_aff["ped"], expected, atol=1e-4)

    # missing ped_z_H raises when ped_head=True
    with pytest.raises(ValueError):
        model(x)

    # ped_head=False -> no ped output, no height needed
    cfg2 = TrainConfig(base_width=4, levels=2, blocks_per_level=1,
                       ped_head=False)
    model2 = make_model(cfg2)
    assert model2.ped is None
    with torch.no_grad():
        res2 = model2(x)
    assert res2["ped"] is None
    assert tuple(res2["volume"].shape) == (1, 4, 16, 12, 8)


def test_wcc_aero_net_backward_reaches_all_parameters():
    cfg = TrainConfig(base_width=4, levels=2, blocks_per_level=1,
                      ped_width=8, ped_head=True, re_film=True)
    torch.manual_seed(0)
    model = make_model(cfg)
    x = torch.randn(1, 3, 16, 12, 8)
    res = model(x, ped_z_H=torch.tensor([0.075]))
    loss = res["volume"].pow(2).mean() + res["ped"].pow(2).mean()
    loss.backward()
    missing = [n for n, p in model.named_parameters()
               if p.requires_grad and p.grad is None]
    assert missing == []


def test_wcc_aero_net_re_input_ablation_ignores_re_channel():
    cfg = TrainConfig(base_width=4, levels=2, blocks_per_level=1,
                      ped_width=8, ped_head=True, re_input=False,
                      re_film=True)
    torch.manual_seed(0)
    model = make_model(cfg)
    x = torch.zeros(1, 3, 16, 12, 8)
    x[:, 1] = 1.0
    x2 = x.clone()
    x2[:, 2] = 5.0  # different log10Re
    z = torch.tensor([0.075])
    with torch.no_grad():
        out1 = model(x, ped_z_H=z)
        out2 = model(x2, ped_z_H=z)
    assert torch.allclose(out1["volume"], out2["volume"])
    assert torch.allclose(out1["ped"], out2["ped"])


def test_pedestrian_head_rejects_non_8_coarse_div():
    with pytest.raises(ValueError, match="coarse_div must be 8"):
        PedestrianHead(feat_ch=8, width=8, coarse_div=4)
    with pytest.raises(ValueError, match="coarse_div must be 8"):
        PedestrianHead(feat_ch=8, width=8, coarse_div=16)
