"""OpenFOAM case mesh readers + general point sampling (pure numpy).

The mesh readers, topology helpers and the cell-center trilinear sampler are
moved here from `scripts/sample_grid.py` (the viewer-grid CLI) so the dataset
exporter can share them without duplicating the physics of sampling.
`sample_grid.py` re-exports every name, so its CLI and its tests are unchanged.

On top of the viewer path this module adds a GENERAL point locator:

    locate_cells(qpts, mesh)     arbitrary world query points (any orientation)
    sample_points(mesh, fields, qpts) -> ({name: values}, valid_mask)

The viewer grid is axis-aligned, so `assign_cells` buckets voxels with a
formula (`bbox_voxel_range` + flat index). The dataset's canonical grid is
wind-aligned and therefore ROTATED against the solver's world axes when
azimuth != 0, so the locator here buckets query points and cells into a uniform
3-D grid instead, builds (point, cell) pairs from bbox containment and runs
the same winding-agnostic face-plane test on the pairs. The interpolation is
the same `sample_values` (center-lattice trilinear with per-corner fallback).
"""
from __future__ import annotations

import re
import sys
from dataclasses import dataclass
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


def _nearest_corner(qs, a, points, cv_off, cv):
    """Per selected query, the vertex of its cell nearest to the query.

    Vectorised over all queries: expand each query's cell-vertex list into
    (query, vertex) pairs, then lexsort by (query, squared distance) and take
    the first row of each query (stable ties -> first vertex, like argmin).
    """
    cnt = cv_off[a + 1] - cv_off[a]
    st = cv_off[a]
    if (cnt == 0).any():
        raise ValueError("cell has no vertices (invalid polyMesh)")
    total = int(cnt.sum())
    out = np.empty(qs.shape[0], dtype=np.int64)
    if total == 0:
        return out
    qidx = np.repeat(np.arange(a.size), cnt)
    offs = np.arange(total) - np.repeat(np.cumsum(cnt) - cnt, cnt)
    verts = cv[np.repeat(st, cnt) + offs]
    d = points[verts] - qs[qidx]
    dist2 = np.einsum("ij,ij->i", d, d)
    order = np.lexsort((dist2, qidx))
    q_sorted = qidx[order]
    first = np.ones(total, dtype=bool)
    first[1:] = q_sorted[1:] != q_sorted[:-1]
    out[q_sorted[first]] = verts[order][first]
    return out


def _trilinear_sample(
    qpts, points, cv_off, cv, vc_off, vc, centers, fields, assigned
):
    """Trilinear cell-center sampling for one or more fields at qpts.

    `fields` maps name -> (n_cells,) or (n_cells,3). Unassigned points get 0.
    The corner weights are computed once per corner group and applied to
    every field, so sampling U/p/k/omega together costs one weight pass.
    """
    p = qpts.shape[0]
    vals_by_name = {nm: np.asarray(v) for nm, v in fields.items()}
    outs = {
        nm: np.zeros((p,) + v.shape[1:], dtype=np.float64)
        for nm, v in vals_by_name.items()
    }
    sel_idx = np.flatnonzero(assigned >= 0)
    if sel_idx.size == 0:
        return outs
    a = assigned[sel_idx]
    qs = qpts[sel_idx]

    near_v = _nearest_corner(qs, a, points, cv_off, cv)

    # group queries by corner (sorted, stable) -> contiguous runs
    order = np.argsort(near_v, kind="stable")
    sv_s = near_v[order]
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
            for nm, values in vals_by_name.items():
                outs[nm][abs_idx] = values[a[g]]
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
            # Split "min" vs "max" center by the midpoint, NOT np.isclose  - 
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
        # to 1  -  the value would be inflated. Fall back to the containing
        # cell's own value there too (a clean 2x2x2 lattice sums to exactly 1).
        ok &= np.isclose(w.sum(axis=1), 1.0, rtol=1e-3, atol=1e-3)
        for nm, values in vals_by_name.items():
            wv = w @ values[cand]
            fb = values[a[g]]
            if values.ndim == 2:
                outs[nm][abs_idx] = np.where(ok[:, None], wv, fb)
            else:
                outs[nm][abs_idx] = np.where(ok, wv, fb)
    return outs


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
    return _trilinear_sample(
        qpts, points, cv_off, cv, vc_off, vc, centers, {"_": values}, assigned
    )["_"]


# --------------------------------------------- general mesh + point locator

@dataclass
class MeshData:
    """Parsed polyMesh + derived geometry for point containment/interpolation."""

    points: np.ndarray       # (n_points, 3)
    face_off: np.ndarray     # (n_faces+1,) CSR offsets into face_flat
    face_flat: np.ndarray    # flat face vertex ids
    owner: np.ndarray
    neighbour: np.ndarray
    int_labels: np.ndarray   # internal face labels (ascending)
    cell_off: np.ndarray     # (n_cells+1,) CSR offsets into cf
    cf: np.ndarray           # cell -> face ids
    n_cells: int
    face_a: np.ndarray       # (n_faces, 3) face plane point
    face_n: np.ndarray       # (n_faces, 3) unit face plane normal (0 = degenerate)
    cv_off: np.ndarray       # cell -> vertex CSR offsets
    cv: np.ndarray           # cell -> vertex ids
    vc_off: np.ndarray       # vertex -> cell CSR offsets
    vc: np.ndarray           # vertex -> cell ids
    cmin: np.ndarray         # (n_cells, 3) cell bbox min
    cmax: np.ndarray         # (n_cells, 3) cell bbox max
    centers: np.ndarray      # (n_cells, 3) cell centers


def build_mesh(
    points: np.ndarray,
    face_off: np.ndarray,
    face_flat: np.ndarray,
    owner: np.ndarray,
    neighbour: np.ndarray,
    int_labels: np.ndarray,
) -> MeshData:
    """Derive faces/cells/centers/bboxes from the raw polyMesh arrays."""
    cell_off, cf, n_cells = cell_faces(owner, neighbour, int_labels)
    face_a, face_n = face_planes(points, face_off, face_flat)
    pv_cells, pv_verts = _cell_vertex_pairs(
        face_off, face_flat, owner, neighbour, int_labels
    )
    cv_off, cv, vc_off, vc = _vertex_csr(pv_cells, pv_verts)
    cmin, cmax = _cell_bboxes(points, pv_cells, pv_verts, n_cells)
    centers = cell_centers(points, face_off, face_flat, cf, cell_off, n_cells)
    return MeshData(
        points=points, face_off=face_off, face_flat=face_flat,
        owner=owner, neighbour=neighbour, int_labels=int_labels,
        cell_off=cell_off, cf=cf, n_cells=n_cells,
        face_a=face_a, face_n=face_n,
        cv_off=cv_off, cv=cv, vc_off=vc_off, vc=vc,
        cmin=cmin, cmax=cmax, centers=centers,
    )


def load_mesh(poly_mesh_dir) -> MeshData:
    """Read a case's constant/polyMesh directory into MeshData."""
    pm = Path(poly_mesh_dir)
    points = _read_points(pm / "points")
    face_off, face_flat = _read_faces(pm / "faces")
    owner = _read_intlist(pm / "owner")
    neighbour = _read_intlist(pm / "neighbour")
    int_labels = internal_face_labels(pm / "boundary", face_off.size - 1)
    return build_mesh(points, face_off, face_flat, owner, neighbour, int_labels)


def load_case(case_dir, time: str, names=("U", "p", "k", "omega")):
    """Load a solved case -> (MeshData, {name: field array}).

    U and p are required; every other name in `names` is loaded when its file
    exists in `<case>/<time>/` (k/omega are optional, like sample_grid.py).
    """
    case = Path(case_dir)
    mesh = load_mesh(case / "constant" / "polyMesh")
    tdir = case / str(time)
    fields: dict[str, np.ndarray] = {}
    for name in names:
        path = tdir / name
        if name in ("U", "p") and not path.exists():
            sys.exit(f"missing {path}")
        if path.exists():
            field = _read_field(path)
            if field.shape[0] != mesh.n_cells:
                sys.exit(
                    f"mesh has {mesh.n_cells} cells but {name} has {field.shape[0]}"
                )
            fields[name] = field
    return mesh, fields


def latest_time(case_dir) -> str:
    """The newest numeric time directory that holds a solved U field."""
    case = Path(case_dir)
    candidates = []
    for p in case.iterdir():
        if p.is_dir() and p.name.isdigit() and int(p.name) > 0 and (p / "U").exists():
            candidates.append(int(p.name))
    if not candidates:
        sys.exit(f"no solved time dir (with U) in {case}")
    return str(max(candidates))


def _bucket_of(p, lo, bs, nb):
    b = np.floor((p - lo) / bs).astype(np.int64)
    return np.clip(b, 0, nb - 1)


def locate_cells(qpts, mesh: MeshData) -> np.ndarray:
    """For each arbitrary world query point (Q,3), the id of a cell containing
    it, or -1 (no containing cell = solid / outside the mesh).

    General counterpart of `assign_cells` (which assumes an axis-aligned voxel
    lattice): query points and cells are bucketed into a uniform 3-D grid,
    (point, cell) pairs are filtered by cell-bbox containment, then each pair
    is tested against the cell's face planes with the same winding-agnostic
    sign convention and `_TOL` as `assign_cells`. Lowest cell id wins on
    boundary ties (matching `assign_cells`).
    """
    q = np.asarray(qpts, dtype=np.float64)
    Q = q.shape[0]
    assigned = np.full(Q, -1, dtype=np.int64)
    if Q == 0 or mesh.n_cells == 0:
        return assigned

    # Uniform bucket grid over the union of cell bboxes and query points.
    lo = np.minimum(mesh.cmin.min(axis=0), q.min(axis=0)) - 1e-6
    hi = np.maximum(mesh.cmax.max(axis=0), q.max(axis=0)) + 1e-6
    cell_sz = (mesh.cmax - mesh.cmin).max(axis=1)
    bs = float(np.percentile(cell_sz, 75)) * 2.0
    if not np.isfinite(bs) or bs <= 0.0:
        bs = float((hi - lo).max()) / 16.0 or 1.0
    nb = np.clip(np.ceil((hi - lo) / bs).astype(np.int64), 1, 512)
    bs_vec = (hi - lo) / nb  # per-axis bucket size (<= bs)

    # cell -> bucket CSR (each cell is inserted into every bucket its bbox hits)
    blo = _bucket_of(mesh.cmin, lo, bs_vec, nb)
    bhi = _bucket_of(mesh.cmax, lo, bs_vec, nb)
    span = bhi - blo + 1
    cnt = span[:, 0] * span[:, 1] * span[:, 2]
    total = int(cnt.sum())
    cell_ids = np.repeat(np.arange(mesh.n_cells, dtype=np.int64), cnt)
    local = np.arange(total, dtype=np.int64) - np.repeat(np.cumsum(cnt) - cnt, cnt)
    sx = span[cell_ids, 0]
    sy = span[cell_ids, 1]
    dx = local % sx
    rem = local // sx
    dy = rem % sy
    dz = rem // sy
    bx = blo[cell_ids, 0] + dx
    by = blo[cell_ids, 1] + dy
    bz = blo[cell_ids, 2] + dz
    bid = (bx * nb[1] + by) * nb[2] + bz
    order = np.argsort(bid, kind="stable")
    bid_sorted = bid[order]
    cells_sorted = cell_ids[order]

    # query points -> bucket, grouped
    qb = _bucket_of(q, lo, bs_vec, nb)
    qbid = (qb[:, 0] * nb[1] + qb[:, 1]) * nb[2] + qb[:, 2]
    qorder = np.argsort(qbid, kind="stable")
    qbid_s = qbid[qorder]
    uq, q_starts, q_counts = np.unique(
        qbid_s, return_index=True, return_counts=True
    )

    for ub, qs, qc in zip(uq, q_starts, q_counts):
        # offsets for the QUERIED buckets only (a full n_buckets table would
        # be up to 512^3 entries ~ 1 GB)
        cs = int(np.searchsorted(bid_sorted, ub, side="left"))
        ce = int(np.searchsorted(bid_sorted, ub, side="right"))
        if ce == cs:
            continue
        qidx = qorder[qs:qs + qc]
        cand = cells_sorted[cs:ce]
        qq = q[qidx]
        inside = (
            (qq[:, None, :] >= mesh.cmin[cand][None, :, :] - _TOL)
            & (qq[:, None, :] <= mesh.cmax[cand][None, :, :] + _TOL)
        ).all(axis=2)
        pi, ci = np.nonzero(inside)
        if pi.size == 0:
            continue
        pair_q = qidx[pi]
        pair_c = cand[ci]
        # lowest cell id first per query point
        po = np.lexsort((pair_c, pair_q))
        pair_q = pair_q[po]
        pair_c = pair_c[po]

        # expand each pair to its cell's faces — in chunks capped at ~1.5M
        # face rows so the expanded (row,3) float64 arrays stay ~100 MB
        c0 = mesh.cell_off[pair_c]
        k = mesh.cell_off[pair_c + 1] - c0
        nz_pair = k > 0
        if not nz_pair.all():
            pair_q, pair_c, c0, k = (
                pair_q[nz_pair], pair_c[nz_pair], c0[nz_pair], k[nz_pair]
            )
        if pair_q.size == 0:
            continue
        max_rows = 1_500_000
        row_cum = np.cumsum(k)
        cuts = [0]
        if row_cum[-1] > max_rows:
            cuts += [
                int(i) + 1
                for i in np.searchsorted(row_cum, np.arange(max_rows, row_cum[-1], max_rows))
                if int(i) + 1 < pair_q.size
            ]
        cuts.append(pair_q.size)
        for s0i, s1i in zip(cuts[:-1], cuts[1:]):
            pq = pair_q[s0i:s1i]
            pc = pair_c[s0i:s1i]
            cc0 = c0[s0i:s1i]
            kk = k[s0i:s1i]
            tot = int(kk.sum())
            starts = np.cumsum(kk) - kk
            face_ids = mesh.cf[
                np.repeat(cc0, kk) + (np.arange(tot) - np.repeat(starts, kk))
            ]
            pair_of = np.repeat(np.arange(pq.size), kk)
            fa = mesh.face_a[face_ids]
            fn = mesh.face_n[face_ids]
            cent = mesh.centers[pc[pair_of]]
            qq_f = q[pq[pair_of]]
            s0 = ((cent - fa) * fn).sum(axis=1)
            s = ((qq_f - fa) * fn).sum(axis=1)
            # faces with a zero normal (degenerate) or a centroid on the plane
            # carry no orientation: neutral (never veto)
            good = (np.abs(s0) > 1e-9) & ((fn * fn).sum(axis=1) > 0.5)
            passed = (~good) | (s * np.sign(s0) >= -_TOL)
            n_good = np.add.reduceat(good.astype(np.int64), starts)
            n_pass = np.add.reduceat(passed.astype(np.int64), starts)
            ok = (n_good > 0) & (n_pass == n_good)
            if not ok.any():
                continue
            ok_q = pq[ok]
            ok_c = pc[ok]
            first = np.ones(ok_q.size, dtype=bool)
            first[1:] = ok_q[1:] != ok_q[:-1]
            ok_q, ok_c = ok_q[first], ok_c[first]
            free = assigned[ok_q] < 0
            assigned[ok_q[free]] = ok_c[free]
    return assigned


def sample_points(mesh: MeshData, fields: dict[str, np.ndarray], qpts):
    """Sample cell-center fields at arbitrary world query points.

    `fields` maps name -> (n_cells,) or (n_cells, 3). Returns
    `(sampled, valid)` where `sampled[name]` is (Q,) or (Q,3) float64 (0 where
    invalid) and `valid` is the boolean mask `assigned >= 0`  -  the explicit
    validity mask the dataset needs (no zero-fill conflation).
    """
    q = np.asarray(qpts, dtype=np.float64)
    assigned = locate_cells(q, mesh)
    valid = assigned >= 0
    checked: dict[str, np.ndarray] = {}
    for name, values in fields.items():
        values = np.asarray(values)
        if values.shape[0] != mesh.n_cells:
            raise ValueError(
                f"field {name!r} has {values.shape[0]} cells, mesh has {mesh.n_cells}"
            )
        checked[name] = values
    sampled = _trilinear_sample(
        q, mesh.points, mesh.cv_off, mesh.cv, mesh.vc_off, mesh.vc,
        mesh.centers, checked, assigned,
    )
    return sampled, valid
