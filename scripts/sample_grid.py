#!/usr/bin/env python3
"""Resample a solved case onto the viewer's regular grid.

v2412 has NO `sample` function object (src/sampling contains only
probes/patchProbes), so the grid for the cache converter is produced
after the solve, directly from the native OpenFOAM files — no VTK round
trip (foamToVTK v2412 remaps axes, writes snapped polyhedra in a lossy
hex/wedge encoding, and downcasts to float32; its output is kept only
for ParaView fact-checks):

    python3 scripts/sample_grid.py --case DIR --time T [--dims 96 96 64]

Reads (pure numpy — no OpenFOAM or VTK needed at post-process time):
  constant/polyMesh/{points,faces,owner,neighbour}
      (a v2412 polyMesh has no `cells` file — the cell->face list is
      derived by inverting owner/neighbour, as OpenFOAM does internally)
  <case>/<time>/{U,p}                     (ascii or binary internalField)
  <case>/<time>/{k,omega}                 (OPTIONAL — the k-ω SST turbulence
                                           scalars; sampled alongside U/p when
                                           the case carries them, the B3
                                           turbulence-viz feed)

and writes postProcessing/grid/<time>/ (or --out):

    grid_U.csv     `# x y z Ux Uy Uz` header + one row per voxel, x-fastest
    grid_p.csv     `# x y z p`
    grid_k.csv     `# x y z k`     (only when the case has a k field)
    grid_omega.csv `# x y z omega` (only when the case has an omega field)

Grid convention: `--dims` voxels span the case domain (case_info.json
`domain`), voxel centers at `origin + (i + 0.5) * span / N` per axis.
postprocess_forces.py derives origin/spacing from the CSV itself, so the
converter's `_grid_indices` (rint((xyz-origin)/spacing)) lands on exact
integers. Voxels with no containing CFD cell (inside the solid) are written
as 0 — the physically sensible solid fill. A voxel strictly inside the
building's bbox that DOES have a cell is NOT zero-filled: that is air
passing through a hole in the object, and its solved flow is real data the
viewer must keep (the old `--solid-stl` blanket bbox zero-fill erased
exactly this — removed 2026-11-06; the no-cell rule above is the only solid
mask, and the viewer's integrator additionally stops lines whose sampled
speed collapses to the wall-band noise floor).

Interpolation: a voxel gets the trilinear combination of the cell-center
values of the cells sharing the corner of its containing cell nearest to
the voxel (the center-lattice scheme VTK's GeneralDataSetInterpolator
uses). The containing cell is found by testing the voxel against every
face plane of the cell's polyhedron; the expected sign of each face
distance is taken from the cell centroid (winding-agnostic — OpenFOAM
face windings are owner-relative, so raw face normals are mixed inside
a cell). Works for hex/wedge/penta/snapped cells alike. The "min vs
max" center grouping along each axis is a midpoint split (NOT isclose):
cell centers are face-centroid averages and carry ~1e-4 float jitter,
larger than isclose's tolerance, so an isclose split matched no cell and
made every weight the max-side weight — the weights summed to ~N instead
of 1 and the value was extrapolated ~N×. Degenerate candidate sets
(refinement transitions, more/fewer than 2 cells at the corner, query
outside the candidate-center box, or weights that don't sum to 1) fall
back to the containing cell's own value.
"""
from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path

import numpy as np

_NUM = r"-?\d+\.?\d*(?:[eE][+-]?\d+)?"
_TOL = 1e-6  # m, signed-distance tolerance for the face-plane test


# ------------------------------------------------------------ file readers

def _strip_comments(text: str) -> str:
    text = re.sub(r"/\*.*?\*/", "", text, flags=re.S)
    return re.sub(r"//[^\n]*", "", text)


def _read_count_body(path: Path) -> tuple[int, str]:
    """OpenFOAM List file -> (count, text after the opening `(`)."""
    text = _strip_comments(path.read_text())
    m = re.search(r"^\s*(\d+)\s*(?:\n\s*\(|\()", text, flags=re.M)
    if not m:
        sys.exit(f"{path}: cannot find list header `n (`")
    return int(m.group(1)), text[m.end():]


def _read_intlist(path: Path) -> np.ndarray:
    count, body = _read_count_body(path)
    body = body[: body.rindex(")")]
    vals = np.array(re.findall(r"-?\d+", body), dtype=np.int64)
    if vals.size != count:
        sys.exit(f"{path}: expected {count} values, got {vals.size}")
    return vals


def _read_points(path: Path) -> np.ndarray:
    count, body = _read_count_body(path)
    body = body[: body.rindex(")")]
    vals = np.array(re.findall(_NUM, body), dtype=np.float64)
    if vals.size != count * 3:
        sys.exit(f"{path}: expected {count * 3} values, got {vals.size}")
    return vals.reshape(count, 3)


def _read_faces(path: Path) -> tuple[np.ndarray, np.ndarray]:
    """faces file -> (offsets (n_faces+1,), flat vertex ids), CSR per face."""
    count, body = _read_count_body(path)
    body = body[: body.rindex(")")]
    per_face = np.array(
        [int(x) for x in re.findall(r"^\s*(\d+)\s*\(", body, flags=re.M)],
        dtype=np.int64,
    )
    if per_face.size != count:
        sys.exit(f"{path}: expected {count} faces, parsed {per_face.size}")
    toks = np.array(re.findall(r"-?\d+", body), dtype=np.int64)
    starts = np.concatenate([[0], np.cumsum(1 + per_face)[:-1]])
    if toks.size != int(starts[-1] + 1 + per_face[-1]):
        sys.exit(f"{path}: face token stream inconsistent")
    total = int(per_face.sum())
    j = np.arange(total) - np.repeat(np.cumsum(per_face) - per_face, per_face)
    flat = toks[np.repeat(starts, per_face) + 1 + j]
    return np.concatenate([[0], np.cumsum(per_face)]), flat


def _read_field(path: Path) -> np.ndarray:
    """internalField (ascii or binary) -> (n,) or (n,3) float64."""
    raw = path.read_bytes()
    text = raw.decode("utf-8", errors="replace")
    fmt = re.search(r"format\s+(\w+)\s*;", text)
    if not fmt:
        sys.exit(f"{path}: no FoamFile format line")
    pat = r"internalField\s+.*?\n\s*(\d+)\s*(?:\n\s*\(|\()"
    if fmt.group(1) == "binary":
        # header offsets from the RAW text (comments shift stripped offsets);
        # binary data = exactly count*nc big-endian float64 after the `(`
        m = re.search(pat, text, flags=re.S)
        if not m:
            sys.exit(f"{path}: no internalField block")
        count = int(m.group(1))
        nc = 3 if "List<vector>" in text else 1
        i = m.end()
        while raw[i:i + 1] in (b" ", b"\n", b"\t", b"\r"):
            i += 1
        end = i + count * nc * 8
        if end > len(raw) or raw[end:end + 1] != b")":
            sys.exit(f"{path}: short or malformed binary field")
        arr = np.frombuffer(raw[i:end], dtype=">f8").copy()
        return arr.reshape(count, nc) if nc > 1 else arr
    stripped = _strip_comments(text)
    m = re.search(pat, stripped, flags=re.S)
    if not m:
        sys.exit(f"{path}: no internalField block")
    count = int(m.group(1))
    nc = 3 if "List<vector>" in text else 1
    body = stripped[m.end():]
    # the internalField list ends before `boundaryField` — a blind
    # rindex(")") would land on a boundaryField uniformValue vector
    cut = body.find("boundaryField")
    if cut != -1:
        body = body[:cut]
    body = body[: body.rindex(")")]
    vals = np.array(re.findall(_NUM, body), dtype=np.float64)
    if vals.size != count * nc:
        sys.exit(f"{path}: expected {count * nc} values, got {vals.size}")
    return vals.reshape(count, nc) if nc > 1 else vals


# ------------------------------------------------------------- topology

def internal_face_labels(boundary_path: Path, n_faces: int) -> np.ndarray:
    """Internal face labels (ascending) from the boundary file.

    OpenFOAM's `neighbour[i]` refers to the i-th INTERNAL face in ascending
    label order; which labels are internal is only recoverable from
    `boundary` (each patch lists `nFaces`/`startFace`).
    """
    text = _strip_comments(boundary_path.read_text())
    bnd: set[int] = set()
    for nf, sf in re.findall(r"nFaces\s+(\d+)[^}]*?startFace\s+(\d+)", text):
        bnd.update(range(int(sf), int(sf) + int(nf)))
    return np.array(sorted(set(range(n_faces)) - bnd), dtype=np.int64)


def cell_faces(
    owner: np.ndarray, neighbour: np.ndarray, int_labels: np.ndarray
) -> tuple[np.ndarray, np.ndarray, int]:
    """Invert owner/neighbour -> (offsets (n_cells+1,), face ids, n_cells).

    Every internal face belongs to owner[f] AND neighbour[f]; boundary
    faces to owner[f] only. `int_labels` maps neighbour[i] to its face.
    """
    if neighbour.size != int_labels.size:
        sys.exit(
            f"owner/neighbour inconsistent: {neighbour.size} neighbours vs "
            f"{int_labels.size} internal faces"
        )
    cells = np.concatenate([owner, neighbour])
    faces = np.concatenate(
        [np.arange(owner.size, dtype=np.int64), int_labels.astype(np.int64)]
    )
    order = np.argsort(cells, kind="stable")
    n_cells = int(cells.max()) + 1
    counts = np.bincount(cells[order], minlength=n_cells)
    if int(counts.sum()) != cells.size:
        sys.exit("cell_faces: inconsistent face ownership")
    return np.concatenate([[0], np.cumsum(counts)]), faces[order], n_cells


def face_planes(
    points: np.ndarray, face_off: np.ndarray, face_flat: np.ndarray
) -> tuple[np.ndarray, np.ndarray]:
    """Per face: (plane point a (F,3), unit normal n (F,3)).

    The plane is the least-squares fit through ALL of the face's
    vertices (SVD of the per-face vertex covariance, centered on the
    face mean first — in absolute coordinates the 1-mm vertex jitter is
    swamped by roundoff of the ~1200-magnitude terms). n is zero for
    degenerate (collinear) faces. The direction is owner-relative, so
    callers must not assume a global orientation.

    Why not the textbook (v1-v0) x (v2-v0): snappy mid-edge refinement
    vertices make (v0,v1,v2) near-collinear, and the tiny cross
    product's direction is then set by sub-mm vertex jitter — on the
    tower case an x=const face normal came out 18° off, the fitted
    plane deviated up to 1.1 m from the face's own vertices, and the
    containment sign test flipped for fluid points within a few cm of
    the face (zero holes in the wake, phantom claims inside the solid).
    A threshold on the triple's slenderness cannot fix this in general
    (the jitter tilt scales as 1/sin(theta) for ANY skinny triple); the
    LSQ plane has no such amplification and is the best single plane
    even for genuinely non-planar snappy faces.
    """
    F = face_off.size - 1
    fv = points[face_flat]
    k = face_off[1:] - face_off[:-1]
    fsum = np.zeros((F, 3))
    for ax in range(3):
        fsum[:, ax] = np.add.reduceat(fv[:, ax], face_off[:-1])
    a = fsum / k[:, None]  # per-face vertex mean = plane point
    # per-vertex FACE ID (a position-within-face index would index a
    # near the wrong face — the w below must be centered per face)
    face_id = np.repeat(np.arange(F), k)
    w = fv - a[face_id]  # |w| <= face size -> no cancellation in S
    S = np.zeros((F, 3, 3))
    for i in range(3):
        for j in range(3):
            S[:, i, j] = np.add.reduceat(w[:, i] * w[:, j], face_off[:-1])
    _, s, Vt = np.linalg.svd(S, full_matrices=False)
    nrm = Vt[:, 2, :]  # smallest-singular-vector = min-variance normal
    # collinear/point faces have ~zero AREA (s1). Planarity (s2 ~ 0)
    # does NOT qualify — a perfectly flat face has a well-defined
    # normal (its exact null vector, stable to ~1e-14 rad).
    nrm[s[:, 1] <= 1e-9 * np.maximum(s[:, 0], 1e-300)] = 0.0
    nn = np.linalg.norm(nrm, axis=1, keepdims=True)
    good = nn[:, 0] > 1e-12
    nrm[good] /= nn[good]
    return a, nrm


def _cell_vertex_pairs(
    face_off: np.ndarray,
    face_flat: np.ndarray,
    owner: np.ndarray,
    neighbour: np.ndarray,
    int_labels: np.ndarray,
) -> tuple[np.ndarray, np.ndarray]:
    """Expand cell->face->vertex -> (cells, verts) pair arrays."""
    pair_cells = np.concatenate([owner, neighbour])
    pair_faces = np.concatenate(
        [np.arange(owner.size, dtype=np.int64), int_labels.astype(np.int64)]
    )
    n_f = face_off[1:] - face_off[:-1]
    k = n_f[pair_faces]
    total = int(k.sum())
    j = np.arange(total) - np.repeat(np.cumsum(k) - k, k)
    verts = face_flat[np.repeat(face_off[:-1][pair_faces], k) + j]
    cells = np.repeat(pair_cells, k)
    # only pairs whose cell actually lists the face (cf is cell-sorted;
    # pair_cells/pair_faces already carry exactly the cf membership, so
    # both arrays are the same size and consistent by construction)
    assert cells.size == verts.size
    return cells, verts


def _vertex_csr(
    cells: np.ndarray, verts: np.ndarray
) -> tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
    """(cells, verts) pairs -> CSR both ways."""
    corder = np.argsort(cells, kind="stable")
    n_cells = int(cells.max()) + 1
    cv_off = np.concatenate(
        [[0], np.cumsum(np.bincount(cells[corder], minlength=n_cells))]
    )
    cv = verts[corder]
    vorder = np.argsort(verts, kind="stable")
    n_verts = int(verts.max()) + 1
    vc_off = np.concatenate(
        [[0], np.cumsum(np.bincount(verts[vorder], minlength=n_verts))]
    )
    vc = cells[vorder]
    return cv_off, cv, vc_off, vc


def _cell_bboxes(
    points: np.ndarray,
    cells: np.ndarray,
    verts: np.ndarray,
    n_cells: int,
) -> tuple[np.ndarray, np.ndarray]:
    """Per-cell (min, max) over its (cell, vertex) pairs."""
    order = np.argsort(cells, kind="stable")
    vs = verts[order]
    # segment starts in the sorted pair array (NOT cell_off — that counts
    # face pairs, not vertex pairs)
    seg = np.concatenate([[0], np.cumsum(np.bincount(cells, minlength=n_cells))[:-1]])
    cmin = np.empty((n_cells, 3))
    cmax = np.empty((n_cells, 3))
    for ax in range(3):
        col = points[vs, ax]
        cmin[:, ax] = np.minimum.reduceat(col, seg)
        cmax[:, ax] = np.maximum.reduceat(col, seg)
    return cmin, cmax


def cell_centers(
    points: np.ndarray,
    face_off: np.ndarray,
    face_flat: np.ndarray,
    cf: np.ndarray,
    cell_off: np.ndarray,
    n_cells: int,
) -> np.ndarray:
    """Cell center = mean of its face centroids (OpenFOAM convention)."""
    fv = points[face_flat]
    n_f = face_off[1:] - face_off[:-1]
    fsum = np.zeros((n_f.size, 3))
    for ax in range(3):
        fsum[:, ax] = np.add.reduceat(fv[:, ax], face_off[:-1])
    fcen = fsum / n_f[:, None]
    csum = np.zeros((n_cells, 3))
    n_cf = cell_off[1:] - cell_off[:-1]
    for ax in range(3):
        csum[:, ax] = np.add.reduceat(fcen[cf, ax], cell_off[:-1])
    return csum / n_cf[:, None]


# ------------------------------------------------------------- sampling

def grid_points(
    dom: dict, dims: tuple[int, int, int]
) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Cell-center points over the domain, x-fastest. Returns
    (points (N,3), origin (first center per axis), spacing per axis)."""
    axes, spac = [], []
    for i, ax in enumerate("xyz"):
        lo, hi = dom[ax]
        nn = dims[i]
        s = (hi - lo) / nn
        axes.append(lo + (np.arange(nn) + 0.5) * s)
        spac.append(s)
    xx, yy, zz = np.meshgrid(*axes, indexing="ij")  # shape (nx, ny, nz)
    # x-fastest: transpose so x is the last (fastest-ravelling) axis
    t = (2, 1, 0)
    return (
        np.column_stack([xx.transpose(t).ravel(), yy.transpose(t).ravel(),
                         zz.transpose(t).ravel()]),
        np.array([float(a[0]) for a in axes]),
        np.array([float(s) for s in spac]),
    )


def bbox_voxel_range(
    cmin: np.ndarray,
    cmax: np.ndarray,
    origin: np.ndarray,
    h: np.ndarray,
    n: tuple[int, int, int],
) -> tuple[np.ndarray, np.ndarray]:
    """Per cell, per axis: the inclusive voxel-index range whose voxel CENTERS
    (origin + i*h) lie inside the cell bbox [cmin, cmax].

    i >= (cmin-o)/h and i <= (cmax-o)/h  ->  i in [ceil((cmin-o)/h),
    floor((cmax-o)/h)]. (The historical `floor((cmin-o)/h)` claimed one
    phantom voxel layer per axis beyond the cell — harmless in open fluid,
    but it let a cell 2 m outside the building corner claim a voxel inside
    the solid; the face sign test alone cannot always reject it because
    snappy corner faces are non-planar and their plane fit is 3-vertex
    approximate.)
    """
    lo = np.ceil((cmin - origin) / h - 1e-9).astype(np.int64)
    hi = np.floor((cmax - origin) / h + 1e-9).astype(np.int64)
    for a in range(3):
        lo[:, a] = np.clip(lo[:, a], 0, n[a] - 1)
        hi[:, a] = np.clip(hi[:, a], 0, n[a] - 1)
    return lo, hi


def assign_cells(
    qpts: np.ndarray,
    cmin: np.ndarray,
    cmax: np.ndarray,
    face_a: np.ndarray,
    face_n: np.ndarray,
    cf: np.ndarray,
    cell_off: np.ndarray,
    centers: np.ndarray,
    origin: np.ndarray,
    h: np.ndarray,
    n: tuple[int, int, int],
) -> np.ndarray:
    """For each query point, the id of a cell containing it (-1 if none).

    Loop over cells, sign-test the (few) voxels each cell's bbox
    overlaps. The expected sign of each face distance is that of the
    cell centroid (inside the convex cell), which makes the test
    winding-agnostic. Voxels claimed by several cells (boundary cases)
    go to the lowest cell id.
    """
    m = cmin.shape[0]
    assigned = np.full(qpts.shape[0], -1, dtype=np.int64)
    blo, bhi = bbox_voxel_range(cmin, cmax, origin, h, n)
    nx, ny, nz = n
    for c in range(m):
        # x-fastest flat index (matches grid_points): (k*nx*ny + j)*nx + i
        idx = np.fromiter(
            (
                bz * nx * ny + by * nx + bx
                for bz in range(blo[c, 2], bhi[c, 2] + 1)
                for by in range(blo[c, 1], bhi[c, 1] + 1)
                for bx in range(blo[c, 0], bhi[c, 0] + 1)
            ),
            dtype=np.int64,
            count=int(
                (bhi[c, 0] - blo[c, 0] + 1)
                * (bhi[c, 1] - blo[c, 1] + 1)
                * (bhi[c, 2] - blo[c, 2] + 1)
            ),
        )
        if idx.size == 0 or not np.any(assigned[idx] < 0):
            continue
        f = cf[cell_off[c] : cell_off[c + 1]]
        sel = np.any(face_n[f], axis=1)  # drop degenerate (zero-normal) faces
        if not sel.any():
            continue
        fa = face_a[f[sel]]
        fn = face_n[f[sel]]
        # signed distance of the cell centroid to each face plane
        s0 = ((centers[c][None, :] - fa) * fn).sum(axis=1)
        keep = np.abs(s0) > 1e-9  # centroid-on-face => orientation unknown
        if not keep.any():
            continue
        s = ((qpts[idx][:, None, :] - fa[keep][None, :, :])
             * fn[keep][None, :, :]).sum(axis=2)
        ref = np.sign(s0[keep])
        inside = (s * ref[None, :] >= -_TOL).all(axis=1)
        take = np.flatnonzero(inside & (assigned[idx] < 0))
        assigned[idx[take]] = c
    return assigned


def sample_values(
    qpts: np.ndarray,
    points: np.ndarray,
    cv_off: np.ndarray,
    cv: np.ndarray,
    vc_off: np.ndarray,
    vc: np.ndarray,
    centers: np.ndarray,
    values: np.ndarray,
    assigned: np.ndarray,
) -> np.ndarray:
    """Trilinear cell-center values at qpts; unassigned points get 0.

    `values` is (n_cells,) or (n_cells,3); `assigned` maps each query to
    a containing cell (-1 = none).
    """
    p = qpts.shape[0]
    out = np.zeros((p,) + values.shape[1:], dtype=np.float64)
    sel_idx = np.flatnonzero(assigned >= 0)
    if sel_idx.size == 0:
        return out
    a = assigned[sel_idx]
    qs = qpts[sel_idx]
    k = qs.shape[0]

    # corner of the containing cell nearest to the query point
    near_v = np.empty(k, dtype=np.int64)
    for i in range(k):
        c = a[i]
        v = cv[cv_off[c] : cv_off[c + 1]]
        d = points[v] - qs[i]
        near_v[i] = v[int(np.argmin(np.einsum("ij,ij->i", d, d)))]

    # group queries by corner (sorted, stable) -> contiguous runs
    sv = near_v
    order = np.argsort(sv, kind="stable")
    sv_s = sv[order]
    chg = np.empty(sv_s.size, dtype=bool)
    chg[0] = True
    chg[1:] = np.diff(sv_s) != 0
    uniq_v = sv_s[chg]
    offs = np.searchsorted(sv_s, uniq_v, side="left")
    ends = np.searchsorted(sv_s, uniq_v + 1, side="left")
    for gi, v in enumerate(uniq_v):
        g = order[offs[gi] : ends[gi]]
        abs_idx = sel_idx[g]
        # cells sharing corner v (unique: a cell lists a vertex once per
        # incident face, which would double-count its trilinear weight)
        cand = np.unique(vc[vc_off[v] : vc_off[v + 1]])
        if cand.size < 2:
            out[abs_idx] = values[a[g]]
            continue
        ct = centers[cand]
        w = np.ones((g.size, cand.size))
        ok = np.ones(g.size, dtype=bool)
        for ax in range(3):
            mn = float(ct[:, ax].min())
            mx = float(ct[:, ax].max())
            if mx - mn <= 1e-12:
                continue
            qa = qs[g][:, ax]
            wa = (mx - qa) / (mx - mn)  # weight of the min-center side
            # Split "min" vs "max" center by the midpoint, NOT np.isclose —
            # cell centers carry ~1e-4 float jitter (face-centroid averaging),
            # larger than isclose's tolerance, so isclose matched no cell and
            # every cell took the 1-wa weight: the weights summed to ~N instead
            # of 1, extrapolating the value ~7x (the sphere's far field read
            # 66 m/s where the true field is 10 m/s). The midpoint split is
            # jitter-safe (jitter << the ~cell-size gap to the midpoint).
            is_min = ct[:, ax] <= (mn + mx) / 2.0
            w *= np.where(is_min[None, :], wa[:, None], 1.0 - wa[:, None])
            ok &= (qa > mn - 1e-9) & (qa < mx + 1e-9)
        # A degenerate lattice (refinement transition / hanging node) has more
        # than two center values per axis, so the trilinear weights don't sum
        # to 1 — the value would be inflated. Fall back to the containing
        # cell's own value there too (a clean 2x2x2 lattice sums to exactly 1).
        ok &= np.isclose(w.sum(axis=1), 1.0, rtol=1e-3, atol=1e-3)
        wv = w @ values[cand]
        fb = values[a[g]]
        if values.ndim == 2:
            out[abs_idx] = np.where(ok[:, None], wv, fb)
        else:
            out[abs_idx] = np.where(ok, wv, fb)
    return out


# ------------------------------------------------------------------ main

def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    ap.add_argument("--case", required=True, type=Path)
    ap.add_argument("--time", required=True, type=str,
                    help="solved time dir (e.g. 500)")
    ap.add_argument("--dims", type=int, nargs=3, default=(96, 96, 64),
                    metavar=("NX", "NY", "NZ"),
                    help="viewer grid resolution (default 96 96 64)")
    ap.add_argument("--out", type=Path, default=None,
                    help="output dir (default <case>/postProcessing/grid/<time>)")
    args = ap.parse_args(argv)

    case: Path = args.case
    for f in (
        case / "case_info.json",
        case / "constant" / "polyMesh" / "points",
        case / "constant" / "polyMesh" / "faces",
        case / "constant" / "polyMesh" / "owner",
        case / "constant" / "polyMesh" / "neighbour",
        case / "constant" / "polyMesh" / "boundary",
        case / args.time / "U",
        case / args.time / "p",
    ):
        if not f.exists():
            sys.exit(f"missing {f} — is this a finished make_case.py case?")

    out = args.out or case / "postProcessing" / "grid" / args.time
    out.mkdir(parents=True, exist_ok=True)

    pm = case / "constant" / "polyMesh"
    points = _read_points(pm / "points")
    # domain from case_info (make_case.py); older cases fall back to the
    # point cloud's bbox (== the background blockMesh box)
    info = json.loads((case / "case_info.json").read_text())
    dom_info = info.get("domain")
    if dom_info:
        dom = {ax: tuple(dom_info[ax]) for ax in "xyz"}
    else:
        lo, hi = points.min(axis=0), points.max(axis=0)
        dom = {"x": (float(lo[0]), float(hi[0])),
               "y": (float(lo[1]), float(hi[1])),
               "z": (float(lo[2]), float(hi[2]))}
    face_off, face_flat = _read_faces(pm / "faces")
    owner = _read_intlist(pm / "owner")
    neighbour = _read_intlist(pm / "neighbour")
    U = _read_field(case / args.time / "U")
    p = _read_field(case / args.time / "p")

    int_labels = internal_face_labels(pm / "boundary", face_off.size - 1)
    cell_off, cf, n_cells = cell_faces(owner, neighbour, int_labels)
    if U.shape[0] != n_cells or p.shape[0] != n_cells:
        sys.exit(f"mesh has {n_cells} cells but U has {U.shape[0]}, p has {p.shape[0]}")
    # k-ω SST turbulence scalars, sampled alongside U/p when the case carries
    # them (the B3 turbulence-viz feed). Optional per field: a laminar /
    # non-k-ω case has no k or omega, so its grid_k / grid_omega CSVs are simply
    # not written (no hard failure — the viewer omits the turbulence data).
    tdir = case / args.time
    turb_fields = []  # (tag, cell-field (n_cells,))
    for name in ("k", "omega"):
        fpath = tdir / name
        if fpath.exists():
            field = _read_field(fpath)
            if field.shape[0] != n_cells:
                sys.exit(f"mesh has {n_cells} cells but {name} has {field.shape[0]}")
            turb_fields.append((name, field))
    print(f"mesh: {points.shape[0]} points, {face_off.size - 1} faces, "
          f"{n_cells} cells"
          + (f", sampling {', '.join(t for t, _ in turb_fields)}" if turb_fields else ""))

    face_a, face_n = face_planes(points, face_off, face_flat)
    pv_cells, pv_verts = _cell_vertex_pairs(
        face_off, face_flat, owner, neighbour, int_labels
    )
    cv_off, cv, vc_off, vc = _vertex_csr(pv_cells, pv_verts)
    cmin, cmax = _cell_bboxes(points, pv_cells, pv_verts, n_cells)
    centers = cell_centers(points, face_off, face_flat, cf, cell_off, n_cells)

    dims = tuple(args.dims)  # type: ignore[arg-type]
    pts, origin, h = grid_points(dom, dims)
    print(f"grid: {pts.shape[0]} points, origin={origin}, spacing={h}")

    assigned = assign_cells(
        pts, cmin, cmax, face_a, face_n, cf, cell_off, centers, origin, h, dims
    )
    u = sample_values(pts, points, cv_off, cv, vc_off, vc, centers, U, assigned)
    pv_ = sample_values(pts, points, cv_off, cv, vc_off, vc, centers, p, assigned)
    turb_grid = [(tag, sample_values(pts, points, cv_off, cv, vc_off, vc,
                                     centers, field, assigned))
                 for tag, field in turb_fields]
    n_missing = int((assigned < 0).sum())
    print(f"zero-filled {n_missing}/{pts.shape[0]} voxels "
          f"(no containing cell / building interior)")

    np.savetxt(out / "grid_U.csv",
               np.column_stack([pts, u]),
               header="x y z Ux Uy Uz", comments="# ", fmt="%.6f")
    np.savetxt(out / "grid_p.csv",
               np.column_stack([pts, pv_]),
               header="x y z p", comments="# ", fmt="%.6f")
    print(f"wrote {out / 'grid_U.csv'} and {out / 'grid_p.csv'}")
    for tag, vals in turb_grid:
        csv = out / f"grid_{tag}.csv"
        np.savetxt(csv, np.column_stack([pts, vals]),
                   header=f"x y z {tag}", comments="# ", fmt="%.6f")
        print(f"wrote {csv}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
