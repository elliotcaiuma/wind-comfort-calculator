"""Tests for scripts/dataset/run_dataset.py (batch driver pure seams) and the
dataset-mode --omega-ref inlet turbulence patch in scripts/make_case.py."""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

import pytest

REPO = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(REPO / "scripts"))

import make_case as mk  # noqa: E402
from dataset import plan as P  # noqa: E402
from dataset import run_dataset as R  # noqa: E402
from dataset import shapes as S  # noqa: E402


def _shape(shid="box-aaaaaaaaaa", ply="shapes/box-aaaaaaaaaa.ply"):
    return {
        "shape_id": shid,
        "kind": "procedural",
        "family": "box",
        "params": {"width": 1.0, "depth": 1.0, "height": 20.0},
        "height_m": 20.0,
        "bbox": [[-10.0, -10.0, 0.0], [10.0, 10.0, 20.0]],
        "ply": ply,
        "geometry_source": "out",
        "azimuths_deg": [0.0, 90.0],
        "domain_offsets": {"px": 80.0, "nx": 60.0, "py": 50.0,
                           "ny": 50.0, "pz": 60.0, "nz": 0.0},
        "mesh_zones": {"baseCell": 2.5, "wake": 1, "surface": 2},
    }


def _sample(az=45.0, u=12.5):
    return {"shape_id": "box-aaaaaaaaaa", "shape_family": "box",
            "azimuth_deg": az, "wind_speed_mps": u}


# ------------------------------------------------------------ keys & paths

def test_sample_key_is_filesystem_safe():
    assert R.sample_key("box-abc", 0.0, 10.0) == "box-abc__az0__u10"
    assert R.sample_key("box-abc", 45.0, 12.5) == "box-abc__az45__u12p5"
    k = R.sample_key("box-abc", 135.0, 0.5)
    assert "/" not in k and "\\" not in k and "." not in k
    assert k == "box-abc__az135__u0p5"


def test_case_dir_layout(tmp_path):
    assert R.case_dir_for(tmp_path, "k") == tmp_path / "cases" / "k"
    assert R.mesh_case_dir_for(tmp_path, "s") == tmp_path / "meshes" / "s"
    assert R.logs_dir_for(tmp_path) == tmp_path / "logs"
    sh = _shape()
    assert R.shape_ply_path(sh, tmp_path / "out", tmp_path / "repo") == \
        tmp_path / "out" / sh["ply"]
    sh2 = {**sh, "geometry_source": "repo", "ply": "data/building_meshes/x.ply"}
    assert R.shape_ply_path(sh2, tmp_path / "out", tmp_path / "repo") == \
        tmp_path / "repo" / "data/building_meshes/x.ply"


def test_make_case_cmd_argv_contract(tmp_path):
    sh = _shape()
    s = _sample()
    cdir = tmp_path / "case"
    argv = R.make_case_cmd(
        "py", tmp_path / "repo", sh, s, cdir, procs=8, iters=500,
        omega_ref=127.6, ply_path=tmp_path / "shape.ply",
    )
    i = argv.index("--domain-offsets")
    # CLI order px nx py ny pz nz
    assert argv[i + 1:i + 7] == ["80", "60", "50", "50", "60", "0"]
    j = argv.index("--mesh-zones")
    assert json.loads(argv[j + 1]) == {"baseCell": 2.5, "wake": 1, "surface": 2}
    assert argv[argv.index("--geometry") + 1] == str(tmp_path / "shape.ply")
    assert argv[argv.index("--object-id") + 1] == "box-aaaaaaaaaa"
    assert argv[argv.index("--speed") + 1] == "12.5"
    assert argv[argv.index("--az") + 1] == "45"
    assert argv[argv.index("--el") + 1] == "0"
    assert argv[argv.index("--float") + 1] == "0"
    assert argv[argv.index("--ground") + 1] == "1"
    assert argv[argv.index("--iters") + 1] == "500"
    assert argv[argv.index("--procs") + 1] == "8"
    assert argv[argv.index("--scale") + 1] == "1.0"
    k = argv.index("--flip")
    assert argv[k + 1:k + 4] == ["0", "0", "0"]
    assert argv[argv.index("--omega-ref") + 1] == "127.6"
    # omega_ref None drops the flag; default ply path = shape["ply"]
    argv2 = R.make_case_cmd("py", tmp_path / "repo", sh, s, cdir,
                            procs=8, iters=500, omega_ref=None)
    assert "--omega-ref" not in argv2
    assert argv2[argv2.index("--geometry") + 1] == sh["ply"]


def test_mesh_and_solve_cmds(tmp_path):
    repo = tmp_path / "repo"
    mesh_dir = tmp_path / "mesh"
    cdir = tmp_path / "case"
    mo = R.mesh_only_cmd(repo, mesh_dir)
    assert mo[0] == "bash" and mo[1] == str(repo / "scripts" / "run_case.sh")
    assert mo[2] == str(mesh_dir) and mo[3:] == ["--mesh-only"]
    sv = R.solve_cmd(repo, cdir, mesh_dir)
    assert sv[2] == str(cdir)
    assert sv[sv.index("--mesh-from") + 1] == str(mesh_dir)
    assert "--no-convert" in sv
    pp = R.postprocess_cmd("py", repo, cdir)
    assert pp[0] == "py"
    assert pp[1] == str(repo / "scripts" / "postprocess_forces.py")
    assert pp[2:] == ["--case", str(cdir)]


# ------------------------------------------------------------ state

def test_state_roundtrip_and_atomic(tmp_path):
    p = tmp_path / "sub" / "state.json"
    assert R.load_state(p) == {"samples": {}, "meshes": {}}
    st = {"samples": {"k": {"status": "done", "sample_id": "sid"}},
          "meshes": {"s": {"status": "done", "cells": 100}}}
    R.save_state(p, st)
    assert R.load_state(p) == st
    leftovers = [q.name for q in p.parent.iterdir() if q.name != "state.json"]
    assert leftovers == []


def test_sample_done_requires_metadata_file(tmp_path):
    out = tmp_path / "out"
    entry = {"status": "done", "sample_id": "wcc-aero-v1-abc"}
    assert R.sample_done(entry, out) is False
    (out / "cases").mkdir(parents=True)
    (out / "cases" / "wcc-aero-v1-abc.json").write_text("{}")
    assert R.sample_done(entry, out) is True
    assert R.sample_done({"status": "failed", "sample_id": "wcc-aero-v1-abc"},
                         out) is False
    assert R.sample_done(None, out) is False
    assert R.sample_done({"status": "done"}, out) is False


def test_mesh_ready(tmp_path):
    md = tmp_path / "m"
    assert R.mesh_ready(md) is False
    md.mkdir()
    (md / "case_info.json").write_text("{}")
    assert R.mesh_ready(md) is False
    (md / "constant" / "polyMesh").mkdir(parents=True)
    assert R.mesh_ready(md) is True
    # plan-aware check: case_info must match the shape's domain + mesh zones
    sh = _shape()
    assert R.mesh_ready(md, sh) is False
    info = {"domain_offsets": sh["domain_offsets"],
            "mesh_zones": sh["mesh_zones"]}
    (md / "case_info.json").write_text(json.dumps(info))
    assert R.mesh_ready(md, sh) is True
    stale = {**info, "domain_offsets": {**sh["domain_offsets"], "px": 1.0}}
    (md / "case_info.json").write_text(json.dumps(stale))
    assert R.mesh_ready(md, sh) is False
    stale2 = {**info, "mesh_zones": {**sh["mesh_zones"], "surface": 3}}
    (md / "case_info.json").write_text(json.dumps(stale2))
    assert R.mesh_ready(md, sh) is False


def test_pending_samples_resume_filtering(tmp_path):
    plan = P.build_plan(seed=0, n_shapes=1, include_existing=False,
                        speeds=[10.0])
    assert len(plan["samples"]) == 8  # box, 8 azimuths
    out = tmp_path / "out"
    (out / "cases").mkdir(parents=True)
    state = {"samples": {}, "meshes": {}}
    rows = plan["samples"]
    k0 = R.sample_key(rows[0]["shape_id"], rows[0]["azimuth_deg"],
                      rows[0]["wind_speed_mps"])
    k1 = R.sample_key(rows[1]["shape_id"], rows[1]["azimuth_deg"],
                      rows[1]["wind_speed_mps"])
    state["samples"][k0] = {"status": "done", "sample_id": "sid0"}
    (out / "cases" / "sid0.json").write_text("{}")
    state["samples"][k1] = {"status": "done", "sample_id": "sid1"}  # no file
    pend = R.pending_samples(plan, state, out)
    assert len(pend) == 1
    assert len(pend[0][1]) == 7  # k1 missing metadata → retried
    assert R.pending_samples(plan, state, out, force=True)[0][1].__len__() == 8
    other = P.build_plan(seed=0, n_shapes=2, include_existing=False,
                         speeds=[10.0])
    sid2 = other["shapes"][1]["shape_id"]
    pend2 = R.pending_samples(other, state, out, only_shapes={sid2})
    assert len(pend2) == 1 and pend2[0][0]["shape_id"] == sid2
    pend3 = R.pending_samples(other, state, out, only_families={"box"})
    assert len(pend3) == 1 and len(pend3[0][1]) == 7


# ------------------------------------------------------------ run_plan

def _fake_tools(monkeypatch, *, fail_export=None):
    """Patch _run_cmd + export_sample so run_plan can run on the host."""
    calls = {"cmds": [], "exports": []}
    exported = {}

    def fake_run_cmd(argv, log_path, cwd):
        calls["cmds"].append(list(argv))
        log_path.parent.mkdir(parents=True, exist_ok=True)
        log_path.write_text("$ " + " ".join(argv) + "\n")
        if "make_case.py" in " ".join(argv):
            cdir = Path(argv[argv.index("--case-dir") + 1])
            # make_case.py itself calls case.mkdir(parents=True) without
            # exist_ok — the driver must not pre-create the case dir.
            calls.setdefault("preexisting", []).append(cdir.exists())
            cdir.mkdir(parents=True, exist_ok=True)
            i = argv.index("--domain-offsets")
            keys = ("px", "nx", "py", "ny", "pz", "nz")
            info = {
                "domain_offsets": dict(zip(keys, map(float, argv[i + 1:i + 7]))),
                "mesh_zones": json.loads(argv[argv.index("--mesh-zones") + 1]),
            }
            (cdir / "case_info.json").write_text(json.dumps(info))
        if "--mesh-only" in argv:
            md = Path(argv[argv.index("--mesh-only") - 1])
            (md / "constant" / "polyMesh").mkdir(parents=True, exist_ok=True)
            (md / "mesh_quality.json").write_text(json.dumps({"cells": 1234}))
        return 0

    def fake_export(case_dir, out_root, shape_id, family, *, shape_params=None,
                    solver_exit_code=None, generator_version="dev", **kw):
        key = Path(case_dir).name
        calls["exports"].append(key)
        if fail_export is not None and fail_export(key):
            raise RuntimeError("injected export failure")
        sid = "wcc-aero-v1-" + str(abs(hash(key)) % (10 ** 16)).zfill(16)
        (Path(out_root) / "cases").mkdir(parents=True, exist_ok=True)
        meta = {"qa": {"status": "accepted", "reasons": []}}
        (Path(out_root) / "cases" / f"{sid}.json").write_text(json.dumps(meta))
        exported[sid] = key
        return sid, meta

    monkeypatch.setattr(R, "_run_cmd", fake_run_cmd)
    monkeypatch.setattr(R.E, "export_sample", fake_export)
    return calls, exported


def test_run_plan_dry_run_writes_nothing(tmp_path):
    plan = P.build_plan(seed=0, n_shapes=1, include_existing=False,
                        speeds=[10.0])
    out = tmp_path / "out"
    work = tmp_path / "work"
    logs = []
    summary = R.run_plan(plan, out, work, dry_run=True, log=logs.append,
                         procs=4)
    assert summary["planned"] == 8
    assert summary["done"] == 0 and summary["failed"] == 0
    assert summary["pending_after"] == 8
    assert not out.exists() and not work.exists()
    text = "\n".join(logs)
    assert "[dry-run]" in text and "--mesh-only" in text
    assert "--omega-ref 127.6" in text


def test_run_plan_end_to_end_and_resume(tmp_path, monkeypatch):
    plan = P.build_plan(seed=0, n_shapes=1, include_existing=False,
                        azimuths=[0.0, 90.0], speeds=[10.0])
    out = tmp_path / "out"
    work = tmp_path / "work"
    calls, exported = _fake_tools(monkeypatch)
    sh = plan["shapes"][0]
    summary = R.run_plan(plan, out, work, generator_version="test",
                         procs=4, log=lambda *_: None)
    assert summary == {"planned": 2, "skipped": 0, "done": 2, "failed": 0,
                       "meshes_built": 1, "meshes_cached": 0,
                       "pending_after": 0}
    # procedural PLY materialized under <out>/shapes/
    ply = out / sh["ply"]
    assert ply.exists() and ply.read_bytes()[:3] == b"ply"
    # mesh built ONCE (make_case + run_case --mesh-only), then two solves
    mesh_cmds = [c for c in calls["cmds"] if "--mesh-only" in c]
    solve_cmds = [c for c in calls["cmds"] if "--mesh-from" in c]
    post_cmds = [c for c in calls["cmds"] if "postprocess_forces.py" in " ".join(c)]
    assert len(mesh_cmds) == 1 and len(solve_cmds) == 2 and len(post_cmds) == 2
    # every solve sample of the shape shares the SAME mesh config (domain
    # offsets + mesh zones): one mesh serves all azimuths/speeds
    mk_cmds = [c for c in calls["cmds"]
               if "make_case.py" in " ".join(c) and "--mesh-only" not in c
               and "--mesh-from" not in " ".join(c)]
    assert len(mk_cmds) == 3  # 1 mesh-prep + 2 solves
    assert calls["preexisting"] and not any(calls["preexisting"])
    def _cfg(c):
        i = c.index("--domain-offsets")
        j = c.index("--mesh-zones")
        return tuple(c[i + 1:i + 7]), c[j + 1]
    cfgs = {_cfg(c) for c in mk_cmds}
    assert len(cfgs) == 1
    state = R.load_state(work / "state.json")
    assert len(state["samples"]) == 2
    assert all(e["status"] == "done" for e in state["samples"].values())
    assert state["meshes"][sh["shape_id"]]["status"] == "done"
    assert state["meshes"][sh["shape_id"]]["cells"] == 1234
    assert len(state["meshes"]) == 1

    # resume: nothing pending, mesh counted as cached
    calls2, _ = _fake_tools(monkeypatch)
    summary2 = R.run_plan(plan, out, work, procs=4, log=lambda *_: None)
    assert summary2["skipped"] == 2 and summary2["done"] == 0
    assert summary2["planned"] == 0 and summary2["pending_after"] == 0
    assert calls2["cmds"] == []


def test_run_plan_failed_export_is_retried(tmp_path, monkeypatch):
    plan = P.build_plan(seed=0, n_shapes=1, include_existing=False,
                        azimuths=[0.0, 90.0], speeds=[10.0])
    out, work = tmp_path / "out", tmp_path / "work"
    fail_once = {"done": False}

    def should_fail(key):
        if key.endswith("az90__u10") and not fail_once["done"]:
            fail_once["done"] = True
            return True
        return False

    _fake_tools(monkeypatch, fail_export=should_fail)
    s1 = R.run_plan(plan, out, work, procs=4, log=lambda *_: None)
    assert s1["done"] == 1 and s1["failed"] == 1 and s1["pending_after"] == 1
    st = R.load_state(work / "state.json")
    fail_key = R.sample_key(plan["shapes"][0]["shape_id"], 90.0, 10.0)
    assert st["samples"][fail_key]["status"] == "failed"

    calls2, _ = _fake_tools(monkeypatch)
    s2 = R.run_plan(plan, out, work, procs=4, log=lambda *_: None)
    assert s2["skipped"] == 1 and s2["done"] == 1 and s2["failed"] == 0
    assert s2["pending_after"] == 0
    assert len(calls2["exports"]) == 1
    assert len(calls2["cmds"]) == 3  # make_case + solve + post (mesh cached)


def test_run_plan_limit_budget(tmp_path, monkeypatch):
    plan = P.build_plan(seed=0, n_shapes=1, include_existing=False,
                        speeds=[10.0])
    out, work = tmp_path / "out", tmp_path / "work"
    _fake_tools(monkeypatch)
    s = R.run_plan(plan, out, work, procs=4, limit=3, log=lambda *_: None)
    assert s["done"] == 3 and s["pending_after"] == 5
    assert sum(1 for e in R.load_state(work / "state.json")["samples"].values()
               if e["status"] == "done") == 3


def test_run_plan_missing_ply_marks_pending_failed(tmp_path, monkeypatch):
    plan = P.build_plan(seed=0, n_shapes=1, include_existing=False,
                        azimuths=[0.0], speeds=[10.0])
    plan["shapes"][0].update({"geometry_source": "repo",
                              "ply": "data/building_meshes/ghost.ply",
                              "kind": "existing"})
    calls, _ = _fake_tools(monkeypatch)
    out, work = tmp_path / "out", tmp_path / "work"
    s = R.run_plan(plan, out, work, procs=4, log=lambda *_: None)
    assert s["failed"] == 1 and s["done"] == 0
    assert calls["cmds"] == []
    st = R.load_state(work / "state.json")
    entry = next(iter(st["samples"].values()))
    assert entry["status"] == "failed"
    assert "missing geometry PLY" in entry["error"]


def test_run_plan_mesh_failure_counts_failed(tmp_path, monkeypatch):
    plan = P.build_plan(seed=0, n_shapes=1, include_existing=False,
                        azimuths=[0.0, 90.0], speeds=[10.0])
    calls, _ = _fake_tools(monkeypatch)
    real = R._run_cmd

    def failing_mesh(argv, log_path, cwd):
        if "--mesh-only" in argv:
            calls["cmds"].append(list(argv))
            return 1
        return real(argv, log_path, cwd)

    monkeypatch.setattr(R, "_run_cmd", failing_mesh)
    out, work = tmp_path / "out", tmp_path / "work"
    s = R.run_plan(plan, out, work, procs=4, log=lambda *_: None)
    assert s["failed"] == 2 and s["done"] == 0
    assert s["pending_after"] == 2
    st = R.load_state(work / "state.json")
    assert st["meshes"][plan["shapes"][0]["shape_id"]]["status"] == "failed"
    assert st["samples"] == {}  # nothing exported; retried next run


def test_run_dataset_cli_dry_run(tmp_path, capsys):
    plan_path = P.write_plan(
        P.build_plan(seed=0, n_shapes=1, include_existing=False,
                     azimuths=[0.0], speeds=[10.0]),
        tmp_path / "plan.json",
    )
    out, work = tmp_path / "out", tmp_path / "work"
    rc = R.main(["--plan", str(plan_path), "--out", str(out),
                 "--work", str(work), "--repo", str(REPO), "--dry-run"])
    assert rc == 0
    text = capsys.readouterr().out
    assert "summary:" in text and "[dry-run]" in text
    assert not out.exists() and not work.exists()


# ------------------------------------------------------------ --omega-ref

def _registry_case(tmp_path, **kw):
    args = dict(
        case_dir=str(tmp_path / "case"),
        building="lowrise",
        facade="smooth",
        speed=10.0,
        az=270.0,
        el=0.0,
        iters=10,
        procs=1,
        build_level=1,
        domain_factor=2.0,
        base_cell=2.0,
        float=0.0,
        ground=1,
        mesh_method="snappy",
    )
    args.update(kw)
    case = mk.prepare(argparse.Namespace(**args))
    return json.loads((case / "case_info.json").read_text())


def test_omega_ref_sets_length_relative_inlet_omega(tmp_path):
    info = _registry_case(tmp_path, omega_ref=127.6)
    k, _omega_legacy, _nut_legacy = mk.turbulence(10.0)
    omega = 127.6 * 10.0 / 12.0  # lowrise Lz = 12 m
    assert info["lRef_m"] == pytest.approx(12.0)
    assert info["k_in"] == pytest.approx(k)
    assert info["omega_in"] == pytest.approx(omega)
    assert info["nut_in"] == pytest.approx(k / omega)
    # legacy default is unchanged (fixed ~4.8 mm length scale)
    info2 = _registry_case(tmp_path / "legacy")
    assert info2["omega_in"] == pytest.approx(63.8 * (10.0 / 25.0))


def test_omega_ref_geometry_mode_uses_placed_height(tmp_path):
    p = {"width": 1.0, "depth": 1.0, "height": 20.0}
    ply = S.write_shape("box", p, tmp_path / "box.ply")
    case = mk.prepare(argparse.Namespace(
        case_dir=str(tmp_path / "gcase"),
        geometry=str(ply),
        object_id="box-1",
        scale=1.0,
        flip=[0, 0, 0],
        domain_offsets=[80.0, 60.0, 50.0, 50.0, 60.0, 0.0],
        mesh_zones=json.dumps({"baseCell": 2.5, "wake": 1, "surface": 2}),
        speed=10.0,
        az=0.0,
        el=0.0,
        float=0.0,
        ground=1,
        iters=100,
        procs=1,
        building=None,
        facade=None,
        build_level=3,
        domain_factor=2.0,
        base_cell=2.0,
        omega_ref=127.6,
    ))
    info = json.loads((case / "case_info.json").read_text())
    k, _o, _n = mk.turbulence(10.0)
    omega = 127.6 * 10.0 / 20.0
    assert info["lRef_m"] == pytest.approx(20.0)
    assert info["omega_in"] == pytest.approx(omega)
    assert info["nut_in"] == pytest.approx(k / omega)
    # domain offsets were honoured exactly (px nx py ny pz nz)
    assert info["domain"]["x"] == pytest.approx([-10.0 - 60.0, 10.0 + 80.0])
    assert info["domain"]["y"] == pytest.approx([-10.0 - 50.0, 10.0 + 50.0])
    assert info["domain"]["z"] == pytest.approx([0.0, 20.0 + 60.0])


def test_omega_ref_nonpositive_exits(tmp_path):
    with pytest.raises(SystemExit):
        _registry_case(tmp_path, omega_ref=0.0)
    with pytest.raises(SystemExit):
        _registry_case(tmp_path / "neg", omega_ref=-5.0)
