"""Tests for scripts/sample_grid.py.

Synthetic OpenFOAM-NATIVE cases (points/faces/owner/neighbour + time-dir
U/p, ascii or binary) — sample_grid.py reads the solved case directly and
no longer touches VTK.
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

import numpy as np
import pytest

REPO = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(REPO / "scripts"))

import sample_grid as sg  # noqa: E402

# ------------------------------------------------------------- case writer

def _hdr(obj: str, cls: str, binary: bool = False) -> str:
    fmt = "binary" if binary else "ascii"
    return (
        "FoamFile\n{\n"
        "    version     2.0;\n"
        f"    format      {fmt};\n"
        f"    class       {cls};\n"
        f"    object      {obj};\n"
        "}\n\n"
    )


def _hex_block(
    tmp_path: Path,
    domain: dict,
    nx: int,
    ny: int,
    nz: int,
    size: float,
    cell0: tuple,
    u_of_center,
    p_of_center,
) -> Path:
    """Write a synthetic case: nx x ny x nz hex cells of `size` m starting
    at `cell0`, with per-cell U/p from the given center-value functions.

    Face windings are owner->neighbour (the OpenFOAM invariant), so the
    containment sign test has well-defined outward normals.
    """
    case = tmp_path / "case"
    (case / "constant" / "polyMesh").mkdir(parents=True)
    (case / "500").mkdir(parents=True)
    NX, NY = nx + 1, ny + 1

    def V(i, j, k):
        return (k * NY + j) * NX + i

    pts = [
        (cell0[0] + size * i, cell0[1] + size * j, cell0[2] + size * k)
        for k in range(nz + 1)
        for j in range(ny + 1)
        for i in range(nx + 1)
    ]

    def cell_id(i, j, k):
        return (k * ny + j) * nx + i

    faces, owners, neigh = [], [], []
    int_labels = []  # face labels that are internal (in label order)

    def add_face(verts, low, high):
        faces.append(verts)
        owners.append(low if low is not None else high)
        if low is not None and high is not None:
            neigh.append(high)
            int_labels.append(len(faces) - 1)

    for i in range(nx + 1):  # x-plane faces, stored normal +x
        for k in range(nz):
            for j in range(ny):
                add_face(
                    (V(i, j, k), V(i, j + 1, k), V(i, j + 1, k + 1), V(i, j, k + 1)),
                    cell_id(i - 1, j, k) if i > 0 else None,
                    cell_id(i, j, k) if i < nx else None,
                )
    for j in range(ny + 1):  # y-plane faces, stored normal +y
        for k in range(nz):
            for i in range(nx):
                add_face(
                    (V(i, j, k), V(i, j, k + 1), V(i + 1, j, k + 1), V(i + 1, j, k)),
                    cell_id(i, j - 1, k) if j > 0 else None,
                    cell_id(i, j, k) if j < ny else None,
                )
    for k in range(nz + 1):  # z-plane faces, stored normal +z
        for j in range(ny):
            for i in range(nx):
                add_face(
                    (V(i, j, k), V(i + 1, j, k), V(i + 1, j + 1, k), V(i, j + 1, k)),
                    cell_id(i, j, k - 1) if k > 0 else None,
                    cell_id(i, j, k) if k < nz else None,
                )

    pm = case / "constant" / "polyMesh"
    (pm / "points").write_text(
        _hdr("points", "object")
        + f"{len(pts)}\n(\n"
        + "\n".join(f"    ({x} {y} {z})" for x, y, z in pts)
        + "\n)\n;\n"
    )
    (pm / "faces").write_text(
        _hdr("faces", "object")
        + f"{len(faces)}\n(\n"
        + "\n".join(f"    {len(f)} ({' '.join(map(str, f))})" for f in faces)
        + "\n)\n;\n"
    )
    (pm / "owner").write_text(
        _hdr("owner", "object")
        + f"{len(owners)}\n(\n"
        + "\n".join(f"    {o}" for o in owners)
        + "\n)\n;\n"
    )
    (pm / "neighbour").write_text(
        _hdr("neighbour", "object")
        + f"{len(neigh)}\n(\n"
        + ("\n".join(f"    {o}" for o in neigh) + "\n" if neigh else "")
        + ")\n;\n"
    )
    # one patch per boundary face (label -> nFaces 1 / startFace label)
    bnd_labels = [f for f in range(len(faces)) if f not in set(int_labels)]
    (pm / "boundary").write_text(
        _hdr("boundary", "polyBoundaryMesh")
        + f"{len(bnd_labels)}\n(\n"
        + "\n".join(
            f"    bnd{f}\n    {{\n        type        wall;\n"
            f"        nFaces    1;\n        startFace {f};\n    }}"
            for f in bnd_labels
        )
        + "\n)\n;\n"
    )

    ncells = nx * ny * nz
    u_lines, p_lines = [], []
    for k in range(nz):
        for j in range(ny):
            for i in range(nx):
                cx = cell0[0] + size * (i + 0.5)
                cy = cell0[1] + size * (j + 0.5)
                cz = cell0[2] + size * (k + 0.5)
                ux, uy, uz = u_of_center(cx, cy, cz)
                u_lines.append(f"    ({ux} {uy} {uz})")
                p_lines.append(f"    {p_of_center(cx, cy, cz)}")

    (case / "500" / "U").write_text(
        _hdr("U", "volVectorField")
        + "dimensions      [0 1 -1 0 0 0 0];\n\n"
        + f"internalField   nonuniform List<vector>\n{ncells}\n(\n"
        + "\n".join(u_lines)
        + "\n);\n\nboundaryField\n{\n}\n"
    )
    (case / "500" / "p").write_text(
        _hdr("p", "volScalarField")
        + "dimensions      [0 2 -2 0 0 0 0];\n\n"
        + f"internalField   nonuniform List<scalar>\n{ncells}\n(\n"
        + "\n".join(p_lines)
        + "\n);\n\nboundaryField\n{\n}\n"
    )

    (case / "case_info.json").write_text(json.dumps({"domain": domain}))
    return case


def _row(arr: np.ndarray, x: float, y: float, z: float) -> np.ndarray:
    m = (np.isclose(arr[:, 0], x) & np.isclose(arr[:, 1], y)
         & np.isclose(arr[:, 2], z))
    assert m.sum() == 1, (x, y, z, m.sum())
    return arr[m][0]


# ------------------------------------------------------------------ tests

def test_sample_grid_values_and_zero_fill(tmp_path):
    """One 2 m cell in a 4 m domain: interior voxels exact, exterior 0."""
    case = _hex_block(
        tmp_path,
        domain={"x": (0.0, 4.0), "y": (0.0, 4.0), "z": (0.0, 4.0)},
        nx=1, ny=1, nz=1, size=2.0, cell0=(0.0, 0.0, 0.0),
        u_of_center=lambda x, y, z: (x, y, z),
        p_of_center=lambda x, y, z: 101.0,
    )
    assert sg.main(["--case", str(case), "--time", "500", "--dims", "4", "4", "4"]) == 0
    u = np.loadtxt(case / "postProcessing/grid/500/grid_U.csv", comments="#", ndmin=2)
    p = np.loadtxt(case / "postProcessing/grid/500/grid_p.csv", comments="#", ndmin=2)
    assert u.shape == (64, 6)
    assert p.shape == (64, 4)

    # inside the cell [0,2]^3: the single cell's center value (1,1,1) / 101
    assert np.allclose(_row(u, 0.5, 0.5, 0.5)[3:], (1.0, 1.0, 1.0))
    assert np.allclose(_row(u, 1.5, 0.5, 1.5)[3:], (1.0, 1.0, 1.0))
    assert _row(p, 0.5, 0.5, 0.5)[3] == pytest.approx(101.0)
    # outside: zero-filled
    assert _row(u, 2.5, 2.5, 0.5)[3:].sum() == 0.0
    assert _row(p, 2.5, 2.5, 0.5)[3] == 0.0


def test_sample_grid_trilinear_at_shared_face(tmp_path):
    """Two cells in x (block spans 4x2x2: one 2 m cell in y and z); the
    single voxel (dims 1x1x1) sits on their shared x-face, equidistant from
    the two centers (1,1,1) and (3,1,1). Only x blends (0.5/0.5 -> 2); y and
    z pass through unchanged (both centers equal there). U = identity at
    centers."""
    case = _hex_block(
        tmp_path,
        domain={"x": (0.0, 4.0), "y": (0.0, 2.0), "z": (0.0, 2.0)},
        nx=2, ny=1, nz=1, size=2.0, cell0=(0.0, 0.0, 0.0),
        u_of_center=lambda x, y, z: (x, y, z),
        p_of_center=lambda x, y, z: 7.0,
    )
    assert sg.main(["--case", str(case), "--time", "500", "--dims", "1", "1", "1"]) == 0
    u = np.loadtxt(case / "postProcessing/grid/500/grid_U.csv", comments="#", ndmin=2)
    p = np.loadtxt(case / "postProcessing/grid/500/grid_p.csv", comments="#", ndmin=2)
    assert u.shape == (1, 6)
    assert p.shape == (1, 4)
    # the point is (2,1,1): x-centers 1 and 3 -> 0.5*1+0.5*3 = 2; y,z = 1
    assert np.allclose(u[0][:3], (2.0, 1.0, 1.0))
    assert np.allclose(u[0][3:], (2.0, 1.0, 1.0))
    assert p[0][3] == pytest.approx(7.0)


def test_sample_grid_nondegenerate_dims_stride(tmp_path):
    """Regression for the x-fastest flat-index strides: dims (2,2,3) have
    distinct strides, so a wrong y- or z-stride (the bug that once left
    only the first z-slice assigned) is caught here but not by cubic dims.
    U = position at each cell center, so every grid row is verifiable."""
    case = _hex_block(
        tmp_path,
        domain={"x": (0.0, 2.0), "y": (0.0, 2.0), "z": (0.0, 3.0)},
        nx=2, ny=2, nz=3, size=1.0, cell0=(0.0, 0.0, 0.0),
        u_of_center=lambda x, y, z: (x, y, z),
        p_of_center=lambda x, y, z: 0.0,
    )
    assert sg.main(["--case", str(case), "--time", "500", "--dims", "2", "2", "3"]) == 0
    u = np.loadtxt(case / "postProcessing/grid/500/grid_U.csv", comments="#", ndmin=2)
    assert u.shape == (12, 6)
    # x-fastest order: flat = k*nx*ny + j*nx + i; each voxel == its cell center
    expected = np.array(
        [
            (i + 0.5, j + 0.5, k + 0.5)
            for k in range(3)
            for j in range(2)
            for i in range(2)
        ]
    )
    assert np.allclose(u[:, :3], expected)
    assert np.allclose(u[:, 3:], expected)  # U = position


def test_sample_grid_cli_missing_field(tmp_path):
    case = _hex_block(
        tmp_path,
        domain={"x": (0.0, 4.0), "y": (0.0, 4.0), "z": (0.0, 4.0)},
        nx=1, ny=1, nz=1, size=2.0, cell0=(0.0, 0.0, 0.0),
        u_of_center=lambda x, y, z: (1.0, 1.0, 1.0),
        p_of_center=lambda x, y, z: 1.0,
    )
    (case / "500" / "U").unlink()
    with pytest.raises(SystemExit):
        sg.main(["--case", str(case), "--time", "500"])


def test_read_field_binary(tmp_path):
    vals = np.array([[0.0, -10.0, 0.0], [1.0, 2.0, 3.0]], dtype=">f8")
    path = tmp_path / "U"
    header = (
        _hdr("U", "volVectorField", binary=True)
        + "dimensions      [0 1 -1 0 0 0 0];\n\n"
        + "internalField   nonuniform List<vector>\n2\n("
    )
    path.write_bytes(header.encode() + vals.tobytes() + b")\n\nboundaryField\n{\n}\n")
    arr = sg._read_field(path)
    assert arr.shape == (2, 3)
    assert np.allclose(arr, [[0, -10, 0], [1, 2, 3]])


def test_read_field_binary_scalar(tmp_path):
    vals = np.array([1.0, -2.5, 3.25], dtype=">f8")
    path = tmp_path / "p"
    header = (
        _hdr("p", "volScalarField", binary=True)
        + "dimensions      [0 2 -2 0 0 0 0];\n\n"
        + "internalField   nonuniform List<scalar>\n3\n("
    )
    path.write_bytes(header.encode() + vals.tobytes() + b")")
    arr = sg._read_field(path)
    assert arr.shape == (3,)
    assert np.allclose(arr, [1.0, -2.5, 3.25])
