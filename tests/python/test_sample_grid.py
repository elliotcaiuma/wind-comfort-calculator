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
    k_of_center=None,
    omega_of_center=None,
) -> Path:
    """Write a synthetic case: nx x ny x nz hex cells of `size` m starting
    at `cell0`, with per-cell U/p from the given center-value functions.

    `k_of_center` / `omega_of_center` (default None) optionally add the
    k-ω SST turbulence scalar fields, so a test can exercise the optional
    grid_k / grid_omega sampling.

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
    k_lines = omega_lines = None
    if k_of_center is not None:
        k_lines = []
    if omega_of_center is not None:
        omega_lines = []
    for k in range(nz):
        for j in range(ny):
            for i in range(nx):
                cx = cell0[0] + size * (i + 0.5)
                cy = cell0[1] + size * (j + 0.5)
                cz = cell0[2] + size * (k + 0.5)
                ux, uy, uz = u_of_center(cx, cy, cz)
                u_lines.append(f"    ({ux} {uy} {uz})")
                p_lines.append(f"    {p_of_center(cx, cy, cz)}")
                if k_lines is not None:
                    k_lines.append(f"    {k_of_center(cx, cy, cz)}")
                if omega_lines is not None:
                    omega_lines.append(f"    {omega_of_center(cx, cy, cz)}")

    def _scalar(name: str, dims: str, lines: list) -> None:
        (case / "500" / name).write_text(
            _hdr(name, "volScalarField")
            + f"dimensions      {dims};\n\n"
            + f"internalField   nonuniform List<scalar>\n{ncells}\n(\n"
            + "\n".join(lines)
            + "\n);\n\nboundaryField\n{\n}\n"
        )

    (case / "500" / "U").write_text(
        _hdr("U", "volVectorField")
        + "dimensions      [0 1 -1 0 0 0 0];\n\n"
        + f"internalField   nonuniform List<vector>\n{ncells}\n(\n"
        + "\n".join(u_lines)
        + "\n);\n\nboundaryField\n{\n}\n"
    )
    _scalar("p", "[0 2 -2 0 0 0 0]", p_lines)
    if k_lines is not None:
        _scalar("k", "[0 2 -2 0 0 0 0]", k_lines)
    if omega_lines is not None:
        _scalar("omega", "[0 0 -1 0 0 0 0]", omega_lines)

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


def test_bbox_voxel_range_exact_overlap(tmp_path):
    """Regression for the off-by-one prefilter: a cell bbox [4.9, 5.5] on a
    unit grid overlaps ONLY voxel 5 (center 5.0). The historical
    floor((cmin-origin)/h) claimed voxel 4 as well — one phantom layer per
    axis, which let a building-corner cell claim a voxel 2 m inside the
    solid (the dc799526 phantom at (13.18, 8.02, 48.05))."""
    o = np.array([0.0, 0.0, 0.0])
    h = np.array([1.0, 1.0, 1.0])
    n = (20, 20, 20)
    cmin = np.array([[4.9, 4.9, 4.9], [5.0, 5.0, 5.0], [4.5, 4.5, 4.5],
                     [-1.0, 0.0, 0.0], [18.6, 0.0, 0.0]])
    cmax = np.array([[5.5, 5.5, 5.5], [5.5, 5.5, 5.5], [5.0, 5.0, 5.0],
                     [1.0, 1.0, 1.0], [19.5, 1.0, 1.0]])
    lo, hi = sg.bbox_voxel_range(cmin, cmax, o, h, n)
    assert lo.tolist() == [[5, 5, 5], [5, 5, 5], [5, 5, 5], [0, 0, 0], [19, 0, 0]]
    assert hi.tolist() == [[5, 5, 5], [5, 5, 5], [5, 5, 5], [1, 1, 1], [19, 1, 1]]
    # boundary centers are INCLUDED (voxel center on the face belongs to the
    # cell; the sign test keeps it there)
    cmin1 = np.array([[5.0, 5.0, 5.0]])
    cmax1 = np.array([[5.0, 5.0, 5.0]])
    lo1, hi1 = sg.bbox_voxel_range(cmin1, cmax1, o, h, n)
    assert lo1.tolist() == [[5, 5, 5]] and hi1.tolist() == [[5, 5, 5]]


def test_face_planes_lsq_ignores_jittered_collinear_triple():
    """Regression: a mid-edge refinement vertex makes (v0,v1,v2) nearly
    collinear. The 3-vertex cross product is then sub-mm jitter in
    magnitude, so its DIRECTION is garbage — on the tower case an x=const
    face normal came out (0.949, 0.316, 0), 18° off, its plane deviated
    9 cm from the face's own vertices, and the containment sign test
    flipped for fluid points within a few cm of the face (zero holes in
    the wake, phantom claims in the solid). face_planes now fits the
    least-squares plane over ALL vertices (SVD), which has no
    1/sin(theta) jitter amplification. Sign is LAPACK-determined —
    callers use the winding-agnostic centroid ref, so only |components|
    are asserted."""
    # pentagon at z≈2 whose first three verts lie along the y=0 edge with
    # sub-mm jitter (the tower corner-face shape)
    pts = np.array([
        [0.0, 0.0, 2.0],
        [1.0, -1e-4, 2.0],
        [2.0, -3e-4, 2.0001],
        [2.0, 2.0, 2.0],
        [0.0, 2.0, 2.0],
    ])
    face_off = np.array([0, 5])
    face_flat = np.array([0, 1, 2, 3, 4])
    a, n = sg.face_planes(pts, face_off, face_flat)
    assert abs(n[0, 2]) > 0.99  # face lies in the z≈2 plane
    # the fitted plane must actually pass through the face (residual at
    # the jitter floor, not the 1/sin tilt)
    dev = np.abs((pts - a[0]) @ n[0])
    assert dev.max() < 1e-3
    # exactly-collinear first triple (an exactly flat face keeps a
    # well-defined normal — only s1 ~ 0 is degenerate, not s2 ~ 0)
    pts2 = np.array([
        [0.0, 0.0, 0.0], [1.0, 0.0, 0.0], [2.0, 0.0, 0.0],
        [2.0, 1.0, 0.0], [0.0, 1.0, 0.0],
    ])
    a2, n2 = sg.face_planes(pts2, np.array([0, 5]), np.array([0, 1, 2, 3, 4]))
    assert abs(n2[0, 2]) > 0.99
    # genuinely collinear (zero-area) face -> zero normal (dropped
    # downstream by the sel = any(face_n) guard)
    _, n4 = sg.face_planes(
        np.array([[0., 0., 0.], [1., 0., 0.], [2., 0., 0.]]),
        np.array([0, 3]), np.array([0, 1, 2]),
    )
    assert not n4[0].any()
    # healthy face
    _, n3 = sg.face_planes(
        np.array([[0., 0., 0.], [2., 0., 0.], [2., 2., 0.], [0., 2., 0.]]),
        np.array([0, 4]), np.array([0, 1, 2, 3]),
    )
    assert abs(n3[0, 2]) > 0.99


def test_hole_flow_inside_bbox_kept(tmp_path):
    """A voxel that has a containing CFD cell keeps its value even where the
    building solid used to blanket-zero it — this is air passing through a
    hole in the object. The old `--solid-stl` bbox mask zeroed exactly this
    voxel (0.5, 0.5, 0.5), erasing the solved hole flow; removed 2026-11-06.
    The single 2 m cell covers [0,2]^3, so every voxel in it is 'inside the
    building bbox' and must carry the cell value. (The true-solid case — a
    voxel with NO cell — is still zeroed: test_sample_grid_values_and_zero_fill.)"""
    case = _hex_block(
        tmp_path,
        domain={"x": (0.0, 4.0), "y": (0.0, 4.0), "z": (0.0, 4.0)},
        nx=1, ny=1, nz=1, size=2.0, cell0=(0.0, 0.0, 0.0),
        u_of_center=lambda x, y, z: (1.0, 1.0, 1.0),
        p_of_center=lambda x, y, z: 101.0,
    )
    assert sg.main(["--case", str(case), "--time", "500", "--dims", "4", "4", "4"]) == 0
    u = np.loadtxt(case / "postProcessing/grid/500/grid_U.csv", comments="#", ndmin=2)
    p = np.loadtxt(case / "postProcessing/grid/500/grid_p.csv", comments="#", ndmin=2)
    # the voxel the old bbox mask used to force to 0 keeps the cell value
    assert np.allclose(_row(u, 0.5, 0.5, 0.5)[3:], (1.0, 1.0, 1.0))
    assert _row(p, 0.5, 0.5, 0.5)[3] == pytest.approx(101.0)
    assert np.allclose(_row(u, 0.5, 1.5, 0.5)[3:], (1.0, 1.0, 1.0))
    assert _row(p, 0.5, 1.5, 0.5)[3] == pytest.approx(101.0)


def test_sample_grid_turbulence_scalars(tmp_path):
    """k-ω SST turbulence scalars: sampled alongside U/p when the case has
    them, zero-filled outside the mesh like U/p. k(x,y,z)=x+2y+3z,
    omega(x,y,z)=10x; the single cell center is (1,1,1) -> k=6, omega=10."""
    case = _hex_block(
        tmp_path,
        domain={"x": (0.0, 4.0), "y": (0.0, 4.0), "z": (0.0, 4.0)},
        nx=1, ny=1, nz=1, size=2.0, cell0=(0.0, 0.0, 0.0),
        u_of_center=lambda x, y, z: (1.0, 1.0, 1.0),
        p_of_center=lambda x, y, z: 101.0,
        k_of_center=lambda x, y, z: x + 2 * y + 3 * z,
        omega_of_center=lambda x, y, z: 10.0 * x,
    )
    assert sg.main(["--case", str(case), "--time", "500", "--dims", "4", "4", "4"]) == 0
    grid = case / "postProcessing/grid/500"
    k = np.loadtxt(grid / "grid_k.csv", comments="#", ndmin=2)
    om = np.loadtxt(grid / "grid_omega.csv", comments="#", ndmin=2)
    assert k.shape == (64, 4)
    assert om.shape == (64, 4)
    # inside the cell: the cell-center value
    assert _row(k, 0.5, 0.5, 0.5)[3] == pytest.approx(6.0)
    assert _row(om, 0.5, 0.5, 0.5)[3] == pytest.approx(10.0)
    # outside: zero-filled (no containing cell), same rule as U/p
    assert _row(k, 2.5, 2.5, 0.5)[3] == 0.0
    assert _row(om, 2.5, 2.5, 0.5)[3] == 0.0


def test_sample_grid_turbulence_optional_absent(tmp_path):
    """A case with no k/omega fields writes only grid_U/grid_p (no hard
    failure, no empty turbulence CSVs) — the laminar / non-k-ω path."""
    case = _hex_block(
        tmp_path,
        domain={"x": (0.0, 4.0), "y": (0.0, 4.0), "z": (0.0, 4.0)},
        nx=1, ny=1, nz=1, size=2.0, cell0=(0.0, 0.0, 0.0),
        u_of_center=lambda x, y, z: (1.0, 1.0, 1.0),
        p_of_center=lambda x, y, z: 1.0,
    )
    assert sg.main(["--case", str(case), "--time", "500", "--dims", "4", "4", "4"]) == 0
    grid = case / "postProcessing/grid/500"
    assert (grid / "grid_U.csv").exists()
    assert (grid / "grid_p.csv").exists()
    assert not (grid / "grid_k.csv").exists()
    assert not (grid / "grid_omega.csv").exists()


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


def _cube_lattice(jitter: float = 0.0):
    """A clean 2x2x2 hex block (27 vertices at {0,1,2}^3, 8 cells, centers at
    {0.5,1.5}^3) as the raw adjacency arrays `sample_values` consumes, with
    the cell centers optionally perturbed by gaussian `jitter` (the ~1e-4
    face-centroid jitter snappyHexMesh cells carry)."""
    def pid(i, j, k):
        return (k * 3 + j) * 3 + i
    def cid(i, j, k):
        return (k * 2 + j) * 2 + i
    points = np.array(
        [(float(i), float(j), float(k)) for k in range(3) for j in range(3) for i in range(3)]
    )
    cv_off, cv = [0], []
    for k in range(2):
        for j in range(2):
            for i in range(2):
                cv += [
                    pid(i, j, k), pid(i + 1, j, k), pid(i + 1, j + 1, k), pid(i, j + 1, k),
                    pid(i, j, k + 1), pid(i + 1, j, k + 1), pid(i + 1, j + 1, k + 1), pid(i, j + 1, k + 1),
                ]
                cv_off.append(cv_off[-1] + 8)
    vc_off, vc = [0], []
    for k in range(3):
        for j in range(3):
            for i in range(3):
                cells = [
                    cid(ci, cj, ck)
                    for ck in range(max(0, k - 1), min(1, k) + 1)
                    for cj in range(max(0, j - 1), min(1, j) + 1)
                    for ci in range(max(0, i - 1), min(1, i) + 1)
                ]
                vc += sorted(cells)
                vc_off.append(vc_off[-1] + len(cells))
    centers = np.array(
        [(i + 0.5, j + 0.5, k + 0.5) for k in range(2) for j in range(2) for i in range(2)],
        dtype=float,
    )
    if jitter:
        rng = np.random.default_rng(0)
        centers = centers + rng.normal(0.0, jitter, centers.shape)
    return (
        points,
        np.array(cv_off, dtype=np.int64),
        np.array(cv, dtype=np.int64),
        np.array(vc_off, dtype=np.int64),
        np.array(vc, dtype=np.int64),
        centers,
    )


def test_sample_values_jittered_centers_linear_field():
    """Regression (2026-11-14): ~1e-4 center jitter must NOT break the
    min/max grouping. The old `np.isclose(ct, mn)` matched no cell in a
    jittered cluster (jitter > isclose tolerance), so every cell took the
    max-side weight — the weights summed to ~8 instead of 1 and a uniform
    10 m/s far field read ~80 m/s (the sphere's "way too colourful" noise).
    U = position at each cell's TRUE center (the field is physical; only the
    computed center coordinate jitters), so the trilinear blend must recover
    the query point itself — a wrong grouping either inflates it (~8x) or
    falls back to a neighbour center (1.5,1.5,1.5), both far from the answer."""
    points, cv_off, cv, vc_off, vc, centers = _cube_lattice(jitter=1e-4)
    true_centers = _cube_lattice(jitter=0.0)[5]  # the physical field U = position
    # query near the interior corner (1,1,1), contained in cell (1,1,1)=7,
    # whose nearest corner is shared by all 8 cells.
    out = sg.sample_values(
        np.array([[1.2, 1.1, 1.1]]), points, cv_off, cv, vc_off, vc, centers, true_centers,
        np.array([7]),
    )
    assert np.allclose(out[0], (1.2, 1.1, 1.1), atol=1e-3)


def test_sample_values_clean_lattice_linear_field():
    """The same 2x2x2 lattice WITHOUT jitter, a linear U = position field:
    the trilinear blend at (1.2,1.1,1.1) must equal the position itself
    (the partition of unity is exact on a clean lattice)."""
    points, cv_off, cv, vc_off, vc, centers = _cube_lattice()
    values = centers.copy()  # U = position at each center
    out = sg.sample_values(
        np.array([[1.2, 1.1, 1.1]]), points, cv_off, cv, vc_off, vc, centers, values,
        np.array([7]),
    )
    assert np.allclose(out[0], (1.2, 1.1, 1.1), atol=1e-6)


def test_sample_values_nonuniform_corner_falls_back():
    """The weight-sum guard: a corner shared by a NON-uniform cell set (a
    hanging node — here 7 of the 8 lattice cells, one refined neighbour
    missing) is not a 2x2x2 lattice, so the trilinear weights don't sum to
    1. The guard must fall back to the containing cell's own value — never
    inflate it. (Without the guard the 7-cell blend would extrapolate the
    field the same way the isclose bug did.)"""
    points, cv_off, cv, vc_off, vc, centers = _cube_lattice()
    values = centers.copy()  # U = position at each center
    # interior corner (1,1,1) = vertex 13, shared by all 8 cells; drop its last
    # cell so the candidate set is a degenerate 7-cell lattice.
    start, end = vc_off[13], vc_off[14]
    assert vc[start:end].size == 8
    vc2 = np.delete(vc, start + 7)  # drop the 8th cell of this corner's list
    vc_off2 = vc_off.copy()
    vc_off2[14:] -= 1  # every later vertex's cell-list start shifts down by 1
    out = sg.sample_values(
        np.array([[1.2, 1.1, 1.1]]), points, cv_off, cv, vc_off2, vc2, centers, values,
        np.array([7]),
    )
    # nearest-cell fallback: cell 7's center (1.5,1.5,1.5), NOT an inflated blend
    assert np.allclose(out[0], (1.5, 1.5, 1.5), atol=1e-6)
