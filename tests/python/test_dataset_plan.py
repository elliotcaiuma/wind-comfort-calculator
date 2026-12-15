"""Tests for scripts/dataset/plan.py (deterministic dataset plan)."""
from __future__ import annotations

import json
import sys
from pathlib import Path

import numpy as np
import pytest

REPO = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(REPO / "scripts"))

from dataset import canonical as C  # noqa: E402
from dataset import plan as P  # noqa: E402
from dataset import shapes as S  # noqa: E402


def _tiny_plan(**kw):
    base = dict(seed=0, n_shapes=2, include_existing=False, speeds=[10.0])
    base.update(kw)
    return P.build_plan(**base)


def test_halton_values_and_determinism():
    assert P.halton(1, 2) == pytest.approx(0.5)
    assert P.halton(2, 2) == pytest.approx(0.25)
    assert P.halton(3, 3) == pytest.approx(1.0 / 9.0)
    vals = [P.halton(i, 2) for i in range(1, 65)]
    assert len(set(round(v, 12) for v in vals)) == 64
    assert all(0.0 <= v < 1.0 for v in vals)
    with pytest.raises(ValueError):
        P.halton(0, 2)


def test_build_plan_is_deterministic_and_seed_sensitive():
    a = _tiny_plan(n_shapes=7)
    b = _tiny_plan(n_shapes=7)
    assert a == b
    c = _tiny_plan(n_shapes=7, seed=1)
    assert a != c
    pa = [s["params"] for s in a["shapes"]]
    pc = [s["params"] for s in c["shapes"]]
    assert pa != pc


def test_families_balanced_round_robin():
    plan = _tiny_plan(n_shapes=10)
    families = [s["family"] for s in plan["shapes"]]
    assert families[:7] == list(S.SHAPE_FAMILIES)
    assert families[7:] == list(S.SHAPE_FAMILIES[:3])
    assert plan["counts"]["shapes"] == 10


def test_procedural_shapes_are_valid_and_consistent():
    plan = _tiny_plan(n_shapes=14)
    for sh in plan["shapes"]:
        assert sh["kind"] == "procedural"
        assert sh["geometry_source"] == "out"
        assert sh["ply"] == f"shapes/{sh['shape_id']}.ply"
        assert sh["shape_id"] == S.shape_id_for(sh["family"], sh["params"])
        clean = S.validate_params(sh["family"], sh["params"])
        assert clean == sh["params"]
        H = sh["params"]["height"]
        assert sh["height_m"] == pytest.approx(H)
        bbox = S.shape_bbox(sh["family"], sh["params"])
        np.testing.assert_allclose(sh["bbox"][0], bbox[0], atol=1e-9)
        np.testing.assert_allclose(sh["bbox"][1], bbox[1], atol=1e-9)
        assert sh["mesh_zones"]["baseCell"] == pytest.approx(
            H * P.BASE_CELL_H_FRACTION
        )
        assert sh["mesh_zones"]["wake"] == P.WAKE_LEVEL
        assert sh["mesh_zones"]["surface"] == P.SURFACE_LEVEL
        assert set(sh["domain_offsets"]) == {"px", "nx", "py", "ny", "pz", "nz"}
        assert all(v >= 0 for v in sh["domain_offsets"].values())


def test_domain_offsets_cover_rotated_canonical_box_for_every_azimuth():
    azs = [float(a) for a in range(0, 360, 45)]
    H = 10.0
    bbox = ((-5.0, -5.0, 0.0), (5.0, 5.0, H))
    for family in S.SHAPE_FAMILIES:
        # use GOOD-ish parameters from the plan ranges
        p = P._sample_params(family, 1, P._family_offsets(0)[family])
        sh = P._procedural_shape(family, p, P.DEFAULT_AZIMUTHS, {
            "base_cell_h_fraction": P.BASE_CELL_H_FRACTION,
            "wake_level": P.WAKE_LEVEL, "surface_level": P.SURFACE_LEVEL,
        })
        offs = sh["domain_offsets"]
        (x0, y0, z0), (x1, y1, z1) = sh["bbox"]
        lo = np.array([x0 - offs["nx"], y0 - offs["ny"], z0 - offs["nz"]])
        hi = np.array([x1 + offs["px"], y1 + offs["py"], z1 + offs["pz"]])
        corners = C.canonical_domain_corners_H() * sh["height_m"]
        for az in sh["azimuths_deg"]:
            w = C.canonical_to_world(corners, az)
            assert (w >= lo - 1e-6).all() and (w <= hi + 1e-6).all()


def test_cylinder_uses_symmetric_azimuths_only_on_default_grid():
    plan = _tiny_plan(n_shapes=7)
    by_fam = {s["family"]: s for s in plan["shapes"]}
    assert by_fam["cylinder"]["azimuths_deg"] == [0.0, 45.0, 90.0, 135.0]
    assert len(by_fam["box"]["azimuths_deg"]) == 8
    custom = P.build_plan(seed=0, n_shapes=7, include_existing=False,
                          azimuths=[0.0, 90.0])
    cyl = next(s for s in custom["shapes"] if s["family"] == "cylinder")
    assert cyl["azimuths_deg"] == [0.0, 90.0]


def test_samples_expand_shapes_azimuths_speeds():
    plan = _tiny_plan(n_shapes=7, speeds=[5.0, 20.0])
    n = sum(len(s["azimuths_deg"]) * 2 for s in plan["shapes"])
    assert len(plan["samples"]) == n == plan["counts"]["samples"]
    for row in plan["samples"]:
        sid = row["shape_id"]
        sh = next(s for s in plan["shapes"] if s["shape_id"] == sid)
        assert row["shape_family"] == sh["family"]
        assert row["azimuth_deg"] in sh["azimuths_deg"]
        assert row["wind_speed_mps"] in (5.0, 20.0)


def test_existing_buildings_included():
    plan = P.build_plan(seed=0, n_shapes=0, speeds=[10.0],
                        include_existing=True)
    existing = [s for s in plan["shapes"] if s["kind"] == "existing"]
    assert len(existing) == 9  # 3 buildings x 3 facades
    fams = {s["family"] for s in existing}
    assert fams == {"tower", "lowrise", "block"}
    for s in existing:
        assert s["geometry_source"] == "repo"
        assert s["ply"].startswith("data/building_meshes/")
        assert (REPO / s["ply"]).exists()
        assert s["params"]["facade"] in ("smooth", "balconies", "fins")
        assert s["height_m"] == pytest.approx(s["params"]["Lz"])
        assert len(s["azimuths_deg"]) == 8
        # box footprint centred at the origin
        b = s["bbox"]
        assert b[0][0] + b[1][0] == pytest.approx(0.0)
        assert b[0][1] + b[1][1] == pytest.approx(0.0)
        assert b[0][2] == pytest.approx(0.0)


def test_default_plan_counts():
    plan = P.build_plan(seed=0)
    proc = [s for s in plan["shapes"] if s["kind"] == "procedural"]
    assert len(proc) == 24
    assert len(plan["shapes"]) == 33
    assert plan["settings"]["speeds_mps"] == [5.0, 10.0, 20.0]
    assert plan["settings"]["omega_ref"] == pytest.approx(C.INLET_OMEGA_REF)
    assert plan["settings"]["iters"] == 1000
    # 24 procedural: 21 non-cylinder x8 + 3 cylinder x4 = 180 az-rows
    assert len(plan["samples"]) == (21 * 8 + 3 * 4) * 3 + 9 * 8 * 3


def test_validate_plan_requires_wake_and_surface_zones():
    plan = _tiny_plan()
    sh = plan["shapes"][0]
    for key in ("wake", "surface"):
        bad = {**plan, "shapes": [{
            **sh, "mesh_zones": {k: v for k, v in sh["mesh_zones"].items()
                                 if k != key},
        }], "samples": []}
        with pytest.raises(ValueError):
            P.validate_plan(bad)


def test_existing_buildings_fit_canonical_box_at_every_azimuth():
    plan = P.build_plan(seed=0, n_shapes=0, speeds=[10.0],
                        include_existing=True)
    exts = C.CANON_EXTENTS
    for sh in plan["shapes"]:
        (x0, y0, z0), (x1, y1, z1) = sh["bbox"]
        corners = np.array([[x, y, z] for x in (x0, x1) for y in (y0, y1)
                            for z in (z0, z1)])
        H = sh["height_m"]
        for az in sh["azimuths_deg"]:
            pc = C.world_to_canonical(corners, az) / H
            lo, hi = pc.min(axis=0), pc.max(axis=0)
            for i in range(3):
                assert lo[i] >= exts[i][0] - 1e-9, (sh["shape_id"], az, i)
                assert hi[i] <= exts[i][1] + 1e-9, (sh["shape_id"], az, i)


def test_validate_plan_rejects_bad_plans():
    plan = _tiny_plan()
    P.validate_plan(plan)  # ok
    with pytest.raises(ValueError):
        P.validate_plan({**plan, "shapes": "nope"})
    dup = {**plan, "shapes": [plan["shapes"][0], plan["shapes"][0]],
           "samples": []}
    with pytest.raises(ValueError):
        P.validate_plan(dup)
    bad_off = {**plan, "shapes": [{
        **plan["shapes"][0], "domain_offsets": {"px": 1.0}
    }]}
    with pytest.raises(ValueError):
        P.validate_plan(bad_off)
    neg_off = {**plan, "shapes": [{
        **plan["shapes"][0],
        "domain_offsets": {**plan["shapes"][0]["domain_offsets"], "px": -1.0},
    }]}
    with pytest.raises(ValueError):
        P.validate_plan(neg_off)
    bad_zone = {**plan, "shapes": [{
        **plan["shapes"][0], "mesh_zones": {"baseCell": 0.0}
    }]}
    with pytest.raises(ValueError):
        P.validate_plan(bad_zone)
    bad_sid = {**plan, "samples": [{**plan["samples"][0], "shape_id": "ghost"}]}
    with pytest.raises(ValueError):
        P.validate_plan(bad_sid)
    bad_az = {**plan, "samples": [{**plan["samples"][0], "azimuth_deg": 360.0}]}
    with pytest.raises(ValueError):
        P.validate_plan(bad_az)
    bad_u = {**plan, "samples": [{**plan["samples"][0], "wind_speed_mps": 0.0}]}
    with pytest.raises(ValueError):
        P.validate_plan(bad_u)
    dup_sample = {**plan, "samples": [plan["samples"][0], plan["samples"][0]]}
    with pytest.raises(ValueError):
        P.validate_plan(dup_sample)
    bad_kind = {**plan, "shapes": [{**plan["shapes"][0], "kind": "weird"}]}
    with pytest.raises(ValueError):
        P.validate_plan(bad_kind)


def test_write_and_load_plan_roundtrip(tmp_path):
    plan = _tiny_plan(n_shapes=3)
    path = P.write_plan(plan, tmp_path / "plan.json")
    assert path.exists()
    rows = (tmp_path / "samples.jsonl").read_text().strip().splitlines()
    assert len(rows) == len(plan["samples"])
    assert json.loads(rows[0]) == plan["samples"][0]
    back = P.load_plan(path)
    assert back == plan


def test_build_plan_validation_errors():
    with pytest.raises(ValueError):
        P.build_plan(n_shapes=-1)
    with pytest.raises(ValueError):
        P.build_plan(n_shapes=1, speeds=[])
    with pytest.raises(ValueError):
        P.build_plan(n_shapes=1, speeds=[0.0])
    with pytest.raises(ValueError):
        P.build_plan(n_shapes=1, azimuths=[])


def test_plan_cli(tmp_path, capsys):
    out = tmp_path / "plan.json"
    rc = P.main(["--out", str(out), "--n-shapes", "3", "--speeds", "10",
                 "--no-existing"])
    assert rc == 0
    assert out.exists()
    plan = P.load_plan(out)
    assert len(plan["shapes"]) == 3
    assert len(plan["samples"]) == 3 * 8  # box, l_shape, t_shape
    assert "wrote" in capsys.readouterr().out
