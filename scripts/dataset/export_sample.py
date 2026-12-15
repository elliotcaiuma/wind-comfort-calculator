#!/usr/bin/env python3
"""Export one solved case to a WCC-Aero v1 sample (NPZ + JSON metadata).

    python3 scripts/dataset/export_sample.py \\
        --case DIR --out DATASET_ROOT --shape-id ID --shape-family FAMILY \\
        [--shape-params JSON] [--time T] [--seed 0] [--primitives FILE] \\
        [--solver-exit-code N] [--generator-version STR]

Reads a finished make_case.py / run_case.sh (`--no-convert`) case:
  case_info.json, constant/polyMesh/*, constant/triSurface/bldg.stl,
  <time>/{U,p,k,omega}, forces.json, mesh_quality.json, log.simpleFoam

Writes `<out>/cases/<sample_id>.npz` + `<sample_id>.json` (atomic: temp file +
rename) where the sample id is the content hash of the canonical config
(`canonical.sample_id_for`), NEVER the 16-hex app cache key.

Pipeline:
  1. canonical volume grid (96x64x48) + pedestrian plane (160x128, z = 1.5 m)
     in H units -> world metres via `canonical_to_world(pts * H, az)`
  2. sample U/p/k/omega directly from the CFD mesh (`sample_points`, general
     point locator — no second interpolation); `valid` = cell assignment mask
  3. dimensionless-ize (`canonical.nondimensionalize`): u/U_inf in the
     wind-aligned frame, Cp = 2*(p_kin - p_ref)/U_inf^2 (p_ref = volume-grid
     valid-voxel mean, reused for the pedestrian plane), k/U_inf^2,
     omega*H/U_inf; invalid voxels stored 0 and flagged by mask
  4. SDF on the canonical grid: from the solved STL (`mesh_sdf`) or from an
     analytic primitives JSON (`--primitives`, canonical H frame), clipped to
     [-1, 2] H
  5. geometry arrays: mesh vertices in the canonical frame / H, triangle
     faces, 4096 deterministic area-weighted surface points (+ normals)
  6. QA gates (`.claude/DATASET-SPEC.md` §6) -> qa.status / qa.reasons
Rejected samples are still written (logged, inspectable); pack.py never
exports them to train.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import math
import os
import sys
import tempfile
from datetime import datetime, timezone
from pathlib import Path

import numpy as np

_SCRIPTS = Path(__file__).resolve().parent.parent
if str(_SCRIPTS) not in sys.path:
    sys.path.insert(0, str(_SCRIPTS))

from dataset import canonical as C  # noqa: E402
from dataset.grid_sampling import latest_time, load_case, sample_points  # noqa: E402
from dataset.sdf_grid import (  # noqa: E402
    mesh_sdf,
    read_stl,
    sdf_primitives,
    surface_samples,
)


# ------------------------------------------------------------- io helpers

def _atomic_write_json(path: Path, obj) -> None:
    data = (json.dumps(obj, indent=2, sort_keys=False) + "\n").encode("utf-8")
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=str(path.parent), prefix=path.name, suffix=".tmp")
    try:
        with os.fdopen(fd, "wb") as f:
            f.write(data)
        os.replace(tmp, path)
    except BaseException:
        if os.path.exists(tmp):
            os.unlink(tmp)
        raise


def _atomic_write_npz(path: Path, arrays: dict[str, np.ndarray]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=str(path.parent), prefix=path.name, suffix=".tmp")
    try:
        with os.fdopen(fd, "wb") as f:
            np.savez_compressed(f, **arrays)
        os.replace(tmp, path)
    except BaseException:
        if os.path.exists(tmp):
            os.unlink(tmp)
        raise


def _load_json(path: Path):
    if not path.exists():
        return None
    try:
        return json.loads(path.read_text())
    except (OSError, ValueError):
        return None


def _half(arr: np.ndarray, allow_float32: bool = False) -> np.ndarray:
    """float32 -> float16, falling back to float32 for huge magnitudes when
    allowed (unbounded targets — k, omega, pedestrian fields — can exceed
    fp16's 65504 and would otherwise cast to +inf)."""
    a = np.asarray(arr, dtype=np.float32)
    if allow_float32:
        fin = np.isfinite(a)
        peak = float(np.abs(a[fin]).max()) if fin.any() else 0.0
        if peak > float(np.finfo(np.float16).max):
            return a
    return a.astype(np.float16)


# ----------------------------------------------------------------- export

def export_sample(
    case_dir,
    out_root,
    shape_id: str,
    shape_family: str,
    *,
    shape_params=None,
    time: str | None = None,
    seed: int = 0,
    primitives: list[dict] | None = None,
    solver_exit_code: int | None = None,
    generator_version: str = "dev",
    now: str | None = None,
) -> tuple[str, dict]:
    """Export one solved case; returns (sample_id, metadata dict)."""
    case = Path(case_dir)
    info_path = case / "case_info.json"
    if not info_path.exists():
        raise ValueError(f"missing {info_path}")
    info = json.loads(info_path.read_text())
    if abs(float(info.get("el_deg", 0.0))) > 1e-9:
        raise ValueError("WCC-Aero v1 is horizontal wind only (el_deg must be 0)")
    if abs(float(info.get("float_height", 0.0))) > 1e-9:
        raise ValueError("WCC-Aero v1 is ground-mounted only (float_height must be 0)")

    U_inf = float(info["speed_mps"])
    az = float(info["az_deg"])
    H = float(info["lRef_m"])
    if H <= 0.0 or U_inf <= 0.0:
        raise ValueError(f"bad case_info scales: H={H}, U_inf={U_inf}")

    t = str(time) if time is not None else latest_time(case)
    mesh, fields = load_case(case, t, names=("U", "p", "k", "omega"))
    for name in ("U", "p", "k", "omega"):
        if name not in fields:
            raise ValueError(f"missing {name} field in {case / t}")

    # ---- geometry: solved STL (world metres) -> canonical mesh (H units)
    stl = case / "constant" / "triSurface" / "bldg.stl"
    if not stl.exists():
        raise ValueError(f"missing {stl}")
    verts_w, faces = read_stl(stl)
    if faces.shape[0] == 0:
        raise ValueError(f"empty STL geometry: {stl}")
    # placement guard: the canonical frame assumes the building is centred on
    # the origin in x/y, seated on the ground (z_min = 0) and H tall. A
    # free-air case (`--ground 0`) is z-centred and a mis-placed STL would
    # silently mis-register the SDF, so verify instead of trusting case_info.
    bmin = verts_w.min(axis=0)
    bmax = verts_w.max(axis=0)
    tol = 1e-3 * H
    if abs(float(bmin[2])) > tol:
        raise ValueError(
            f"geometry is not seated on the ground (z_min={bmin[2]:.4g} m; "
            "ground-mounted cases only)"
        )
    if abs(float(bmin[0] + bmax[0])) > tol or abs(float(bmin[1] + bmax[1])) > tol:
        raise ValueError("geometry footprint is not centred on the origin (x/y)")
    if abs(float(bmax[2] - bmin[2]) - H) > 0.01 * H:
        raise ValueError(
            f"geometry height {bmax[2] - bmin[2]:.4g} m does not match lRef_m={H} m"
        )
    verts_c = C.world_to_canonical(verts_w, az) / H
    geometry_hash = hashlib.sha256(
        verts_w.astype("<f4").tobytes() + faces.astype("<i4").tobytes()
    ).hexdigest()

    # ---- volume grid
    dims = C.CANON_DIMS
    pts_H, spacing = C.canonical_grid()
    pts_w = C.canonical_to_world(pts_H * H, az)
    sampled, valid = sample_points(mesh, fields, pts_w)
    nd = C.nondimensionalize(
        sampled["U"], sampled["p"], U_inf, H, az, valid,
        k=sampled["k"], omega=sampled["omega"],
    )
    p_ref = float(nd["p_ref"])

    if primitives is not None:
        sdf_flat = sdf_primitives(pts_H, primitives)
    else:
        sdf_flat = mesh_sdf(
            pts_w, verts_w, faces,
            clip=(C.SDF_CLIP[0] * H, C.SDF_CLIP[1] * H),
        ) / H
    sdf_flat = np.clip(sdf_flat, C.SDF_CLIP[0], C.SDF_CLIP[1])

    sdf = sdf_flat.reshape(dims)[None]
    mask = valid.reshape(dims).astype(np.uint8)
    velocity = np.moveaxis(nd["velocity"].reshape(*dims, 3), -1, 0)  # (3,nx,ny,nz)
    cp = nd["cp"].reshape(dims)[None]
    k_hat = nd["k"].reshape(dims)[None]
    omega_hat = nd["omega"].reshape(dims)[None]

    # ---- pedestrian plane (z = 1.5 m), reusing the volume pressure datum
    ped_H, ped_spacing = C.pedestrian_grid(H)
    ped_w = C.canonical_to_world(ped_H * H, az)
    ps, pvalid = sample_points(
        mesh, {"U": fields["U"], "p": fields["p"]}, ped_w
    )
    pnd = C.nondimensionalize(
        ps["U"], ps["p"], U_inf, H, az, pvalid, p_ref=p_ref
    )
    pdims = C.PED_DIMS
    ped_velocity = np.moveaxis(pnd["velocity"].reshape(*pdims, 3), -1, 0)[:2]
    ped_cp = pnd["cp"].reshape(pdims)[None]
    ped_mask = pvalid.reshape(pdims).astype(np.uint8)

    # ---- geometry arrays
    surface = surface_samples(verts_c, faces, C.SURFACE_POINTS, seed=seed)
    vertices = verts_c.astype(np.float32)
    faces_i = faces.astype(np.int32)

    # ---- QA gates
    reasons: list[str] = []

    log_path = case / "log.simpleFoam"
    solver_done = False
    if log_path.exists():
        txt = log_path.read_text(errors="replace")
        solver_done = any(line.strip() == "End" for line in txt.splitlines())
    if not solver_done or (solver_exit_code is not None and solver_exit_code != 0):
        reasons.append("solver_incomplete")

    finite_ok = (
        np.isfinite(sampled["U"][valid]).all()
        and np.isfinite(sampled["p"][valid]).all()
        and np.isfinite(sampled["k"][valid]).all()
        and np.isfinite(sampled["omega"][valid]).all()
        and np.isfinite(ps["U"][pvalid]).all()
        and np.isfinite(ps["p"][pvalid]).all()
    )
    if not finite_ok:
        reasons.append("non_finite_fields")

    mq = _load_json(case / "mesh_quality.json")
    cells = None
    if not isinstance(mq, dict) or "cells" not in mq:
        reasons.append("missing_mesh_quality")
    else:
        cells = mq.get("cells")
        if not isinstance(cells, (int, float)) or isinstance(cells, bool):
            reasons.append("missing_mesh_quality")
            cells = None
        else:
            if mq.get("mesh_ok") is not True:
                reasons.append("mesh_not_ok")
            if int(cells) > C.QA_MAX_CELLS:
                reasons.append("too_many_cells")

    forces = _load_json(case / "forces.json")
    conv = (forces or {}).get("convergence") or {}
    residuals = conv.get("residuals") or {}

    def _res(names) -> float | None:
        vals = []
        for nm in names:
            r = residuals.get(nm)
            if isinstance(r, dict) and r.get("final") is not None:
                try:
                    v = float(r["final"])
                except (TypeError, ValueError):
                    continue
                if math.isfinite(v):
                    vals.append(v)
        return max(vals) if vals else None

    res_U = _res(("Ux", "Uy", "Uz"))
    res_p = _res(("p",))
    res_k = _res(("k",))
    res_omega = _res(("omega",))
    if res_U is None or res_p is None:
        reasons.append("missing_residuals")
    else:
        if not (res_U <= C.QA_MAX_RESIDUAL):
            reasons.append("residual_U_high")
        if not (res_p <= C.QA_MAX_RESIDUAL):
            reasons.append("residual_p_high")

    cd_drift = conv.get("cd_drift")
    try:
        cd_drift_f = float(cd_drift) if cd_drift is not None else None
    except (TypeError, ValueError):
        cd_drift_f = None
    if cd_drift_f is None or not math.isfinite(cd_drift_f):
        reasons.append("missing_cd_drift")
    elif not (cd_drift_f <= C.QA_MAX_CD_DRIFT):
        reasons.append("cd_drift_high")

    if float(valid.mean()) < C.QA_MIN_VALID_FRACTION:
        reasons.append("low_valid_fraction")
    if valid.any():
        uhat_mag = np.linalg.norm(nd["velocity"][valid], axis=1)
        if finite_ok and float(uhat_mag.max()) >= C.QA_MAX_ABS_UHAT:
            reasons.append("velocity_range")
        if finite_ok and float(np.abs(nd["cp"][valid]).max()) >= C.QA_MAX_ABS_CP:
            reasons.append("cp_range")

    # ---- metadata
    Re = C.reynolds(U_inf, H)
    core = {
        "schema_version": C.SCHEMA_VERSION,
        "geometry_hash": geometry_hash,
        "azimuth_deg": az,
        "wind_speed_mps": U_inf,
        "L_ref_m": H,
        "nu_m2ps": C.NU_AIR,
        "generator_version": generator_version,
    }
    sample_id = C.sample_id_for(core)

    _axes, spacing2 = C.grid_axes(C.PED_DIMS, C.PED_EXTENTS)
    grid = {
        "frame": {
            "convention": "+x wind direction, +y lateral (left of wind), +z up; "
                          "origin = building footprint centre at ground",
            "units": "H (H = L_ref = building height); pedestrian z is physical m/H",
            "nondim": "velocity/U_inf; cp=2*(p_kin-p_ref_kin)/U_inf^2; "
                      "k/U_inf^2; omega*H/U_inf",
        },
        "volume": {
            "dims": list(C.CANON_DIMS),
            "extents": [list(e) for e in C.CANON_EXTENTS],
            "spacing": [float(x) for x in spacing],
            "order": "C-order (nx,ny,nz): z fastest",
            "cell_centres": "lo + (i + 0.5) * spacing",
        },
        "pedestrian": {
            "dims": list(C.PED_DIMS),
            "extents": [list(e) for e in C.PED_EXTENTS],
            "spacing": [float(x) for x in spacing2],
            "z_m": C.PED_Z_M,
            "z_H": C.PED_Z_M / H,
            "order": "C-order (nx,ny): y fastest",
            "cell_centres": "lo + (i + 0.5) * spacing",
        },
    }
    solver = {
        "name": "simpleFoam",
        "version": "2412",
        "turbulence": "kOmegaSST",
        "iterations": (forces or {}).get("iterations_total"),
        "iterations_requested": info.get("iters"),
        "residuals_final": {"U": res_U, "p": res_p, "k": res_k, "omega": res_omega},
        "cd_drift": cd_drift_f,
        "cd": (forces or {}).get("Cd"),
        "cl": (forces or {}).get("Cl"),
        "cells": cells,
        "mesh_ok": mq.get("mesh_ok") if isinstance(mq, dict) else None,
        "max_non_orthogonality": (
            mq.get("max_non_orthogonality") if isinstance(mq, dict) else None
        ),
        "max_skewness": mq.get("max_skewness") if isinstance(mq, dict) else None,
        "exit_code": solver_exit_code,
    }
    created = now or datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    meta = {
        "sample_id": sample_id,
        "schema_version": C.SCHEMA_VERSION,
        "generator_version": generator_version,
        "shape_id": shape_id,
        "shape_family": shape_family,
        "shape_params": shape_params,
        "geometry_hash": geometry_hash,
        "azimuth_deg": az,
        "elevation_deg": 0.0,
        "wind_speed_mps": U_inf,
        "L_ref_m": H,
        "nu_m2ps": C.NU_AIR,
        "rho_kgm3": C.RHO_AIR,
        "Re": Re,
        "log10_re": math.log10(Re),
        "p_ref_kin": p_ref,
        "solver": solver,
        "qa": {
            "status": "accepted" if not reasons else "rejected",
            "reasons": reasons,
        },
        "grid": grid,
        "channels": C.CHANNELS,
        "created": created,
        "seed": int(seed),
    }

    arrays = {
        "sdf": _half(sdf),
        "mask": mask,
        "velocity": _half(velocity),
        "cp": _half(cp),
        "k": _half(k_hat, allow_float32=True),
        "omega": _half(omega_hat, allow_float32=True),
        "ped_velocity": _half(ped_velocity, allow_float32=True),
        "ped_cp": _half(ped_cp, allow_float32=True),
        "ped_mask": ped_mask,
        "vertices": vertices,
        "faces": faces_i,
        "surface": surface,
    }
    # post-cast audit: an fp16 cast must never turn a finite value into inf
    if finite_ok and "non_finite_fields" not in reasons:
        for nm in ("sdf", "velocity", "cp", "k", "omega",
                   "ped_velocity", "ped_cp", "surface"):
            if not np.isfinite(arrays[nm].astype(np.float64)).all():
                reasons.append("non_finite_fields")
                break

    out = Path(out_root) / "cases"
    _atomic_write_npz(out / f"{sample_id}.npz", arrays)
    _atomic_write_json(out / f"{sample_id}.json", meta)
    return sample_id, meta


def _parse_shape_params(text: str | None):
    if text is None:
        return None
    val = json.loads(text)
    if not isinstance(val, dict):
        raise SystemExit("--shape-params must be a JSON object")
    return val


def _load_primitives(path: str | None) -> list[dict] | None:
    if path is None:
        return None
    obj = json.loads(Path(path).read_text())
    prims = obj.get("primitives") if isinstance(obj, dict) else obj
    if not isinstance(prims, list):
        raise SystemExit(f"{path}: expected a list of primitives")
    return prims


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    ap.add_argument("--case", required=True, type=Path)
    ap.add_argument("--out", required=True, type=Path,
                    help="dataset root (writes <out>/cases/<sample_id>.{npz,json})")
    ap.add_argument("--shape-id", required=True)
    ap.add_argument("--shape-family", required=True)
    ap.add_argument("--shape-params", default=None,
                    help="JSON object of exact generator inputs")
    ap.add_argument("--time", default=None,
                    help="solved time dir (default: latest time with a U field)")
    ap.add_argument("--seed", type=int, default=0)
    ap.add_argument("--primitives", default=None,
                    help="JSON primitives file (analytic SDF instead of STL mesh SDF)")
    ap.add_argument("--solver-exit-code", type=int, default=None)
    ap.add_argument("--generator-version", default="dev")
    args = ap.parse_args(argv)

    sample_id, meta = export_sample(
        args.case, args.out, args.shape_id, args.shape_family,
        shape_params=_parse_shape_params(args.shape_params),
        time=args.time,
        seed=args.seed,
        primitives=_load_primitives(args.primitives),
        solver_exit_code=args.solver_exit_code,
        generator_version=args.generator_version,
    )
    qa = meta["qa"]
    print(f"sample {sample_id}  qa={qa['status']}"
          + (f" reasons={qa['reasons']}" if qa["reasons"] else ""))
    return 0


if __name__ == "__main__":
    sys.exit(main())
