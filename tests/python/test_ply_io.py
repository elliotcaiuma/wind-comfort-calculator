"""Tests for scripts/ply_io.py — the general PLY reader for uploaded geometry.

Covers the formats a real upload can hit: the SolidWorks binary little-endian
file with face colour before `vertex_indices` + CRLF line endings (the exact
format `read_simple_ply` in ply2stl.py would misparse), plus ASCII and
big-endian with an arbitrary face scalar property."""
from __future__ import annotations

import struct
import sys
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(REPO / "scripts"))

import ply_io  # noqa: E402


def _write(tmp_path: Path, name: str, body: bytes) -> Path:
    p = tmp_path / name
    p.write_bytes(body)
    return p


# ---- the real SolidWorks upload ----------------------------------------------

def test_solidworks_binary_le_with_face_colour():
    verts, faces = ply_io.read_ply(REPO / "demo-geometry" / "demo-1.PLY")
    assert len(verts) == 1024
    assert len(faces) == 1868
    # x/z span ~±50 mm, y a thin 0..7 mm (a plate/blade) — sanity that the face
    # colour bytes were skipped, not read as the count.
    xs = [v[0] for v in verts]
    zs = [v[2] for v in verts]
    assert min(xs) < -49 and max(xs) > 49
    assert min(zs) <= -50 and max(zs) >= 50
    # every index is a valid vertex
    assert max(max(f) for f in faces) < len(verts)


# ---- synthetic: binary little-endian, no face colour -------------------------

def test_binary_le_no_face_props(tmp_path: Path):
    header = (
        b"ply\n"
        b"format binary_little_endian 1.0\n"
        b"element vertex 3\n"
        b"property float x\nproperty float y\nproperty float z\n"
        b"element face 1\n"
        b"property list uchar int vertex_indices\n"
        b"end_header\n"
    )
    verts = [(0.0, 0.0, 0.0), (1.0, 0.0, 0.0), (0.0, 1.0, 0.0)]
    body = b"".join(struct.pack("<fff", *v) for v in verts)
    body += struct.pack("<Biii", 3, 0, 1, 2)
    p = _write(tmp_path, "le.ply", header + body)
    v, f = ply_io.read_ply(p)
    assert v == verts
    assert f == [(0, 1, 2)]


# ---- synthetic: binary big-endian with a face scalar before the list ---------

def test_binary_be_with_face_scalar(tmp_path: Path):
    header = (
        b"ply\n"
        b"format binary_big_endian 1.0\n"
        b"element vertex 3\n"
        b"property double x\nproperty double y\nproperty double z\n"
        b"element face 1\n"
        b"property uchar intensity\n"
        b"property list uchar int vertex_indices\n"
        b"end_header\n"
    )
    verts = [(1.0, 2.0, 3.0), (4.0, 5.0, 6.0), (7.0, 8.0, 9.0)]
    body = b"".join(struct.pack(">ddd", *v) for v in verts)
    body += struct.pack(">BBiii", 200, 3, 2, 1, 0)  # intensity=200, then the list
    p = _write(tmp_path, "be.ply", header + body)
    v, f = ply_io.read_ply(p)
    assert v == verts
    assert f == [(2, 1, 0)]


# ---- synthetic: ASCII --------------------------------------------------------

def test_ascii(tmp_path: Path):
    header = (
        b"ply\n"
        b"format ascii 1.0\n"
        b"element vertex 3\n"
        b"property float x\nproperty float y\nproperty float z\n"
        b"element face 1\n"
        b"property list uchar int vertex_indices\n"
        b"end_header\n"
    )
    body = (
        b"0.0 0.0 0.0\n"
        b"1.0 0.0 0.0\n"
        b"0.0 1.0 0.0\n"
        b"3 0 1 2\n"
    )
    p = _write(tmp_path, "ascii.ply", header + body)
    v, f = ply_io.read_ply(p)
    assert v == [(0.0, 0.0, 0.0), (1.0, 0.0, 0.0), (0.0, 1.0, 0.0)]
    assert f == [(0, 1, 2)]


# ---- robustness --------------------------------------------------------------

def test_ascii_extra_vertex_props(tmp_path: Path):
    # extra per-vertex properties (nx/ny/nz normals) must not shift x/y/z.
    header = (
        b"ply\nformat ascii 1.0\n"
        b"element vertex 2\n"
        b"property float x\nproperty float y\nproperty float z\n"
        b"property float nx\nproperty float ny\nproperty float nz\n"
        b"element face 0\n"
        b"property list uchar int vertex_indices\n"
        b"end_header\n"
    )
    body = b"1 2 3 0 0 1\n4 5 6 0 0 1\n"
    p = _write(tmp_path, "normals.ply", header + body)
    v, f = ply_io.read_ply(p)
    assert v == [(1.0, 2.0, 3.0), (4.0, 5.0, 6.0)]
    assert f == []


def test_ascii_face_colour_before_list(tmp_path: Path):
    # a face scalar (colour) before the vertex_indices list must be skipped, not
    # read as the count — the ASCII mirror of the SolidWorks binary format.
    header = (
        b"ply\nformat ascii 1.0\n"
        b"element vertex 3\n"
        b"property float x\nproperty float y\nproperty float z\n"
        b"element face 1\n"
        b"property uchar red\nproperty uchar green\nproperty uchar blue\n"
        b"property uchar alpha\n"
        b"property list uchar int vertex_indices\n"
        b"end_header\n"
    )
    body = b"0 0 0\n1 0 0\n0 1 0\n255 0 128 255 3 0 1 2\n"
    p = _write(tmp_path, "ascii-colour.ply", header + body)
    v, f = ply_io.read_ply(p)
    assert v == [(0.0, 0.0, 0.0), (1.0, 0.0, 0.0), (0.0, 1.0, 0.0)]
    assert f == [(0, 1, 2)]
