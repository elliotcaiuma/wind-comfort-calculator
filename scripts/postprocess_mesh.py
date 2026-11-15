#!/usr/bin/env python3
"""Extract the refined building surface + stats from a snapped OpenFOAM mesh.

Phase 7 S2: after run_case.sh snaps + promotes the mesh, the building's surface
is the `bldg` wall patch (any `wall`-type patch that isn't `ground`). This tool
fans that patch's faces into triangles, writes them as an ASCII PLY (the same
format the viewer's `parseBuildingPly` reads — raw FOAM z-up coordinates, no
three.js remap here), and emits a small JSON sidecar with the mesh quality
stats + the cell-size recipe. The SETUP mesh preview draws the PLY as a
surface wireframe and shows the sidecar's numbers.

Reuses the same OpenFOAM file readers as sample_grid.py so the mesh format
parsing can't drift between the two consumers.

Usage:
  python3 scripts/postprocess_mesh.py --case CASE_DIR --key KEY [--out-dir DIR]
  # writes <out-dir>/mesh_<key>.ply + mesh_<key>.json
"""
from __future__ import annotations

import argparse
import json
import re
import sys
from datetime import datetime, timezone
from pathlib import Path

import sample_grid  # sibling: _read_points / _read_faces / _strip_comments

_PATCH_RE = re.compile(r"\b([A-Za-z0-9_]+)\s*\{\s*(.*?)\s*\}", re.DOTALL)
# The per-method build label (8B), keyed off case_info.json's `mesh_method`
# (written by make_case.py). A case built before the method existed (no
# mesh_method key) reads as the snappy default.
_METHOD_LABELS = {
    "snappy": "snappyHexMesh (refined)",
    "polyhedral": "snappyHexMesh + polyDualMesh (polyhedral)",
}


def read_patch_faces(boundary_path: Path) -> dict[str, dict]:
    """Map patch name -> {type, nFaces, startFace} from the polyMesh boundary
    file. The FoamFile header block has no `type`/`nFaces`/`startFace`, so it is
    skipped naturally. Returns {} for a boundary file with no patch list."""
    text = sample_grid._strip_comments(boundary_path.read_text())
    patches: dict[str, dict] = {}
    for name, body in _PATCH_RE.findall(text):
        typ = re.search(r"\btype\s+(\w+)\s*;", body)
        nf = re.search(r"\bnFaces\s+(\d+)\s*;", body)
        sf = re.search(r"\bstartFace\s+(\d+)\s*;", body)
        if typ and nf and sf:
            patches[name] = {
                "type": typ.group(1),
                "nFaces": int(nf.group(1)),
                "startFace": int(sf.group(1)),
            }
    return patches


def building_face_ids(patches: dict[str, dict]) -> list[int]:
    """The face indices of the building surface — every `wall` patch that isn't
    the ground. The building is the only non-ground wall in the template."""
    ids: list[int] = []
    for name, p in patches.items():
        if p["type"] == "wall" and name != "ground":
            ids.extend(range(p["startFace"], p["startFace"] + p["nFaces"]))
    return ids


def fan_triangles(offsets, flat, face_ids):
    """Fan-triangulate the selected faces -> a flat list of triangle vertex
    ids, plus the de-duplicated point indices they reference."""
    tri: list[tuple[int, int, int]] = []
    used: set[int] = set()
    for f in face_ids:
        verts = flat[offsets[f] : offsets[f + 1]]
        if len(verts) < 3:
            continue  # a degenerate 1/2-point face has no area to show
        v0 = int(verts[0])
        for i in range(1, len(verts) - 1):
            a, b = int(verts[i]), int(verts[i + 1])
            tri.append((v0, a, b))
            used.update((v0, a, b))
    return tri, used


def write_ply(points, tri, used, out_path: Path) -> None:
    """Write an ASCII PLY (vertex + face elements). `points` is the (n,3) array
    of FOAM coordinates; `tri` the fan-triangulated faces; `used` the point ids
    they reference (de-duplicated)."""
    remap = {old: i for i, old in enumerate(sorted(used))}
    lines = [
        "ply",
        "format ascii 1.0",
        "comment building surface (snappyHexMesh wall patch)",
        f"element vertex {len(remap)}",
        "property float x",
        "property float y",
        "property float z",
        f"element face {len(tri)}",
        "property list uchar int vertex_indices",
        "end_header",
    ]
    for old in sorted(used):
        x, y, z = points[old]
        lines.append(f"{x:.9g} {y:.9g} {z:.9g}")
    for a, b, c in tri:
        lines.append(f"3 {remap[a]} {remap[b]} {remap[c]}")
    out_path.write_text("\n".join(lines) + "\n")


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(
        description="Extract the refined building surface + stats from a snapped mesh."
    )
    ap.add_argument("--case", type=Path, required=True,
                    help="the case dir (constant/polyMesh + case_info.json + mesh_quality.json)")
    ap.add_argument("--key", required=True, help="the 16-hex mesh key (names the outputs)")
    ap.add_argument("--out-dir", type=Path, help="output dir (default: the case dir)")
    args = ap.parse_args(argv)

    poly = args.case / "constant" / "polyMesh"
    if not poly.is_dir():
        sys.exit(f"no snapped mesh at {poly} — run snappyHexMesh first")

    points = sample_grid._read_points(poly / "points")
    offsets, flat = sample_grid._read_faces(poly / "faces")
    patches = read_patch_faces(poly / "boundary")
    face_ids = building_face_ids(patches)
    if not face_ids:
        sys.exit("no building wall patch (type wall, not `ground`) in the boundary")
    tri, used = fan_triangles(offsets, flat, face_ids)
    if not tri:
        sys.exit("building patch has no triangulable faces")

    # stats: the quality block (check_mesh.py) + the cell-size recipe from
    # case_info.json (base_cell / build_level — the recipe the estimate mirrors).
    quality = json.loads((args.case / "mesh_quality.json").read_text())
    info = json.loads((args.case / "case_info.json").read_text())
    base = float(info["base_cell"])
    level = int(info["build_level"])
    # per-zone cells (Phase 7 S6) — make_case.py stores wake_cell / surface_cell;
    # fall back to the pre-S6 recipe (wake = base/2, surface = base/2^level) for
    # a case built before those fields existed.
    wake = float(info.get("wake_cell", base / 2.0))
    surface = float(info.get("surface_cell", base / (2.0 ** level)))
    method = _METHOD_LABELS.get(info.get("mesh_method"), _METHOD_LABELS["snappy"])

    sidecar = {
        **quality,
        "key": args.key,
        "method": method,
        "base": base,
        "wake": wake,
        "surface": surface,
        "created": datetime.now(timezone.utc).isoformat(),
    }

    out_dir = args.out_dir or args.case
    out_dir.mkdir(parents=True, exist_ok=True)
    write_ply(points, tri, used, out_dir / f"mesh_{args.key}.ply")
    (out_dir / f"mesh_{args.key}.json").write_text(
        json.dumps(sidecar, indent=2) + "\n"
    )

    print(
        f"building surface: {len(tri)} triangles, "
        f"{sidecar.get('cells', '?')} cells, "
        f"base {base} / wake {wake} / surface {surface} m"
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
