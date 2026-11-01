#!/usr/bin/env python3
"""Batch driver: pre-bake the tower wind-comfort case matrix.

Runs make_case.py (prepare) + run_case.sh (solve + convert) for each case in
the matrix, skipping any case whose <key>.npz is already in the cache —
resume-safe: kill mid-batch, re-run, and it picks up where it left off.

Mesh reuse (P2.0): the wake refinement box is now direction-independent, so
ONE snapped mesh serves every azimuth. The first non-skipped case runs
snappyHexMesh (the "seed"); the rest pass run_case.sh --mesh-from <seed> and
skip the (expensive) snap. Pass --mesh-source DIR to reuse an existing mesh and
never re-snap (e.g. on resume after a kill).

Matrix (locked, PHASE-2.md): tower_smooth, el=0, az in {0..315 step 45},
speed in {5,10,15} m/s -> 24 cases. First pass at --iters 500; supersede in
place at --iters 1500 --min-iters 1500 (the key doesn't depend on the
iteration count, so a re-bake overwrites the same <key>.npz).

Usage:
  .venv/bin/python scripts/prebake.py --dry-run
  .venv/bin/python scripts/prebake.py --azs 0,90,180 --speeds 10 --iters 500   # pilot
  .venv/bin/python scripts/prebake.py --iters 500                              # full 500 pass
  .venv/bin/python scripts/prebake.py --iters 1500 --min-iters 1500            # supersede
"""
from __future__ import annotations

import argparse
import json
import shutil
import subprocess
import sys
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path

REPO = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(REPO / "scripts"))
import convert_building_cfd as cfd  # noqa: E402  (cache_key / _fmt_num)

DEFAULT_CACHE = REPO / "data" / "building_cache"
DEFAULT_CASES_ROOT = Path.home() / "wind-comfort" / "cases" / "tower_prebake"
STATE_PATH = REPO / "data" / "prebake_state.json"

DEFAULT_AZS = (0.0, 45.0, 90.0, 135.0, 180.0, 225.0, 270.0, 315.0)
DEFAULT_SPEEDS = (5.0, 10.0, 15.0)


# ---------------------------------------------------------------------- model


@dataclass(frozen=True)
class Case:
    building: str
    facade: str
    speed: float
    az: float
    el: float
    float_height: float = 0.0

    @property
    def key(self) -> str:
        return case_key(self.building, self.facade, self.speed, self.az,
                        self.el, self.float_height)

    @property
    def name(self) -> str:
        return case_name(self.building, self.facade, self.speed, self.az,
                         self.el, self.float_height)


def case_key(building: str, facade: str, speed: float, az: float, el: float,
             float_height: float = 0.0) -> str:
    """16-char cache key. Built from cfd.app_state_for — the SAME helper
    run_case.sh and convert_building_cfd use, so the recipe can't drift
    (asserted in tests against the baked dc799…/a259… keys)."""
    azs, els = cfd._fmt_num(az), cfd._fmt_num(el)
    return cfd.cache_key(cfd.app_state_for(
        speed=speed, wind_direction=f"az={azs};el={els}",
        building_config=f"{building}_{facade}", float_height=float_height))


def case_name(building: str, facade: str, speed: float, az: float, el: float,
              float_height: float = 0.0) -> str:
    """Human-readable case dir name (matches the on-disk convention, e.g.
    tower_smooth_10_270_0; a float appends _float<h>)."""
    s = (f"{building}_{facade}_{cfd._fmt_num(speed)}"
         f"_{cfd._fmt_num(az)}_{cfd._fmt_num(el)}")
    if float_height > 0:
        s += f"_float{cfd._fmt_num(float_height)}"
    return s


def build_matrix(building: str = "tower", facade: str = "smooth", el: float = 0.0,
                 azs=DEFAULT_AZS, speeds=DEFAULT_SPEEDS) -> list[Case]:
    """Enumerate the bake matrix (pure). Order: az-major, then speed."""
    return [Case(building, facade, speed, az, el) for az in azs for speed in speeds]


# ----------------------------------------------------------------- selection


def classify(cases: list[Case], cache_dir: Path, min_iters: int = 0):
    """Split into (to_run, skipped). A case is skipped only when BOTH its
    <key>.npz AND <key>.json sidecar exist — convert writes the npz then the
    sidecar, so an npz without its sidecar is a kill mid-write and must be
    re-run, not skipped — AND (min_iters==0 or the sidecar reports >= min_iters
    iterations)."""
    runs, skipped = [], []
    for c in cases:
        complete = (cache_dir / f"{c.key}.npz").exists() and \
                   (cache_dir / f"{c.key}.json").exists()
        if not complete:
            runs.append(c)
        elif min_iters > 0 and case_iters(cache_dir, c.key) < min_iters:
            runs.append(c)  # baked but under-converged for this target
        else:
            skipped.append(c)
    return runs, skipped


def case_iters(cache_dir: Path, key: str) -> int:
    """iterations_total recorded in the sidecar (0 if absent or unreadable)."""
    sidecar = cache_dir / f"{key}.json"
    if not sidecar.exists():
        return 0
    try:
        data = json.loads(sidecar.read_text())
        forces = data.get("forces") if isinstance(data, dict) else None
        if not isinstance(forces, dict):
            return 0
        return int(forces.get("iterations_total", 0))
    except (ValueError, json.JSONDecodeError, TypeError, AttributeError):
        return 0


def resolve_mesh(runs: list[Case], cases_root: Path,
                 explicit_source: str | None) -> tuple[Path | None, Case | None]:
    """Return (mesh_source_dir, seed_case).

    explicit_source wins (reuse it, never re-snap; seed is None). Otherwise the
    first to-run case is the inline seed (it snaps) and the rest reuse its mesh.
    Nothing to run -> (None, None).
    """
    if explicit_source:
        return Path(explicit_source).expanduser(), None
    if not runs:
        return None, None
    return cases_root / runs[0].name, runs[0]


def mesh_source_ok(mesh_source: Path | None, runs: list[Case],
                   cases_root: Path, seed: Case | None = None) -> str | None:
    """Validate --mesh-source before the loop (return an error string, or None
    if safe). Guards the one-mesh-serves-all reuse: the source must exist, carry
    a snapped mesh, and must NOT be a case this run is about to rebuild — that
    case's stale dir is rmtree'd before re-running, which would delete the very
    polyMesh every later case copies. Bites on supersede: --min-iters puts a
    low-iter baked case back into `runs` while it is still the mesh source.

    The `seed` is exempt: with no explicit --mesh-source, resolve_mesh points
    mesh_source at the inline seed (runs[0]), which snaps FIRST and thereby
    *creates* the shared mesh rather than copying one — safe by construction."""
    if mesh_source is None:
        return None
    if not mesh_source.exists():
        return f"mesh-source {mesh_source} does not exist"
    subdirs = ("constant",) + tuple(p.name for p in mesh_source.glob("[0-9]*"))
    if not any((mesh_source / sub / "polyMesh").is_dir() for sub in subdirs):
        return (f"mesh-source {mesh_source} has no snapped mesh "
                f"(no constant/polyMesh or <time>/polyMesh)")
    src = mesh_source.resolve()
    for c in runs:
        if c is seed:
            continue
        if (cases_root / c.name).resolve() == src:
            return (f"mesh-source {mesh_source} is itself a case in this run "
                    f"({c.name}); rebuilding it would delete the shared mesh "
                    f"mid-batch — point --mesh-source at a case NOT being re-run, "
                    f"or drop it to snap a fresh seed")
    return None


def assert_single_mesh(cases: list[Case]) -> None:
    """Raise ValueError unless every case shares one (building, facade, float
    height) — the precondition for reusing a single snapped mesh via --mesh-from
    (a float case on the on-ground mesh would solve without error but write a
    physically wrong cache entry). build_matrix guarantees this; the check pins
    it for callers that build Case lists by hand (Phase 5 float showcase)."""
    sigs = {(c.building, c.facade, c.float_height) for c in cases}
    if len(sigs) > 1:
        raise ValueError(
            f"one snapped mesh per batch; got (building, facade, float_height) = "
            f"{sorted(sigs)}")


# ------------------------------------------------------------------- drivers


def prepare_case(case_dir: Path, c: Case, iters: int, procs: int) -> int:
    cmd = [
        sys.executable, str(REPO / "scripts" / "make_case.py"),
        "--case-dir", str(case_dir),
        "--building", c.building, "--facade", c.facade,
        "--speed", str(c.speed), "--az", str(c.az), "--el", str(c.el),
        "--iters", str(iters), "--procs", str(procs),
    ]
    if c.float_height > 0:
        cmd += ["--float", str(c.float_height)]
    print("  $ " + " ".join(cmd))
    return subprocess.call(cmd)


def run_case(case_dir: Path, cache_dir: Path, mesh_from: Path | None) -> int:
    # Invoke via `bash <script>`, not by direct exec: run_case.sh is committed
    # without the exec bit, so a fresh clone's direct-exec path raises
    # PermissionError — which the `!= 0` return-code checks cannot catch.
    cmd = ["bash", str(REPO / "scripts" / "run_case.sh"), str(case_dir),
           "--cache-dir", str(cache_dir)]
    if mesh_from is not None:
        cmd += ["--mesh-from", str(mesh_from)]
    print("  $ " + " ".join(cmd))
    return subprocess.call(cmd)


def write_state(path: Path, iters: int, procs: int, mesh_source: Path | None,
                cases: list[Case], status: dict[str, str]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    payload = {
        "generated": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "iters": iters,
        "procs": procs,
        "mesh_source": str(mesh_source) if mesh_source else None,
        "cases": [
            {"name": c.name, "key": c.key, "az": c.az, "speed": c.speed,
             "status": status.get(c.name, "pending")}
            for c in cases
        ],
    }
    path.write_text(json.dumps(payload, indent=2) + "\n")


# --------------------------------------------------------------------- main


def main(argv: list[str] | None = None) -> int:
    def parse_list(s: str, cast) -> tuple:
        return tuple(cast(x) for x in s.split(",") if x.strip())

    ap = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--building", default="tower")
    ap.add_argument("--facade", default="smooth")
    ap.add_argument("--el", type=float, default=0.0)
    ap.add_argument("--azs", default=",".join(str(int(a)) for a in DEFAULT_AZS))
    ap.add_argument("--speeds", default=",".join(str(int(s)) for s in DEFAULT_SPEEDS))
    ap.add_argument("--iters", type=int, default=500)
    ap.add_argument("--procs", type=int, default=16)
    ap.add_argument("--min-iters", type=int, default=0,
                    help="re-run a baked case if its sidecar reports fewer "
                         "iterations than this (0 = skip any existing key); "
                         "use 1500 to supersede the 500-iter first pass")
    ap.add_argument("--cache-dir", default=str(DEFAULT_CACHE))
    ap.add_argument("--cases-root", default=str(DEFAULT_CASES_ROOT))
    ap.add_argument("--mesh-source", default=None,
                    help="reuse an existing snapped-mesh dir (skip all snappy runs)")
    ap.add_argument("--state", default=str(STATE_PATH))
    ap.add_argument("--dry-run", action="store_true")
    args = ap.parse_args(argv)

    azs = parse_list(args.azs, float)
    speeds = parse_list(args.speeds, float)
    if not azs:
        ap.error(f"--azs parsed to an empty list ({args.azs!r}); e.g. 0,45,90")
    if not speeds:
        ap.error(f"--speeds parsed to an empty list ({args.speeds!r}); e.g. 5,10,15")
    cases = build_matrix(args.building, args.facade, args.el, azs, speeds)
    try:
        assert_single_mesh(cases)
    except ValueError as e:
        ap.error(str(e))
    cache_dir = Path(args.cache_dir).expanduser()
    cases_root = Path(args.cases_root).expanduser()
    state_path = Path(args.state).expanduser()

    runs, skipped = classify(cases, cache_dir, args.min_iters)
    mesh_source, seed = resolve_mesh(runs, cases_root, args.mesh_source)
    err = mesh_source_ok(mesh_source, runs, cases_root, seed)
    if err:
        ap.error(err)

    print(f"matrix: {len(cases)} cases  (skip {len(skipped)}, run {len(runs)})  "
          f"iters={args.iters}  procs={args.procs}")
    print(f"cache-dir : {cache_dir}")
    print(f"cases-root: {cases_root}")
    print(f"mesh-source: {mesh_source or '(none — nothing to run)'}"
          + ("  [seed]" if seed is not None else ""))
    for c in cases:
        tag = "skip" if c in skipped else "run "
        mark = "  <== SEED (snappy)" if c is seed else ""
        print(f"  [{tag}] {c.name:28} key={c.key}  az={c.az:g} speed={c.speed:g}{mark}")

    if args.dry_run:
        print("\n(dry run — nothing executed)")
        return 0
    if not runs:
        print("\nall cases already baked — nothing to do")
        write_state(state_path, args.iters, args.procs, mesh_source, cases,
                    {c.name: "skipped" for c in cases})
        return 0

    cases_root.mkdir(parents=True, exist_ok=True)
    status = {c.name: "skipped" for c in skipped}
    write_state(state_path, args.iters, args.procs, mesh_source, cases, status)

    total = len(cases)
    for i, c in enumerate(cases):
        if c in skipped:
            print(f"\n[{i + 1}/{total}] SKIP {c.name}  (key {c.key} baked)")
            continue
        case_dir = cases_root / c.name
        if case_dir.exists():  # a killed run left a partial (no npz) -> redo
            print(f"\n[{i + 1}/{total}] RUN  {c.name}  (cleaning stale partial)")
            shutil.rmtree(case_dir)
        else:
            print(f"\n[{i + 1}/{total}] RUN  {c.name}  key={c.key}  "
                  f"az={c.az:g} speed={c.speed:g}")
        is_seed = c is seed
        mesh_from = None if is_seed else mesh_source
        tag = "(seed: snappyHexMesh)" if is_seed else f"(mesh-from {Path(mesh_from).name})"
        print(f"  {tag}")

        status[c.name] = "running"
        write_state(state_path, args.iters, args.procs, mesh_source, cases, status)

        if prepare_case(case_dir, c, args.iters, args.procs) != 0:
            status[c.name] = "failed"
        elif run_case(case_dir, cache_dir, mesh_from) != 0:
            status[c.name] = "failed"
        elif (cache_dir / f"{c.key}.npz").exists():
            status[c.name] = "ran"
        else:
            status[c.name] = "failed"
        write_state(state_path, args.iters, args.procs, mesh_source, cases, status)

        if status[c.name] != "ran":
            print("\n  FAILED — stopping. Fix the cause and re-run to resume "
                  "(baked cases are skipped).")
            return 1

    print(f"\nbatch complete: {len(runs)} run, {len(skipped)} skipped")
    return 0


if __name__ == "__main__":
    sys.exit(main())
