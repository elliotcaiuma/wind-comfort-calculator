"""Tests for scripts/dataset/grid_sampling.py (general point locator + sampler)."""
from __future__ import annotations

import sys
from pathlib import Path

import numpy as np

REPO = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(REPO / "scripts"))

from dataset import grid_sampling as G  # noqa: E402


# ------------------------------------------------------------- mesh builders

def single_cube_mesh(lo=(0.0, 0.0, 0.0), hi=(2.0, 1.0, 1.0)):
    x0, y0, z0 = lo
    x1, y1, z1 = hi
    pts = np.array([
        [x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0],
        [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1],
    ], dtype=np.float64)
    quads = [
        (0, 1, 2, 3), (4, 5, 6, 7),
        (0, 1, 5, 4), (2, 3, 7, 6),
        (0, 3, 7, 4), (1, 2, 6, 5),
    ]
    faces, off = [], [0]
    for a, b, c, d in quads:
        faces += [a, b, c, d]
        off.append(len(faces))
    face_flat = np.array(faces, dtype=np.int64)
    face_off = np.array(off, dtype=np.int64)
    owner = np.zeros(6, dtype=np.int64)
    neighbour = np.zeros(0, dtype=np.int64)
    int_labels = np.zeros(0, dtype=np.int64)
    return G.build_mesh(pts, face_off, face_flat, owner, neighbour, int_labels)


def two_cubes_with_gap():
    """cell 0 box [0,1]^3, cell 1 box [2,3]x[0,1]x[0,1] — a gap between them."""
    pts, faces, off = [], [], [0]
    owner = []
    for cx in (0.0, 2.0):
        base = len(pts)
        x0, x1, y0, y1, z0, z1 = cx, cx + 1.0, 0.0, 1.0, 0.0, 1.0
        pts += [
            [x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0],
            [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1],
        ]
        quads = [
            (0, 1, 2, 3), (4, 5, 6, 7),
            (0, 1, 5, 4), (2, 3, 7, 6),
            (0, 3, 7, 4), (1, 2, 6, 5),
        ]
        for q in quads:
            faces += [base + i for i in q]
            off.append(len(faces))
            owner.append(0 if cx == 0.0 else 1)
    return G.build_mesh(
        np.array(pts), np.array(off, dtype=np.int64),
        np.array(faces, dtype=np.int64),
        np.array(owner, dtype=np.int64), np.zeros(0, dtype=np.int64),
        np.zeros(0, dtype=np.int64),
    )


def hex_grid(nx, ny, nz, lo=(0.0, 0.0, 0.0), hi=(1.0, 1.0, 1.0)):
    xs = np.linspace(lo[0], hi[0], nx + 1)
    ys = np.linspace(lo[1], hi[1], ny + 1)
    zs = np.linspace(lo[2], hi[2], nz + 1)
    nx1, ny1 = nx + 1, ny + 1

    def V(i, j, k):
        return (k * ny1 + j) * nx1 + i

    def cid(i, j, k):
        return (k * ny + j) * nx + i

    pts = np.array(
        [[xs[i], ys[j], zs[k]] for k in range(nz + 1)
         for j in range(ny + 1) for i in range(nx + 1)],
        dtype=np.float64,
    )
    faces = []
    owners = []
    neigh = []
    int_labels = []

    def add(verts, low, high):
        faces.append(verts)
        owners.append(low if low is not None else high)
        if low is not None and high is not None:
            neigh.append(high)
            int_labels.append(len(faces) - 1)

    for i in range(nx + 1):
        for k in range(nz):
            for j in range(ny):
                add(
                    (V(i, j, k), V(i, j + 1, k), V(i, j + 1, k + 1), V(i, j, k + 1)),
                    cid(i - 1, j, k) if i > 0 else None,
                    cid(i, j, k) if i < nx else None,
                )
    for j in range(ny + 1):
        for k in range(nz):
            for i in range(nx):
                add(
                    (V(i, j, k), V(i, j, k + 1), V(i + 1, j, k + 1), V(i + 1, j, k)),
                    cid(i, j - 1, k) if j > 0 else None,
                    cid(i, j, k) if j < ny else None,
                )
    for k in range(nz + 1):
        for j in range(ny):
            for i in range(nx):
                add(
                    (V(i, j, k), V(i + 1, j, k), V(i + 1, j + 1, k), V(i, j + 1, k)),
                    cid(i, j, k - 1) if k > 0 else None,
                    cid(i, j, k) if k < nz else None,
                )
    # reorder faces: internal first (labels 0..n_int-1) so neighbour[i] matches
    int_set = set(int_labels)
    order = [f for f in range(len(faces)) if f in int_set] + [
        f for f in range(len(faces)) if f not in int_set
    ]
    remap = {old: new for new, old in enumerate(order)}
    face_flat, face_off = [], [0]
    new_owner = []
    for old in order:
        f = faces[old]
        face_flat += list(f)
        face_off.append(len(face_flat))
        new_owner.append(owners[old])
    new_neigh = [neigh[i] for i in sorted(range(len(int_labels)),
                                          key=lambda q: remap[int_labels[q]])]
    n_int = len(int_labels)
    return G.build_mesh(
        pts,
        np.array(face_off, dtype=np.int64),
        np.array(face_flat, dtype=np.int64),
        np.array(new_owner, dtype=np.int64),
        np.array(new_neigh, dtype=np.int64),
        np.arange(n_int, dtype=np.int64),
    )


# ------------------------------------------------------------------ tests

def test_locate_cells_single_cube():
    mesh = single_cube_mesh()
    assert mesh.n_cells == 1
    assert mesh.centers.shape == (1, 3)
    np.testing.assert_allclose(mesh.centers[0], [1.0, 0.5, 0.5], atol=1e-9)

    rng = np.random.default_rng(0)
    inside = rng.uniform([0.05, 0.05, 0.05], [1.95, 0.95, 0.95], size=(200, 3))
    outside = rng.uniform([-2, -2, -2], [4, 3, 3], size=(500, 3))
    out_mask = ~(
        (outside[:, 0] > 1e-6) & (outside[:, 0] < 2 - 1e-6)
        & (outside[:, 1] > 1e-6) & (outside[:, 1] < 1 - 1e-6)
        & (outside[:, 2] > 1e-6) & (outside[:, 2] < 1 - 1e-6)
    )
    outside = outside[out_mask]
    # also points very near the faces, inside
    near = np.array([[0.001, 0.5, 0.5], [1.999, 0.5, 0.5], [1.0, 0.999, 0.5]])
    q = np.vstack([inside, near, outside])
    a = G.locate_cells(q, mesh)
    assert (a[: inside.shape[0] + near.shape[0]] == 0).all()
    assert (a[inside.shape[0] + near.shape[0]:] == -1).all()


def test_locate_cells_two_cubes_gap():
    mesh = two_cubes_with_gap()
    assert mesh.n_cells == 2
    q = np.array([
        [0.5, 0.5, 0.5], [2.5, 0.5, 0.5],   # inside cell 0 / cell 1
        [1.5, 0.5, 0.5],                     # in the gap
        [0.99, 0.5, 0.5], [2.01, 0.5, 0.5],
        [-0.5, 0.5, 0.5],
    ])
    a = G.locate_cells(q, mesh)
    np.testing.assert_array_equal(a, [0, 1, -1, 0, 1, -1])


def test_locate_cells_rotated_query_cloud():
    """Query points need no axis alignment: a rotated canonical-wind grid works."""
    mesh = hex_grid(3, 3, 2)
    rng = np.random.default_rng(1)
    az = np.radians(37.0)
    c, s = np.cos(az), np.sin(az)
    R = np.array([[c, -s, 0.0], [s, c, 0.0], [0.0, 0.0, 1.0]])
    # points generated in a rotated frame, strictly inside [0.02, 0.98]^3 in world
    local = rng.uniform([0.1, 0.1, 0.1], [0.6, 0.6, 0.6], size=(300, 3))
    world = local @ R.T + np.array([0.5, 0.5, 0.5]) - (R @ np.array([0.5, 0.5, 0.5]))
    inner = np.all((world > 1e-6) & (world < 1 - 1e-6), axis=1)
    world = world[inner]
    a = G.locate_cells(world, mesh)
    assert (a >= 0).all()
    # verify against a direct cell-id lookup
    nx, ny, nz = 3, 3, 2
    ix = np.minimum((world[:, 0] * nx).astype(int), nx - 1)
    iy = np.minimum((world[:, 1] * ny).astype(int), ny - 1)
    iz = np.minimum((world[:, 2] * nz).astype(int), nz - 1)
    expect = (iz * ny + iy) * nx + ix
    np.testing.assert_array_equal(a, expect)
    # random points including far outside
    q = np.vstack([
        world, rng.uniform([-1, -1, -1], [2, 2, 2], size=(100, 3))
    ])
    a2 = G.locate_cells(q, mesh)
    assert (a2[: world.shape[0]] >= 0).all()
    out = q[world.shape[0]:]
    strictly_out = ~np.all((out > 1e-6) & (out < 1 - 1e-6), axis=1)
    assert (a2[world.shape[0]:][strictly_out] == -1).all()


def test_sample_points_linear_field_exact():
    mesh = hex_grid(4, 4, 4)
    # cell centers; test linear field f = 2x + 3y - z interpolated trilinearly
    c = mesh.centers
    f = 2 * c[:, 0] + 3 * c[:, 1] - c[:, 2]
    U = np.column_stack([c[:, 0], c[:, 1], c[:, 2]])
    rng = np.random.default_rng(7)
    # points within the cell-centre hull (outside gets cell-value fallback)
    lo = c.min(axis=0) + 0.02
    hi = c.max(axis=0) - 0.02
    q = rng.uniform(lo, hi, size=(500, 3))
    sampled, valid = G.sample_points(mesh, {"p": f, "U": U}, q)
    assert valid.all()
    expect = 2 * q[:, 0] + 3 * q[:, 1] - q[:, 2]
    np.testing.assert_allclose(sampled["p"], expect, atol=1e-9)
    np.testing.assert_allclose(sampled["U"], q, atol=1e-9)
    # outside points are invalid and zero-filled
    q2 = np.array([[-5.0, 0.5, 0.5], [0.5, 0.5, 0.5]])
    s2, v2 = G.sample_points(mesh, {"p": f}, q2)
    np.testing.assert_array_equal(v2, [False, True])
    assert s2["p"][0] == 0.0
    # linear field at (0.5,0.5,0.5): 2*.5+3*.5-.5 = 2.0
    np.testing.assert_allclose(s2["p"][1], 2.0, atol=1e-9)


def test_sample_points_shape_mismatch_raises():
    mesh = single_cube_mesh()
    try:
        G.sample_points(mesh, {"p": np.array([1.0, 2.0])}, np.zeros((2, 3)))
    except ValueError as exc:
        assert "cells" in str(exc)
    else:
        raise AssertionError("expected ValueError for field size mismatch")
