#!/usr/bin/env python3
"""Procedural building shape families for WCC-Aero v1.

Every builder returns a CLOSED, outward-wound, welded triangle mesh in metres:
footprint bbox centred on the origin in x/y, base at z = 0, total height H
(= L_ref). Family params are dimensionless ratios relative to H plus H itself
in metres (see PARAM_RANGES); footprint ratios are capped at 2.0 so W, D <= 2H
(DATASET-SPEC §1).

Families: box, l_shape, t_shape, u_courtyard, cylinder, gable, stepped.

The PLY writer is the binary little-endian format of
`scripts/generate_building_ply.py`, read by `scripts/ply_io.py`,
`scripts/ply2stl.py` and `make_case.py --geometry`.

Pure numpy + stdlib (host pytest and the foam container).
"""
from __future__ import annotations

import hashlib
import json
import math
import struct
from pathlib import Path

import numpy as np

SHAPE_FAMILIES = (
    "box", "l_shape", "t_shape", "u_courtyard", "cylinder", "gable", "stepped",
)

# Param spaces: "width"/"depth"/"radius_x"/"radius_y" are ratios of H; "height"
# is H in metres (12..48 m keeps Re in a useful range at 5..20 m/s); "steps" is
# an integer count. Every ratio keeps the footprint bbox <= 2H.
PARAM_RANGES: dict[str, dict[str, tuple[float, float]]] = {
    "box": {"width": (0.4, 2.0), "depth": (0.4, 2.0), "height": (12.0, 48.0)},
    "l_shape": {
        "width": (0.8, 2.0), "depth": (0.8, 2.0), "height": (12.0, 48.0),
        "arm_x": (0.3, 0.7), "arm_y": (0.3, 0.7),
    },
    "t_shape": {
        "width": (0.8, 2.0), "depth": (0.8, 2.0), "height": (12.0, 48.0),
        "bar_y": (0.3, 0.6), "stem_x": (0.25, 0.5),
    },
    "u_courtyard": {
        "width": (0.8, 2.0), "depth": (0.8, 2.0), "height": (12.0, 48.0),
        "arm": (0.15, 0.35), "back": (0.15, 0.35),
    },
    "cylinder": {
        "radius_x": (0.3, 1.0), "radius_y": (0.3, 1.0), "height": (12.0, 48.0),
    },
    "gable": {
        "width": (0.4, 2.0), "depth": (0.4, 2.0), "height": (12.0, 48.0),
        "eave": (0.35, 0.7),
    },
    "stepped": {
        "width": (0.5, 1.5), "depth": (0.5, 1.5), "height": (12.0, 48.0),
        "shrink": (0.15, 0.4), "steps": (2, 3),
    },
}

# Integer-valued params (sampled discretely by plan.py).
INT_PARAMS = {"steps"}

CYLINDER_SEGMENTS = 48
_EPS = 1e-12


# ------------------------------------------------------------ validation

def validate_params(family: str, params: dict) -> dict:
    """Validate + normalise a shape's params; returns a clean dict.

    Raises ValueError for an unknown family, missing/extra keys, or a value
    outside its PARAM_RANGES band (or non-finite).
    """
    if family not in PARAM_RANGES:
        raise ValueError(f"unknown shape family {family!r} "
                         f"(expected one of {list(SHAPE_FAMILIES)})")
    if not isinstance(params, dict):
        raise ValueError("shape params must be a dict")
    spec = PARAM_RANGES[family]
    missing = set(spec) - set(params)
    extra = set(params) - set(spec)
    if missing or extra:
        raise ValueError(f"{family}: params key mismatch "
                         f"(missing={sorted(missing)}, extra={sorted(extra)})")
    out: dict = {}
    for name, (lo, hi) in spec.items():
        v = params[name]
        if isinstance(v, bool) or not isinstance(v, (int, float)):
            raise ValueError(f"{family}.{name}: not a number ({v!r})")
        fv = float(v)
        if not math.isfinite(fv) or fv < lo - 1e-9 or fv > hi + 1e-9:
            raise ValueError(f"{family}.{name}={v!r} outside [{lo}, {hi}]")
        if name in INT_PARAMS:
            if fv != int(fv):
                raise ValueError(f"{family}.{name}={v!r} must be an integer")
            out[name] = int(round(fv))
        else:
            out[name] = fv
    return out


def content_shape_id(label: str, payload) -> str:
    """`<label>-<10 hex of sha256(canonical JSON payload)>` (generic seam for
    both procedural shapes and existing-building records)."""
    blob = json.dumps(payload, sort_keys=True, separators=(",", ":"))
    h = hashlib.sha256(blob.encode("utf-8")).hexdigest()[:10]
    return f"{label}-{h}"


def shape_id_for(family: str, params: dict, *, label: str | None = None) -> str:
    """Stable shape id: `<label>-<10 hex of sha256(canonical JSON)>`."""
    clean = validate_params(family, params)
    return content_shape_id(
        label or family, {"family": family, "params": clean}
    )


# ------------------------------------------------------------ mesh helpers

class _Pool:
    """Welded vertex pool (coords rounded to 1e-9 m so shared corners merge)."""

    def __init__(self):
        self._idx: dict[tuple[float, float, float], int] = {}
        self.verts: list[tuple[float, float, float]] = []

    def v(self, x: float, y: float, z: float) -> int:
        key = (round(float(x), 9), round(float(y), 9), round(float(z), 9))
        i = self._idx.get(key)
        if i is None:
            i = len(self.verts)
            self._idx[key] = i
            self.verts.append(key)
        return i

    def quad(self, faces: list, a: int, b: int, c: int, d: int) -> None:
        faces.append((a, b, c))
        faces.append((a, c, d))

    def tri(self, faces: list, a: int, b: int, c: int) -> None:
        faces.append((a, b, c))


def _polygon_area(poly) -> float:
    n = len(poly)
    return 0.5 * sum(
        poly[i][0] * poly[(i + 1) % n][1] - poly[(i + 1) % n][0] * poly[i][1]
        for i in range(n)
    )


def _triangulate_polygon(poly, eps: float = 1e-12):
    """Ear-clipping triangulation of a simple polygon (CCW) -> index triples."""
    n = len(poly)
    if n < 3:
        raise ValueError("polygon needs at least 3 vertices")
    idx = list(range(n))
    tris: list[tuple[int, int, int]] = []

    def area2(a, b, c):
        return ((b[0] - a[0]) * (c[1] - a[1])
                - (b[1] - a[1]) * (c[0] - a[0]))

    def inside(p, a, b, c):
        return (area2(a, b, p) >= -eps and area2(b, c, p) >= -eps
                and area2(c, a, p) >= -eps)

    guard = 0
    while len(idx) > 3 and guard < 10000:
        guard += 1
        nv = len(idx)
        for i in range(nv):
            ia, ib, ic = idx[(i - 1) % nv], idx[i], idx[(i + 1) % nv]
            a, b, c = poly[ia], poly[ib], poly[ic]
            if area2(a, b, c) <= eps:
                continue  # reflex or collinear
            if any(
                inside(poly[idx[j]], a, b, c)
                for j in range(nv)
                if j not in ((i - 1) % nv, i, (i + 1) % nv)
            ):
                continue
            tris.append((ia, ib, ic))
            idx.pop(i)
            break
        else:
            raise ValueError("ear clipping failed (self-intersecting polygon?)")
    if len(idx) == 3:
        tris.append((idx[0], idx[1], idx[2]))
    elif len(idx) > 3:
        raise ValueError("ear clipping did not converge")
    return tris


def _extrude_polygon(poly_xy, height: float):
    """Extrude a simple xy polygon from z=0 to z=height into a closed mesh."""
    poly = [(float(x), float(y)) for x, y in poly_xy]
    if _polygon_area(poly) < 0:
        poly.reverse()
    n = len(poly)
    pool = _Pool()
    faces: list[tuple[int, int, int]] = []
    bot = [pool.v(x, y, 0.0) for x, y in poly]
    top = [pool.v(x, y, height) for x, y in poly]
    for i in range(n):
        j = (i + 1) % n
        pool.quad(faces, bot[i], bot[j], top[j], top[i])
    for a, b, c in _triangulate_polygon(poly):
        pool.tri(faces, top[a], top[b], top[c])       # +z cap
        pool.tri(faces, bot[a], bot[c], bot[b])       # -z cap
    return pool.verts, faces


def _check_mesh(verts, faces, height: float, family: str) -> None:
    """Invariants every builder must hold: closed manifold (each directed edge
    once, its reverse once), positive volume (outward winding), footprint
    centred in x/y, base at z=0, top at z=height."""
    v = np.asarray(verts, dtype=np.float64)
    f = np.asarray(faces, dtype=np.int64)
    if f.ndim != 2 or f.shape[1] != 3 or f.shape[0] < 4:
        raise ValueError(f"{family}: degenerate faces array {f.shape}")
    if f.min() < 0 or f.max() >= len(v):
        raise ValueError(f"{family}: face index out of range")
    # closed manifold: each directed edge appears once and its reverse exists
    directed: dict[tuple[int, int], int] = {}
    for a, b, c in f.tolist():
        for e in ((a, b), (b, c), (c, a)):
            directed[e] = directed.get(e, 0) + 1
    for (a, b), cnt in directed.items():
        if cnt != 1:
            raise ValueError(f"{family}: non-manifold edge {(a, b)} x{cnt}")
        if directed.get((b, a), 0) != 1:
            raise ValueError(f"{family}: open or inconsistent edge {(a, b)}")
    v0, v1, v2 = v[f[:, 0]], v[f[:, 1]], v[f[:, 2]]
    vol = float(np.einsum("ij,ij->i", v0, np.cross(v1, v2)).sum() / 6.0)
    if not (vol > 0):
        raise ValueError(f"{family}: non-positive signed volume {vol:.6g}")
    mn, mx = v.min(axis=0), v.max(axis=0)
    tol = 1e-7 * float(height)
    if abs(mn[0] + mx[0]) > tol or abs(mn[1] + mx[1]) > tol:
        raise ValueError(f"{family}: footprint not centred: x[{mn[0]},{mx[0]}] "
                         f"y[{mn[1]},{mx[1]}]")
    if abs(mn[2]) > tol or abs(mx[2] - height) > tol:
        raise ValueError(f"{family}: z-extent [{mn[2]},{mx[2]}] != [0,{height}]")


def _rect_xy(w: float, d: float):
    return [(-w / 2, -d / 2), (w / 2, -d / 2), (w / 2, d / 2), (-w / 2, d / 2)]


def _box_sides(pool: _Pool, faces: list, z0: float, z1: float,
               x0: float, x1: float, y0: float, y1: float) -> None:
    """Four outward side walls of an axis-aligned box between z0 and z1."""
    b = [pool.v(x0, y0, z0), pool.v(x1, y0, z0),
         pool.v(x1, y1, z0), pool.v(x0, y1, z0)]
    t = [pool.v(x0, y0, z1), pool.v(x1, y0, z1),
         pool.v(x1, y1, z1), pool.v(x0, y1, z1)]
    for i in range(4):
        j = (i + 1) % 4
        pool.quad(faces, b[i], b[j], t[j], t[i])


# ------------------------------------------------------------ builders

def _box(p: dict):
    H = p["height"]
    W, D = p["width"] * H, p["depth"] * H
    return _extrude_polygon(_rect_xy(W, D), H)


def _l_shape(p: dict):
    H = p["height"]
    W, D = p["width"] * H, p["depth"] * H
    ax = p["arm_x"] * W
    ay = p["arm_y"] * D
    # bottom bar (full width) + left leg (full depth); bbox = W x D centred
    poly = [
        (-W / 2, -D / 2), (W / 2, -D / 2), (W / 2, -D / 2 + ay),
        (-W / 2 + ax, -D / 2 + ay), (-W / 2 + ax, D / 2), (-W / 2, D / 2),
    ]
    return _extrude_polygon(poly, H)


def _t_shape(p: dict):
    H = p["height"]
    W, D = p["width"] * H, p["depth"] * H
    sx = p["stem_x"] * W
    by = p["bar_y"] * D
    # stem on the -y side, full-width bar across the +y end; bbox = W x D
    poly = [
        (-sx / 2, -D / 2), (sx / 2, -D / 2),
        (sx / 2, D / 2 - by), (W / 2, D / 2 - by),
        (W / 2, D / 2), (-W / 2, D / 2),
        (-W / 2, D / 2 - by), (-sx / 2, D / 2 - by),
    ]
    return _extrude_polygon(poly, H)


def _u_courtyard(p: dict):
    H = p["height"]
    W, D = p["width"] * H, p["depth"] * H
    aw = p["arm"] * W
    bd = p["back"] * D
    # U open toward +y: back wall at -y, two side arms; bbox = W x D
    poly = [
        (-W / 2, -D / 2), (W / 2, -D / 2), (W / 2, D / 2),
        (W / 2 - aw, D / 2), (W / 2 - aw, -D / 2 + bd),
        (-W / 2 + aw, -D / 2 + bd), (-W / 2 + aw, D / 2),
        (-W / 2, D / 2),
    ]
    return _extrude_polygon(poly, H)


def _cylinder(p: dict):
    H = p["height"]
    a, b = p["radius_x"] * H, p["radius_y"] * H
    n = CYLINDER_SEGMENTS
    pool = _Pool()
    faces: list[tuple[int, int, int]] = []
    ang = [2.0 * math.pi * k / n for k in range(n)]
    ring = [(a * math.cos(t), b * math.sin(t)) for t in ang]
    bot = [pool.v(x, y, 0.0) for x, y in ring]
    top = [pool.v(x, y, H) for x, y in ring]
    cb = pool.v(0.0, 0.0, 0.0)
    ct = pool.v(0.0, 0.0, H)
    for k in range(n):
        j = (k + 1) % n
        pool.quad(faces, bot[k], bot[j], top[j], top[k])
        pool.tri(faces, cb, bot[j], bot[k])       # bottom cap, -z
        pool.tri(faces, ct, top[k], top[j])       # top cap, +z
    return pool.verts, faces


def _gable(p: dict):
    H = p["height"]
    W, D = p["width"] * H, p["depth"] * H
    ez = p["eave"] * H
    pool = _Pool()
    faces: list[tuple[int, int, int]] = []
    # box corners (CCW seen from above: A=-,-  B=+,-  C=+,+  D=-,+)
    a0 = pool.v(-W / 2, -D / 2, 0.0)
    b0 = pool.v(W / 2, -D / 2, 0.0)
    c0 = pool.v(W / 2, D / 2, 0.0)
    d0 = pool.v(-W / 2, D / 2, 0.0)
    a1 = pool.v(-W / 2, -D / 2, ez)
    b1 = pool.v(W / 2, -D / 2, ez)
    c1 = pool.v(W / 2, D / 2, ez)
    d1 = pool.v(-W / 2, D / 2, ez)
    # ridge along x at y=0, z=H
    r0 = pool.v(-W / 2, 0.0, H)
    r1 = pool.v(W / 2, 0.0, H)
    # bottom (-z)
    pool.tri(faces, a0, d0, c0)
    pool.tri(faces, a0, c0, b0)
    # walls
    pool.quad(faces, a0, b0, b1, a1)   # -y
    pool.quad(faces, b0, c0, c1, b1)   # +x
    pool.quad(faces, c0, d0, d1, c1)   # +y
    pool.quad(faces, d0, a0, a1, d1)   # -x
    # gable end triangles
    pool.tri(faces, b1, c1, r1)        # +x end
    pool.tri(faces, a1, r0, d1)        # -x end
    # roof slopes
    pool.quad(faces, b1, r1, r0, a1)   # -y slope
    pool.quad(faces, c1, d1, r0, r1)   # +y slope
    return pool.verts, faces


def _stepped(p: dict):
    H = p["height"]
    W, D = p["width"] * H, p["depth"] * H
    shrink = p["shrink"]
    n = int(p["steps"])
    pool = _Pool()
    faces: list[tuple[int, int, int]] = []
    # tier k: footprint scaled by (1-shrink)^k, height H/n
    footprints = []
    for k in range(n):
        f = (1.0 - shrink) ** k
        wk, dk = W * f, D * f
        z0, z1 = k * H / n, (k + 1) * H / n
        footprints.append((wk, dk, z0, z1))
        _box_sides(pool, faces, z0, z1, -wk / 2, wk / 2, -dk / 2, dk / 2)
        if k < n - 1:
            wn, dn = W * (1.0 - shrink) ** (k + 1), D * (1.0 - shrink) ** (k + 1)
            zt = z1
            # +z annulus between the tier-k and tier-(k+1) footprints: four
            # corner-to-corner trapezoids (O_i O_{i+1} I_{i+1} I_i) tile the
            # annulus exactly with shared corner edges (manifold, no T-junction)
            O = [pool.v(-wk / 2, -dk / 2, zt), pool.v(wk / 2, -dk / 2, zt),
                 pool.v(wk / 2, dk / 2, zt), pool.v(-wk / 2, dk / 2, zt)]
            I = [pool.v(-wn / 2, -dn / 2, zt), pool.v(wn / 2, -dn / 2, zt),
                 pool.v(wn / 2, dn / 2, zt), pool.v(-wn / 2, dn / 2, zt)]
            for i in range(4):
                j = (i + 1) % 4
                pool.quad(faces, O[i], O[j], I[j], I[i])
    # bottom face of tier 0 (-z)
    b0 = pool.v(-W / 2, -D / 2, 0.0)
    b1 = pool.v(W / 2, -D / 2, 0.0)
    b2 = pool.v(W / 2, D / 2, 0.0)
    b3 = pool.v(-W / 2, D / 2, 0.0)
    pool.tri(faces, b0, b3, b2)
    pool.tri(faces, b0, b2, b1)
    # top face of the last tier (+z)
    wt, dt, zt0, zt1 = footprints[-1]
    t0 = pool.v(-wt / 2, -dt / 2, zt1)
    t1 = pool.v(wt / 2, -dt / 2, zt1)
    t2 = pool.v(wt / 2, dt / 2, zt1)
    t3 = pool.v(-wt / 2, dt / 2, zt1)
    pool.tri(faces, t0, t1, t2)
    pool.tri(faces, t0, t2, t3)
    return pool.verts, faces


_BUILDERS = {
    "box": _box,
    "l_shape": _l_shape,
    "t_shape": _t_shape,
    "u_courtyard": _u_courtyard,
    "cylinder": _cylinder,
    "gable": _gable,
    "stepped": _stepped,
}


# ------------------------------------------------------------ public seams

def make_shape(family: str, params: dict):
    """Build a family mesh -> (verts (V,3) float64, faces (F,3) int64).

    Metres, footprint bbox centred on x/y, base at z = 0, height = params
    ["height"]. Validates the params and the closed-manifold invariants.
    """
    clean = validate_params(family, params)
    verts, faces = _BUILDERS[family](clean)
    _check_mesh(verts, faces, clean["height"], family)
    return (np.asarray(verts, dtype=np.float64),
            np.asarray(faces, dtype=np.int64))


def shape_bbox(family: str, params: dict):
    """Placed bbox ((x0,y0,z0),(x1,y1,z1)) in metres from the generated mesh."""
    verts, _faces = make_shape(family, params)
    mn, mx = verts.min(axis=0), verts.max(axis=0)
    return (tuple(float(v) for v in mn), tuple(float(v) for v in mx))


def write_ply(path, verts, faces) -> Path:
    """Binary little-endian PLY (same layout as generate_building_ply.py)."""
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    v = np.asarray(verts, dtype="<f4")
    f = np.asarray(faces, dtype="<i4")
    header = (
        "ply\n"
        "format binary_little_endian 1.0\n"
        f"element vertex {len(v)}\n"
        "property float x\n"
        "property float y\n"
        "property float z\n"
        f"element face {len(f)}\n"
        "property list uchar int vertex_indices\n"
        "end_header\n"
    )
    with open(path, "wb") as fh:
        fh.write(header.encode("ascii"))
        fh.write(struct.pack(f"<{v.size}f", *v.ravel().tolist()))
        for tri in f.tolist():
            fh.write(b"\x03")
            fh.write(struct.pack("<3i", *tri))
    return path


def write_shape(family: str, params: dict, path) -> Path:
    """Validate + build + write a procedural shape to a binary PLY."""
    verts, faces = make_shape(family, params)
    return write_ply(path, verts, faces)
