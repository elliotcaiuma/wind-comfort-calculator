#!/usr/bin/env python3
"""Convert OpenFOAM building-CFD output to the wind-comfort cache format.

Re-implemented (open license) from the documented contract in CLAUDE.md —
the original RTWT `convert_building_cfd.py` is lost. Format reference on
disk: RTWT `scripts/convert_cube_cfd.py` + the surviving cache examples.

Cache contract (do not change without updating CLAUDE.md):
  <key>.npz   float32: velocity (N,3), pressure (N,), velocity_magnitude (N,),
              k (N,) / omega (N,) (OPTIONAL — k-ω SST turbulence scalars, present
              only when the case was sampled with them),
              int32:   EXTENT_MIN (3,), EXTENT_MAX (3,)   [IJK index space]
  <key>.json  {prim_path, requested_outputs, app_state, created, grid, forces?, mesh_quality?}
  <key>_cp.ply  (optional) same geometry as the surface PLY + float rgb
              vertex colors from the RdBu Cp colormap

Key recipe (matches the RTWT runtime `InferenceOperator._make_cache_key`
byte-for-byte, with this repo's 8 building app-state attrs):
  sha256( prim_path
         + str(value) of each app-state attr, in SORTED ATTR-NAME order
         + each requested output name, sorted )
  -> hexdigest truncated to 16 chars.

Divergence note: the RTWT *runtime* hashes only the 4 car attrs
(mirrors/rims/spoiler/velocity); this repo also hashes the 4 building attrs
(windDirection/windSpeed/terrainType/buildingConfig). No external consumer
breaks — our viewer resolves keys via manifest.json, not the runtime.

Usage (OpenFOAM-sampled CSVs):
  python3 scripts/convert_building_cfd.py \
      --input-format openfoam --u-csv case/postProcessing/sample/0/grid_U.csv \
      --p-csv   case/postProcessing/sample/0/grid_p.csv \
      --origin -60 -60 0 --spacing 1.895 1.25 1.587 --extent 96 96 64 \
      --wind-direction "az=270;el=0" --wind-speed 10 \
      --terrain Open --building-config tower_smooth \
      [--k-csv case/postProcessing/sample/0/grid_k.csv \
       --omega-csv case/postProcessing/sample/0/grid_omega.csv] \
      [--forces case/forces.json] \
      [--mesh-quality case/mesh_quality.json] \
      [--surface-ply data/building_meshes/tower_smooth.ply \
       --cp-ply data/building_cache/<key>_cp.ply \
       --surface-p-csv case/postProcessing/sample/0/bldg_surf_p.csv] \
      [--web 96 --web-output-dir app/public/cache] \
      --output-dir data/building_cache
"""
from __future__ import annotations

import argparse
import hashlib
import json
import struct
import sys
from datetime import datetime, timezone
from pathlib import Path

import numpy as np

RHO_DEFAULT = 1.225  # kg/m3 (SI, per RTWT convention)
PRIM_PATH = "/World/Inference"
# The three RTWT-runtime outputs that feed the cache KEY. Kept fixed: adding a
# field to the key would re-key every pre-turbulence case and break the 16-char
# keys the viewer already resolves (backward compatibility).
OUTPUTS = ["nvdb_pressure", "nvdb_velocity", "nvdb_velocity_magnitude"]
# Optional k-ω SST turbulence outputs — carried in the .npz + listed in the
# sidecar when present, but deliberately EXCLUDED from the key (see above).
TURB_OUTPUTS = {"k": "nvdb_k", "omega": "nvdb_omega"}
APP_STATE_PREFIX = "omni:rtwt:app_state:"
FIXED_ATTRS = {"mirrors": "On", "rims": "Standard", "spoiler": "On"}

# RdBu diverging colormap stops, Cp in [-1, +1] (clamped before lookup).
# Shared constant — duplicated (documented) in app/src/viewer/color.ts.
RDBU_STOPS: list[tuple[float, tuple[int, int, int]]] = [
    (-1.0, (5, 48, 97)),     # #053061
    (-0.5, (67, 147, 195)),  # #4393c3
    (0.0, (247, 247, 247)),  # #f7f7f7
    (0.5, (214, 96, 77)),    # #d6604d
    (1.0, (103, 0, 31)),     # #67001f
]


# --------------------------------------------------------------------------- key


def cache_key(app_state: dict[str, str], outputs: list[str] = OUTPUTS) -> str:
    """16-char hex cache key. `app_state` values are plain strings (NO
    omni:rtwt:app_state: prefix — the prefix lives only in the sidecar)."""
    h = hashlib.sha256()
    h.update(PRIM_PATH.encode())
    for name in sorted(app_state):
        h.update(str(app_state[name]).encode())
    for name in sorted(outputs):
        h.update(name.encode())
    return h.hexdigest()[:16]


def _fmt_num(v: float) -> str:
    """Key-string form of a number: integer values without a decimal point
    (10 -> "10"), otherwise the shortest float repr (37.5 -> "37.5")."""
    f = float(v)
    return str(int(f)) if f.is_integer() else repr(f)


def app_state_for(
    *,
    speed: float,
    wind_direction: str,
    building_config: str,
    terrain: str = "Open",
    float_height: float = 0.0,
) -> dict[str, str]:
    """The key-relevant app_state dict for a building-cfd cache entry — the
    SINGLE source of truth for it, shared by prebake.py, run_case.sh and main()
    below so a key-affecting edit (a fixed attr, the velocity==windSpeed pair,
    the floatHeight rule) happens in one place instead of three.

    `speed` / `float_height` are numeric (formatted here via _fmt_num);
    `wind_direction` is the pre-formatted "az=<…>;el=<…>" string and
    `building_config` the "building_facade" string (each caller formats its own
    source). `velocity` and `windSpeed` both carry the formatted speed; the
    `floatHeight` attr is present only when floating, so on-ground keys stay
    byte-identical to pre-float runs."""
    ss = _fmt_num(speed)
    st: dict[str, str] = {
        **FIXED_ATTRS,
        "velocity": ss,
        "windSpeed": ss,
        "windDirection": wind_direction,
        "terrainType": terrain,
        "buildingConfig": building_config,
    }
    if float_height > 0:
        st["floatHeight"] = _fmt_num(float_height)
    return st


# --------------------------------------------------------------------------- csv


def _read_grid_csv(path: Path, ncol: int) -> np.ndarray:
    """Read a whitespace/comma-separated sampled CSV (headerless or with a
    `x [y] z ...` header). Returns (N, ncol) float64."""
    rows = []
    with open(path) as f:
        for line in f:
            line = line.strip()
            if not line:
                continue
            toks = line.replace(",", " ").split()
            try:
                rows.append([float(t) for t in toks])
            except ValueError:
                continue  # header line
    arr = np.asarray(rows, dtype=np.float64)
    if arr.ndim != 2 or arr.shape[1] != ncol:
        raise ValueError(f"{path}: expected {ncol} columns, got {arr.shape}")
    return arr


def _grid_indices(xyz: np.ndarray, origin: np.ndarray, spacing: np.ndarray) -> np.ndarray:
    idx = np.rint((xyz - origin) / spacing).astype(np.int64)
    return idx


# --------------------------------------------------------------------------- fields


def load_fields_openfoam(
    u_csv: Path, p_csv: Path, origin, spacing, extent,
    k_csv: Path | None = None, omega_csv: Path | None = None,
) -> tuple[np.ndarray, np.ndarray, np.ndarray | None, np.ndarray | None]:
    """Fit sampled (x,y,z,Ux,Uy,Uz) and (x,y,z,p) CSVs (+ optional
    (x,y,z,k) / (x,y,z,omega)) onto the regular grid.

    The `array` sample set drops points whose findCell() == -1 (inside the
    building), so fewer than nx*ny*nz rows are expected; missing voxels stay 0
    (zero velocity and gauge pressure in the solid — the physically sensible
    fill for streamlines/slices, which mask the building bbox anyway).
    `k_csv` / `omega_csv` (the k-ω SST turbulence scalars) are optional and
    sampled on the SAME grid; when absent their arrays are None.
    Returns (velocity (N,3) f64, pressure (N,) f64, k (N,) f64 or None,
    omega (N,) f64 or None) in x-fastest order."""
    nx, ny, nz = extent
    n = nx * ny * nz
    u = _read_grid_csv(u_csv, 6)
    if len(u) > n:
        raise ValueError(f"grid has {nx}x{ny}x{nz}={n} voxels, got {len(u)} rows")
    iu = _grid_indices(u[:, :3], origin, spacing)
    if (iu < 0).any() or (iu >= np.array(extent)).any():
        bad = int((iu < 0).any(axis=1).sum() + (iu >= np.array(extent)).any(axis=1).sum())
        raise ValueError(f"U: {bad} sample points fall outside the grid bounds")
    key_u = iu[:, 0] + iu[:, 1] * nx + iu[:, 2] * nx * ny
    if len(np.unique(key_u)) != len(key_u):
        raise ValueError("duplicate sample points (non-unique grid voxels)")
    vel = np.zeros((n, 3))
    vel[key_u] = u[:, 3:]

    def fit_scalar(csv: Path, tag: str) -> np.ndarray:
        a = _read_grid_csv(csv, 4)
        if len(a) != len(u):
            raise ValueError(f"{tag} rows {len(a)} != U rows {len(u)} (same grid expected)")
        i = _grid_indices(a[:, :3], origin, spacing)
        if (i < 0).any() or (i >= np.array(extent)).any():
            bad = int((i < 0).any(axis=1).sum() + (i >= np.array(extent)).any(axis=1).sum())
            raise ValueError(f"{tag}: {bad} sample points fall outside the grid bounds")
        key = i[:, 0] + i[:, 1] * nx + i[:, 2] * nx * ny
        if len(np.unique(key)) != len(key):
            raise ValueError(f"{tag}: duplicate sample points (non-unique grid voxels)")
        out = np.zeros(n)
        out[key] = a[:, 3]
        return out

    pres = fit_scalar(p_csv, "p")
    k = fit_scalar(k_csv, "k") if k_csv is not None else None
    omega = fit_scalar(omega_csv, "omega") if omega_csv is not None else None
    return vel, pres, k, omega


def load_fields_npz(npz_path: Path) -> tuple[np.ndarray, np.ndarray, np.ndarray | None, np.ndarray | None]:
    d = np.load(npz_path)
    vel = d["velocity"].astype(np.float64)
    pres = d["pressure"].astype(np.float64)
    if vel.shape[0] != pres.shape[0]:
        raise ValueError("npz: velocity and pressure row counts differ")
    # carry the turbulence scalars through a re-conversion when already present
    k = d["k"].astype(np.float64) if "k" in d.files else None
    omega = d["omega"].astype(np.float64) if "omega" in d.files else None
    return vel, pres, k, omega


def load_fields_vtk(vtk_path: Path, origin, spacing, extent) -> tuple[np.ndarray, np.ndarray]:
    try:
        import pyvista as pv  # lazy — not required for the CSV/NPZ paths
    except ImportError as e:
        raise SystemExit("vtk input requires pyvista: pip install pyvista") from e
    mesh = pv.read(str(vtk_path))
    ijk = _grid_indices(np.column_stack(mesh.points), origin, spacing)
    nx, ny, nz = extent
    n = nx * ny * nz
    key = ijk[:, 0] + ijk[:, 1] * nx + ijk[:, 2] * nx * ny
    if (ijk < 0).any() or (ijk >= np.array(extent)).any() or len(np.unique(key)) != n:
        raise ValueError("vtk points do not cover the regular grid exactly")
    vel = np.zeros((n, 3))
    pres = np.zeros(n)
    u = np.asarray(mesh["velocity"], dtype=np.float64)
    vel[key] = u if u.ndim == 1 else np.stack([u[0], u[1], u[2]], axis=1)
    pres[key] = np.asarray(mesh["pressure"], dtype=np.float64).ravel()
    return vel, pres, None, None  # turbulence scalars are CSV/npz-sourced only


# --------------------------------------------------------------------------- web


def _resample_grid(nx: int, ny: int, nz: int, new) -> np.ndarray:
    """Float sample coords g (new0,new1,new2,3) spanning a flat x-fastest grid
    of (nx,ny,nz) resampled to `new` — shared by downsample + _resample_scalar
    so the grid construction can't drift between them."""
    gx = np.linspace(0, nx - 1, new[0])[:, None, None]
    gy = np.linspace(0, ny - 1, new[1])[None, :, None]
    gz = np.linspace(0, nz - 1, new[2])[None, None, :]
    return np.stack(np.broadcast_arrays(gx, gy, gz), axis=-1)  # (nx', ny', nz', 3)


def _resample_scalar(flat: np.ndarray, extent, new) -> np.ndarray:
    """Trilinear-resample a flat x-fastest scalar field (N,) to grid `new`.
    Returns (new,) f64 in the same flat layout. No-op passthrough (same array)
    when the grid is unchanged."""
    nx, ny, nz = extent
    if tuple(new) == (nx, ny, nz):
        return flat
    a3 = flat.reshape(nz, ny, nx).transpose(2, 1, 0)
    return _trilinear(a3, _resample_grid(nx, ny, nz, new)).ravel().astype(np.float64)


def downsample(vel: np.ndarray, pres: np.ndarray, extent, target_max: int):
    """Trilinear-resample to a grid whose largest dim is ~target_max.
    Inputs are flat x-fastest (vel (N,3), pres (N,)). Returns
    (vel, pres, new_extent) in the same flat layout. No-op if small enough."""
    nx, ny, nz = extent
    m = max(extent)
    if m <= target_max:
        return vel, pres, extent
    scale = target_max / m
    new = tuple(max(2, int(round(d * scale))) for d in extent)
    # flat x-fastest (ix + iy*nx + iz*nx*ny) -> indexable as [ix, iy, iz]
    a3 = vel.reshape(nz, ny, nx, 3).transpose(2, 1, 0, 3)
    b3 = pres.reshape(nz, ny, nx).transpose(2, 1, 0)
    g = _resample_grid(nx, ny, nz, new)
    newv = np.stack([_trilinear(a3[..., c], g) for c in range(3)], axis=-1)
    newp = _trilinear(b3, g)
    return (
        newv.reshape(-1, 3).astype(np.float64),
        newp.ravel().astype(np.float64),
        new,
    )


def _trilinear(a: np.ndarray, g: np.ndarray) -> np.ndarray:
    """Sample array a (shape = grid dims) at float coords g (..., 3)."""
    x, y, z = g[..., 0], g[..., 1], g[..., 2]
    x0, y0, z0 = np.floor(x).astype(int), np.floor(y).astype(int), np.floor(z).astype(int)
    x1 = np.minimum(x0 + 1, a.shape[0] - 1)
    y1 = np.minimum(y0 + 1, a.shape[1] - 1)
    z1 = np.minimum(z0 + 1, a.shape[2] - 1)
    dx, dy, dz = x - x0, y - y0, z - z0
    c000 = a[x0, y0, z0]
    c100 = a[x1, y0, z0]
    c010 = a[x0, y1, z0]
    c110 = a[x1, y1, z0]
    c001 = a[x0, y0, z1]
    c101 = a[x1, y0, z1]
    c011 = a[x0, y1, z1]
    c111 = a[x1, y1, z1]
    return (
        c000 * (1 - dx) * (1 - dy) * (1 - dz)
        + c100 * dx * (1 - dy) * (1 - dz)
        + c010 * (1 - dx) * dy * (1 - dz)
        + c110 * dx * dy * (1 - dz)
        + c001 * (1 - dx) * (1 - dy) * dz
        + c101 * dx * (1 - dy) * dz
        + c011 * (1 - dx) * dy * dz
        + c111 * dx * dy * dz
    )


# --------------------------------------------------------------------------- cp ply


def rdbu_color(cp: np.ndarray) -> np.ndarray:
    """Map Cp values to (N,3) float rgb in [0,1] using RDBU_STOPS (clamped ±1)."""
    t = np.clip(cp, -1.0, 1.0)
    out = np.zeros((len(t), 3))
    xs = [s[0] for s in RDBU_STOPS]
    for i in range(len(RDBU_STOPS) - 1):
        m = (t >= xs[i]) & (t <= xs[i + 1])
        f = (t[m] - xs[i]) / (xs[i + 1] - xs[i])
        a = np.array(RDBU_STOPS[i][1]) / 255.0
        b = np.array(RDBU_STOPS[i + 1][1]) / 255.0
        out[m] = a[None, :] + f[:, None] * (b - a)[None, :]
    return out


def write_cp_ply(src_ply: Path, out_ply: Path, p_csv: Path, rho: float, u_inf: float) -> int:
    """Write the surface PLY's geometry with vertex colors from p at the
    same points. p_csv is whitespace/comma `x y z p`; rows are matched to PLY
    vertices by rounded (x, y, z) coordinate, NOT row order — the sampled
    surface point order (triSurface deduplicated) does not match the PLY
    vertex order."""
    verts, faces = _read_ply_simple(src_ply)
    p = _read_grid_csv(p_csv, 4)
    p_lookup = {tuple(round(float(c), 5) for c in row[:3]): row[3] for row in p}
    q = 0.5 * rho * u_inf * u_inf
    cp = np.zeros(len(verts))
    for i, v in enumerate(verts):
        key = tuple(round(float(c), 5) for c in v[:3])
        if key not in p_lookup:
            raise ValueError(f"no sampled p for vertex {i} at {tuple(v[:3])}")
        cp[i] = p_lookup[key] / q  # p is gauge: freestream static p = 0
    rgb = rdbu_color(cp)
    header = (
        "ply\n"
        "format binary_little_endian 1.0\n"
        f"element vertex {len(verts)}\n"
        "property float x\nproperty float y\nproperty float z\n"
        "property float red\nproperty float green\nproperty float blue\n"
        f"element face {len(faces)}\n"
        "property list uchar int vertex_indices\n"
        "end_header\n"
    )
    with open(out_ply, "wb") as f:
        f.write(header.encode("ascii"))
        v6 = np.column_stack([verts, rgb]).astype("<f4")
        f.write(v6.tobytes())
        for tri in faces:
            f.write(b"\x03")
            f.write(struct.pack("<3i", *tri))
    return len(verts)


def _read_ply_simple(path: Path) -> tuple[np.ndarray, np.ndarray]:
    """Read the simple binary PLY (float xyz, optional float rgb).
    Returns (verts (N, 3|6), faces (M, 3))."""
    with open(path, "rb") as f:
        data = f.read()
    i = 0
    nv = nf = None
    props = []
    while True:
        j = data.index(b"\n", i)
        line = data[i:j].decode("ascii")
        i = j + 1
        if line == "end_header":
            break
        parts = line.split()
        if parts[0] == "element" and parts[1] == "vertex":
            nv = int(parts[2])
        elif parts[0] == "element" and parts[1] == "face":
            nf = int(parts[2])
        elif parts[0] == "property" and parts[1] == "float":
            props.append(parts[2])
    has_rgb = "red" in props
    stride = 6 if has_rgb else 3
    verts = np.frombuffer(data, dtype="<f4", count=nv * stride, offset=i).reshape(nv, stride)
    faces = np.zeros((nf, 3), dtype=np.int32)
    off = i + nv * stride * 4
    for r in range(nf):
        assert data[off] == 3, "only triangle faces are supported"
        faces[r] = struct.unpack_from("<3i", data, off + 1)
        off += 13
    return verts, faces


# --------------------------------------------------------------------------- main


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    ap.add_argument("--input-format", choices=["openfoam", "npz", "vtk"], required=True)
    ap.add_argument("--u-csv", type=Path)
    ap.add_argument("--p-csv", type=Path)
    ap.add_argument("--k-csv", type=Path,
                    help="sampled `x y z k` CSV — k-ω SST TKE (optional; "
                         "carried in the .npz, not in the cache key)")
    ap.add_argument("--omega-csv", type=Path,
                    help="sampled `x y z omega` CSV — k-ω SST dissipation "
                         "(optional; carried in the .npz, not in the cache key)")
    ap.add_argument("--npz", type=Path)
    ap.add_argument("--vtk", type=Path)
    ap.add_argument("--origin", type=float, nargs=3, default=[0.0, 0.0, 0.0])
    ap.add_argument("--spacing", type=float, nargs=3, default=[1.0, 1.0, 1.0])
    ap.add_argument("--extent", type=int, nargs=3, default=[64, 64, 64])
    ap.add_argument("--wind-direction", default="az=0;el=0", help='e.g. "az=270;el=0"')
    ap.add_argument("--wind-speed", type=float, required=True)
    ap.add_argument("--terrain", default="Open")
    ap.add_argument("--building-config", required=True, help="e.g. tower_smooth")
    ap.add_argument("--float-height", type=float, default=0.0,
                    help="building base height above ground, m. When > 0 a "
                         "floatHeight attr is added to app_state, making the "
                         "cache key distinct from the on-ground case.")
    ap.add_argument("--rho", type=float, default=RHO_DEFAULT)
    ap.add_argument("--forces", type=Path, help="forces.json to merge into the sidecar")
    ap.add_argument("--mesh-quality", type=Path,
                    help="mesh_quality.json (from check_mesh.py) to merge into the sidecar")
    ap.add_argument("--surface-ply", type=Path)
    ap.add_argument("--cp-ply", type=Path)
    ap.add_argument("--surface-p-csv", type=Path)
    ap.add_argument("--web", type=int, help="downsample so max grid dim <= this")
    ap.add_argument("--web-output-dir", type=Path)
    ap.add_argument("--output-dir", type=Path, default=Path("data/building_cache"))
    args = ap.parse_args(argv)

    extent = tuple(args.extent)
    origin = np.array(args.origin)
    spacing = np.array(args.spacing)

    if args.input_format == "openfoam":
        if not args.u_csv or not args.p_csv:
            ap.error("openfoam input needs --u-csv and --p-csv")
        vel, pres, k, omega = load_fields_openfoam(
            args.u_csv, args.p_csv, origin, spacing, extent,
            k_csv=args.k_csv, omega_csv=args.omega_csv,
        )
    elif args.input_format == "npz":
        if not args.npz:
            ap.error("npz input needs --npz")
        vel, pres, k, omega = load_fields_npz(args.npz)
        d = np.load(args.npz)
        if "EXTENT_MAX" in d.files:
            extent = tuple(int(v) + 1 for v in d["EXTENT_MAX"])
        if vel.shape[0] != int(np.prod(extent)):
            raise SystemExit(
                f"npz has {vel.shape[0]} pts but --extent covers {int(np.prod(extent))}; "
                "pass a matching --extent"
            )
    else:
        if not args.vtk:
            ap.error("vtk input needs --vtk")
        vel, pres, k, omega = load_fields_vtk(args.vtk, origin, spacing, extent)

    velocity = vel.astype("<f4")
    pressure = pres.astype("<f4")
    vmag = np.linalg.norm(velocity, axis=1).astype("<f4")
    # optional turbulence scalars -> f4 arrays keyed by field name ({} when absent)
    turb = {
        tag: arr.astype("<f4")
        for tag, arr in (("k", k), ("omega", omega))
        if arr is not None
    }
    nx, ny, nz = extent
    ext_min = np.array([0, 0, 0], dtype="<i4")
    ext_max = np.array([nx - 1, ny - 1, nz - 1], dtype="<i4")

    # app_state built by the shared helper — the single source of truth for the
    # key-relevant dict (also used by prebake.py and run_case.sh), so a
    # key-affecting edit happens in one place.
    app_state_plain = app_state_for(
        speed=args.wind_speed,
        wind_direction=args.wind_direction,
        building_config=args.building_config,
        terrain=args.terrain,
        float_height=args.float_height,
    )
    # key stays on the fixed OUTPUTS (3 RTWT outputs) — the turbulence scalars
    # are non-keying, so a case keeps its key whether or not it carries k/omega
    key = cache_key(app_state_plain)
    # sidecar lists every output actually in the .npz (the 3 keying ones + any
    # turbulence scalars present) so it accurately describes the file
    requested = list(OUTPUTS) + [TURB_OUTPUTS[t] for t in turb]
    sidecar = {
        "prim_path": PRIM_PATH,
        "requested_outputs": requested,
        "app_state": {f"{APP_STATE_PREFIX}{k}": v for k, v in app_state_plain.items()},
        "created": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "grid": {
            "origin": origin.tolist(),
            "spacing": spacing.tolist(),
            "dims": list(extent),
        },
    }
    if args.forces:
        sidecar["forces"] = json.loads(args.forces.read_text())
    if args.mesh_quality:
        sidecar["mesh_quality"] = json.loads(args.mesh_quality.read_text())

    args.output_dir.mkdir(parents=True, exist_ok=True)
    npz_path = args.output_dir / f"{key}.npz"
    json_path = args.output_dir / f"{key}.json"
    np.savez_compressed(
        npz_path,
        velocity=velocity,
        pressure=pressure,
        velocity_magnitude=vmag,
        EXTENT_MIN=ext_min,
        EXTENT_MAX=ext_max,
        **turb,
    )
    json_path.write_text(json.dumps(sidecar, indent=2))
    print(f"cache key: {key}")
    print(f"wrote {npz_path} ({npz_path.stat().st_size / 1e6:.2f} MB)")
    print(f"wrote {json_path}")

    if args.surface_ply and args.cp_ply and args.surface_p_csv:
        nv = write_cp_ply(
            args.surface_ply, args.cp_ply, args.surface_p_csv, args.rho, args.wind_speed
        )
        print(f"wrote {args.cp_ply} ({nv} vertices)")

    if args.web:
        wvel, wpres, wext = downsample(vel, pres, extent, args.web)
        # turbulence scalars resample on the same grid as pressure, so a --web
        # copy carries k/omega consistently with the full-res field (passthrough
        # when the grid is unchanged)
        wturb = {t: _resample_scalar(a, extent, wext) for t, a in turb.items()}
        wdir = args.web_output_dir or args.output_dir
        wdir.mkdir(parents=True, exist_ok=True)
        wnx, wny, wnz = wext
        wnpz = wdir / f"{key}.npz"
        wjson = wdir / f"{key}.json"
        np.savez_compressed(
            wnpz,
            velocity=wvel.astype("<f4"),
            pressure=wpres.astype("<f4"),
            velocity_magnitude=np.linalg.norm(wvel, axis=1).astype("<f4"),
            EXTENT_MIN=np.array([0, 0, 0], dtype="<i4"),
            EXTENT_MAX=np.array([wnx - 1, wny - 1, wnz - 1], dtype="<i4"),
            **{t: a.astype("<f4") for t, a in wturb.items()},
        )
        wside = dict(sidecar)
        # downsample keeps the first+last point (np.linspace(0, n-1, new)), so
        # the resampled grid spans (d-1)*a over (e-1) intervals:
        wspacing = [
            a * (d - 1) / (e - 1) for a, d, e in zip(spacing, extent, wext, strict=False)
        ]
        wside["grid"] = {"origin": origin.tolist(), "spacing": wspacing, "dims": list(wext)}
        wjson.write_text(json.dumps(wside, indent=2))
        print(f"wrote web copy {wnpz} ({wnpz.stat().st_size / 1e6:.2f} MB, grid {wext})")

    return 0


if __name__ == "__main__":
    sys.exit(main())
