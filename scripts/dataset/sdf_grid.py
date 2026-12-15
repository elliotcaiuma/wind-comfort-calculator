#!/usr/bin/env python3
"""Signed-distance helpers for the WCC-Aero dataset (pure numpy, no trimesh).

The exporter runs inside the foam container, which carries python3 + numpy
only, so the SDF is computed here from the solved case's binary STL:

  read_stl(path)                      binary (or ascii) STL -> welded mesh
  point_triangle_distance(p, tri)     exact closest-point distance (Ericson)
  winding_number(points, verts, faces)  generalized winding number (inside test)
  mesh_sdf(points, verts, faces)      signed distance, positive in fluid,
                                      clipped to `clip` (H units by caller)
  surface_samples(verts, faces, n, seed)  deterministic area-weighted points+normals
  sdf_box / sdf_cylinder / sdf_elliptic_cylinder / sdf_primitives
                                      analytic SDFs for parametric shapes
                                      (union of primitives; same sign convention)

Sign convention everywhere: positive in the fluid, negative inside a solid,
zero on the surface.  All lengths are in whatever unit the caller passes
(export_sample uses metres in the canonical frame; the grid stores H units).
"""
from __future__ import annotations

import struct
from pathlib import Path

import numpy as np


# --------------------------------------------------------------- STL reader

def read_stl(path):
    """Read a binary or ascii STL -> (vertices (V,3) float64, faces (F,3) int64).

    Binary STL triangles are a flat soup of 9 floats per triangle; vertices
    are welded by rounding to 1e-6 (the writer emits float32, so shared PLY
    vertices serialise to identical floats — 1e-6 just absorbs fp noise).
    """
    p = Path(path)
    raw = p.read_bytes()
    if len(raw) >= 84:
        n = struct.unpack_from("<I", raw, 80)[0]
        if len(raw) == 84 + 50 * n:
            dt = np.dtype([("n", "<f4", 3), ("v", "<f4", (3, 3)), ("a", "<u2")])
            rec = np.frombuffer(raw, dtype=dt, count=n, offset=84)
            tris = rec["v"].astype(np.float64)  # (F,3,3)
        else:
            tris = _read_ascii_stl(raw)
    else:
        tris = _read_ascii_stl(raw)
    if tris.shape[0] == 0:
        raise ValueError(f"no triangles parsed from STL: {p}")
    flat = tris.reshape(-1, 3)
    key = np.round(flat, 6)
    uniq, inv = np.unique(key, axis=0, return_inverse=True)
    # keep the unrounded representative (average of the merged floats)
    verts = np.zeros_like(uniq)
    cnt = np.bincount(inv, minlength=uniq.shape[0])
    for ax in range(3):
        verts[:, ax] = np.bincount(inv, weights=flat[:, ax], minlength=uniq.shape[0]) / cnt
    faces = inv.reshape(-1, 3).astype(np.int64)
    return verts, faces


def _read_ascii_stl(raw: bytes) -> np.ndarray:
    lines = raw.decode("ascii", errors="replace").splitlines()
    pts = []
    for line in lines:
        t = line.strip().split()
        if len(t) == 4 and t[0] == "vertex":
            pts.append((float(t[1]), float(t[2]), float(t[3])))
    arr = np.asarray(pts, dtype=np.float64)
    if arr.size % 9 != 0:
        raise ValueError("ascii STL: vertex count is not a multiple of 3")
    return arr.reshape(-1, 3, 3)


# --------------------------------------------------- triangle-mesh SDF

def _tri_areas(vertices: np.ndarray, faces: np.ndarray) -> np.ndarray:
    a = vertices[faces[:, 0]]
    b = vertices[faces[:, 1]]
    c = vertices[faces[:, 2]]
    return 0.5 * np.linalg.norm(np.cross(b - a, c - a), axis=1)


def point_triangle_distance(p: np.ndarray, tri: np.ndarray) -> np.ndarray:
    """Paired exact point-to-triangle distance: p (N,3), tri (N,3,3) -> (N,).

    Vectorised Ericson closest-point-on-triangle region test (Real-Time
    Collision Detection §5.1.5). Degenerate (zero-area) triangles fall back to
    their first vertex.
    """
    a = tri[:, 0]
    b = tri[:, 1]
    c = tri[:, 2]
    ab = b - a
    ac = c - a
    ap = p - a
    bp = p - b
    cp = p - c
    d1 = np.einsum("ij,ij->i", ab, ap)
    d2 = np.einsum("ij,ij->i", ac, ap)
    d3 = np.einsum("ij,ij->i", ab, bp)
    d4 = np.einsum("ij,ij->i", ac, bp)
    d5 = np.einsum("ij,ij->i", ab, cp)
    d6 = np.einsum("ij,ij->i", ac, cp)
    vc = d1 * d4 - d3 * d2
    vb = d5 * d2 - d1 * d6
    va = d3 * d6 - d5 * d4

    n = p.shape[0]
    out = np.empty_like(p)
    done = np.zeros(n, dtype=bool)

    def put(mask, pt):
        m = mask & ~done
        if m.any():
            out[m] = pt[m] if pt.ndim == 2 else pt
            done[m] = True

    def edge(origin, vec, num, den):
        safe = np.where(np.abs(den) > 1e-30, den, 1.0)
        t = np.where(np.abs(den) > 1e-30, num / safe, 0.0)
        return origin + vec * t[:, None]

    put((d1 <= 0) & (d2 <= 0), a)
    put((d3 >= 0) & (d4 <= d3), b)
    put((vc <= 0) & (d1 >= 0) & (d3 <= 0), edge(a, ab, d1, d1 - d3))
    put((d6 >= 0) & (d5 <= d6), c)
    put((vb <= 0) & (d2 >= 0) & (d6 <= 0), edge(a, ac, d2, d2 - d6))
    put(
        (va <= 0) & ((d4 - d3) >= 0) & ((d5 - d6) >= 0),
        edge(b, c - b, d4 - d3, (d4 - d3) + (d5 - d6)),
    )
    denom = va + vb + vc
    safe = np.where(np.abs(denom) > 1e-30, denom, 1.0)
    inv = np.where(np.abs(denom) > 1e-30, 1.0 / safe, 0.0)
    v = vb * inv
    w = vc * inv
    put(~done, a + ab * v[:, None] + ac * w[:, None])
    return np.linalg.norm(p - out, axis=1)


def winding_number(
    points: np.ndarray,
    vertices: np.ndarray,
    faces: np.ndarray,
    chunk: int | None = None,
) -> np.ndarray:
    """Generalized winding number of a closed triangle mesh for each point.

    Solid-angle sum (Van Oosterom–Strackee): w = Σ 2·atan2(num, den)/(4π).
    Inside a closed consistently-wound mesh |w| ≈ 1; |w| < 0.5 outside. Uses
    abs(w) so a mesh wound in either direction still classifies correctly.
    """
    pts = np.asarray(points, dtype=np.float64)
    tri = vertices[faces]  # (M,3,3)
    m = tri.shape[0]
    out = np.zeros(pts.shape[0], dtype=np.float64)
    if m == 0 or pts.shape[0] == 0:
        return out
    if chunk is None:
        chunk = max(1, int(1_000_000 // max(m, 1)))
    a0 = tri[:, 0]
    b0 = tri[:, 1]
    c0 = tri[:, 2]
    for s in range(0, pts.shape[0], chunk):
        p = pts[s : s + chunk, None, :]  # (C,1,3)
        a = a0[None, :, :] - p
        b = b0[None, :, :] - p
        c = c0[None, :, :] - p
        la = np.linalg.norm(a, axis=2)
        lb = np.linalg.norm(b, axis=2)
        lc = np.linalg.norm(c, axis=2)
        num = np.einsum("cij,cij->ci", a, np.cross(b, c))
        den = (
            la * lb * lc
            + np.einsum("cij,cij->ci", a, b) * lc
            + np.einsum("cij,cij->ci", b, c) * la
            + np.einsum("cij,cij->ci", c, a) * lb
        )
        out[s : s + chunk] = (2.0 * np.arctan2(num, den)).sum(axis=1) / (4.0 * np.pi)
    return out


def mesh_sdf(
    points: np.ndarray,
    vertices: np.ndarray,
    faces: np.ndarray,
    clip: tuple[float, float] = (-1.0, 2.0),
) -> np.ndarray:
    """Signed distance field of a closed triangle mesh at arbitrary points.

    Positive in fluid, negative inside the mesh, clipped to `clip` = (lo, hi)
    where hi > 0 (distances beyond hi saturate at hi; deep interior distances
    beyond |lo| saturate at lo — both are outside the training-relevant band).

    Exact distance for every point within hi of the surface (triangle bbox
    expanded by hi filters the candidate points per triangle); the inside/
    outside sign comes from the winding number, evaluated only for points
    inside the mesh's bounding box (all other points are outside by
    construction).  Points within the triangle-expanded boxes but beyond hi
    keep the min distance and are clipped to hi at the end.
    """
    pts = np.asarray(points, dtype=np.float64)
    f = np.asarray(faces, dtype=np.int64)
    v = np.asarray(vertices, dtype=np.float64)
    areas = _tri_areas(v, f)
    good = areas > 1e-14
    f = f[good]
    tri = v[f]  # (M,3,3)
    n = pts.shape[0]
    lo_clip, hi_clip = float(clip[0]), float(clip[1])
    if tri.shape[0] == 0:
        return np.full(n, hi_clip)

    tmin = tri.min(axis=1)
    tmax = tri.max(axis=1)
    # distances beyond the clip band saturate; reach covers both clip ends
    reach = max(hi_clip, -lo_clip)
    blo = v.min(axis=0)
    bhi = v.max(axis=0)
    # only points within the mesh bbox expanded by `reach` can have a
    # distance < reach (everything else saturates at the clip bound)
    near = np.all(
        (pts >= blo[None, :] - reach) & (pts <= bhi[None, :] + reach), axis=1
    )
    idx_near = np.flatnonzero(near)
    pts_n = pts[idx_near]
    d_n = np.full(idx_near.size, np.inf)
    for i in range(tri.shape[0]):
        mask = (
            (pts_n[:, 0] >= tmin[i, 0] - reach)
            & (pts_n[:, 0] <= tmax[i, 0] + reach)
            & (pts_n[:, 1] >= tmin[i, 1] - reach)
            & (pts_n[:, 1] <= tmax[i, 1] + reach)
            & (pts_n[:, 2] >= tmin[i, 2] - reach)
            & (pts_n[:, 2] <= tmax[i, 2] + reach)
        )
        idx = np.flatnonzero(mask)
        if idx.size == 0:
            continue
        t = np.broadcast_to(tri[i][None, :, :], (idx.size, 3, 3))
        dist = point_triangle_distance(pts_n[idx], t)
        d_n[idx] = np.minimum(d_n[idx], dist)
    finite = np.isfinite(d_n)
    d_n[~finite] = reach
    d = np.full(n, reach)
    d[idx_near] = d_n

    # inside test: winding number only inside the mesh bounding box
    tol = 1e-9 * max(float(np.linalg.norm(bhi - blo)), 1.0)
    inbox = near & np.all(
        (pts >= blo[None, :] - tol) & (pts <= bhi[None, :] + tol), axis=1
    )
    signed = d
    if inbox.any():
        w = winding_number(pts[inbox], v, f)
        inside = np.abs(w) > 0.5
        idx_in = np.flatnonzero(inbox)[inside]
        signed[idx_in] = -signed[idx_in]
    return np.clip(signed, lo_clip, hi_clip)


# ------------------------------------------------------- surface sampling

def surface_samples(
    vertices: np.ndarray,
    faces: np.ndarray,
    n: int,
    seed: int = 0,
) -> np.ndarray:
    """Deterministic area-weighted surface samples -> (n, 6) float32.

    Columns: x, y, z, nx, ny, nz. Triangle chosen with probability proportional
    to area, point uniform in the triangle (sqrt barycentric), normal = unit
    triangle cross product (matches the winding; outward for outward-wound
    meshes).  Same (verts, faces, n, seed) -> identical array.
    """
    v = np.asarray(vertices, dtype=np.float64)
    f = np.asarray(faces, dtype=np.int64)
    a = v[f[:, 0]]
    b = v[f[:, 1]]
    c = v[f[:, 2]]
    cr = np.cross(b - a, c - a)
    areas = 0.5 * np.linalg.norm(cr, axis=1)
    total = areas.sum()
    out = np.zeros((n, 6), dtype=np.float32)
    if total <= 0.0 or n <= 0:
        return out
    probs = areas / total
    rng = np.random.default_rng(seed)
    pick = rng.choice(f.shape[0], size=n, p=probs)
    r1 = np.sqrt(rng.random(n))
    r2 = rng.random(n)
    b0 = 1.0 - r1
    b1 = r1 * (1.0 - r2)
    b2 = r1 * r2
    pts = (
        a[pick] * b0[:, None] + b[pick] * b1[:, None] + c[pick] * b2[:, None]
    )
    nrm = cr[pick]
    ln = np.linalg.norm(nrm, axis=1, keepdims=True)
    nrm = np.where(ln > 1e-15, nrm / np.where(ln > 1e-15, ln, 1.0), 0.0)
    out[:, :3] = pts
    out[:, 3:] = nrm
    return out


# --------------------------------------------------- analytic primitive SDFs

def sdf_box(points: np.ndarray, center=(0.0, 0.0, 0.0), half=(1.0, 1.0, 1.0)):
    """Exact signed distance to an axis-aligned box (negative inside)."""
    p = np.asarray(points, dtype=np.float64) - np.asarray(center, dtype=np.float64)
    h = np.asarray(half, dtype=np.float64)
    q = np.abs(p) - h
    outside = np.linalg.norm(np.maximum(q, 0.0), axis=1)
    inside = np.minimum(q.max(axis=1), 0.0)
    return outside + inside


def sdf_cylinder(
    points: np.ndarray,
    center=(0.0, 0.0, 0.0),
    radius: float = 1.0,
    half_height: float = 1.0,
):
    """Exact signed distance to a z-axis cylinder (center = mid-height point)."""
    p = np.asarray(points, dtype=np.float64) - np.asarray(center, dtype=np.float64)
    d_r = np.hypot(p[:, 0], p[:, 1]) - float(radius)
    d_z = np.abs(p[:, 2]) - float(half_height)
    outside = np.hypot(np.maximum(d_r, 0.0), np.maximum(d_z, 0.0))
    inside = np.minimum(np.maximum(d_r, d_z), 0.0)
    return outside + inside


def _ellipse_sdf_2d(dx, dy, a, b):
    """Approximate signed distance to a 2-D ellipse (iq's first-order approx).

    d = k0·(k0 − 1) / k1 with k0 = |(dx/a, dy/b)| and k1 = |(dx/a², dy/b²)|:
    exact on the axes, within a few % of exact elsewhere; sign is exact.
    """
    k0 = np.hypot(dx / a, dy / b)
    k1 = np.hypot(dx / (a * a), dy / (b * b))
    safe = np.where(k1 > 1e-15, k1, 1.0)
    return np.where(k1 > 1e-15, k0 * (k0 - 1.0) / safe, -min(a, b))


def sdf_elliptic_cylinder(
    points: np.ndarray,
    center=(0.0, 0.0, 0.0),
    semi_axes=(1.0, 1.0),
    half_height: float = 1.0,
):
    """Signed distance to a z-axis elliptic cylinder (semi-axes a, b)."""
    p = np.asarray(points, dtype=np.float64) - np.asarray(center, dtype=np.float64)
    a, b = float(semi_axes[0]), float(semi_axes[1])
    d_xy = _ellipse_sdf_2d(p[:, 0], p[:, 1], a, b)
    d_z = np.abs(p[:, 2]) - float(half_height)
    outside = np.hypot(np.maximum(d_xy, 0.0), np.maximum(d_z, 0.0))
    inside = np.minimum(np.maximum(d_xy, d_z), 0.0)
    return outside + inside


def sdf_primitive(points: np.ndarray, prim: dict) -> np.ndarray:
    """One primitive dict -> SDF. Supports type box/cylinder/elliptic_cylinder."""
    kind = prim.get("type")
    center = prim.get("center", (0.0, 0.0, 0.0))
    if kind == "box":
        return sdf_box(points, center, prim["half"])
    if kind == "cylinder":
        return sdf_cylinder(points, center, prim["radius"], prim["half_height"])
    if kind == "elliptic_cylinder":
        return sdf_elliptic_cylinder(
            points, center, prim["semi_axes"], prim["half_height"]
        )
    raise ValueError(f"unknown primitive type: {kind!r}")


def sdf_primitives(points: np.ndarray, primitives: list[dict]) -> np.ndarray:
    """Union of primitives (min of their SDFs)."""
    d = np.full(points.shape[0], np.inf)
    for prim in primitives:
        d = np.minimum(d, sdf_primitive(points, prim))
    return d
