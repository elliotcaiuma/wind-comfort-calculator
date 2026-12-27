"""Pure-numpy evaluation metrics for WCC-Aero v1 surrogates.

Everything works on denormalized, physical dimensionless fields:
  volume pred/target (4, 96, 64, 48) = [ûx, ûy, ûz, Cp]
  pedestrian pred/target (3, 160, 128) = [ûx, ûy, Cp]

Lawson LDDC categories mirror `app/src/data/metrics.ts` (thresholds 2.5 /
4.0 / 6.0 / 8.0 / 10.0 m/s on the 10th-percentile pedestrian speed, linear
interpolation). Also holds the numpy trilinear sampler used to derive a
pedestrian-plane prediction from a volume prediction when the model has no
dedicated pedestrian head.
"""
from __future__ import annotations

import math

import numpy as np

from ml.config import (
    PED_DIMS,
    PED_EXTENTS,
    VOLUME_DIMS,
    VOLUME_EXTENTS,
)

#: Ordered Lawson LDDC categories (most restrictive threshold first).
LAWSON_CATEGORIES = (
    "sitting",
    "standing",
    "strolling",
    "fast-walking",
    "uncomfortable",
)
LAWSON_THRESHOLDS_M = (2.5, 4.0, 6.0, 8.0, 10.0)


# ------------------------------------------------------------ basic helpers

def _as_float(arr) -> np.ndarray:
    return np.asarray(arr, dtype=np.float64)


def _masked_values(pred, target, mask=None) -> tuple[np.ndarray, np.ndarray]:
    p = _as_float(pred)
    t = _as_float(target)
    if p.shape != t.shape:
        raise ValueError(f"pred shape {p.shape} != target shape {t.shape}")
    if mask is None:
        return p.reshape(-1), t.reshape(-1)
    m = np.asarray(mask, dtype=bool)
    if m.shape == p.shape:
        return p[m], t[m]
    if p.ndim >= m.ndim and p.shape[-m.ndim:] == m.shape:
        bm = np.broadcast_to(m, p.shape)
        return p[bm], t[bm]
    raise ValueError(f"mask shape {m.shape} not broadcastable to {p.shape}")


def rel_l2(pred, target, mask=None) -> float:
    """Relative L2 error ``||pred - target|| / ||target||`` over masked elements.

    Returns NaN when the target norm is zero (or nothing is valid).
    """
    p, t = _masked_values(pred, target, mask)
    if p.size == 0:
        return float("nan")
    den = math.sqrt(float(np.sum(t * t)))
    if den <= 1e-12:
        return float("nan")
    return math.sqrt(float(np.sum((p - t) ** 2))) / den


def component_rel_l2(pred, target, mask=None) -> list[float]:
    """Per-channel relative L2 for channel-first arrays ``(C, ...)``."""
    p = _as_float(pred)
    t = _as_float(target)
    if p.ndim == 0 or p.shape[0] != t.shape[0]:
        raise ValueError("component_rel_l2 expects channel-first matching arrays")
    return [rel_l2(p[c], t[c], mask) for c in range(p.shape[0])]


def rmse(pred, target, mask=None) -> float:
    """Root-mean-square error over masked elements (NaN when empty)."""
    p, t = _masked_values(pred, target, mask)
    if p.size == 0:
        return float("nan")
    return math.sqrt(float(np.mean((p - t) ** 2)))


def _nanmean(values) -> float:
    vals = np.asarray([v for v in values], dtype=np.float64)
    vals = vals[np.isfinite(vals)]
    if vals.size == 0:
        return float("nan")
    return float(np.mean(vals))


# ------------------------------------------------------------ Lawson

def percentile_linear(values, q: float) -> float:
    """Linear-interpolation percentile (numpy ``method="linear"``)."""
    vals = _as_float(values).reshape(-1)
    vals = vals[np.isfinite(vals)]
    if vals.size == 0:
        return float("nan")
    return float(np.percentile(vals, q, method="linear"))


def lawson_category(p10_mps: float):
    """Map a 10th-percentile pedestrian speed (m/s) to a Lawson category."""
    try:
        v = float(p10_mps)
    except (TypeError, ValueError):
        return None
    if not math.isfinite(v):
        return None
    for name, threshold in zip(LAWSON_CATEGORIES, LAWSON_THRESHOLDS_M,
                               strict=True):
        if v <= threshold:
            return name
    return LAWSON_CATEGORIES[-1]


def lawson_agreement(pred_cats, true_cats) -> dict:
    """Agreement statistics between predicted and true Lawson categories.

    ``confusion[pred_idx][true_idx]`` counts valid pairs. Pairs where either
    side is None / unknown are skipped.
    """
    idx = {name: i for i, name in enumerate(LAWSON_CATEGORIES)}
    n_cat = len(LAWSON_CATEGORIES)
    confusion = np.zeros((n_cat, n_cat), dtype=np.int64)
    n = exact = within = 0
    for p, t in zip(pred_cats, true_cats, strict=True):
        if p not in idx or t not in idx:
            continue
        pi, ti = idx[p], idx[t]
        confusion[pi, ti] += 1
        n += 1
        if pi == ti:
            exact += 1
        if abs(pi - ti) <= 1:
            within += 1
    if n == 0:
        return {
            "n": 0, "exact": float("nan"), "within_one": float("nan"),
            "kappa": float("nan"), "confusion": confusion.tolist(),
            "categories": list(LAWSON_CATEGORIES),
        }
    po = exact / n
    row = confusion.sum(axis=1) / n
    col = confusion.sum(axis=0) / n
    pe = float(np.sum(row * col))
    if pe >= 1.0 - 1e-12:
        kappa = 1.0 if po >= 1.0 - 1e-12 else 0.0
    else:
        kappa = (po - pe) / (1.0 - pe)
    return {
        "n": int(n),
        "exact": float(exact / n),
        "within_one": float(within / n),
        "kappa": float(kappa),
        "confusion": confusion.tolist(),
        "categories": list(LAWSON_CATEGORIES),
    }


# ------------------------------------------------------------ volume metrics

def near_wake_mask(sdf, mask, *, x0: float = 0.0, sdf_max: float = 0.5,
                   extent_x: tuple[float, float] = VOLUME_EXTENTS[0],
                   dims_x: int | None = None) -> np.ndarray:
    """Boolean mask of near-wake fluid voxels: downstream ``x > x0`` and
    ``0 < sdf < sdf_max`` inside the fluid mask."""
    sdf_arr = _as_float(np.asarray(sdf))
    if sdf_arr.ndim == 4 and sdf_arr.shape[0] == 1:
        sdf_arr = sdf_arr[0]
    m = np.asarray(mask) > 0.5
    if m.ndim == 4 and m.shape[0] == 1:
        m = m[0]
    if sdf_arr.shape != m.shape:
        raise ValueError(f"sdf shape {sdf_arr.shape} != mask shape {m.shape}")
    nx = dims_x or sdf_arr.shape[0]
    lo, hi = extent_x
    xs = lo + (np.arange(nx) + 0.5) * ((hi - lo) / nx)
    x_ok = (xs > x0)[:, None, None]
    return m & (sdf_arr > 0.0) & (sdf_arr < sdf_max) & x_ok


def _velocity_block_metrics(pred, target, mask) -> dict:
    pv = _as_float(pred)[:3]
    tv = _as_float(target)[:3]
    pc = _as_float(pred)[3]
    tc = _as_float(target)[3]
    pred_speed = np.sqrt(np.sum(pv * pv, axis=0))
    target_speed = np.sqrt(np.sum(tv * tv, axis=0))
    return {
        "velocity_rel_l2": rel_l2(pv, tv, mask),
        "velocity_component_rel_l2": component_rel_l2(pv, tv, mask),
        "velocity_magnitude_rel_l2": rel_l2(pred_speed, target_speed, mask),
        "velocity_magnitude_rmse": rmse(pred_speed, target_speed, mask),
        "cp_rel_l2": rel_l2(pc, tc, mask),
        "cp_rmse": rmse(pc, tc, mask),
    }


_NAN_VOLUME_BLOCK = {
    "velocity_rel_l2": float("nan"),
    "velocity_component_rel_l2": [float("nan")] * 3,
    "velocity_magnitude_rel_l2": float("nan"),
    "velocity_magnitude_rmse": float("nan"),
    "cp_rel_l2": float("nan"),
    "cp_rmse": float("nan"),
}


def volume_metrics(pred, target, mask, *, sdf=None, x0: float = 0.0,
                   sdf_max: float = 0.5,
                   extents=VOLUME_EXTENTS) -> dict:
    """Volume metrics (pred/target ``(4, X, Y, Z)`` = [ûx, ûy, ûz, Cp])."""
    p = _as_float(pred)
    t = _as_float(target)
    m = np.asarray(mask) > 0.5
    if m.ndim == 4 and m.shape[0] == 1:
        m = m[0]
    if p.shape != t.shape or p.ndim != 4 or p.shape[0] != 4:
        raise ValueError(f"expected (4, X, Y, Z) pred/target, got "
                         f"{p.shape} / {t.shape}")
    if tuple(m.shape) != tuple(p.shape[1:]):
        raise ValueError(f"mask shape {m.shape} != {p.shape[1:]}")
    n_valid = int(m.sum())
    out: dict = {"n_valid": n_valid}
    if n_valid == 0:
        out.update(_NAN_VOLUME_BLOCK)
        out["near_wake"] = None
        return out
    out.update(_velocity_block_metrics(p, t, m))
    if sdf is not None:
        wake = near_wake_mask(sdf, m, x0=x0, sdf_max=sdf_max,
                              extent_x=extents[0], dims_x=p.shape[1])
        n_wake = int(wake.sum())
        if n_wake == 0:
            out["near_wake"] = None
        else:
            blk = _velocity_block_metrics(p, t, wake)
            blk["n_valid"] = n_wake
            out["near_wake"] = blk
    else:
        out["near_wake"] = None
    return out


# ------------------------------------------------------------ pedestrian

_NAN_PED = {
    "velocity_rel_l2": float("nan"),
    "cp_rel_l2": float("nan"),
    "cp_rmse": float("nan"),
    "speed_mae_mps": float("nan"),
    "speed_rmse_mps": float("nan"),
    "p10_pred_mps": float("nan"),
    "p10_target_mps": float("nan"),
    "p10_abs_error_mps": float("nan"),
    "lawson_pred": None,
    "lawson_target": None,
}


def pedestrian_metrics(pred, target, ped_mask, u_inf: float) -> dict:
    """Pedestrian-plane metrics; pred/target ``(3, X, Y)`` = [ûx, ûy, Cp]."""
    p = _as_float(pred)
    t = _as_float(target)
    m = np.asarray(ped_mask) > 0.5
    if p.shape != t.shape or p.ndim != 3 or p.shape[0] != 3:
        raise ValueError(f"expected (3, X, Y) pred/target, got "
                         f"{p.shape} / {t.shape}")
    if tuple(m.shape) != tuple(p.shape[1:]):
        raise ValueError(f"ped_mask shape {m.shape} != {p.shape[1:]}")
    u = float(u_inf)
    n_valid = int(m.sum())
    out: dict = {"n_valid": n_valid}
    if n_valid == 0:
        out.update(_NAN_PED)
        return out
    pred_speed = np.sqrt(p[0] * p[0] + p[1] * p[1]) * u
    true_speed = np.sqrt(t[0] * t[0] + t[1] * t[1]) * u
    diff = pred_speed - true_speed
    p10_pred = percentile_linear(pred_speed[m], 10.0)
    p10_true = percentile_linear(true_speed[m], 10.0)
    out.update({
        "velocity_rel_l2": rel_l2(p[:2], t[:2], m),
        "cp_rel_l2": rel_l2(p[2], t[2], m),
        "cp_rmse": rmse(p[2], t[2], m),
        "speed_mae_mps": float(np.mean(np.abs(diff[m]))),
        "speed_rmse_mps": math.sqrt(float(np.mean(diff[m] ** 2))),
        "p10_pred_mps": p10_pred,
        "p10_target_mps": p10_true,
        "p10_abs_error_mps": (
            float(abs(p10_pred - p10_true))
            if math.isfinite(p10_pred) and math.isfinite(p10_true)
            else float("nan")
        ),
        "lawson_pred": lawson_category(p10_pred),
        "lawson_target": lawson_category(p10_true),
    })
    return out


# ------------------------------------------------------------ bootstrap

def cluster_bootstrap_ci(clusters, values, *, n_boot: int = 1000,
                         seed: int = 0, alpha: float = 0.05,
                         statistic=np.mean) -> dict:
    """Cluster-bootstrap confidence interval over ``shape_id`` clusters.

    Resamples whole clusters with replacement (samples of one shape
    correlate), concatenates their values and applies ``statistic``.
    Non-finite values are dropped. ``lo``/``hi`` are the linear-interpolation
    ``alpha/2`` / ``1 - alpha/2`` percentiles of the bootstrap distribution.
    """
    clusters = list(clusters)
    vals = np.asarray(values, dtype=np.float64)
    if len(clusters) != vals.shape[0]:
        raise ValueError("clusters and values must have the same length")
    keep = np.isfinite(vals)
    vals = vals[keep]
    clusters = [c for c, k in zip(clusters, keep, strict=True) if k]
    if vals.size == 0:
        return {"estimate": float("nan"), "lo": float("nan"),
                "hi": float("nan"), "n_values": 0, "n_clusters": 0,
                "n_boot": int(n_boot)}
    names = sorted(set(clusters))
    grouped = {name: vals[[i for i, c in enumerate(clusters) if c == name]]
               for name in names}
    estimate = float(statistic(vals))
    if n_boot <= 0 or not names:
        return {"estimate": estimate, "lo": float("nan"),
                "hi": float("nan"), "n_values": int(vals.size),
                "n_clusters": len(names), "n_boot": int(max(n_boot, 0))}
    rng = np.random.default_rng(seed)
    boots = np.empty(int(n_boot), dtype=np.float64)
    n_c = len(names)
    for b in range(int(n_boot)):
        pick = rng.integers(0, n_c, size=n_c)
        sample = np.concatenate([grouped[names[j]] for j in pick])
        boots[b] = float(statistic(sample))
    lo = percentile_linear(boots, 100.0 * alpha / 2.0)
    hi = percentile_linear(boots, 100.0 * (1.0 - alpha / 2.0))
    return {
        "estimate": estimate,
        "lo": lo,
        "hi": hi,
        "n_values": int(vals.size),
        "n_clusters": n_c,
        "n_boot": int(n_boot),
    }


# ------------------------------------------------------------ numpy sampler

def sample_volume_at_points(volume, pts, extents=VOLUME_EXTENTS):
    """Trilinear sample ``volume (C, X, Y, Z)`` at ``pts (N, 3)`` H units.

    Uses the canonical cell-centre grid (centres ``lo + (i + 0.5) * spacing``)
    and clamps coordinates to the grid edges (matching the torch sampler in
    ``ml/model.py``). Returns ``(C, N)`` float64.
    """
    vol = _as_float(volume)
    pts = _as_float(pts)
    if vol.ndim != 4:
        raise ValueError(f"volume must be (C, X, Y, Z), got {vol.shape}")
    if pts.ndim != 2 or pts.shape[1] != 3:
        raise ValueError(f"pts must be (N, 3), got {pts.shape}")
    c = vol.shape[0]
    dims = vol.shape[1:]
    axes = []
    for a in range(3):
        lo, hi = extents[a]
        n = dims[a]
        spacing = (hi - lo) / n
        f = (pts[:, a] - lo) / spacing - 0.5
        f = np.clip(f, 0.0, float(n - 1))
        i0 = np.floor(f).astype(np.int64)
        if n > 1:
            i0 = np.clip(i0, 0, n - 2)
        else:
            i0 = np.zeros_like(i0)
        i1 = np.minimum(i0 + 1, n - 1)
        w = f - i0
        axes.append((i0, i1, w))
    (ix0, ix1, wx), (iy0, iy1, wy), (iz0, iz1, wz) = axes
    out = np.zeros((c, pts.shape[0]), dtype=np.float64)
    for ix, wxi in ((ix0, 1.0 - wx), (ix1, wx)):
        for iy, wyi in ((iy0, 1.0 - wy), (iy1, wy)):
            for iz, wzi in ((iz0, 1.0 - wz), (iz1, wz)):
                out += vol[:, ix, iy, iz] * (wxi * wyi * wzi)
    return out


def ped_grid_points(ped_z_h: float, ped_dims=PED_DIMS,
                    ped_extents=PED_EXTENTS) -> np.ndarray:
    """Canonical pedestrian-grid cell centres at height ``ped_z_h`` (H units).

    Returns ``(nx, ny, 3)`` (x outer, y inner — matches the stored
    ``(C, nx, ny)`` pedestrian arrays).
    """
    nx, ny = ped_dims
    (x0, x1), (y0, y1) = ped_extents
    xs = x0 + (np.arange(nx) + 0.5) * ((x1 - x0) / nx)
    ys = y0 + (np.arange(ny) + 0.5) * ((y1 - y0) / ny)
    xx, yy = np.meshgrid(xs, ys, indexing="ij")
    zz = np.full_like(xx, float(ped_z_h))
    return np.stack([xx, yy, zz], axis=-1)


def sample_ped_from_volume(volume_pred, mask_vol, ped_z_h: float, *,
                           ped_dims=PED_DIMS, ped_extents=PED_EXTENTS,
                           volume_extents=VOLUME_EXTENTS) -> np.ndarray:
    """Derive a ``(3, nx, ny)`` pedestrian prediction [ûx, ûy, Cp] from a
    ``(4, X, Y, Z)`` volume prediction by trilinear sampling at z = ped_z_h."""
    vol = _as_float(volume_pred)
    if vol.ndim != 4 or vol.shape[0] < 4:
        raise ValueError(f"volume_pred must be (4, X, Y, Z), got {vol.shape}")
    pts = ped_grid_points(ped_z_h, ped_dims, ped_extents).reshape(-1, 3)
    sel = np.stack([vol[0], vol[1], vol[3]], axis=0)
    vals = sample_volume_at_points(sel, pts, volume_extents)
    vals = vals.reshape(3, *ped_dims)
    if mask_vol is not None:
        m = np.asarray(mask_vol, dtype=np.float64)
        if m.ndim == 4 and m.shape[0] == 1:
            m = m[0]
        sampled = sample_volume_at_points(m[None, ...], pts,
                                          volume_extents).reshape(*ped_dims)
        vals = vals * sampled[None]
    return vals


# ------------------------------------------------------------ JSON hygiene

def to_jsonable(obj):
    """Recursively convert numpy scalars/arrays and non-finite floats to JSON
    safe values (NaN/Inf -> None)."""
    if isinstance(obj, dict):
        return {str(k): to_jsonable(v) for k, v in obj.items()}
    if isinstance(obj, (list, tuple)):
        return [to_jsonable(v) for v in obj]
    if isinstance(obj, np.ndarray):
        return to_jsonable(obj.tolist())
    if isinstance(obj, (np.integer,)):
        return int(obj)
    if isinstance(obj, (np.floating,)):
        return to_jsonable(float(obj))
    if isinstance(obj, (np.bool_,)):
        return bool(obj)
    if isinstance(obj, float):
        return obj if math.isfinite(obj) else None
    return obj
