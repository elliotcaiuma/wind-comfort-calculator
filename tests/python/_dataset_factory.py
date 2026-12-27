"""Synthetic WCC-Aero v1 sample/root factory shared by dataset D3 tests."""
from __future__ import annotations

import hashlib
import json
import math
import sys
from pathlib import Path

import numpy as np

REPO = Path(__file__).resolve().parents[2]
if str(REPO / "scripts") not in sys.path:
    sys.path.insert(0, str(REPO / "scripts"))

from dataset import canonical as C  # noqa: E402
from dataset import pack as P  # noqa: E402

STANDARD_SHAPES = [
    ("box-0000000001", "box", {"width": 1.0, "depth": 1.0, "height": 20.0}),
    ("l_shape-00000002", "l_shape", {"width": 1.2, "depth": 1.0, "height": 20.0,
                                     "arm_x": 0.4, "arm_y": 0.5}),
    ("cylinder-0000003", "cylinder", {"radius_x": 0.5, "radius_y": 0.5,
                                      "height": 20.0}),
    ("gable-0000000004", "gable", {"width": 1.0, "depth": 0.8, "height": 20.0,
                                   "eave": 0.5}),
    ("tower-0000000005", "tower", {"facade": "smooth", "Lz": 20.0}),
]
STANDARD_AZIMUTHS = [0.0, 180.0]
STANDARD_SPEEDS = [5.0, 10.0, 20.0]


def sample_arrays(*, ux=1.0, uy=0.1, uz=0.0, cp=0.1, k=0.01, omega=1.0):
    dims = C.CANON_DIMS
    mask = np.ones(dims, dtype=np.uint8)
    mask[0:2, 0:2, 0:2] = 0  # small solid corner
    valid = mask.astype(bool)
    sdf = np.full((1,) + dims, 1.0, dtype=np.float16)
    velocity = np.zeros((3,) + dims, dtype=np.float16)
    velocity[0][valid] = ux
    velocity[1][valid] = uy
    velocity[2][valid] = uz
    cp_arr = np.zeros((1,) + dims, dtype=np.float16)
    cp_arr[0][valid] = cp
    k_arr = np.zeros((1,) + dims, dtype=np.float16)
    k_arr[0][valid] = k
    om_arr = np.zeros((1,) + dims, dtype=np.float16)
    om_arr[0][valid] = omega

    pdims = C.PED_DIMS
    ped_mask = np.ones(pdims, dtype=np.uint8)
    ped_mask[0:4, 0:4] = 0
    pvalid = ped_mask.astype(bool)
    ped_velocity = np.zeros((2,) + pdims, dtype=np.float16)
    ped_velocity[0][pvalid] = ux
    ped_velocity[1][pvalid] = uy
    ped_cp = np.zeros((1,) + pdims, dtype=np.float16)
    ped_cp[0][pvalid] = cp

    vertices = np.array([[-0.5, -0.5, 0.0], [0.5, -0.5, 0.0],
                         [0.5, 0.5, 0.0], [-0.5, 0.5, 0.0]], dtype=np.float32)
    faces = np.array([[0, 1, 2], [0, 2, 3]], dtype=np.int32)
    surface = np.zeros((C.SURFACE_POINTS, 6), dtype=np.float32)
    surface[:, 2] = 1.0
    surface[:, 5] = 1.0
    return {
        "sdf": sdf, "mask": mask, "velocity": velocity, "cp": cp_arr,
        "k": k_arr, "omega": om_arr, "ped_velocity": ped_velocity,
        "ped_cp": ped_cp, "ped_mask": ped_mask, "vertices": vertices,
        "faces": faces, "surface": surface,
    }


def make_sample(root, *, shape_id, family="box", azimuth=0.0, speed=10.0,
                height=20.0, shape_params=None, status="accepted", reasons=(),
                generator_version="test", seed=0, overrides=None, ux=1.0,
                uy=0.1):
    root = Path(root)
    cases = root / "cases"
    cases.mkdir(parents=True, exist_ok=True)
    geom_hash = hashlib.sha256(
        f"{shape_id}:{azimuth}:{json.dumps(shape_params, sort_keys=True)}"
        .encode("utf-8")
    ).hexdigest()
    core = {
        "schema_version": C.SCHEMA_VERSION,
        "geometry_hash": geom_hash,
        "azimuth_deg": float(azimuth),
        "wind_speed_mps": float(speed),
        "L_ref_m": float(height),
        "nu_m2ps": C.NU_AIR,
        "generator_version": generator_version,
    }
    sid = C.sample_id_for(core)
    re = C.reynolds(speed, height)
    meta = {
        "sample_id": sid,
        "schema_version": C.SCHEMA_VERSION,
        "generator_version": generator_version,
        "shape_id": shape_id,
        "shape_family": family,
        "shape_params": shape_params,
        "geometry_hash": geom_hash,
        "azimuth_deg": float(azimuth),
        "elevation_deg": 0.0,
        "wind_speed_mps": float(speed),
        "L_ref_m": float(height),
        "nu_m2ps": C.NU_AIR,
        "rho_kgm3": C.RHO_AIR,
        "Re": re,
        "log10_re": math.log10(re),
        "p_ref_kin": 0.0,
        "solver": {
            "name": "simpleFoam", "version": "2412",
            "turbulence": "kOmegaSST", "iterations": 450,
            "iterations_requested": 1000,
            "residuals_final": {"U": 1e-4, "p": 5e-5, "k": 2e-5,
                                "omega": 3e-5},
            "cd_drift": 0.005, "cd": 1.2, "cl": 0.02, "cells": 100000,
            "mesh_ok": True, "max_non_orthogonality": 55.0,
            "max_skewness": 2.0, "exit_code": 0,
        },
        "qa": {"status": status, "reasons": list(reasons)},
        "grid": C.grid_spec(height),
        "channels": C.CHANNELS,
        "created": "2026-12-15T00:00:00Z",
        "seed": int(seed),
    }
    arrays = sample_arrays(ux=ux, uy=uy)
    if overrides:
        for key, val in overrides.items():
            arrays[key] = val
    np.savez_compressed(cases / f"{sid}.npz", **arrays)
    (cases / f"{sid}.json").write_text(json.dumps(meta, indent=2))
    return sid, meta


def build_standard_root(root) -> Path:
    """5 shapes x az {0,180} x speeds {5,10,20} = 30 accepted + 1 rejected.

    iid non-train shapes get ux=3.0 so train-only normalization is testable
    (train shape samples use ux=1.0).
    """
    root = Path(root)
    iid_map = P.assign_iid([s[0] for s in STANDARD_SHAPES], seed=0)
    for shape_id, family, params in STANDARD_SHAPES:
        ux = 1.0 if iid_map[shape_id] == "train" else 3.0
        for az in STANDARD_AZIMUTHS:
            for speed in STANDARD_SPEEDS:
                make_sample(root, shape_id=shape_id, family=family,
                            azimuth=az, speed=speed, shape_params=params,
                            generator_version="test", ux=ux)
    low_mask = np.zeros(C.CANON_DIMS, dtype=np.uint8)
    low_mask[:8, :, :] = 1  # valid fraction 8/96 < QA_MIN_VALID_FRACTION
    make_sample(root, shape_id="box-rejected", family="box", azimuth=0.0,
                speed=10.0, shape_params={"width": 1.0, "depth": 1.0,
                                          "height": 20.0},
                generator_version="test", status="rejected",
                reasons=["low_valid_fraction"], overrides={"mask": low_mask})
    return root
