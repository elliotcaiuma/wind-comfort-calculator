"""Tests for scripts/dataset/export_sample.py on a synthetic solved case."""
from __future__ import annotations

import json
import math
import shutil
import sys
from pathlib import Path

import numpy as np
import pytest

REPO = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(REPO / "scripts"))

from dataset import canonical as C  # noqa: E402
from dataset import export_sample as EX  # noqa: E402
from ply2stl import write_stl  # noqa: E402

H = 10.0
U_INF = 10.0
AZ = 30.0
K_IN = 1.5e-4 * U_INF * U_INF
OMEGA_IN = 127.6 * U_INF / H
def _dom(az=AZ, h=H):
    """Solver domain = world AABB of the rotated canonical box (the dataset rule)."""
    lo, hi = C.domain_world_aabb_H(az)
    return {
        "x": (lo[0] * h, hi[0] * h),
        "y": (lo[1] * h, hi[1] * h),
        "z": (lo[2] * h, hi[2] * h),
    }


def _hdr(obj: str, cls: str) -> str:
    return (
        "FoamFile\n{\n    version 2.0;\n    format ascii;\n"
        f"    class {cls};\n    object {obj};\n}}\n\n"
    )


def _box_mesh(nx, ny, nz, dom):
    xs = np.linspace(*dom["x"], nx + 1)
    ys = np.linspace(*dom["y"], ny + 1)
    zs = np.linspace(*dom["z"], nz + 1)
    nx1, ny1 = nx + 1, ny + 1

    def V(i, j, k):
        return (k * ny1 + j) * nx1 + i

    def cid(i, j, k):
        return (k * ny + j) * nx + i

    pts = [[xs[i], ys[j], zs[k]] for k in range(nz + 1)
           for j in range(ny + 1) for i in range(nx + 1)]
    items = []

    def add(verts, low, high):
        items.append((verts, low if low is not None else high,
                      high if (low is not None and high is not None) else None))

    for i in range(nx + 1):
        for k in range(nz):
            for j in range(ny):
                add((V(i, j, k), V(i, j + 1, k), V(i, j + 1, k + 1), V(i, j, k + 1)),
                    cid(i - 1, j, k) if i > 0 else None,
                    cid(i, j, k) if i < nx else None)
    for j in range(ny + 1):
        for k in range(nz):
            for i in range(nx):
                add((V(i, j, k), V(i, j, k + 1), V(i + 1, j, k + 1), V(i + 1, j, k)),
                    cid(i, j - 1, k) if j > 0 else None,
                    cid(i, j, k) if j < ny else None)
    for k in range(nz + 1):
        for j in range(ny):
            for i in range(nx):
                add((V(i, j, k), V(i + 1, j, k), V(i + 1, j + 1, k), V(i, j + 1, k)),
                    cid(i, j, k - 1) if k > 0 else None,
                    cid(i, j, k) if k < nz else None)
    internal = [it for it in items if it[2] is not None]
    boundary = [it for it in items if it[2] is None]
    ordered = internal + boundary
    n_int = len(internal)
    faces = [it[0] for it in ordered]
    owner = [it[1] for it in ordered]
    neigh = [it[2] for it in ordered[:n_int]]
    return pts, faces, owner, neigh, nx * ny * nz


def _write_case(case: Path, *, az=AZ, speed=U_INF, h=H, dom=None):
    (case / "constant" / "polyMesh").mkdir(parents=True, exist_ok=True)
    (case / "constant" / "triSurface").mkdir(parents=True, exist_ok=True)
    (case / "500").mkdir(parents=True, exist_ok=True)
    nx = ny = nz = 8
    dom = dom if dom is not None else _dom(az, h)
    pts, faces, owner, neigh, ncells = _box_mesh(nx, ny, nz, dom)
    pm = case / "constant" / "polyMesh"

    (pm / "points").write_text(
        _hdr("points", "vectorField") + f"{len(pts)}\n(\n"
        + "\n".join(f"({x} {y} {z})" for x, y, z in pts) + "\n)\n"
    )
    (pm / "faces").write_text(
        _hdr("faces", "faceList") + f"{len(faces)}\n(\n"
        + "\n".join(f"4 ({' '.join(map(str, f))})" for f in faces) + "\n)\n"
    )
    (pm / "owner").write_text(
        _hdr("owner", "labelList") + f"{len(owner)}\n(\n"
        + "\n".join(map(str, owner)) + "\n)\n"
    )
    (pm / "neighbour").write_text(
        _hdr("neighbour", "labelList") + f"{len(neigh)}\n(\n"
        + "\n".join(map(str, neigh)) + "\n)\n"
    )
    n_bnd = len(faces) - len(neigh)
    (pm / "boundary").write_text(
        _hdr("boundary", "polyBoundaryMesh") + "1\n(\nbnd\n{\n"
        "    type wall;\n"
        f"    nFaces {n_bnd};\n"
        f"    startFace {len(neigh)};\n}}\n)\n"
    )
    # uniform flow along d(az), constant p/k/omega
    d = (math.cos(math.radians(az)), math.sin(math.radians(az)), 0.0)
    ux, uy, uz = (speed * c for c in d)
    td = case / "500"
    (td / "U").write_text(
        _hdr("U", "volVectorField")
        + "dimensions [0 1 -1 0 0 0 0];\n"
        + f"internalField nonuniform List<vector>\n{ncells}\n(\n"
        + f"({ux} {uy} {uz})\n" * ncells
        + ");\nboundaryField\n{\n}\n"
    )
    for name, dims, val in (
        ("p", "[0 2 -2 0 0 0 0]", 0.0),
        ("k", "[0 2 -2 0 0 0 0]", K_IN),
        ("omega", "[0 0 -1 0 0 0 0]", OMEGA_IN),
    ):
        (td / name).write_text(
            _hdr(name, "volScalarField")
            + f"dimensions {dims};\n"
            + f"internalField nonuniform List<scalar>\n{ncells}\n(\n"
            + f"{val}\n" * ncells
            + ");\nboundaryField\n{\n}\n"
        )
    # STL: a box W x D x H = 0.5H x 0.5H x H centred at origin on the ground
    hx, hy = 0.25 * h, 0.25 * h
    v = [
        [-hx, -hy, 0.0], [hx, -hy, 0.0], [hx, hy, 0.0], [-hx, hy, 0.0],
        [-hx, -hy, h], [hx, -hy, h], [hx, hy, h], [-hx, hy, h],
    ]
    quads = [
        (1, 2, 6, 5), (0, 4, 7, 3), (2, 3, 7, 6),
        (0, 1, 5, 4), (4, 5, 6, 7), (0, 3, 2, 1),
    ]
    tris = []
    for a, b, c, dd in quads:
        tris += [(a, b, c), (a, c, dd)]
    write_stl(v, tris, case / "constant" / "triSurface" / "bldg.stl")
    (case / "case_info.json").write_text(json.dumps({
        "speed_mps": speed, "az_deg": az, "el_deg": 0.0, "float_height": 0.0,
        "lRef_m": h, "iters": 1000, "domain": {k: list(x) for k, x in dom.items()},
        "Aref_m2": 1.0, "rho_kgm3": 1.225,
    }))
    (case / "forces.json").write_text(json.dumps({
        "Cd": 1.05, "Cl": 0.0, "iterations_total": 842,
        "convergence": {
            "cd_drift": 0.004,
            "residuals": {
                "Ux": {"start": 1.0, "final": 2e-5, "min": 2e-5},
                "Uy": {"start": 1.0, "final": 5e-6, "min": 5e-6},
                "Uz": {"start": 1.0, "final": 8e-6, "min": 8e-6},
                "p": {"start": 1.0, "final": 1e-5, "min": 1e-5},
                "k": {"start": 1.0, "final": 1e-5, "min": 1e-5},
                "omega": {"start": 1.0, "final": 1e-5, "min": 1e-5},
            },
        },
    }))
    (case / "mesh_quality.json").write_text(json.dumps({
        "cells": ncells, "mesh_ok": True,
        "max_non_orthogonality": 12.5, "max_skewness": 0.3,
    }))
    (case / "log.simpleFoam").write_text("Time = 842\n\nEnd\n")
    return case


@pytest.fixture(scope="module")
def exported(tmp_path_factory):
    root = tmp_path_factory.mktemp("dataset")
    case = _write_case(root / "case")
    out = root / "wcc-aero-v1"
    sid, meta = EX.export_sample(
        case, out, "box_test", "box", shape_params={"w": 0.5, "d": 0.5, "h": 1.0},
        time="500", seed=0, generator_version="test",
        now="2026-12-15T00:00:00Z",
    )
    return out, sid, meta


def test_export_metadata_and_files(exported):
    out, sid, meta = exported
    assert sid.startswith("wcc-aero-v1-")
    assert meta["sample_id"] == sid
    assert meta["qa"] == {"status": "accepted", "reasons": []}
    assert meta["schema_version"] == "wcc-aero/1.0"
    assert meta["shape_id"] == "box_test"
    assert meta["shape_family"] == "box"
    assert meta["shape_params"] == {"w": 0.5, "d": 0.5, "h": 1.0}
    assert meta["azimuth_deg"] == pytest.approx(AZ)
    assert meta["wind_speed_mps"] == pytest.approx(U_INF)
    assert meta["L_ref_m"] == pytest.approx(H)
    assert meta["Re"] == pytest.approx(U_INF * H / 1.5e-5)
    assert meta["log10_re"] == pytest.approx(math.log10(meta["Re"]))
    assert meta["p_ref_kin"] == pytest.approx(0.0)
    assert len(meta["geometry_hash"]) == 64
    assert meta["solver"]["iterations"] == 842
    assert meta["solver"]["iterations_requested"] == 1000
    assert meta["solver"]["residuals_final"]["U"] == pytest.approx(2e-5)
    assert meta["solver"]["residuals_final"]["p"] == pytest.approx(1e-5)
    assert meta["solver"]["residuals_final"]["k"] == pytest.approx(1e-5)
    assert meta["solver"]["residuals_final"]["omega"] == pytest.approx(1e-5)
    assert meta["solver"]["cd"] == pytest.approx(1.05)
    assert meta["solver"]["cells"] == 512
    assert meta["solver"]["mesh_ok"] is True
    assert meta["grid"]["volume"]["dims"] == [96, 64, 48]
    assert meta["grid"]["pedestrian"]["dims"] == [160, 128]
    assert meta["created"] == "2026-12-15T00:00:00Z"

    npz = out / "cases" / f"{sid}.npz"
    js = out / "cases" / f"{sid}.json"
    assert npz.exists() and js.exists()
    assert json.loads(js.read_text()) == json.loads(json.dumps(meta))


def test_export_arrays_shapes_dtypes_and_values(exported):
    out, sid, _meta = exported
    z = np.load(out / "cases" / f"{sid}.npz")
    dims = C.CANON_DIMS
    assert z["sdf"].shape == (1, *dims) and z["sdf"].dtype == np.float16
    assert z["mask"].shape == dims and z["mask"].dtype == np.uint8
    assert z["velocity"].shape == (3, *dims) and z["velocity"].dtype == np.float16
    assert z["cp"].shape == (1, *dims) and z["cp"].dtype == np.float16
    assert z["k"].shape == (1, *dims) and z["k"].dtype == np.float16
    assert z["omega"].shape == (1, *dims) and z["omega"].dtype == np.float16
    assert z["ped_velocity"].shape == (2, *C.PED_DIMS)
    assert z["ped_velocity"].dtype == np.float16
    assert z["ped_cp"].shape == (1, *C.PED_DIMS)
    assert z["ped_mask"].shape == C.PED_DIMS and z["ped_mask"].dtype == np.uint8
    assert z["vertices"].shape == (8, 3) and z["vertices"].dtype == np.float32
    assert z["faces"].shape == (12, 3) and z["faces"].dtype == np.int32
    assert z["surface"].shape == (C.SURFACE_POINTS, 6)
    assert z["surface"].dtype == np.float32

    # uniform flow canonicalizes to (1, 0, 0) regardless of az=30 deg
    v = z["velocity"].astype(np.float64)
    assert z["mask"].all()
    np.testing.assert_allclose(v[0], 1.0, atol=5e-4)
    np.testing.assert_allclose(v[1], 0.0, atol=5e-4)
    np.testing.assert_allclose(v[2], 0.0, atol=5e-4)
    np.testing.assert_allclose(z["cp"].astype(np.float64), 0.0, atol=1e-3)
    np.testing.assert_allclose(z["k"].astype(np.float64), 1.5e-4, rtol=2e-2)
    np.testing.assert_allclose(z["omega"].astype(np.float64), 127.6, rtol=2e-2)

    assert z["ped_mask"].all()
    pv = z["ped_velocity"].astype(np.float64)
    np.testing.assert_allclose(pv[0], 1.0, atol=5e-4)
    np.testing.assert_allclose(pv[1], 0.0, atol=5e-4)
    np.testing.assert_allclose(z["ped_cp"].astype(np.float64), 0.0, atol=1e-3)

    # SDF: negative inside the building, +2 clipped far away, matches box in H
    sdf = z["sdf"].astype(np.float64)[0]
    assert sdf.min() < -0.05
    assert sdf.max() == pytest.approx(2.0, abs=1e-3)
    # canonical geometry: world 0.5H x 0.5H x 1H box rotated by -az (the
    # building is yawed relative to the wind in the canonical frame)
    verts = z["vertices"]
    ex = 0.25 * (math.cos(math.radians(AZ)) + math.sin(math.radians(AZ)))
    np.testing.assert_allclose(verts[:, 0].min(), -ex, atol=1e-5)
    np.testing.assert_allclose(verts[:, 0].max(), ex, atol=1e-5)
    np.testing.assert_allclose(verts[:, 1].min(), -ex, atol=1e-5)
    np.testing.assert_allclose(verts[:, 1].max(), ex, atol=1e-5)
    np.testing.assert_allclose(verts[:, 2].min(), 0.0, atol=1e-5)
    np.testing.assert_allclose(verts[:, 2].max(), 1.0, atol=1e-5)
    # each canonical vertex is the world box vertex rotated by -az
    world = np.array([
        [-0.25 * H, -0.25 * H, 0.0], [0.25 * H, -0.25 * H, 0.0],
        [0.25 * H, 0.25 * H, 0.0], [-0.25 * H, 0.25 * H, 0.0],
        [-0.25 * H, -0.25 * H, H], [0.25 * H, -0.25 * H, H],
        [0.25 * H, 0.25 * H, H], [-0.25 * H, 0.25 * H, H],
    ])
    want = C.world_to_canonical(world, AZ) / H
    # compare as unordered vertex sets
    order = np.lexsort((verts[:, 2], verts[:, 1], verts[:, 0]))
    worder = np.lexsort((want[:, 2], want[:, 1], want[:, 0]))
    np.testing.assert_allclose(
        verts.astype(np.float64)[order], want[worder], atol=1e-5
    )
    # surface samples lie in the building bbox
    surf = z["surface"]
    assert (np.abs(surf[:, :3]) <= (verts.max(axis=0) + 1e-5)).all()
    np.testing.assert_allclose(np.linalg.norm(surf[:, 3:], axis=1), 1.0, atol=1e-4)


def test_export_is_deterministic(tmp_path):
    case = _write_case(tmp_path / "case")
    out1 = tmp_path / "out1"
    out2 = tmp_path / "out2"
    s1, m1 = EX.export_sample(case, out1, "box_test", "box",
                              now="2026-12-15T00:00:00Z")
    s2, m2 = EX.export_sample(case, out2, "box_test", "box",
                              now="2026-12-15T00:00:00Z")
    assert s1 == s2
    assert m1["geometry_hash"] == m2["geometry_hash"]
    z1 = np.load(out1 / "cases" / f"{s1}.npz")
    z2 = np.load(out2 / "cases" / f"{s2}.npz")
    for k in z1.files:
        np.testing.assert_array_equal(z1[k], z2[k])
    # same geometry, different wind speed -> different sample id
    other = _write_case(tmp_path / "case20", speed=20.0)
    s3, _ = EX.export_sample(other, tmp_path / "out3", "box_test", "box")
    assert s3 != s1


def test_export_qa_rejections(tmp_path):
    case = _write_case(tmp_path / "case")
    (case / "mesh_quality.json").write_text(json.dumps({"cells": 512, "mesh_ok": False}))
    forces = json.loads((case / "forces.json").read_text())
    del forces["convergence"]["cd_drift"]
    (case / "forces.json").write_text(json.dumps(forces))
    out = tmp_path / "out"
    sid, meta = EX.export_sample(
        case, out, "box_test", "box", solver_exit_code=1, generator_version="t",
    )
    reasons = meta["qa"]["reasons"]
    assert meta["qa"]["status"] == "rejected"
    for r in ("solver_incomplete", "mesh_not_ok", "missing_cd_drift"):
        assert r in reasons
    # rejected samples are still written
    assert (out / "cases" / f"{sid}.npz").exists()
    assert (out / "cases" / f"{sid}.json").exists()


def test_export_rejects_non_horizontal_or_floating(tmp_path):
    case = _write_case(tmp_path / "case")
    info = json.loads((case / "case_info.json").read_text())
    info["el_deg"] = 15.0
    (case / "case_info.json").write_text(json.dumps(info))
    with pytest.raises(ValueError):
        EX.export_sample(case, tmp_path / "o1", "x", "box")
    info["el_deg"] = 0.0
    info["float_height"] = 2.0
    (case / "case_info.json").write_text(json.dumps(info))
    with pytest.raises(ValueError):
        EX.export_sample(case, tmp_path / "o2", "x", "box")


# ------------------------------------------------ helpers for mutated cases

def _rewrite_scalar(case, t, name, dims, values):
    (case / t / name).write_text(
        _hdr(name, "volScalarField")
        + f"dimensions {dims};\n"
        + f"internalField nonuniform List<scalar>\n{len(values)}\n(\n"
        + "\n".join(repr(float(v)) for v in values)
        + "\n);\nboundaryField\n{\n}\n"
    )


def _rewrite_vector(case, t, name, values):
    (case / t / name).write_text(
        _hdr(name, "volVectorField")
        + "dimensions [0 1 -1 0 0 0 0];\n"
        + f"internalField nonuniform List<vector>\n{len(values)}\n(\n"
        + "\n".join(f"({x!r} {y!r} {z!r})" for x, y, z in values)
        + "\n);\nboundaryField\n{\n}\n"
    )


_BOX_QUADS = [
    (1, 2, 6, 5), (0, 4, 7, 3), (2, 3, 7, 6),
    (0, 1, 5, 4), (4, 5, 6, 7), (0, 3, 2, 1),
]
_BOX_TRIS = [(a, b, c) for a, b, c, _d in _BOX_QUADS] + [
    (a, c, d) for a, b, c, d in _BOX_QUADS
]


def test_export_mask_flags_out_of_domain_voxels_and_zero_fills(tmp_path):
    # small CFD domain: most canonical query points fall outside it -> mask 0,
    # and every masked-out voxel is stored as exactly 0 (not a real velocity)
    small = {"x": (-H, H), "y": (-H, H), "z": (0.0, H)}
    case = _write_case(tmp_path / "case", dom=small)
    out = tmp_path / "out"
    sid, meta = EX.export_sample(case, out, "box_test", "box")
    z = np.load(out / "cases" / f"{sid}.npz")
    mask = z["mask"].astype(bool)
    assert mask.any() and not mask.all()
    assert 0.0 < float(mask.mean()) < 0.5
    assert meta["qa"]["status"] == "rejected"
    assert "low_valid_fraction" in meta["qa"]["reasons"]
    np.testing.assert_array_equal(z["velocity"][:, ~mask], 0.0)
    np.testing.assert_array_equal(z["cp"][0][~mask], 0.0)
    np.testing.assert_array_equal(z["k"][0][~mask], 0.0)
    np.testing.assert_array_equal(z["omega"][0][~mask], 0.0)
    # fluid voxels hold the true uniform-flow values
    np.testing.assert_allclose(
        z["velocity"][0][mask].astype(np.float64), 1.0, atol=5e-4
    )


def test_export_qa_convergence_reasons(tmp_path):
    case = _write_case(tmp_path / "case")
    (case / "log.simpleFoam").write_text("Time = 500\n")  # no End line
    forces = json.loads((case / "forces.json").read_text())
    forces["convergence"]["residuals"]["Ux"]["final"] = 0.5
    forces["convergence"]["residuals"]["p"]["final"] = 5e-3
    forces["convergence"]["cd_drift"] = 0.05
    (case / "forces.json").write_text(json.dumps(forces))
    out = tmp_path / "out"
    _, meta = EX.export_sample(case, out, "box_test", "box")
    reasons = meta["qa"]["reasons"]
    assert meta["qa"]["status"] == "rejected"
    for r in ("solver_incomplete", "residual_U_high", "residual_p_high",
              "cd_drift_high"):
        assert r in reasons, reasons
    assert "missing_residuals" not in reasons
    assert "missing_cd_drift" not in reasons


def test_export_qa_missing_artifacts(tmp_path):
    case = _write_case(tmp_path / "case")
    (case / "mesh_quality.json").unlink()
    forces = json.loads((case / "forces.json").read_text())
    forces["convergence"]["residuals"] = {}
    del forces["convergence"]["cd_drift"]
    (case / "forces.json").write_text(json.dumps(forces))
    _, meta = EX.export_sample(case, tmp_path / "out", "box_test", "box")
    reasons = meta["qa"]["reasons"]
    for r in ("missing_mesh_quality", "missing_residuals", "missing_cd_drift"):
        assert r in reasons, reasons
    assert "mesh_not_ok" not in reasons
    assert "too_many_cells" not in reasons


def test_export_qa_too_many_cells(tmp_path):
    case = _write_case(tmp_path / "case")
    (case / "mesh_quality.json").write_text(json.dumps({
        "cells": C.QA_MAX_CELLS + 1, "mesh_ok": True,
    }))
    _, meta = EX.export_sample(case, tmp_path / "out", "box_test", "box")
    reasons = meta["qa"]["reasons"]
    assert "too_many_cells" in reasons, reasons
    assert "mesh_not_ok" not in reasons


def test_export_qa_value_range_reasons(tmp_path):
    case = _write_case(tmp_path / "case")
    d = (math.cos(math.radians(AZ)), math.sin(math.radians(AZ)), 0.0)
    # uniform 100 m/s -> |u_hat| = 10 >= 5
    _rewrite_vector(case, "500", "U", [tuple(100.0 * c for c in d)] * 512)
    # pressure split +-2000 (lower/upper z half) so p_ref ~ 0 and |Cp| ~ 40
    _rewrite_scalar(case, "500", "p", "[0 2 -2 0 0 0 0]",
                    [2000.0] * 256 + [-2000.0] * 256)
    _, meta = EX.export_sample(case, tmp_path / "out", "box_test", "box")
    reasons = meta["qa"]["reasons"]
    assert "velocity_range" in reasons and "cp_range" in reasons, reasons
    assert "non_finite_fields" not in reasons


def test_export_qa_non_finite_fields_after_fp16_cast(tmp_path):
    # finite in the solver (u_hat = 1e5) but overflows fp16 -> the post-cast
    # audit must flag non_finite_fields (the stored fp16 field would be inf)
    case = _write_case(tmp_path / "case")
    d = (math.cos(math.radians(AZ)), math.sin(math.radians(AZ)), 0.0)
    _rewrite_vector(case, "500", "U", [tuple(1e6 * c for c in d)] * 512)
    _, meta = EX.export_sample(case, tmp_path / "out", "box_test", "box")
    reasons = meta["qa"]["reasons"]
    assert "non_finite_fields" in reasons, reasons
    assert "velocity_range" in reasons, reasons
    assert meta["qa"]["status"] == "rejected"


def test_export_fp16_overflow_falls_back_to_float32_and_primitives(tmp_path):
    case = _write_case(tmp_path / "case")
    # omega_hat = 1e5 * H / U = 1e5, above fp16 max 65504
    _rewrite_scalar(case, "500", "omega", "[0 0 -1 0 0 0 0]", [1e5] * 512)
    # SDF from a primitive box at canonical x=1.5 (deliberately NOT the STL box)
    prims = [{"type": "box", "center": [1.5, 0.0, 0.5], "half": [0.25, 0.25, 0.5]}]
    out = tmp_path / "out"
    sid, meta = EX.export_sample(case, out, "box_test", "box", primitives=prims)
    assert meta["qa"]["status"] == "accepted", meta["qa"]["reasons"]
    z = np.load(out / "cases" / f"{sid}.npz")
    assert z["omega"].dtype == np.float32
    assert z["k"].dtype == np.float16
    assert np.isfinite(z["omega"].astype(np.float64)).all()
    np.testing.assert_allclose(z["omega"].astype(np.float64), 1e5, rtol=2e-2)
    sdf = z["sdf"].astype(np.float64)[0]
    axes, _ = C.grid_axes(C.CANON_DIMS, C.CANON_EXTENTS)
    ix = int(np.argmin(np.abs(axes[0] - 1.5)))
    iy = int(np.argmin(np.abs(axes[1] - 0.0)))
    iz = int(np.argmin(np.abs(axes[2] - 0.5)))
    assert sdf[ix, iy, iz] < 0.0                    # inside the primitive
    ix0 = int(np.argmin(np.abs(axes[0] - 0.0)))
    assert sdf[ix0, iy, iz] > 0.0                   # STL building location is fluid
    assert sdf.max() == pytest.approx(2.0, abs=1e-3)


def test_export_rejects_bad_geometry_placement(tmp_path):
    empty = tmp_path / "empty"
    empty.mkdir()
    with pytest.raises(ValueError):
        EX.export_sample(empty, tmp_path / "o0", "x", "box")

    hx, hy = 0.25 * H, 0.25 * H
    # free-air style: box centred vertically about z=0 (z_min = -H/2)
    case = _write_case(tmp_path / "case_free")
    v = [[-hx, -hy, -H / 2], [hx, -hy, -H / 2], [hx, hy, -H / 2], [-hx, hy, -H / 2],
         [-hx, -hy, H / 2], [hx, -hy, H / 2], [hx, hy, H / 2], [-hx, hy, H / 2]]
    write_stl(v, _BOX_TRIS, case / "constant" / "triSurface" / "bldg.stl")
    with pytest.raises(ValueError, match="not seated"):
        EX.export_sample(case, tmp_path / "o1", "x", "box")

    # footprint off-centre in x
    case2 = _write_case(tmp_path / "case_off")
    v2 = [[x + 1.0, y, z] for x, y, z in [
        [-hx, -hy, 0.0], [hx, -hy, 0.0], [hx, hy, 0.0], [-hx, hy, 0.0],
        [-hx, -hy, H], [hx, -hy, H], [hx, hy, H], [-hx, hy, H]]]
    write_stl(v2, _BOX_TRIS, case2 / "constant" / "triSurface" / "bldg.stl")
    with pytest.raises(ValueError, match="not centred"):
        EX.export_sample(case2, tmp_path / "o2", "x", "box")

    # height disagrees with lRef_m
    case3 = _write_case(tmp_path / "case_tall")
    info = json.loads((case3 / "case_info.json").read_text())
    info["lRef_m"] = 20.0
    (case3 / "case_info.json").write_text(json.dumps(info))
    with pytest.raises(ValueError, match="does not match lRef_m"):
        EX.export_sample(case3, tmp_path / "o3", "x", "box")


def test_qa_verdict_pure():
    assert EX.qa_verdict([]) == {"status": "accepted", "reasons": []}
    assert EX.qa_verdict(["cd_drift_high"]) == {
        "status": "rejected", "reasons": ["cd_drift_high"],
    }


def test_export_source_case_key_is_provenance_not_identity(tmp_path):
    case = _write_case(tmp_path / "case")
    out1 = tmp_path / "out1"
    s1, m1 = EX.export_sample(
        case, out1, "box_test", "box",
        source_case_key="box_test__az30__u10",
        now="2026-12-15T00:00:00Z",
    )
    s2, m2 = EX.export_sample(
        case, tmp_path / "out2", "box_test", "box", now="2026-12-15T00:00:00Z",
    )
    assert m1["source_case_key"] == "box_test__az30__u10"
    assert m2["source_case_key"] is None
    assert s1 == s2  # provenance, not part of the sample-id content hash
    saved = json.loads((out1 / "cases" / f"{s1}.json").read_text())
    assert saved["source_case_key"] == "box_test__az30__u10"


def test_export_cli_main(tmp_path, capsys):
    case = _write_case(tmp_path / "case")
    out = tmp_path / "out"
    rc = EX.main([
        "--case", str(case), "--out", str(out), "--shape-id", "box_test",
        "--shape-family", "box", "--time", "500", "--generator-version", "test",
    ])
    assert rc == 0
    printed = capsys.readouterr().out
    metas = list((out / "cases").glob("*.json"))
    assert len(metas) == 1
    meta = json.loads(metas[0].read_text())
    assert meta["qa"] == {"status": "accepted", "reasons": []}
    assert f"sample {meta['sample_id']}" in printed
    assert "qa=accepted" in printed
