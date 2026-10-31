"""Tests for scripts/prebake.py — matrix enumeration, cache keys, and the
skip/mesh-selection logic. Headless: no OpenFOAM, no case runs."""
from __future__ import annotations

import json
import sys
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(REPO / "scripts"))

import prebake as pb  # noqa: E402


def test_matrix_is_full_cross_product():
    cases = pb.build_matrix()
    assert len(cases) == 24  # 8 azimuths x 3 speeds
    got = {(c.az, c.speed) for c in cases}
    want = {(az, sp) for az in (0, 45, 90, 135, 180, 225, 270, 315)
            for sp in (5.0, 10.0, 15.0)}
    assert got == want
    assert all(c.building == "tower" and c.facade == "smooth" and c.el == 0.0
               for c in cases)


def test_matrix_keys_are_unique():
    keys = [c.key for c in pb.build_matrix()]
    assert len(set(keys)) == 24  # no (az, speed) collision in the 16-char key


def test_case_key_matches_baked_keys():
    # must byte-match what run_case.sh / convert_building_cfd wrote for the two
    # existing cases (on-ground + float)
    assert pb.case_key("tower", "smooth", 10, 270, 0) == "dc799526c5707992"
    assert pb.case_key("tower", "smooth", 10, 270, 0, 15.0) == "a259bd795ce5ff75"


def test_case_name_matches_disk_convention():
    assert pb.case_name("tower", "smooth", 10, 270, 0) == "tower_smooth_10_270_0"
    assert pb.case_name("tower", "smooth", 10, 270, 0, 15.0) == \
        "tower_smooth_10_270_0_float15"


def test_classify_skips_baked(tmp_path):
    cache = tmp_path / "cache"
    cache.mkdir()
    cases = pb.build_matrix(azs=(0.0, 45.0), speeds=(5.0, 10.0))  # 4 cases
    baked = [c for c in cases if (c.az, c.speed) in ((0.0, 5.0), (45.0, 10.0))]
    for c in baked:
        (cache / f"{c.key}.npz").write_bytes(b"x")
    runs, skipped = pb.classify(cases, cache)
    assert {c.name for c in skipped} == {c.name for c in baked}
    assert len(runs) == len(cases) - len(baked)


def test_classify_min_iters_reruns_under_converged(tmp_path):
    cache = tmp_path / "cache"
    cache.mkdir()
    c = pb.Case("tower", "smooth", 10.0, 270.0, 0.0)
    (cache / f"{c.key}.npz").write_bytes(b"x")
    (cache / f"{c.key}.json").write_text(
        json.dumps({"forces": {"iterations_total": 500}}))
    # a 500-baked case is skipped with no target...
    assert c in pb.classify([c], cache)[1]
    # ...but re-run when the target is 1500...
    assert c in pb.classify([c], cache, min_iters=1500)[0]
    # ...while a 3000-baked case (dc799) is skipped even for a 1500 target
    (cache / f"{c.key}.json").write_text(
        json.dumps({"forces": {"iterations_total": 3000}}))
    assert c in pb.classify([c], cache, min_iters=1500)[1]


def test_resolve_mesh_inline_seed(tmp_path):
    cases = pb.build_matrix(azs=(0.0, 45.0), speeds=(5.0, 10.0))
    cache = tmp_path / "cache"
    cache.mkdir()
    src, seed = pb.resolve_mesh(pb.classify(cases, cache)[0], tmp_path / "cases", None)
    assert seed is not None and seed.az == 0.0 and seed.speed == 5.0
    assert src == tmp_path / "cases" / seed.name


def test_resolve_mesh_explicit_source_wins(tmp_path):
    cases = pb.build_matrix(azs=(0.0, 45.0), speeds=(5.0, 10.0))
    src, seed = pb.resolve_mesh(list(cases), tmp_path / "cases", "/some/mesh")
    assert seed is None
    assert src == Path("/some/mesh")


def test_resolve_mesh_nothing_to_run(tmp_path):
    cases = pb.build_matrix(azs=(0.0,), speeds=(5.0,))
    cache = tmp_path / "cache"
    cache.mkdir()
    (cache / f"{cases[0].key}.npz").write_bytes(b"x")
    src, seed = pb.resolve_mesh(pb.classify(cases, cache)[0], tmp_path / "cases", None)
    assert src is None and seed is None
