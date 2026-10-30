#!/usr/bin/env python3
"""Generate building PLY meshes for the wind-comfort calculator.

Re-implementation (open license) of the lost RTWT `generate_building_ply.py`.
Produces `{building}_{facade}.ply` in `data/building_meshes/` from the
`data/buildings.json` registry.

Geometry:
  - Each building is an axis-aligned box, origin-centered in x/y, base at z=0.
  - Facade detail is placed on the +y face ONLY (snappy robustness;
    see PLAN-FORCES-3D.md decision D4). Documented simplification.
  - `smooth`    -> bare box.
  - `balconies` -> horizontal slabs projecting off the +y face.
  - `fins`      -> vertical plates projecting off the +y face.

The box and every detail box are written as independent triangle fans (no
vertex welding). Detail-box inner faces are coplanar with the building face
(standard multi-body snappy practice).

Output is binary little-endian PLY with float32 x,y,z (and, for the smooth
box, no extra properties). The Cp-colored variant `<key>_cp.ply` adds float
red/green/blue and is written by `convert_building_cfd.py`, not here.

Usage:
    python3 scripts/generate_building_ply.py [--registry data/buildings.json]
                                             [--out data/building_meshes]
"""
from __future__ import annotations

import argparse
import json
import struct
import sys
from pathlib import Path

# Facade detail sizing (PLAN-FORCES-3D.md D8).
BALCONY_PROJECTION = 1.5   # m, project off the +y face
BALCONY_THICKNESS = 0.15   # m, slab depth in z
BALCONY_FLOOR_SPACING = 3.0  # m
BALCONY_INSET = 1.0        # m, inset from face edges (x)
FIN_THICKNESS = 0.3        # m, plate thickness (x)
FIN_PROJECTION = 1.5       # m, project off the +y face
FIN_SPACING = 3.75         # m, plate spacing (x)
FIN_INSET = 1.5            # m, inset from face edges (x)


def _box(cx: float, cy: float, cz: float, lx: float, ly: float, lz: float):
    """Return (verts, faces) for a box centered at (cx,cy,cz) with sizes
    (lx,ly,lz). verts is a list of (x,y,z); faces a list of 3-tuples of
    indices with outward winding."""
    hx, hy, hz = lx / 2.0, ly / 2.0, lz / 2.0
    x0, x1 = cx - hx, cx + hx
    y0, y1 = cy - hy, cy + hy
    z0, z1 = cz - hz, cz + hz
    v = [
        (x0, y0, z0),  # 0
        (x1, y0, z0),  # 1
        (x1, y1, z0),  # 2
        (x0, y1, z0),  # 3
        (x0, y0, z1),  # 4
        (x1, y0, z1),  # 5
        (x1, y1, z1),  # 6
        (x0, y1, z1),  # 7
    ]
    # Outward-wound triangle pairs per face (CCW seen from outside).
    faces = [
        (0, 3, 2), (0, 2, 1),  # bottom (z0), normal -z
        (4, 5, 6), (4, 6, 7),  # top (z1), normal +z
        (0, 1, 5), (0, 5, 4),  # -y face, normal -y
        (2, 3, 7), (2, 7, 6),  # +y face, normal +y
        (1, 2, 6), (1, 6, 5),  # +x face, normal +x
        (3, 0, 4), (3, 4, 7),  # -x face, normal -x
    ]
    return v, faces


def _collect(building: dict, facade: str):
    """Return combined (verts, faces) for a building box plus facade detail."""
    Lx, Ly, Lz = building["Lx"], building["Ly"], building["Lz"]
    verts, faces = _box(0.0, 0.0, Lz / 2.0, Lx, Ly, Lz)
    base = 0  # current vertex offset for index rebasing below

    def add_box(cx, cy, cz, lx, ly, lz):
        nonlocal base
        bv, bf = _box(cx, cy, cz, lx, ly, lz)
        for p in bv:
            verts.append(p)
        for f in bf:
            faces.append(tuple(base + i for i in f))
        base += len(bv)

    if facade == "smooth":
        return verts, faces

    y_face = Ly / 2.0  # +y face plane

    if facade == "balconies":
        # Slabs: full width (inset from x edges), thin in z, at floor heights.
        width = Lx - 2 * BALCONY_INSET
        z = BALCONY_FLOOR_SPACING
        while z < Lz - 0.5:
            cx = 0.0
            cy = y_face + BALCONY_PROJECTION / 2.0
            cz = z
            add_box(cx, cy, cz, width, BALCONY_PROJECTION, BALCONY_THICKNESS)
            z += BALCONY_FLOOR_SPACING
    elif facade == "fins":
        # Vertical plates: thick in x, full height, spaced along x.
        usable = Lx - 2 * FIN_INSET
        n = max(1, int(round(usable / FIN_SPACING)))
        for i in range(n):
            cx = -usable / 2.0 + (i + 0.5) * (usable / n)
            cy = y_face + FIN_PROJECTION / 2.0
            cz = Lz / 2.0
            add_box(cx, cy, cz, FIN_THICKNESS, FIN_PROJECTION, Lz)
    else:
        raise ValueError(f"unknown facade: {facade}")

    return verts, faces


def _write_binary_ply(path: Path, verts, faces) -> None:
    header = (
        "ply\n"
        "format binary_little_endian 1.0\n"
        f"element vertex {len(verts)}\n"
        "property float x\n"
        "property float y\n"
        "property float z\n"
        f"element face {len(faces)}\n"
        "property list uchar int vertex_indices\n"
        "end_header\n"
    )
    with open(path, "wb") as f:
        f.write(header.encode("ascii"))
        f.write(struct.pack(f"<{3 * len(verts)}f", *sum(verts, ())))
        for tri in faces:
            f.write(b"\x03")
            f.write(struct.pack("<3i", *tri))


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--registry", default="data/buildings.json")
    ap.add_argument("--out", default="data/building_meshes")
    args = ap.parse_args(argv)

    reg = json.loads(Path(args.registry).read_text())
    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)

    made = []
    for bname, b in reg["buildings"].items():
        for facade in reg["facades"]:
            verts, faces = _collect(b, facade)
            fp = out / f"{bname}_{facade}.ply"
            _write_binary_ply(fp, verts, faces)
            made.append((fp.name, len(verts), len(faces)))

    for name, nv, nf in made:
        print(f"  {name:28s} verts={nv:5d} faces={nf:5d}")
    print(f"wrote {len(made)} meshes to {out}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
