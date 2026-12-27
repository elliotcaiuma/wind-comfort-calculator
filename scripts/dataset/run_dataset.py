#!/usr/bin/env python3
"""WCC-Aero v1 batch driver — runs INSIDE the foam container (OpenFOAM 2412).

  docker compose run --rm foam python3 scripts/dataset/run_dataset.py \\
      --plan data/dataset/wcc-aero-v1/plan.json --dry-run
  docker compose run --rm foam python3 scripts/dataset/run_dataset.py \\
      --plan data/dataset/wcc-aero-v1/plan.json --limit 20

For each shape in the plan:
  1. materialize its PLY (procedural shapes -> <out>/shapes/<shape_id>.ply;
     existing buildings read from data/building_meshes/),
  2. build ONE reusable mesh case per shape
     (make_case.py --geometry ... -> run_case.sh --mesh-only), cached under
     <work>/meshes/<shape_id>/,
  3. for each (azimuth, speed) sample:
       make_case.py (geometry mode, --omega-ref, --mesh-zones, domain offsets)
       run_case.sh CASE --mesh-from MESH_CASE --no-convert
       postprocess_forces.py --case CASE          (forces.json)
       export_sample.export_sample(...)           (NPZ + JSON -> <out>/cases)
State is a JSON file (<work>/state.json) written atomically after every
sample, so the batch is resume-safe: a re-run skips samples whose state is
`done` AND whose output metadata file exists. Failed samples are retried.
One solve runs at a time. Nothing touches the app cache (--no-convert).
"""
from __future__ import annotations

import argparse
import json
import os
import shutil
import subprocess
import sys
import tempfile
import time
from pathlib import Path

_SCRIPTS = Path(__file__).resolve().parent.parent
if str(_SCRIPTS) not in sys.path:
    sys.path.insert(0, str(_SCRIPTS))

from dataset import export_sample as E  # noqa: E402
from dataset import plan as P  # noqa: E402
from dataset import shapes as S  # noqa: E402

REPO = _SCRIPTS.parent


# ------------------------------------------------------------ keys & paths

def _slug_num(v: float) -> str:
    """Filesystem-safe number slug: 12.5 -> '12p5', -45 -> 'm45'."""
    return f"{float(v):g}".replace(".", "p").replace("-", "m")


def sample_key(shape_id: str, azimuth_deg: float, wind_speed_mps: float) -> str:
    """Filesystem-safe deterministic key for one (shape, azimuth, speed)."""
    return (f"{shape_id}__az{_slug_num(azimuth_deg)}"
            f"__u{_slug_num(wind_speed_mps)}")


def case_dir_for(work, key: str) -> Path:
    return Path(work) / "cases" / key


def mesh_case_dir_for(work, shape_id: str) -> Path:
    return Path(work) / "meshes" / shape_id


def logs_dir_for(work) -> Path:
    return Path(work) / "logs"


def shape_ply_path(shape: dict, out_root, repo) -> Path:
    """Existing geometries live in the repo; procedural PLYs in the out root."""
    if shape["geometry_source"] == "repo":
        return Path(repo) / shape["ply"]
    return Path(out_root) / shape["ply"]


# ------------------------------------------------------------ state

def load_state(path) -> dict:
    path = Path(path)
    if path.exists():
        st = json.loads(path.read_text())
        st.setdefault("samples", {})
        st.setdefault("meshes", {})
        return st
    return {"samples": {}, "meshes": {}}


def save_state(path, state: dict) -> None:
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    blob = (json.dumps(state, indent=2, sort_keys=True) + "\n").encode("utf-8")
    fd, tmp = tempfile.mkstemp(dir=str(path.parent), prefix=path.name, suffix=".tmp")
    try:
        with os.fdopen(fd, "wb") as fh:
            fh.write(blob)
        os.replace(tmp, path)
    except BaseException:
        if os.path.exists(tmp):
            os.unlink(tmp)
        raise


def sample_done(entry: dict | None, out_root) -> bool:
    """A sample is complete iff state says done and its metadata file exists."""
    if not isinstance(entry, dict) or entry.get("status") != "done":
        return False
    sid = entry.get("sample_id")
    if not sid:
        return False
    return (Path(out_root) / "cases" / f"{sid}.json").exists()


def _mesh_matches_shape(info: dict, shape: dict) -> bool:
    """True when a cached mesh's case_info matches the plan's domain + zones
    (a changed plan invalidates the cached mesh instead of reusing it)."""
    offs = info.get("domain_offsets")
    zones = info.get("mesh_zones")
    if not isinstance(offs, dict) or not isinstance(zones, dict):
        return False
    for k, v in shape["domain_offsets"].items():
        if k not in offs or abs(float(offs[k]) - float(v)) > 1e-6 * max(1.0, abs(float(v))):
            return False
    for k in ("baseCell", "wake", "surface"):
        if k not in zones or abs(float(zones[k]) - float(shape["mesh_zones"][k])) > 1e-6:
            return False
    return True


def mesh_ready(mesh_dir, shape: dict | None = None) -> bool:
    """Cached mesh exists AND (when `shape` is given) matches its plan config."""
    md = Path(mesh_dir)
    info_path = md / "case_info.json"
    if not info_path.exists() or not (md / "constant" / "polyMesh").is_dir():
        return False
    if shape is not None:
        try:
            info = json.loads(info_path.read_text())
        except (OSError, ValueError):
            return False
        if not _mesh_matches_shape(info, shape):
            return False
    return True


# ------------------------------------------------------------ commands

def make_case_cmd(py: str, repo, shape: dict, sample: dict, case_dir, *,
                  procs: int, iters: int, omega_ref: float | None,
                  ply_path=None) -> list[str]:
    """The make_case.py argv for one dataset sample (geometry mode)."""
    repo = Path(repo)
    if ply_path is None:
        ply_path = shape["ply"]
    offs = shape["domain_offsets"]
    argv = [
        str(py), str(repo / "scripts" / "make_case.py"),
        "--case-dir", str(case_dir),
        "--geometry", str(ply_path),
        "--object-id", str(shape["shape_id"]),
        "--scale", "1.0",
        "--flip", "0", "0", "0",
        "--speed", f"{float(sample['wind_speed_mps']):g}",
        "--az", f"{float(sample['azimuth_deg']):g}",
        "--el", "0",
        "--float", "0",
        "--ground", "1",
        "--iters", str(int(iters)),
        "--procs", str(int(procs)),
        "--domain-offsets", *(
            f"{float(offs[k]):.9g}" for k in ("px", "nx", "py", "ny", "pz", "nz")
        ),
        "--mesh-zones", json.dumps(shape["mesh_zones"], separators=(",", ":")),
    ]
    if omega_ref is not None:
        argv += ["--omega-ref", f"{float(omega_ref):g}"]
    return argv


def mesh_only_cmd(repo, mesh_dir) -> list[str]:
    """run_case.sh argv that builds + caches the reusable mesh for a shape."""
    return ["bash", str(Path(repo) / "scripts" / "run_case.sh"),
            str(mesh_dir), "--mesh-only"]


def solve_cmd(repo, case_dir, mesh_dir) -> list[str]:
    """run_case.sh argv that solves from the cached mesh without conversion."""
    return ["bash", str(Path(repo) / "scripts" / "run_case.sh"),
            str(case_dir), "--mesh-from", str(mesh_dir), "--no-convert"]


def postprocess_cmd(py: str, repo, case_dir) -> list[str]:
    return [str(py), str(Path(repo) / "scripts" / "postprocess_forces.py"),
            "--case", str(case_dir)]


def _run_cmd(argv: list[str], log_path: Path, cwd) -> int:
    log_path.parent.mkdir(parents=True, exist_ok=True)
    with open(log_path, "w", encoding="utf-8") as fh:
        fh.write("$ " + " ".join(str(a) for a in argv) + "\n\n")
        fh.flush()
        try:
            return subprocess.run(
                argv, cwd=str(cwd), stdout=fh, stderr=subprocess.STDOUT,
                text=True,
            ).returncode
        except OSError as exc:
            fh.write(f"\nspawn error: {exc}\n")
            return 127


# ------------------------------------------------------------ selection

def _shape_filter(shapes, only_shapes, only_families):
    for sh in shapes:
        if only_shapes and sh["shape_id"] not in only_shapes:
            continue
        if only_families and sh["family"] not in only_families:
            continue
        yield sh


def pending_for_shape(shape: dict, rows: list[dict], state: dict, out_root,
                      *, force: bool = False) -> list[dict]:
    """Pending sample rows for one shape (resume filter)."""
    pend = []
    for row in rows:
        key = sample_key(shape["shape_id"], row["azimuth_deg"],
                         row["wind_speed_mps"])
        if not force and sample_done(state["samples"].get(key), out_root):
            continue
        pend.append(row)
    return pend


def pending_samples(plan: dict, state: dict, out_root, *,
                    only_shapes=None, only_families=None, force: bool = False):
    """Samples still to run, grouped by shape_id (plan order)."""
    grouped: dict[str, list[dict]] = {}
    for row in plan["samples"]:
        grouped.setdefault(row["shape_id"], []).append(row)
    out = []
    for sh in _shape_filter(plan["shapes"], only_shapes, only_families):
        pend = pending_for_shape(sh, grouped.get(sh["shape_id"], []), state,
                                 out_root, force=force)
        if pend:
            out.append((sh, pend))
    return out


# ------------------------------------------------------------ main loop

def run_plan(
    plan: dict,
    out_root,
    work,
    *,
    repo=REPO,
    procs: int = 16,
    generator_version: str = "dev",
    only_shapes=None,
    only_families=None,
    limit: int | None = None,
    force: bool = False,
    dry_run: bool = False,
    log=print,
) -> dict:
    """Execute (or dry-run) a plan; returns a summary dict."""
    out_root = Path(out_root)
    work = Path(work)
    state_path = work / "state.json"
    state = load_state(state_path)
    settings = plan.get("settings", {})
    iters = int(settings.get("iters", P.DEFAULT_ITERS))
    omega_ref = settings.get("omega_ref")
    py = sys.executable
    runs = [s for s in (_shape_filter(plan["shapes"], only_shapes,
                                      only_families))]
    summary = {"planned": 0, "skipped": 0, "done": 0, "failed": 0,
               "meshes_built": 0, "meshes_cached": 0}

    grouped: dict[str, list[dict]] = {}
    for row in plan["samples"]:
        grouped.setdefault(row["shape_id"], []).append(row)

    budget = None if limit is None else int(limit)
    stop = False
    for sh in runs:
        rows = grouped.get(sh["shape_id"], [])
        pending = pending_for_shape(sh, rows, state, out_root, force=force)
        summary["skipped"] += len(rows) - len(pending)
        summary["planned"] += len(pending)
        if not pending:
            continue
        if budget is not None and budget <= 0:
            stop = True
            break
        ply = shape_ply_path(sh, out_root, repo)
        mesh_dir = mesh_case_dir_for(work, sh["shape_id"])
        if dry_run:
            would_build_mesh = force or not mesh_ready(mesh_dir, sh)
            log(f"[dry-run] shape {sh['shape_id']} family={sh['family']} "
                f"ply={ply} pending={len(pending)} "
                f"mesh={'build' if would_build_mesh else 'cached'}")
            if would_build_mesh:
                ref = pending[0]
                mcase = mesh_dir
                log("  " + " ".join(make_case_cmd(
                    py, repo, sh, ref, mcase, procs=procs, iters=iters,
                    omega_ref=omega_ref, ply_path=ply)))
                log("  " + " ".join(mesh_only_cmd(repo, mcase)))
            for row in pending:
                key = sample_key(sh["shape_id"], row["azimuth_deg"],
                                 row["wind_speed_mps"])
                cdir = case_dir_for(work, key)
                log(f"  sample {key}")
                log("    " + " ".join(make_case_cmd(
                    py, repo, sh, row, cdir, procs=procs, iters=iters,
                    omega_ref=omega_ref, ply_path=ply)))
                log("    " + " ".join(solve_cmd(repo, cdir, mesh_dir)))
                log("    " + " ".join(postprocess_cmd(py, repo, cdir)))
            continue

        # ---- real run: materialize the PLY
        if sh["kind"] == "procedural" and not ply.exists():
            S.write_shape(sh["family"], sh["params"], ply)
        if not ply.exists():
            msg = f"missing geometry PLY {ply}"
            log(f"! shape {sh['shape_id']}: {msg} — skipping")
            for row in pending:
                key = sample_key(sh["shape_id"], row["azimuth_deg"],
                                 row["wind_speed_mps"])
                state["samples"][key] = {
                    "status": "failed", "shape_id": sh["shape_id"],
                    "azimuth_deg": row["azimuth_deg"],
                    "wind_speed_mps": row["wind_speed_mps"], "error": msg,
                }
            save_state(state_path, state)
            summary["failed"] += len(pending)
            continue

        # ---- mesh once per shape
        logs = logs_dir_for(work)
        if force and mesh_dir.exists():
            shutil.rmtree(mesh_dir)
        if not mesh_ready(mesh_dir, sh):
            if mesh_dir.exists():
                shutil.rmtree(mesh_dir)
            # make_case.py creates the case directory (it refuses an existing
            # one), so do NOT pre-create mesh_dir here.
            ref = pending[0]
            t0 = time.time()
            log(f"[mesh] {sh['shape_id']} ({sh['family']}) — building")
            rc = _run_cmd(
                make_case_cmd(py, repo, sh, ref, mesh_dir, procs=procs,
                              iters=iters, omega_ref=omega_ref, ply_path=ply),
                logs / f"{sh['shape_id']}.mesh.make_case.log", repo,
            )
            if rc == 0:
                rc = _run_cmd(mesh_only_cmd(repo, mesh_dir),
                              logs / f"{sh['shape_id']}.mesh.log", repo)
            dt = time.time() - t0
            if rc != 0 or not mesh_ready(mesh_dir):
                state["meshes"][sh["shape_id"]] = {
                    "status": "failed", "exit_code": rc, "seconds": round(dt, 2),
                    "error": "mesh build failed",
                }
                save_state(state_path, state)
                summary["failed"] += len(pending)
                log(f"! mesh FAILED for {sh['shape_id']} (rc={rc}, {dt:.0f}s) "
                    f"— see {logs}")
                continue
            state["meshes"][sh["shape_id"]] = {
                "status": "done", "seconds": round(dt, 2),
                "cells": _cells_of(mesh_dir),
            }
            save_state(state_path, state)
            summary["meshes_built"] += 1
            log(f"[mesh] {sh['shape_id']} built in {dt:.0f}s "
                f"cells={state['meshes'][sh['shape_id']]['cells']}")
        else:
            summary["meshes_cached"] += 1

        # ---- solve samples
        for row in pending:
            if budget is not None and budget <= 0:
                stop = True
                break
            budget = None if budget is None else budget - 1
            key = sample_key(sh["shape_id"], row["azimuth_deg"],
                             row["wind_speed_mps"])
            cdir = case_dir_for(work, key)
            if cdir.exists():
                shutil.rmtree(cdir)
            # make_case.py creates cdir (refuses an existing one).
            t0 = time.time()
            log(f"[solve] {key}")
            rc_mk = _run_cmd(
                make_case_cmd(py, repo, sh, row, cdir, procs=procs,
                              iters=iters, omega_ref=omega_ref, ply_path=ply),
                logs / f"{key}.make_case.log", repo,
            )
            rc_solve = None
            rc_post = None
            error = None
            if rc_mk != 0:
                error = f"make_case failed rc={rc_mk}"
            else:
                rc_solve = _run_cmd(solve_cmd(repo, cdir, mesh_dir),
                                    logs / f"{key}.solve.log", repo)
                if rc_solve == 0:
                    rc_post = _run_cmd(postprocess_cmd(py, repo, cdir),
                                       logs / f"{key}.post.log", repo)
            entry = {
                "shape_id": sh["shape_id"],
                "azimuth_deg": float(row["azimuth_deg"]),
                "wind_speed_mps": float(row["wind_speed_mps"]),
                "make_case_rc": rc_mk,
                "solve_rc": rc_solve,
                "post_rc": rc_post,
            }
            if error is None:
                try:
                    sid, meta = E.export_sample(
                        cdir, out_root, sh["shape_id"], sh["family"],
                        shape_params=sh["params"],
                        solver_exit_code=rc_solve,
                        generator_version=generator_version,
                        source_case_key=key,
                    )
                    qa = meta.get("qa", {})
                    entry.update({
                        "status": "done",
                        "sample_id": sid,
                        "qa_status": qa.get("status"),
                        "qa_reasons": qa.get("reasons", []),
                    })
                except Exception as exc:  # noqa: BLE001 - logged per sample
                    error = f"{type(exc).__name__}: {exc}"
            dt = time.time() - t0
            entry["seconds"] = round(dt, 2)
            if error is not None:
                entry["status"] = "failed"
                entry["error"] = error
                summary["failed"] += 1
            else:
                summary["done"] += 1
            state["samples"][key] = entry
            save_state(state_path, state)
            if error is not None:
                log(f"  FAILED ({dt:.0f}s) {error}")
            else:
                log(f"  done {entry['sample_id']} qa={entry.get('qa_status')} "
                    f"({dt:.0f}s)")
        if stop:
            break

    summary["pending_after"] = sum(
        len(pending_for_shape(sh, grouped.get(sh["shape_id"], []), state,
                              out_root))
        for sh in _shape_filter(plan["shapes"], only_shapes, only_families)
    )
    return summary


def _cells_of(mesh_dir) -> int | None:
    try:
        mq = json.loads((Path(mesh_dir) / "mesh_quality.json").read_text())
        return int(mq["cells"])
    except Exception:  # noqa: BLE001
        return None


def _git_version(repo) -> str:
    try:
        out = subprocess.run(
            ["git", "-C", str(repo), "rev-parse", "--short", "HEAD"],
            capture_output=True, text=True, timeout=10,
        )
        v = out.stdout.strip()
        return v or "dev"
    except Exception:  # noqa: BLE001
        return "dev"


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    ap.add_argument("--plan", type=Path,
                    default=REPO / "data" / "dataset" / "wcc-aero-v1" / "plan.json")
    ap.add_argument("--out", type=Path,
                    default=REPO / "data" / "dataset" / "wcc-aero-v1")
    ap.add_argument("--work", type=Path, default=REPO / "data" / "cases" / "dataset")
    ap.add_argument("--repo", type=Path, default=REPO)
    ap.add_argument("--procs", type=int, default=16)
    ap.add_argument("--only-shape", action="append", default=None)
    ap.add_argument("--only-family", action="append", default=None)
    ap.add_argument("--limit", type=int, default=None,
                    help="run at most N pending samples this invocation")
    ap.add_argument("--force", action="store_true",
                    help="ignore resume state / cached meshes and rebuild")
    ap.add_argument("--dry-run", action="store_true",
                    help="print the actions without running anything")
    ap.add_argument("--generator-version", default=None,
                    help="dataset generator version tag (default: git short sha)")
    args = ap.parse_args(argv)

    plan = P.load_plan(args.plan)
    gen = args.generator_version or _git_version(args.repo)
    summary = run_plan(
        plan, args.out, args.work, repo=args.repo, procs=args.procs,
        generator_version=gen, only_shapes=set(args.only_shape) if args.only_shape else None,
        only_families=set(args.only_family) if args.only_family else None,
        limit=args.limit, force=args.force, dry_run=args.dry_run,
    )
    print("summary: " + json.dumps(summary, sort_keys=True))
    return 0 if summary["failed"] == 0 else 1


if __name__ == "__main__":
    sys.exit(main())
