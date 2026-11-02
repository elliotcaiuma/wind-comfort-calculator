"""Tests for scripts/stage_public.py (cache + meshes -> app/public, manifest)."""
from __future__ import annotations

import json
import sys
from pathlib import Path

import numpy as np
import pytest

REPO = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(REPO / "scripts"))

import convert_building_cfd as conv  # noqa: E402
import stage_public as sp  # noqa: E402


def _sidecar(key: str, az: int, el: int, speed: int, cfg: str = "tower_smooth") -> dict:
    attrs = {
        "mirrors": "On",
        "rims": "Standard",
        "spoiler": "On",
        "velocity": str(speed),
        "windDirection": f"az={az};el={el}",
        "windSpeed": str(speed),
        "terrainType": "Open",
        "buildingConfig": cfg,
    }
    assert conv.cache_key(attrs) == key
    return {
        "prim_path": conv.PRIM_PATH,
        "requested_outputs": conv.OUTPUTS,
        "app_state": {f"omni:rtwt:app_state:{k}": v for k, v in attrs.items()},
        "created": "2026-10-31T00:00:00+00:00",
        "grid": {"origin": [-10.0, -10.0, 0.5], "spacing": [1.0, 1.0, 1.0],
                 "dims": [4, 4, 2]},
    }


@pytest.fixture
def cache_dir(tmp_path: Path) -> Path:
    d = tmp_path / "building_cache"
    d.mkdir()
    # two cache pairs (dummy .npz bytes are fine — the stager copies, not reads)
    k1 = conv.cache_key({
        "mirrors": "On", "rims": "Standard", "spoiler": "On", "velocity": "10",
        "windDirection": "az=270;el=0", "windSpeed": "10",
        "terrainType": "Open", "buildingConfig": "tower_smooth",
    })
    k2 = conv.cache_key({
        "mirrors": "On", "rims": "Standard", "spoiler": "On", "velocity": "10",
        "windDirection": "az=0;el=0", "windSpeed": "10",
        "terrainType": "Open", "buildingConfig": "tower_smooth",
    })
    for k in (k1, k2):
        (d / f"{k}.npz").write_bytes(np.zeros(3, dtype="<f4").tobytes())
    (d / f"{k1}.json").write_text(json.dumps(_sidecar(k1, 270, 0, 10)))
    (d / f"{k2}.json").write_text(json.dumps(_sidecar(k2, 0, 0, 10)))
    (d / "manifest.json").write_text("stale")  # must be overwritten
    return d


@pytest.fixture
def _mesh_dir(tmp_path: Path) -> Path:
    d = tmp_path / "meshes"
    d.mkdir()
    (d / "tower_smooth.ply").write_bytes(b"ply\nend\n")
    (d / "notes.txt").write_text("not a mesh\n")  # must NOT be copied
    return d


def test_stage_public_copies_and_writes_manifest(cache_dir, _mesh_dir, tmp_path):
    out = tmp_path / "public"
    assert sp.main([
        "--cache-dir", str(cache_dir),
        "--mesh-dir", str(_mesh_dir),
        "--out", str(out),
    ]) == 0
    # copies
    npz = list((out / "cache").glob("*.npz"))
    assert len(npz) == 2
    assert (out / "meshes" / "tower_smooth.ply").read_bytes() == b"ply\nend\n"
    assert not (out / "meshes" / "notes.txt").exists()
    # manifest
    man = json.loads((out / "cache" / "manifest.json").read_text())
    assert len(man["cases"]) == 2
    by_az = {c["az"]: c for c in man["cases"]}
    assert set(by_az) == {270, 0}
    c270 = by_az[270]
    assert c270["building"] == "tower"
    assert c270["facade"] == "smooth"
    assert c270["speed"] == 10
    assert c270["grid"]["dims"] == [4, 4, 2]
    # keys must reproduce from the sidecar app_state (byte-match property)
    for c in man["cases"]:
        s = json.loads((cache_dir / f"{c['key']}.json").read_text())
        plain = {k.split(":", 2)[2]: v for k, v in s["app_state"].items()}
        assert conv.cache_key(plain) == c["key"]


def test_stage_public_empty_cache(cache_dir, tmp_path):
    for f in cache_dir.iterdir():
        f.unlink()
    out = tmp_path / "public"
    assert sp.main([
        "--cache-dir", str(cache_dir),
        "--mesh-dir", str(_mesh_dir),
        "--out", str(out),
    ]) == 0
    man = json.loads((out / "cache" / "manifest.json").read_text())
    assert man["cases"] == []


def test_wind_component_parses_and_degrades():
    assert sp._wind_component("az=270", "az=") == 270.0
    assert sp._wind_component("el=-45", "el=") == -45.0
    assert sp._wind_component("el=12.5", "el=") == 12.5
    # missing / empty / malformed values degrade to the default instead of
    # raising, so one bad sidecar can't abort staging of every case
    assert sp._wind_component("", "az=") == 0.0
    assert sp._wind_component("az=", "az=") == 0.0
    assert sp._wind_component("az=abc", "az=") == 0.0


def test_stage_public_malformed_wind_direction_degrades_to_zero(
    cache_dir, _mesh_dir, tmp_path
):
    # windDirection with an empty az/el stages as az=0;el=0 rather than
    # throwing (float('') would previously abort the whole staging run)
    attrs = {
        "mirrors": "On", "rims": "Standard", "spoiler": "On", "velocity": "10",
        "windDirection": "az=;el=", "windSpeed": "10",
        "terrainType": "Open", "buildingConfig": "tower_smooth",
    }
    key = conv.cache_key(attrs)
    (cache_dir / f"{key}.npz").write_bytes(np.zeros(3, dtype="<f4").tobytes())
    (cache_dir / f"{key}.json").write_text(json.dumps({
        "prim_path": conv.PRIM_PATH,
        "requested_outputs": conv.OUTPUTS,
        "app_state": {f"omni:rtwt:app_state:{k}": v for k, v in attrs.items()},
        "created": "2026-10-31T00:00:00+00:00",
    }))
    out = tmp_path / "public"
    assert sp.main([
        "--cache-dir", str(cache_dir),
        "--mesh-dir", str(_mesh_dir),
        "--out", str(out),
    ]) == 0
    man = json.loads((out / "cache" / "manifest.json").read_text())
    c = next(c for c in man["cases"] if c["key"] == key)
    assert c["az"] == 0.0
    assert c["el"] == 0.0


TEMPLATE_DIR = REPO / "data" / "case_template"


def test_solver_info_parses_repo_template():
    # the block the viewer's Solver section renders must describe the real
    # template the pre-baked matrix was solved with
    info = sp.solver_info(TEMPLATE_DIR)
    assert info is not None
    assert info["application"] == "simpleFoam"
    assert info["model"] == "kOmegaSST"
    assert info["turbulence"] == "RAS"
    solvers = {g["equations"]: g for g in info["solvers"]}
    assert solvers["p"]["solver"] == "GAMG"
    assert solvers["p"]["tolerance"] == 1e-6
    assert solvers["p"]["relTol"] == 0.1
    assert solvers["U|k|omega|nut"]["solver"] == "PBiCGStab"
    assert solvers["U|k|omega|nut"]["tolerance"] == 1e-6
    assert solvers["U|k|omega|nut"]["relTol"] == 0.3
    # the `*Final` corrector groups (relTol 0) are not the run tolerances —
    # they must not leak into the readout
    assert all(not g["equations"].endswith("Final") for g in info["solvers"])


def test_solver_info_degrades_to_none_on_missing_template(tmp_path):
    assert sp.solver_info(tmp_path) is None  # no files at all
    # a template missing just the model file still must not assert a model
    partial = tmp_path / "partial"
    (partial / "system").mkdir(parents=True)
    (partial / "system" / "controlDict").write_text("application simpleFoam;\n")
    assert sp.solver_info(partial) is None


def test_solver_info_skips_commented_lines(tmp_path):
    # `// tolerance 1e-3;` is a comment, not a setting — the live value wins
    (tmp_path / "system").mkdir(parents=True)
    (tmp_path / "system" / "controlDict").write_text("application  simpleFoam ;\n")
    (tmp_path / "system" / "fvSolution").write_text(
        "solvers\n{\n"
        "    p\n    {\n"
        "        solver       GAMG;\n"
        "        // tolerance 1e-3;\n"
        "        tolerance    1e-6;\n"
        "        relTol       0.1;\n"
        "    }\n"
        "}\n"
    )
    (tmp_path / "constant").mkdir()
    (tmp_path / "constant" / "turbulenceProperties").write_text(
        "simulationType  RAS;\nRAS\n{\n    RASModel  kEpsilon;\n}\n"
    )
    info = sp.solver_info(tmp_path)
    assert info["application"] == "simpleFoam"
    assert info["model"] == "kEpsilon"
    assert info["solvers"][0]["tolerance"] == 1e-6


def test_solver_info_omits_turbulence_when_absent(tmp_path):
    # no `simulationType` line -> the key is OMITTED (not null), matching the
    # "absent means not present" convention of the other manifest blocks.
    (tmp_path / "system").mkdir(parents=True)
    (tmp_path / "system" / "controlDict").write_text("application  simpleFoam ;\n")
    (tmp_path / "system" / "fvSolution").write_text(
        "solvers\n{\n    p\n    {\n        tolerance    1e-6;\n    }\n}\n"
    )
    (tmp_path / "constant").mkdir()
    (tmp_path / "constant" / "turbulenceProperties").write_text(
        "RAS\n{\n    RASModel  kOmegaSST;\n}\n"
    )
    info = sp.solver_info(tmp_path)
    assert info["application"] == "simpleFoam"
    assert info["model"] == "kOmegaSST"
    assert "turbulence" not in info


def test_stage_public_carries_solver_block(cache_dir, _mesh_dir, tmp_path):
    out = tmp_path / "public"
    assert sp.main([
        "--cache-dir", str(cache_dir),
        "--mesh-dir", str(_mesh_dir),
        "--out", str(out),
        "--template-dir", str(TEMPLATE_DIR),
    ]) == 0
    man = json.loads((out / "cache" / "manifest.json").read_text())
    # every entry gets the (shared) template-derived solver block
    assert len(man["cases"]) == 2
    for c in man["cases"]:
        assert c["solver"]["application"] == "simpleFoam"
        assert c["solver"]["model"] == "kOmegaSST"


def test_stage_public_without_template_dir_has_no_solver_block(
    cache_dir, _mesh_dir, tmp_path
):
    # a missing/unparseable template degrades: no solver key, no crash
    out = tmp_path / "public"
    assert sp.main([
        "--cache-dir", str(cache_dir),
        "--mesh-dir", str(_mesh_dir),
        "--out", str(out),
        "--template-dir", str(tmp_path / "no_such_template"),
    ]) == 0
    man = json.loads((out / "cache" / "manifest.json").read_text())
    assert len(man["cases"]) == 2
    for c in man["cases"]:
        assert "solver" not in c


def test_stage_public_carries_mesh_quality(cache_dir, _mesh_dir, tmp_path):
    # a sidecar's mesh_quality block must be carried into the manifest entry
    key = conv.cache_key({
        "mirrors": "On", "rims": "Standard", "spoiler": "On", "velocity": "10",
        "windDirection": "az=270;el=0", "windSpeed": "10",
        "terrainType": "Open", "buildingConfig": "tower_smooth",
    })
    s = json.loads((cache_dir / f"{key}.json").read_text())
    s["mesh_quality"] = {"cells": 506009, "max_skewness": 0.705893, "mesh_ok": True}
    (cache_dir / f"{key}.json").write_text(json.dumps(s))
    out = tmp_path / "public"
    assert sp.main([
        "--cache-dir", str(cache_dir),
        "--mesh-dir", str(_mesh_dir),
        "--out", str(out),
    ]) == 0
    man = json.loads((out / "cache" / "manifest.json").read_text())
    c = next(c for c in man["cases"] if c["key"] == key)
    assert c["mesh_quality"] == {
        "cells": 506009, "max_skewness": 0.705893, "mesh_ok": True
    }
