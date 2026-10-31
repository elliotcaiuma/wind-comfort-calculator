#!/usr/bin/env python3
"""Parse OpenFOAM checkMesh output into a mesh-quality sidecar block.

The build pipeline (run_case.sh step 3) already runs checkMesh for the
cell-count guard; this tool reuses that output (or runs checkMesh itself) and
extracts the quality stats into mesh_quality.json — the block the converter
merges into the cache sidecar (convert_building_cfd.py --mesh-quality) and
stage_public.py carries into the manifest, which the viewer's metrics panel
reads.

checkMesh does NOT report per-face y+ (a boundary-layer metric that needs a
solved field), so the block is a cell/face-quality summary only.

Usage:
  python3 scripts/check_mesh.py --case CASE_DIR [--output FILE]
                                [--checkmesh-log FILE] [--foam-env PATH]
  # --checkmesh-log parses the given file directly (no OpenFOAM run).
"""
from __future__ import annotations

import argparse
import json
import re
import subprocess
import sys
from pathlib import Path

REPO = Path(__file__).resolve().parents[1]

# Numeric token: integers, decimals, and scientific notation (e.g. 7.56001e+06,
# 3.92825e-16). Stops at a sentence period, so "Min volume = 0.04472." yields
# 0.04472, not 0.04472.
N = r"[-+]?\d*\.?\d+(?:[eE][-+]?\d+)?"

# (json key, regex, value kind). Scanned top-to-bottom; a later line overwrites
# an earlier one, so the LAST match wins — checkMesh prints one stats block per
# time dir and the newest mesh (the one the solver runs on) is printed last.
_STATS: list[tuple[str, re.Pattern[str], type]] = [
    ("points", re.compile(rf"^\s*points:\s+({N})"), int),
    ("internal_faces", re.compile(rf"^\s*internal faces:\s+({N})"), int),
    ("faces", re.compile(rf"^\s*faces:\s+({N})"), int),
    ("cells", re.compile(rf"^\s*cells:\s+({N})"), int),
    ("boundary_patches", re.compile(rf"^\s*boundary patches:\s+({N})"), int),
    ("faces_per_cell", re.compile(rf"^\s*faces per cell:\s+({N})"), float),
    ("hexahedra", re.compile(rf"^\s*hexahedra:\s+({N})"), int),
    ("polyhedra", re.compile(rf"^\s*polyhedra:\s+({N})"), int),
    ("min_face_area", re.compile(rf"Minimum face area = ({N})"), float),
    ("max_face_area", re.compile(rf"Maximum face area = ({N})"), float),
    ("min_volume", re.compile(rf"Min volume = ({N})"), float),
    ("max_volume", re.compile(rf"Max volume = ({N})"), float),
    ("total_volume", re.compile(rf"Total volume = ({N})"), float),
    ("max_cell_openness", re.compile(rf"Max cell openness = ({N})"), float),
    ("max_aspect_ratio", re.compile(rf"Max aspect ratio = ({N})"), float),
    ("max_skewness", re.compile(rf"Max skewness = ({N})"), float),
]
_NONORTH = re.compile(rf"Mesh non-orthogonality Max: ({N}) average: ({N})")
_VERDICT = re.compile(r"Mesh (?:OK|broken)\.")


def parse_checkmesh(text: str) -> dict:
    """Parse checkMesh stdout into the mesh_quality block. Returns {} when no
    stats are found (the caller decides whether that is an error)."""
    out: dict = {}
    for line in text.splitlines():
        for key, rx, kind in _STATS:
            m = rx.search(line)
            if m:
                out[key] = kind(m.group(1))
        mo = _NONORTH.search(line)
        if mo:
            out["max_non_orthogonality"] = float(mo.group(1))
            out["avg_non_orthogonality"] = float(mo.group(2))
    verdicts = _VERDICT.findall(text)
    if verdicts:
        out["mesh_ok"] = verdicts[-1].strip() == "Mesh OK."
    return out


def _run_checkmesh(case: Path, foam_env: Path) -> str:
    """Run checkMesh in the case dir (via foam_env.sh) and return its output.
    checkMesh normally prints to stdout; fall back to stderr if that is where
    the stats landed."""
    r = subprocess.run(
        ["bash", str(foam_env), "checkMesh"],
        cwd=str(case), capture_output=True, text=True,
    )
    out, err = r.stdout or "", r.stderr or ""
    return out if "cells:" in out else (err if "cells:" in err else out + err)


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(
        description="Parse checkMesh output into a mesh-quality sidecar block."
    )
    ap.add_argument("--case", type=Path, required=True,
                    help="case dir (checkMesh cwd + default output location)")
    ap.add_argument("--checkmesh-log", type=Path,
                    help="parse this file instead of running checkMesh (no OpenFOAM)")
    ap.add_argument("--output", type=Path,
                    help="output path (default <case>/mesh_quality.json)")
    ap.add_argument("--foam-env", type=Path, default=REPO / "scripts" / "foam_env.sh")
    args = ap.parse_args(argv)

    if args.checkmesh_log:
        if not args.checkmesh_log.exists():
            sys.exit(f"--checkmesh-log not found: {args.checkmesh_log}")
        text = args.checkmesh_log.read_text()
    else:
        text = _run_checkmesh(args.case, args.foam_env)

    q = parse_checkmesh(text)
    if "cells" not in q:
        sys.exit("could not parse a mesh stats block from checkMesh output")

    out = args.output or (args.case / "mesh_quality.json")
    out.write_text(json.dumps(q, indent=2) + "\n")

    print(f"mesh quality ({'OK' if q.get('mesh_ok') else 'BROKEN'}):")
    for k in ("cells", "faces", "points", "max_skewness",
              "max_non_orthogonality", "max_aspect_ratio"):
        if k in q:
            print(f"  {k}: {q[k]}")
    print(f"wrote {out}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
