"""Regression tests for scripts/generate_building_ply.py output."""
from __future__ import annotations

import struct
import subprocess
import sys
from pathlib import Path

import numpy as np
import pytest

REPO = Path(__file__).resolve().parents[2]
MESH_DIR = REPO / "data" / "building_meshes"
REGISTRY = REPO / "data" / "buildings.json"


def read_ply(path: Path):
    """Parse the simple binary PLY written by generate_building_ply.py."""
    with open(path, "rb") as f:
        data = f.read()
    lines = []
    i = 0
    while True:
        j = data.index(b"\n", i)
        lines.append(data[i:j].decode("ascii"))
        i = j + 1
        if lines[-1] == "end_header":
            break
    header = lines
    assert header[0] == "ply"
    assert "format binary_little_endian 1.0" in header
    nv = nf = None
    for line in header:
        parts = line.split()
        if parts[0] == "element" and parts[1] == "vertex":
            nv = int(parts[2])
        if parts[0] == "element" and parts[1] == "face":
            nf = int(parts[2])
    assert nv is not None and nf is not None
    off = i
    verts = np.frombuffer(data, dtype="<f4", count=3 * nv, offset=off).reshape(-1, 3)
    off += 12 * nv
    faces = np.zeros((nf, 3), dtype=np.int32)
    for r in range(nf):
        assert data[off] == 3
        faces[r] = struct.unpack_from("<3i", data, off + 1)
        off += 13
    assert off == len(data), "trailing garbage in PLY"
    return verts, faces


@pytest.fixture(scope="module")
def meshes():
    if not list(MESH_DIR.glob("*.ply")):
        subprocess.run(
            [sys.executable, str(REPO / "scripts" / "generate_building_ply.py")],
            check=True,
        )
    return {p.stem: read_ply(p) for p in sorted(MESH_DIR.glob("*.ply"))}


def test_nine_meshes(meshes):
    assert len(meshes) == 9


def test_index_range_and_nondegenerate(meshes):
    for name, (verts, faces) in meshes.items():
        assert faces.min() >= 0 and faces.max() < len(verts), name
        # |e1 x e2| must be positive for every triangle
        e1f = np.stack(
            [
                (verts[faces[:, 1], 0] - verts[faces[:, 0], 0]),
                (verts[faces[:, 1], 1] - verts[faces[:, 0], 1]),
                (verts[faces[:, 1], 2] - verts[faces[:, 0], 2]),
            ]
        )
        e2f = np.stack(
            [
                (verts[faces[:, 2], 0] - verts[faces[:, 0], 0]),
                (verts[faces[:, 2], 1] - verts[faces[:, 0], 1]),
                (verts[faces[:, 2], 2] - verts[faces[:, 0], 2]),
            ]
        )
        area2 = np.linalg.norm(np.cross(e1f.T, e2f.T), axis=1)
        assert (area2 > 1e-9).all(), f"degenerate triangle in {name}"


def test_tower_smooth_bounds(meshes):
    verts, _ = meshes["tower_smooth"]
    # 30 x 20 x 50, origin-centered in x/y, base z=0
    assert np.allclose(verts.min(axis=0), [-15.0, -10.0, 0.0])
    assert np.allclose(verts.max(axis=0), [15.0, 10.0, 50.0])


def test_facade_detail_on_plus_y_only(meshes):
    for bldg, (Lx, Ly, Lz) in {
        "tower": (30.0, 20.0, 50.0),
        "lowrise": (40.0, 24.0, 12.0),
        "block": (45.0, 30.0, 30.0),
    }.items():
        for facade in ("balconies", "fins"):
            verts, _ = meshes[f"{bldg}_{facade}"]
            # detail projects off +y only
            assert np.isclose(verts.max(axis=0)[1], Ly / 2.0 + 1.5)
            assert np.isclose(verts.min(axis=0)[1], -Ly / 2.0)
            # untouched in x and z
            assert np.isclose(verts.min(axis=0)[0], -Lx / 2.0)
            assert np.isclose(verts.max(axis=0)[0], Lx / 2.0)
            assert np.isclose(verts.min(axis=0)[2], 0.0)
            assert np.isclose(verts.max(axis=0)[2], Lz)


def test_smooth_is_naked_box(meshes):
    assert len(meshes["tower_smooth"][0]) == 8
    assert len(meshes["tower_smooth"][1]) == 12
