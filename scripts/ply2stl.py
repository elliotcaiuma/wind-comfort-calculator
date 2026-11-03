#!/usr/bin/env python3
"""Convert the simple binary PLYs from generate_building_ply.py to binary STL.

snappyHexMesh reads STL triSurfaces rock-solid; PLY triSurface support has
version-dependent quirks, so make_case.py always hands the building to snappy
as STL. The PLY remains the canonical mesh artifact; the STL is a derived,
regenerable copy (constant/triSurface/bldg.stl inside each case).

Usage:
    python3 scripts/ply2stl.py in.ply out.stl
"""
from __future__ import annotations

import struct
import sys
from pathlib import Path


def read_simple_ply(path: Path):
    """Parse the simple binary PLY written by generate_building_ply.py.

    Returns (verts: list of (x, y, z) tuples, faces: list of 3-tuples).
    """
    with open(path, "rb") as f:
        data = f.read()
    lines: list[str] = []
    i = 0
    while True:
        j = data.index(b"\n", i)
        lines.append(data[i:j].decode("ascii"))
        i = j + 1
        if lines[-1] == "end_header":
            break
    nv = nf = None
    for line in lines:
        parts = line.split()
        if parts[0] == "element" and parts[1] == "vertex":
            nv = int(parts[2])
        elif parts[0] == "element" and parts[1] == "face":
            nf = int(parts[2])
    if nv is None or nf is None:
        raise ValueError(f"not a simple vertex/face PLY: {path}")
    verts = [struct.unpack_from("<3f", data, i + 12 * r) for r in range(nv)]
    off = i + 12 * nv
    faces = []
    for _ in range(nf):
        if data[off] != 3:
            raise ValueError(f"expected triangle faces in {path}")
        faces.append(struct.unpack_from("<3i", data, off + 1))
        off += 13
    if off != len(data):
        raise ValueError(f"trailing garbage in {path}")
    return verts, faces


def write_stl(verts, faces, stl_path) -> int:
    """Write a binary little-endian STL from (verts, faces); return the triangle
    count. Normals are recomputed from each triangle's (already-transformed)
    vertices, so the caller can hand it geometry that's been scaled/flipped/
    re-seated without worrying about stale normals."""
    out = Path(stl_path)
    out.parent.mkdir(parents=True, exist_ok=True)
    with open(out, "wb") as f:
        f.write(b" " * 80)  # STL header (unused)
        f.write(struct.pack("<I", len(faces)))
        for tri in faces:
            a, b, c = (verts[i] for i in tri)
            e1 = (b[0] - a[0], b[1] - a[1], b[2] - a[2])
            e2 = (c[0] - a[0], c[1] - a[1], c[2] - a[2])
            n = (
                e1[1] * e2[2] - e1[2] * e2[1],
                e1[2] * e2[0] - e1[0] * e2[2],
                e1[0] * e2[1] - e1[1] * e2[0],
            )
            f.write(struct.pack("<3f", *n))
            f.write(
                struct.pack(
                    "<9f", a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]
                )
            )
            f.write(struct.pack("<H", 0))
    return len(faces)


def ply_to_stl(ply_path, stl_path, z_offset: float = 0.0) -> int:
    """Write a binary little-endian STL from a simple PLY; return the triangle
    count.

    `z_offset` translates every vertex up in z (used to float a building off
    the ground plane). Normals are unchanged under a pure translation.
    """
    verts, faces = read_simple_ply(Path(ply_path))
    if z_offset:
        verts = [(x, y, z + z_offset) for (x, y, z) in verts]
    return write_stl(verts, faces, stl_path)


def main(argv: list[str] | None = None) -> int:
    argv = sys.argv[1:] if argv is None else argv
    if len(argv) != 2:
        print(__doc__, file=sys.stderr)
        return 2
    n = ply_to_stl(argv[0], argv[1])
    print(f"wrote {n} triangles to {argv[1]}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
