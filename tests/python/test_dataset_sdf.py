"""Tests for scripts/dataset/sdf_grid.py (pure numpy SDF + STL + surface samples)."""
from __future__ import annotations

import sys
from pathlib import Path

import numpy as np
import pytest

REPO = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(REPO / "scripts"))

from dataset import sdf_grid as S  # noqa: E402
from ply2stl import write_stl  # noqa: E402


BOX_VERTS = np.array(
    [
        [-1, -1, -1], [1, -1, -1], [1, 1, -1], [-1, 1, -1],
        [-1, -1, 1], [1, -1, 1], [1, 1, 1], [-1, 1, 1],
    ],
    dtype=np.float64,
)
BOX_QUADS = [
    (1, 2, 6, 5),  # +x
    (0, 4, 7, 3),  # -x
    (2, 3, 7, 6),  # +y
    (0, 1, 5, 4),  # -y
    (4, 5, 6, 7),  # +z
    (0, 3, 2, 1),  # -z
]


def box_faces():
    faces = []
    for a, b, c, d in BOX_QUADS:
        faces += [(a, b, c), (a, c, d)]
    return faces


def write_box_stl(path: Path, scale: float = 1.0, center=(0.0, 0.0, 0.0)):
    v = (BOX_VERTS * scale + np.asarray(center)).tolist()
    n = write_stl(v, box_faces(), path)
    assert n == 12
    return path


# ------------------------------------------------------------ analytic SDFs

def test_sdf_box_values():
    p = np.array([[2, 0, 0], [0, 0, 0], [2, 2, 0], [1, 0.3, 0], [0.2, 0.2, 0.2]])
    d = S.sdf_box(p, center=(0, 0, 0), half=(1, 1, 1))
    np.testing.assert_allclose(d, [1.0, -1.0, np.sqrt(2.0), 0.0, -0.8], atol=1e-12)
    d2 = S.sdf_box(np.array([[3, 0, 0]]), center=(2, 0, 0), half=(1, 1, 1))
    np.testing.assert_allclose(d2, [0.0], atol=1e-12)


def test_sdf_cylinder_values():
    p = np.array([
        [1, 0, 0], [0, 0, 0], [0, 0, 2], [0.3, 0.4, 0],
        [0, 0, -1], [1, 0, 2],
    ])
    d = S.sdf_cylinder(p, center=(0, 0, 0), radius=0.5, half_height=1.0)
    np.testing.assert_allclose(
        d, [0.5, -0.5, 1.0, 0.0, 0.0, np.hypot(0.5, 1.0)], atol=1e-12
    )


def test_sdf_elliptic_cylinder_sign_and_axes():
    a, b, hh = 2.0, 1.0, 0.5
    p = np.array([
        [0, 0, 0],          # centre: inside, approx -min(a,b)
        [3, 0, 0],          # outside along a -> exact 1.0
        [0, 2, 0],          # outside along b -> exact 1.0
        [0, 0, 1],          # above top -> exact 0.5
        [1.5, 0, 0],        # inside along a -> nearest boundary 0.5 (z top)
        [0.5, 0, 0],        # inside along a -> nearest boundary 0.5 (z top)
    ])
    d = S.sdf_elliptic_cylinder(p, center=(0, 0, 0), semi_axes=(a, b), half_height=hh)
    assert d[0] < 0
    np.testing.assert_allclose(d[1:], [1.0, 1.0, 0.5, -0.5, -0.5], atol=1e-9)
    # deep ellipse (tall cylinder) has exact on-axis radial distances
    d2 = S.sdf_elliptic_cylinder(
        np.array([[1.5, 0, 0], [0.5, 0, 0]]), semi_axes=(a, b), half_height=5.0
    )
    np.testing.assert_allclose(d2, [-0.5, -1.5], atol=1e-9)
    # sign sanity on a ring of diagonal points
    ang = np.linspace(0, 2 * np.pi, 32, endpoint=False)
    ring_in = np.column_stack([1.5 * np.cos(ang), 0.7 * np.sin(ang), np.zeros(32)])
    ring_out = np.column_stack([3.0 * np.cos(ang), 1.5 * np.sin(ang), np.zeros(32)])
    assert (S.sdf_elliptic_cylinder(ring_in, semi_axes=(a, b), half_height=hh) < 0).all()
    assert (S.sdf_elliptic_cylinder(ring_out, semi_axes=(a, b), half_height=hh) > 0).all()


def test_sdf_primitives_is_union_min():
    prims = [
        {"type": "box", "center": [-2, 0, 0], "half": [0.5, 0.5, 0.5]},
        {"type": "cylinder", "center": [2, 0, 0], "radius": 0.5, "half_height": 0.5},
    ]
    p = np.array([[0, 0, 0], [-2, 0, 0], [2, 0, 0], [-1.25, 0, 0]])
    d = S.sdf_primitives(p, prims)
    np.testing.assert_allclose(d, [1.5, -0.5, -0.5, 0.25], atol=1e-12)
    with pytest.raises(ValueError):
        S.sdf_primitives(p, [{"type": "cone"}])


# ---------------------------------------------------- triangle distance

def test_point_triangle_distance_regions():
    tri = np.array([[[0, 0, 0], [1, 0, 0], [0, 1, 0]]], dtype=np.float64)
    # inside projection, above face
    p = np.array([[0.25, 0.25, 2.0], [-1.0, -1.0, 0.0], [2.0, 0.0, 0.0],
                  [0.5, 0.5, 0.0], [0.5, -0.5, 0.0], [0.0, 0.0, 1.0]])
    d = S.point_triangle_distance(p, np.broadcast_to(tri, (6, 3, 3)))
    np.testing.assert_allclose(
        d,
        [
            2.0,
            np.sqrt(2.0),   # nearest vertex (0,0,0)
            1.0,            # nearest vertex (1,0,0)
            0.0,            # on hypotenuse (0.5+0.5=1 -> actually on edge BC)
            0.5,            # outside edge AB (y<0) -> nearest (0.5,0,0)
            1.0,
        ],
        atol=1e-12,
    )


def test_point_triangle_distance_matches_brute_force():
    rng = np.random.default_rng(3)
    tri = rng.normal(size=(5, 3, 3))
    pts = rng.normal(size=(5, 3))
    for i in range(5):
        a, b, c = tri[i]
        # brute force: sample the triangle densely and take the min
        u = np.linspace(0, 1, 120)
        uu, vv = np.meshgrid(u, u)
        keep = (uu + vv) <= 1.0
        bary = np.stack([1 - uu[keep] - vv[keep], uu[keep], vv[keep]], axis=1)
        surf = bary @ np.stack([a, b, c])
        brute = np.linalg.norm(surf - pts[i], axis=1).min()
        got = S.point_triangle_distance(pts[i : i + 1], tri[i : i + 1])[0]
        assert got <= brute + 1e-9  # exact is at most the sampled min
        assert got <= 1e-3 or brute - got < 0.05  # and close


# ------------------------------------------------------------ STL + mesh SDF

def test_read_stl_welds_box(tmp_path):
    stl = write_box_stl(tmp_path / "box.stl")
    verts, faces = S.read_stl(stl)
    assert verts.shape == (8, 3)
    assert faces.shape == (12, 3)
    # outward winding: signed volume = 8 for the [-1,1]^3 cube
    v0, v1, v2 = verts[faces[:, 0]], verts[faces[:, 1]], verts[faces[:, 2]]
    vol = np.einsum("ij,ij->i", v0, np.cross(v1, v2)).sum() / 6.0
    assert vol == pytest.approx(8.0, abs=1e-6)


def test_read_stl_ascii(tmp_path):
    p = tmp_path / "box_ascii.stl"
    lines = ["solid box"]
    for tri in box_faces():
        lines.append("  facet normal 0 0 1")
        lines.append("    outer loop")
        for idx in tri:
            x, y, z = BOX_VERTS[idx]
            lines.append(f"      vertex {x} {y} {z}")
        lines.append("    endloop")
        lines.append("  endfacet")
    lines.append("endsolid box")
    p.write_text("\n".join(lines) + "\n")
    verts, faces = S.read_stl(p)
    assert verts.shape == (8, 3) and faces.shape == (12, 3)
    v0, v1, v2 = verts[faces[:, 0]], verts[faces[:, 1]], verts[faces[:, 2]]
    assert np.einsum("ij,ij->i", v0, np.cross(v1, v2)).sum() / 6.0 == pytest.approx(8.0)


def test_read_stl_rejects_garbage(tmp_path):
    p = tmp_path / "bad.stl"
    p.write_bytes(b"not an stl file, just garbage bytes")
    with pytest.raises(ValueError):
        S.read_stl(p)
    empty = tmp_path / "empty.stl"
    empty.write_text("solid empty\nendsolid empty\n")
    with pytest.raises(ValueError):
        S.read_stl(empty)


def test_mesh_sdf_deep_clip_saturates_at_lo():
    # with |lo| > hi the deep-interior saturation must still be `lo`
    verts = BOX_VERTS * 2.0
    faces = np.array(box_faces(), dtype=np.int64)
    pts = np.array([[0.0, 0.0, 0.0], [0.0, 0.0, 1.5], [10.0, 0.0, 0.0]])
    d = S.mesh_sdf(pts, verts, faces, clip=(-5.0, 2.0))
    # centre distance 2 -> -2; point inside 0.5 from wall -> -0.5; far outside -> +2
    np.testing.assert_allclose(d, [-2.0, -0.5, 2.0], atol=1e-9)
    d2 = S.mesh_sdf(np.array([[0.0, 0.0, 0.0]]), verts, faces, clip=(-1.0, 5.0))
    np.testing.assert_allclose(d2, [-1.0], atol=1e-9)


def test_winding_number_and_mesh_sdf_box(tmp_path):
    stl = write_box_stl(tmp_path / "box.stl")
    verts, faces = S.read_stl(stl)
    pts = np.array([[0, 0, 0], [3, 0, 0], [0.5, -0.5, 0.25], [2, 2, 0]])
    w = S.winding_number(pts, verts, faces)
    assert abs(abs(w[0]) - 1.0) < 1e-6
    assert abs(w[1]) < 1e-6
    assert abs(abs(w[2]) - 1.0) < 1e-6
    assert abs(w[3]) < 1e-6

    # grid around the box; positive fluid, negative inside; matches analytic box
    ax = np.linspace(-1.5, 1.5, 9)
    xx, yy, zz = np.meshgrid(ax, ax, ax, indexing="ij")
    grid = np.column_stack([xx.ravel(), yy.ravel(), zz.ravel()])
    d = S.mesh_sdf(grid, verts, faces, clip=(-1.0, 2.0))
    analytic = np.clip(S.sdf_box(grid, half=(1, 1, 1)), -1.0, 2.0)
    np.testing.assert_allclose(d, analytic, atol=1e-6)


def test_mesh_sdf_clipping():
    verts = BOX_VERTS * 2.0
    faces = np.array(box_faces(), dtype=np.int64)
    pts = np.array([[0, 0, 0], [5, 0, 0], [3.0, 0, 0]])
    d = S.mesh_sdf(pts, verts, faces, clip=(-1.0, 2.0))
    np.testing.assert_allclose(d, [-1.0, 2.0, 1.0], atol=1e-9)


def test_surface_samples_deterministic_and_on_surface(tmp_path):
    stl = write_box_stl(tmp_path / "box.stl")
    verts, faces = S.read_stl(stl)
    a = S.surface_samples(verts, faces, 4096, seed=0)
    b = S.surface_samples(verts, faces, 4096, seed=0)
    c = S.surface_samples(verts, faces, 4096, seed=1)
    assert a.shape == (4096, 6) and a.dtype == np.float32
    np.testing.assert_array_equal(a, b)
    assert not np.array_equal(a, c)
    pts, nrm = a[:, :3], a[:, 3:]
    # points on the unit cube surface
    assert np.max(np.abs(pts)) <= 1.0 + 1e-5
    assert np.min(np.max(np.abs(pts), axis=1)) > 1.0 - 1e-5
    # unit normals
    np.testing.assert_allclose(np.linalg.norm(nrm, axis=1), 1.0, atol=1e-5)
    # normals point outward: for a point on face x=+1, nx=+1
    right = pts[:, 0] > 1.0 - 1e-5
    if right.any():
        np.testing.assert_allclose(nrm[right, 0], 1.0, atol=1e-5)
