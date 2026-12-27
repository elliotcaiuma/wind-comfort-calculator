"""Loss terms for WCC-Aero v1 surrogates (PyTorch, imported guardedly).

    L = lambda_data * L_data + lambda_grad * L_grad + lambda_wall * L_wall
        + lambda_div * L_div + lambda_ped * L_ped

All terms are masked to the valid fluid voxels / pedestrian mask and divided
by the valid count (never total voxels). The physics terms (gradient, wall,
divergence) operate on the *physical* dimensionless velocity û recovered from
the model's normalized prediction space via the ``Normalizer`` scales, and
multiply finite differences by grid spacing so they stay resolution-balanced.
"""
from __future__ import annotations

from ml.config import VOLUME_DIMS, VOLUME_EXTENTS, mean_cell_spacing

try:
    import torch
except ImportError:  # pragma: no cover - torch is optional for pure tests
    torch = None


def _require_torch():
    if torch is None:
        raise ImportError("PyTorch is required for ml.losses (pip install torch)")
    return torch


def _expand_mask(mask, ref):
    """Normalise a mask to ``(B, 1, ...)`` float tensor matching ``ref``."""
    m = mask
    if m.ndim == ref.ndim - 1:
        m = m.unsqueeze(1)
    if m.ndim != ref.ndim:
        raise ValueError(
            f"mask ndim {m.ndim} incompatible with reference ndim {ref.ndim}"
        )
    return m.to(dtype=ref.dtype)


def _charbonnier(err, eps: float):
    return torch.sqrt(err * err + eps * eps) - eps


def masked_loss(pred, target, mask, mode: str = "charbonnier",
                eps: float = 1e-3):
    """Masked data loss over ``mask`` (broadcast over channels).

    ``charbonnier`` = ``sqrt(err^2 + eps^2) - eps``; ``mse`` = ``err^2``.
    Returns a scalar tensor divided by the number of masked elements across
    all channels (zero if nothing is valid).
    """
    _require_torch()
    if pred.shape != target.shape:
        raise ValueError(f"pred shape {tuple(pred.shape)} != target shape "
                         f"{tuple(target.shape)}")
    m = _expand_mask(mask, pred).expand_as(pred)
    err = pred - target
    if mode == "charbonnier":
        per = _charbonnier(err, eps)
    elif mode == "mse":
        per = err * err
    else:
        raise ValueError(f"unknown loss mode {mode!r}")
    denom = m.sum()
    if float(denom) <= 0.0:
        return pred.sum() * 0.0
    return (per * m).sum() / denom


def _spacings(extents=VOLUME_EXTENTS, dims=VOLUME_DIMS) -> list[float]:
    return [(hi - lo) / float(n) for (lo, hi), n in
            zip(extents, dims, strict=True)]


def _physical_velocity(pred_vel, vel_scale, zero_vel=None):
    """Map model-space velocity ``(B, 3, ...)`` to physical û."""
    if zero_vel is None:
        zero_vel = torch.zeros_like(vel_scale)
    return (pred_vel - zero_vel) * vel_scale


def gradient_loss(pred_vel, mask, vel_scale, zero_vel=None, *,
                  eps: float = 1e-3, extents=VOLUME_EXTENTS,
                  channel_rms=None):
    """Forward-difference velocity-gradient loss in H units (charbonnier).

    Uses only stencils where both neighbour voxels are fluid; each axis is
    scaled by ``h_mean / h_axis``. Each component's error is divided by its
    train RMS scale when ``channel_rms`` (3 values, e.g. the normalizer's
    ``velocity_rms``) is given. Each axis term is the charbonnier error
    averaged over the 3 velocity components and valid stencils; the result is
    averaged over the 3 axes.
    """
    _require_torch()
    u = _physical_velocity(pred_vel, vel_scale, zero_vel)
    if tuple(u.shape[2:]) != tuple(VOLUME_DIMS):
        raise ValueError(f"expected canonical volume dims {VOLUME_DIMS}, got "
                         f"{tuple(u.shape[2:])}")
    rms = None
    if channel_rms is not None:
        rms = torch.as_tensor(channel_rms, dtype=u.dtype, device=u.device)
        rms = rms.reshape(1, 3, *([1] * (u.ndim - 2)))
        rms = rms.clamp(min=1e-12)
    m_bool = _expand_mask(mask, u) > 0.5
    spacings = _spacings(extents)
    h_mean = sum(spacings) / 3.0
    terms = []
    for axis in range(3):
        dim = 2 + axis
        dh = u.narrow(dim, 1, u.shape[dim] - 1) - u.narrow(dim, 0, u.shape[dim] - 1)
        m0 = m_bool.narrow(dim, 0, m_bool.shape[dim] - 1)
        m1 = m_bool.narrow(dim, 1, m_bool.shape[dim] - 1)
        stencil = m0 & m1  # (B, 1, ...) broadcast over velocity components
        n = stencil.sum()
        if float(n) <= 0:
            terms.append(u.sum() * 0.0)
            continue
        per = _charbonnier(dh * (h_mean / spacings[axis]), eps)
        if rms is not None:
            per = per / rms
        terms.append((per * stencil).sum() / (n * per.shape[1]))
    return (terms[0] + terms[1] + terms[2]) / 3.0


def wall_band_loss(pred_vel, zero_vel, mask, sdf, vel_scale, band: float,
                   eps: float = 1e-3):
    """No-slip band penalty: speed magnitude on fluid voxels with
    ``0 < sdf < band`` (charbonnier on ``|u|``)."""
    _require_torch()
    u = _physical_velocity(pred_vel, vel_scale, zero_vel)
    m_bool = _expand_mask(mask, u) > 0.5
    s = sdf
    if s.ndim == u.ndim - 1:
        s = s.unsqueeze(1)
    if s.shape != m_bool.shape:
        raise ValueError(f"sdf shape {tuple(s.shape)} != mask shape "
                         f"{tuple(m_bool.shape)}")
    band_mask = m_bool & (s > 0.0) & (s < float(band))
    n = band_mask.sum()
    if float(n) <= 0:
        return u.sum() * 0.0
    speed = torch.sqrt((u * u).sum(dim=1, keepdim=True) + eps * eps)
    per = speed - eps
    return (per * band_mask).sum() / n


def divergence_loss(pred_vel, mask, vel_scale, zero_vel=None,
                    extents=VOLUME_EXTENTS, eps: float = 1e-3):
    """Central-difference divergence penalty on the common interior
    ``[1:-1]^3`` where the centre and both neighbours along all axes are
    fluid (charbonnier on ``div u`` in H units)."""
    _require_torch()
    u = _physical_velocity(pred_vel, vel_scale, zero_vel)
    dims = tuple(u.shape[2:])
    if dims != tuple(VOLUME_DIMS):
        raise ValueError(f"expected canonical volume dims {VOLUME_DIMS}, got {dims}")
    m_bool = _expand_mask(mask, u) > 0.5
    spacings = _spacings(extents, dims)
    h_mean = sum(spacings) / 3.0

    # common interior slices
    inner = [slice(None), slice(None), slice(1, -1), slice(1, -1), slice(1, -1)]

    def _take(arr, axis, start):
        idx = list(inner)
        dim = 2 + axis
        idx[dim] = slice(start, start + arr.shape[dim] - 2)
        return arr[tuple(idx)]

    center_mask = m_bool[tuple(inner)]
    valid = center_mask
    div = None
    for axis in range(3):
        plus = _take(u[:, axis:axis + 1], axis, 2)
        minus = _take(u[:, axis:axis + 1], axis, 0)
        d = (plus - minus) * (h_mean / (2.0 * spacings[axis]))
        div = d if div is None else div + d
        valid = (valid & _take(m_bool, axis, 2) & _take(m_bool, axis, 0))
    n = valid.sum()
    if float(n) <= 0:
        return u.sum() * 0.0
    per = _charbonnier(div, eps)
    return (per * valid).sum() / n


def _zero_like(pred):
    return pred.sum() * 0.0


def compute_losses(pred_vol, pred_ped, batch, normalizer, cfg) -> dict:
    """Compute all loss terms for one batch; returns a dict of scalar tensors.

    ``pred_vol`` is ``(B, 4, X, Y, Z)`` in model space, ``pred_ped`` is
    ``(B, 3, nx, ny)`` or ``None``. Targets are normalized with the same
    ``Normalizer`` (the unnormalized ablation disables normalization).
    """
    _require_torch()
    mask = batch["mask"]
    x = batch["x"]
    y_target = normalizer.normalize_y_t(batch["y"])
    data = masked_loss(pred_vol, y_target, mask, cfg.loss, cfg.charbonnier_eps)

    vel_scale = normalizer.velocity_scale_t(pred_vol)
    zero_vel = normalizer.zero_velocity_norm_t(pred_vol)
    pred_vel = pred_vol[:, :3]
    sdf = x[:, 0:1]

    grad = gradient_loss(pred_vel, mask, vel_scale, zero_vel,
                         eps=cfg.charbonnier_eps,
                         channel_rms=normalizer.velocity_rms_t(pred_vol))
    band = float(cfg.wall_band_cells) * mean_cell_spacing()
    wall = wall_band_loss(pred_vel, zero_vel, mask, sdf, vel_scale, band,
                          eps=cfg.charbonnier_eps)
    div = divergence_loss(pred_vel, mask, vel_scale, zero_vel,
                          eps=cfg.charbonnier_eps)

    if pred_ped is not None:
        ped_target = torch.cat([batch["ped_velocity"], batch["ped_cp"]], dim=1)
        ped_target = normalizer.normalize_ped_t(ped_target)
        ped = masked_loss(pred_ped, ped_target, batch["ped_mask"], cfg.loss,
                          cfg.charbonnier_eps)
    else:
        ped = _zero_like(data)

    total = (cfg.lambda_data * data + cfg.lambda_grad * grad
             + cfg.lambda_wall * wall + cfg.lambda_div * div
             + (cfg.lambda_ped * ped if pred_ped is not None else 0.0))
    return {
        "total": total,
        "data": data,
        "grad": grad,
        "wall": wall,
        "div": div,
        "ped": ped,
    }
