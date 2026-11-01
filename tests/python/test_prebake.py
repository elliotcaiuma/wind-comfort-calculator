"""Tests for scripts/prebake.py — matrix enumeration, cache keys, and the
skip/mesh-selection logic. Headless: no OpenFOAM, no case runs."""
from __future__ import annotations

import json
import sys
from pathlib import Path

import pytest

REPO = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(REPO / "scripts"))

import convert_building_cfd as cfd  # noqa: E402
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
        (cache / f"{c.key}.json").write_text(json.dumps({"forces": {}}))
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
    (cache / f"{cases[0].key}.json").write_text(json.dumps({"forces": {}}))
    src, seed = pb.resolve_mesh(pb.classify(cases, cache)[0], tmp_path / "cases", None)
    assert src is None and seed is None


# ------------------------------------------------- shared key helper (code-review)


def test_app_state_for_pins_baked_keys():
    # The shared key helper must byte-match every already-baked case, so the
    # prebake / run_case.sh / convert refactor can never silently re-key.
    assert cfd.cache_key(cfd.app_state_for(speed=10, wind_direction="az=270;el=0",
                                           building_config="tower_smooth")) \
        == "dc799526c5707992"
    assert cfd.cache_key(cfd.app_state_for(speed=10, wind_direction="az=270;el=0",
                                           building_config="tower_smooth",
                                           float_height=15.0)) == "a259bd795ce5ff75"
    # the three P2.2 pilot keys (az 0/90/180 @ 10 m/s)
    for az, key in (("0", "44473258ba170b25"), ("90", "266884ad2e4345e7"),
                    ("180", "eceaea2992ffed92")):
        assert cfd.cache_key(cfd.app_state_for(speed=10, wind_direction=f"az={az};el=0",
                                               building_config="tower_smooth")) == key


# ---------------------------------------------------------- classify robustness


def test_classify_requires_sidecar(tmp_path):
    cache = tmp_path / "cache"
    cache.mkdir()
    c = pb.Case("tower", "smooth", 10.0, 0.0, 0.0)
    (cache / f"{c.key}.npz").write_bytes(b"x")
    # npz alone = a kill mid-convert -> re-run, never skip
    assert c in pb.classify([c], cache)[0]
    # npz + sidecar = complete -> skip
    (cache / f"{c.key}.json").write_text(json.dumps({"forces": {}}))
    assert c in pb.classify([c], cache)[1]


def test_case_iters_tolerates_malformed_sidecar(tmp_path):
    cache = tmp_path / "cache"
    cache.mkdir()
    k = pb.Case("tower", "smooth", 10.0, 0.0, 0.0).key
    (cache / f"{k}.json").write_text(json.dumps({"forces": None}))
    assert pb.case_iters(cache, k) == 0  # forces: null -> 0, no AttributeError
    (cache / f"{k}.json").write_text(json.dumps([1, 2, 3]))
    assert pb.case_iters(cache, k) == 0  # top level not a dict
    (cache / f"{k}.json").write_text(json.dumps({}))
    assert pb.case_iters(cache, k) == 0  # forces key absent


# --------------------------------------------------------- mesh-source guards


def _mesh_with_poly(root: Path) -> Path:
    pm = root / "constant" / "polyMesh"
    pm.mkdir(parents=True)
    (pm / "owner").write_text("0\n")
    return root


def test_mesh_source_ok_none_and_missing(tmp_path):
    assert pb.mesh_source_ok(None, [], tmp_path) is None
    err = pb.mesh_source_ok(tmp_path / "nope", [], tmp_path)
    assert err is not None and "does not exist" in err


def test_mesh_source_ok_requires_polymesh(tmp_path):
    empty = tmp_path / "empty"
    empty.mkdir()
    err = pb.mesh_source_ok(empty, [], tmp_path)
    assert err is not None and "no snapped mesh" in err
    good = _mesh_with_poly(tmp_path / "good")
    assert pb.mesh_source_ok(good, [], tmp_path) is None


def test_mesh_source_ok_rejects_source_that_is_a_run_case(tmp_path):
    cases_root = tmp_path / "cases"
    c = pb.Case("tower", "smooth", 10.0, 0.0, 0.0)
    case_dir = _mesh_with_poly(cases_root / c.name)  # the source HAS a mesh...
    # ...but it is itself in the run set -> its dir gets rmtree'd mid-batch
    err = pb.mesh_source_ok(case_dir, [c], cases_root)
    assert err is not None and "itself a case in this run" in err
    # a source that is NOT being re-run is fine
    other = [pb.Case("tower", "smooth", 10.0, 45.0, 0.0)]
    assert pb.mesh_source_ok(case_dir, other, cases_root) is None


def test_mesh_source_ok_exempts_inline_seed(tmp_path):
    # no explicit --mesh-source: resolve_mesh points mesh_source at runs[0] (the
    # inline seed), which snaps FIRST and thereby *creates* the shared mesh — the
    # guard must not reject it. The same source passed WITHOUT the seed (i.e. as
    # an explicit --mesh-source that would be rmtree'd before re-running) still is.
    cases_root = tmp_path / "cases"
    seed = pb.Case("tower", "smooth", 5.0, 0.0, 0.0)
    rest = pb.Case("tower", "smooth", 5.0, 45.0, 0.0)
    runs = [seed, rest]
    src, s = pb.resolve_mesh(runs, cases_root, None)
    assert s is seed and src == cases_root / seed.name
    _mesh_with_poly(src)
    assert pb.mesh_source_ok(src, runs, cases_root, seed) is None
    err = pb.mesh_source_ok(src, runs, cases_root)  # no seed -> external source
    assert err is not None and "itself a case in this run" in err


def test_assert_single_mesh():
    uni = [pb.Case("tower", "smooth", s, a, 0.0)
           for a in (0.0, 90.0) for s in (5.0, 10.0)]
    pb.assert_single_mesh(uni)  # uniform -> no raise
    mixed = uni + [pb.Case("tower", "smooth", 10.0, 0.0, 0.0, float_height=15.0)]
    with pytest.raises(ValueError, match="one snapped mesh per batch"):
        pb.assert_single_mesh(mixed)


def test_empty_speeds_is_an_error(tmp_path):
    with pytest.raises(SystemExit):
        pb.main(["--azs", "0", "--speeds", ",", "--dry-run",
                 "--state", str(tmp_path / "s.json")])
