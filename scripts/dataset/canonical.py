#!/usr/bin/env python3
"""WCC-Aero v1 canonical frame, grid, nondimensionalization and id seams.

Pure numpy — no file I/O, no OpenFOAM (imported by the host-side pytest and
by the exporter inside the foam container). Spec: `.claude/DATASET-SPEC.md`.

The canonical frame is wind-aligned: +x = wind direction, +y = lateral (left
of the wind), +z = up; origin = building footprint centre at ground. World
(solver) coordinates are FOAM z-up metres; the canonical frame is the world
rotated about +z by -az:
    p_c = R(-az) p_w,   v_c = R(-az) v_w
where R(az) maps canonical +x onto the solver wind direction
d = (cos az, sin az, 0). Because the placement centres the footprint at the
world origin, no translation enters.
"""
from __future__ import annotations

import hashlib
import json
import math

import numpy as np

SCHEMA_VERSION = "wcc-aero/1.0"

# Standard air, hardcoded by the solver (data/case_template transportProperties
# nu = 1.5e-5, forces rhoInf = 1.225). Dataset v1 is standard air only.
NU_AIR = 1.5e-5
RHO_AIR = 1.225

# Dimensionless inlet omega for the dataset-mode turbulence patch:
# omega_in = INLET_OMEGA_REF * U_inf / L_ref. 127.6 = the current tower case's
# omega_in * H / U (63.8 * (10/25) * 50 / 10).
INLET_OMEGA_REF = 127.6

# Volume grid: (nx, ny, nz), extents in H units per axis (x, y, z).
CANON_DIMS = (96, 64, 48)
CANON_EXTENTS = ((-2.5, 5.0), (-3.0, 3.0), (0.0, 4.0))

# Pedestrian plane: (nx, ny) at the fixed physical height PED_Z_M.
PED_DIMS = (160, 128)
PED_EXTENTS = ((-1.5, 4.5), (-2.5, 2.5))
PED_Z_M = 1.5

SDF_CLIP = (-1.0, 2.0)
SURFACE_POINTS = 4096

# QA thresholds (spec §6).
QA_MAX_CELLS = 2_500_000
QA_MAX_RESIDUAL = 1e-3
QA_MAX_CD_DRIFT = 0.02
QA_MIN_VALID_FRACTION = 0.95
QA_MAX_ABS_UHAT = 5.0
QA_MAX_ABS_CP = 20.0

# Every reason code the exporter can emit (spec §6).
QA_REASON_CODES = (
    "solver_incomplete",
    "non_finite_fields",
    "missing_mesh_quality",
    "mesh_not_ok",
    "too_many_cells",
    "missing_residuals",
    "residual_U_high",
    "residual_p_high",
    "missing_cd_drift",
    "cd_drift_high",
    "low_valid_fraction",
    "velocity_range",
    "cp_range",
)

# The channel contract (spec §4): order, group, shape template, dtype, meaning.
# Shape templates use the canonical dims; "V"/"F"/"S" are per-sample geometry.
CHANNELS = [
    {"name": "sdf", "group": "input", "shape": (1, *CANON_DIMS),
     "dtype": "float16", "meaning": "signed distance to building, H units, + fluid, clip [-1,2]"},
    {"name": "mask", "group": "input", "shape": CANON_DIMS,
     "dtype": "uint8", "meaning": "1 = fluid voxel with valid CFD data"},
    {"name": "velocity", "group": "target", "shape": (3, *CANON_DIMS),
     "dtype": "float16", "meaning": "(u_x,u_y,u_z)/U_inf, canonical frame, 0 where mask=0"},
    {"name": "cp", "group": "target", "shape": (1, *CANON_DIMS),
     "dtype": "float16", "meaning": "2*(p_kin - p_ref)/U_inf^2, 0 where mask=0"},
    {"name": "k", "group": "target", "shape": (1, *CANON_DIMS),
     "dtype": "float16|float32",
     "meaning": "k/U_inf^2 (optional target; float32 if fp16 overflows)"},
    {"name": "omega", "group": "target", "shape": (1, *CANON_DIMS),
     "dtype": "float16|float32",
     "meaning": "omega*L_ref/U_inf (optional target; float32 if fp16 overflows)"},
    {"name": "ped_velocity", "group": "target", "shape": (2, *PED_DIMS),
     "dtype": "float16|float32",
     "meaning": "(u_x,u_y)/U_inf at z=1.5 m (float32 if fp16 overflows)"},
    {"name": "ped_cp", "group": "target", "shape": (1, *PED_DIMS),
     "dtype": "float16|float32",
     "meaning": "Cp at z=1.5 m (float32 if fp16 overflows)"},
    {"name": "ped_mask", "group": "target", "shape": PED_DIMS,
     "dtype": "uint8", "meaning": "1 = fluid at the pedestrian plane"},
    {"name": "vertices", "group": "geometry", "shape": ("V", 3),
     "dtype": "float32", "meaning": "canonical-frame mesh vertices, H units"},
    {"name": "faces", "group": "geometry", "shape": ("F", 3),
     "dtype": "int32", "meaning": "triangles (outward winding)"},
    {"name": "surface", "group": "geometry", "shape": (SURFACE_POINTS, 6),
     "dtype": "float32", "meaning": "area-weighted surface points xyz + unit normal, H units"},
]


# ------------------------------------------------------------ grid seams

def grid_axes(dims, extents):
    """Cell-centre coordinates per axis + spacing (same units as extents)."""
    axes, spacing = [], []
    for n, (lo, hi) in zip(dims, extents, strict=True):
        s = (float(hi) - float(lo)) / int(n)
        axes.append(float(lo) + (np.arange(int(n)) + 0.5) * s)
        spacing.append(s)
    return axes, np.asarray(spacing, dtype=np.float64)


def canonical_grid(dims=CANON_DIMS, extents=CANON_EXTENTS):
    """Canonical volume query grid -> (points (N,3) in H units, spacing (3,)).

    Flat order is C-order over the tensor layout (nx, ny, nz): index
    (ix*ny + iy)*nz + iz — z fastest (same as the stored channel arrays).
    """
    axes, spacing = grid_axes(dims, extents)
    xx, yy, zz = np.meshgrid(*axes, indexing="ij")
    pts = np.column_stack([
        xx.ravel(order="C"), yy.ravel(order="C"), zz.ravel(order="C")
    ])
    return pts, spacing


def pedestrian_grid(H, dims=PED_DIMS, extents=PED_EXTENTS, z_m=PED_Z_M):
    """Pedestrian-plane query grid -> (points (N,3) in H units, spacing (2,)).

    Horizontal extents are in H units; z = z_m / H (the physical 1.5 m plane
    expressed in H units). Flat order C-order (ix*ny + iy).
    """
    axes, spacing = grid_axes(dims, extents)
    xx, yy = np.meshgrid(*axes, indexing="ij")
    pts = np.column_stack([
        xx.ravel(order="C"), yy.ravel(order="C"),
        np.full(xx.size, float(z_m) / float(H)),
    ])
    return pts, spacing


def grid_spec(H: float) -> dict:
    """The per-sample grid metadata block (stored in each sample JSON and at
    `/meta/meta.grid` in the packed HDF5). `H` = L_ref in metres — the only
    per-sample quantity is the pedestrian plane's `z_H` (= PED_Z_M / H)."""
    _axes, spacing = grid_axes(CANON_DIMS, CANON_EXTENTS)
    _axes2, spacing2 = grid_axes(PED_DIMS, PED_EXTENTS)
    return {
        "frame": {
            "convention": "+x wind direction, +y lateral (left of wind), +z up; "
                          "origin = building footprint centre at ground",
            "units": "H (H = L_ref = building height); pedestrian z is physical m/H",
            "nondim": "velocity/U_inf; cp=2*(p_kin-p_ref_kin)/U_inf^2; "
                      "k/U_inf^2; omega*H/U_inf",
        },
        "volume": {
            "dims": list(CANON_DIMS),
            "extents": [list(e) for e in CANON_EXTENTS],
            "spacing": [float(x) for x in spacing],
            "order": "C-order (nx,ny,nz): z fastest",
            "cell_centres": "lo + (i + 0.5) * spacing",
        },
        "pedestrian": {
            "dims": list(PED_DIMS),
            "extents": [list(e) for e in PED_EXTENTS],
            "spacing": [float(x) for x in spacing2],
            "z_m": PED_Z_M,
            "z_H": PED_Z_M / float(H),
            "order": "C-order (nx,ny): y fastest",
            "cell_centres": "lo + (i + 0.5) * spacing",
        },
    }


# ---------------------------------------------------- frame transforms

def _cos_sin(az_deg: float) -> tuple[float, float]:
    a = math.radians(float(az_deg))
    return math.cos(a), math.sin(a)


def canonical_to_world(p, az_deg):
    """Rotate canonical-frame points/vectors about +z by +az.

    Canonical +x maps to the solver wind direction (cos az, sin az, 0).
    `p` has shape (..., 3); metres stay metres (pass p*H for H-unit points).
    """
    p = np.asarray(p, dtype=np.float64)
    c, s = _cos_sin(az_deg)
    out = np.empty_like(p)
    out[..., 0] = c * p[..., 0] - s * p[..., 1]
    out[..., 1] = s * p[..., 0] + c * p[..., 1]
    out[..., 2] = p[..., 2]
    return out


def world_to_canonical(q, az_deg):
    """Inverse of `canonical_to_world` (rotation about +z by -az)."""
    q = np.asarray(q, dtype=np.float64)
    c, s = _cos_sin(az_deg)
    out = np.empty_like(q)
    out[..., 0] = c * q[..., 0] + s * q[..., 1]
    out[..., 1] = -s * q[..., 0] + c * q[..., 1]
    out[..., 2] = q[..., 2]
    return out


def world_velocity_to_canonical(v, az_deg):
    """Rotate world-frame velocity vectors into the wind-aligned frame."""
    return world_to_canonical(v, az_deg)


def canonical_velocity_to_world(v, az_deg):
    """Rotate canonical-frame velocity vectors back into the world frame."""
    return canonical_to_world(v, az_deg)


# ------------------------------------------------- domain offsets seam

def canonical_domain_corners_H() -> np.ndarray:
    """The 8 corners of the canonical solver domain, H units, canonical frame."""
    (x0, x1), (y0, y1), (z0, z1) = CANON_EXTENTS
    return np.array(
        [[x, y, z] for x in (x0, x1) for y in (y0, y1) for z in (z0, z1)],
        dtype=np.float64,
    )


def domain_world_aabb_H(az_deg: float):
    """World-axis-aligned AABB ((min...), (max...)) in H units of the canonical
    solver domain rotated about +z by az. The solver domain is axis-aligned in
    world coords, so it must be this AABB to contain the canonical box exactly
    at every azimuth."""
    w = canonical_to_world(canonical_domain_corners_H(), az_deg)
    return tuple(float(v) for v in w.min(axis=0)), tuple(float(v) for v in w.max(axis=0))


def domain_world_aabb_union_H(azimuths):
    """Union over `azimuths` of the world AABBs of the rotated canonical domain
    (H units): the tightest axis-aligned world box that contains the canonical
    domain at EVERY azimuth in the set. Used so ONE reused mesh (fixed
    world-aligned solver domain) fits every planned azimuth of a shape."""
    azs = [float(a) for a in azimuths]
    if not azs:
        raise ValueError("domain_world_aabb_union_H needs at least one azimuth")
    aabbs = [domain_world_aabb_H(a) for a in azs]
    lo = tuple(min(lo_i[i] for lo_i, _ in aabbs) for i in range(3))
    hi = tuple(max(hi_i[i] for _, hi_i in aabbs) for i in range(3))
    return lo, hi


def _offsets_for_world_aabb(bbox, H, lo_H, hi_H, where: str) -> dict[str, float]:
    (x0, y0, z0), (x1, y1, z1) = bbox
    lo = np.asarray(lo_H, dtype=np.float64) * float(H)
    hi = np.asarray(hi_H, dtype=np.float64) * float(H)
    offs = {
        "px": float(hi[0] - x1), "nx": float(x0 - lo[0]),
        "py": float(hi[1] - y1), "ny": float(y0 - lo[1]),
        "pz": float(hi[2] - z1), "nz": float(z0 - lo[2]),
    }
    tol = 1e-6 * float(H)
    for key, val in offs.items():
        if val < -tol:
            raise ValueError(
                f"placed bbox does not fit the canonical domain {where}: "
                f"{key}={val:.4f} m"
            )
    return {k: max(0.0, v) for k, v in offs.items()}


def domain_offsets_for_bbox(bbox, H: float, az_deg: float) -> dict[str, float]:
    """The six `make_case.py --domain-offsets` clearances (metres) that make the
    axis-aligned solver domain [placed bbox + offsets] equal the world AABB of
    the rotated canonical domain at ONE azimuth.

    `bbox` is the PLACED geometry bbox ((x0,y0,z0),(x1,y1,z1)) in metres.
    Raises ValueError when the placed bbox does not fit the canonical domain
    (footprint too large for its azimuth). Offsets are clamped at 0.
    """
    lo_H, hi_H = domain_world_aabb_H(az_deg)
    return _offsets_for_world_aabb(bbox, H, lo_H, hi_H, f"at az={az_deg}")


def domain_offsets_union_for_bbox(bbox, H: float, azimuths) -> dict[str, float]:
    """The six `--domain-offsets` clearances (metres) for a solver domain that
    contains the rotated canonical box at EVERY azimuth in `azimuths`.

    The dataset reuses ONE mesh per shape across all (azimuth, speed) — the
    solver domain is fixed and axis-aligned in world coords, so it must be the
    union AABB (`domain_world_aabb_union_H`). Raises ValueError when the placed
    bbox does not fit that union domain.
    """
    lo_H, hi_H = domain_world_aabb_union_H(azimuths)
    azs = ", ".join(f"{float(a):g}" for a in azimuths)
    return _offsets_for_world_aabb(bbox, H, lo_H, hi_H, f"at azimuths [{azs}]")


# -------------------------------------------- dimensionless conversion

def reynolds(U_inf: float, L_ref: float, nu: float = NU_AIR) -> float:
    """Re = U_inf * L_ref / nu."""
    return float(U_inf) * float(L_ref) / float(nu)


def nondimensionalize(
    U_world,
    p_kin,
    U_inf: float,
    L_ref: float,
    az_deg: float,
    valid,
    *,
    k=None,
    omega=None,
    p_ref: float | None = None,
) -> dict:
    """Sample arrays (world frame) -> dimensionless canonical targets.

    Inputs are the raw sampled arrays at the query points (flat order):
      U_world (N,3) world-frame velocity, p_kin (N,) kinematic gauge pressure,
      k/omega (N,) optional turbulence scalars, valid (N,) bool.
    `p_ref` defaults to the mean kinematic pressure over the VALID voxels of
    this array (gauge datum); pass an explicit value to reuse the volume datum
    for the pedestrian plane.

    Returns dict(velocity=(N,3) canonical û, cp=(N,), k=(N,)|None,
    omega=(N,)|None, p_ref=float). Invalid points are set to 0 everywhere.
    """
    v = ~np.asarray(valid, dtype=bool)
    U = np.asarray(U_world, dtype=np.float64)
    p = np.asarray(p_kin, dtype=np.float64)
    if p_ref is None:
        p_ref = float(p[~v].mean()) if (~v).any() else 0.0
    u_c = world_velocity_to_canonical(U, az_deg) / float(U_inf)
    cp = 2.0 * (p - float(p_ref)) / (float(U_inf) ** 2)
    out = {
        "velocity": np.where(v[:, None], 0.0, u_c),
        "cp": np.where(v, 0.0, cp),
        "k": None,
        "omega": None,
        "p_ref": float(p_ref),
    }
    if k is not None:
        k_hat = np.asarray(k, dtype=np.float64) / (float(U_inf) ** 2)
        out["k"] = np.where(v, 0.0, k_hat)
    if omega is not None:
        w_hat = np.asarray(omega, dtype=np.float64) * float(L_ref) / float(U_inf)
        out["omega"] = np.where(v, 0.0, w_hat)
    return out


# ------------------------------------------------------------- id seams

def content_hash16(obj) -> str:
    """16-hex sha256 of the canonical JSON of `obj`."""
    blob = json.dumps(obj, sort_keys=True, separators=(",", ":"),
                      allow_nan=False).encode("utf-8")
    return hashlib.sha256(blob).hexdigest()[:16]


SAMPLE_ID_KEYS = (
    "schema_version", "geometry_hash", "azimuth_deg", "wind_speed_mps",
    "L_ref_m", "nu_m2ps", "generator_version",
)


def sample_id_for(core: dict) -> str:
    """`wcc-aero-v1-<content-hash16>` from the canonical sample config core.

    The core must carry EXACTLY the seven SAMPLE_ID_KEYS fields (the content
    hash recipe in DATASET-SPEC §7) — a missing or extra field raises rather
    than silently hashing a different config. JSON serialization is
    `content_hash16`'s (sort_keys, compact separators, allow_nan=False).
    """
    if not isinstance(core, dict) or set(core) != set(SAMPLE_ID_KEYS):
        keys = sorted(core) if isinstance(core, dict) else type(core).__name__
        raise ValueError(
            f"sample_id_for expects exactly {list(SAMPLE_ID_KEYS)}, got {keys}"
        )
    return "wcc-aero-v1-" + content_hash16(core)
