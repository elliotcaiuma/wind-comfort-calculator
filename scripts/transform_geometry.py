#!/usr/bin/env python3
"""Pure FOAM z-up geometry transform — a verbatim port of the TypeScript
`app/src/data/bakeConfig.ts` flip / place / domain math.

The viewer's Setup preview re-orients an uploaded object by a discrete 90°
`flip` (quarter-turns about the FOAM axes, composed x→y→z), re-seats it grounded
+ centred, and sizes a domain box around it — all in FOAM coordinates (z = up).
The solve path must apply the *same* transform to the geometry it hands
snappyHexMesh, so the previewed mesh and the solved field agree by construction.
This module is that shared math, kept pure (no file I/O, no OpenFOAM, no three.js)
so pytest can pin it against the same vectors as `app/tests/bakeConfig.test.ts`.

Convention (the coordinate correction): FOAM z-up everywhere. There is NO
`foamToThree`/`threeToFoam` here — those are three.js *display* remaps that live
only in `viewer/geometry.ts`. The solve feeds OpenFOAM the raw FOAM z-up
vertices, transformed by this module.
"""
from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass

# A 3D point (FOAM: x, y, z with z = up).
Vec3 = tuple[float, float, float]
# An axis-aligned box: (min, max).
BBox = tuple[Vec3, Vec3]


@dataclass(frozen=True)
class Flip:
    """A discrete 90° flip: quarter-turns about each FOAM axis (0..3; 1 = one
    90° right-hand turn). Composed x→y→z. Identity = zero. Mirrors the TS
    `Flip { x, y, z }`."""

    x: int = 0
    y: int = 0
    z: int = 0


@dataclass(frozen=True)
class Offsets:
    """Six domain clearances from a placed object's bbox faces (world metres):
    px/nx/py/ny/pz are the +x/−x/+y/−y/+z (top) clearances, nz the −z (floor)
    clearance below the object (meaningful only when there is no ground plane).
    Mirrors the TS `DomainOffsets`."""

    px: float
    nx: float
    py: float
    ny: float
    pz: float
    nz: float


IDENTITY_FLIP = Flip(0, 0, 0)

# ---- the flip: 90° quarter-turns about the FOAM axes (bakeConfig.ts:218-227) ----
# One 90° right-hand turn about each + axis (cycling x→y→z→x), applied to a point:
#   about +x : (x, y, z) -> (x, -z, y)
#   about +y : (x, y, z) -> (z, y, -x)
#   about +z : (x, y, z) -> (-y, x, z)
def turn_x(p: Vec3) -> Vec3:
    return (p[0], -p[2], p[1])


def turn_y(p: Vec3) -> Vec3:
    return (p[2], p[1], -p[0])


def turn_z(p: Vec3) -> Vec3:
    return (-p[1], p[0], p[2])


def _turns(f: Callable[[Vec3], Vec3], p: Vec3, n: int) -> Vec3:
    """Apply `n` (mod 4) turns."""
    q = p
    for _ in range(n % 4):
        q = f(q)
    return q


def apply_flip(p: Vec3, flip: Flip) -> Vec3:
    """Rotate a point by `flip` (quarter-turns, composed x→y→z)."""
    return _turns(turn_z, _turns(turn_y, _turns(turn_x, p, flip.x), flip.y), flip.z)


# ---- bbox helpers (bakeConfig.ts:234-282) ----
def center(b: BBox) -> Vec3:
    """The centre of a bbox, per axis (0.5·(min+max))."""
    return (
        0.5 * (b[0][0] + b[1][0]),
        0.5 * (b[0][1] + b[1][1]),
        0.5 * (b[0][2] + b[1][2]),
    )


def corners(b: BBox) -> list[Vec3]:
    """The 8 corners of a bbox."""
    out: list[Vec3] = []
    for x in (b[0][0], b[1][0]):
        for y in (b[0][1], b[1][1]):
            for z in (b[0][2], b[1][2]):
                out.append((x, y, z))
    return out


def oriented_corners(b: BBox, flip: Flip) -> BBox:
    """Rotate all 8 corners of `b` about its centre by `flip`; the not-yet
    re-seated corner bbox. Shared by `place_flipped` and `bake_transform` so the
    previewed mesh and the placed bbox can't drift apart."""
    c = center(b)
    mn: list[float] = [float("inf"), float("inf"), float("inf")]
    mx: list[float] = [float("-inf"), float("-inf"), float("-inf")]
    for q in corners(b):
        r = apply_flip((q[0] - c[0], q[1] - c[1], q[2] - c[2]), flip)
        for a in range(3):
            mn[a] = min(mn[a], r[a])
            mx[a] = max(mx[a], r[a])
    return (mn[0], mn[1], mn[2]), (mx[0], mx[1], mx[2])


def reseat_dz(ground: bool, float_height: float, mn_z: float, mx_z: float) -> float:
    """The z re-seat translation for a baked object (mirrors the TS `reseatDz`):
    **grounded** → the object's min z is seated at `float_height`; **free-air**
    (`ground` off) → the object's **z-midpoint sits at the origin** and
    `float_height` is ignored ("no ground → no elevation"). Shared by
    `place_flipped` + `bake_transform` so the two can't drift."""
    return float_height - mn_z if ground else -(mn_z + mx_z) / 2


def place_flipped(
    b: BBox, flip: Flip, float_height: float = 0.0, ground: bool = True
) -> BBox:
    """Re-orient the object by `flip` (rotating about its bbox centre) and re-seat
    it for a bake, centred in x/y on the origin. The z placement depends on the
    ground: **grounded** → min z seated at `float_height`; **free-air**
    (`ground` off) → the object's **z-midpoint sits at the origin** (z=0) and
    `float_height` is ignored (no ground plane to float above). Mirrors the TS
    `reseatDz`. Returns the placed (FOAM) bbox."""
    mn, mx = oriented_corners(b, flip)
    rc = center((mn, mx))
    dz = reseat_dz(ground, float_height, mn[2], mx[2])
    return (
        (mn[0] - rc[0], mn[1] - rc[1], mn[2] + dz),
        (mx[0] - rc[0], mx[1] - rc[1], mx[2] + dz),
    )


@dataclass(frozen=True)
class BakeTransform:
    """A re-orient + re-seat as a closed form a mesh applies per-vertex: rotate
    about the original bbox centre by `flip`, then translate by `offset`. Mirrors
    the TS `FlipTransform`."""

    center: Vec3
    flip: Flip
    offset: Vec3


def bake_transform(
    b: BBox, flip: Flip, float_height: float = 0.0, ground: bool = True
) -> BakeTransform:
    # The offset matches place_flipped's re-seat: centre the oriented corners in
    # x/y on the origin and seat z per the ground (grounded → min z at
    # `float_height`; free-air → z-midpoint at the origin, `float_height`
    # ignored), so the per-vertex transform maps the 8 original corners exactly
    # onto place_flipped's corners.
    mn, mx = oriented_corners(b, flip)
    rc = center((mn, mx))
    offset = (-rc[0], -rc[1], reseat_dz(ground, float_height, mn[2], mx[2]))
    return BakeTransform(center=center(b), flip=flip, offset=offset)


def transform_for_bake(v: Vec3, t: BakeTransform) -> Vec3:
    """Apply a {@link BakeTransform} to one point (rotate about the centre, then
    re-seat)."""
    r = apply_flip(
        (v[0] - t.center[0], v[1] - t.center[1], v[2] - t.center[2]), t.flip
    )
    return (r[0] + t.offset[0], r[1] + t.offset[1], r[2] + t.offset[2])


# ---- scale / seat / domain (bakeConfig.ts:138-185, 335-352) ----
def object_max_dim(b: BBox) -> float:
    """The object's largest dimension (metres), from its (FOAM) bbox."""
    return max(b[1][0] - b[0][0], b[1][1] - b[0][1], b[1][2] - b[0][2])


def scale_box(b: BBox, s: float) -> BBox:
    """Scale a bbox uniformly by `s` (the object's own scale, applied before the
    flip/place/domain so everything downstream measures the real size)."""
    return (
        (b[0][0] * s, b[0][1] * s, b[0][2] * s),
        (b[1][0] * s, b[1][1] * s, b[1][2] * s),
    )


def seat_height(ground: bool, float_height: float) -> float:
    """The elevation an object seats at for a bake: `float_height` when the solve
    has a ground plane, 0 when it doesn't ("no ground → no elevation")."""
    return float_height if ground else 0.0


def domain_box(placed: BBox, offsets: Offsets, ground: bool) -> BBox:
    """The domain box for a placed object: the object's placed bbox expanded by
    `offsets`. When `ground` the floor is the ground plane (z=0) — `nz` is
    ignored; with the ground off the floor is a clearance `nz` below the object's
    bottom (a full box around a free-floating object). Mirrors the TS `domainBox`."""
    return (
        (
            placed[0][0] - offsets.nx,
            placed[0][1] - offsets.ny,
            0.0 if ground else placed[0][2] - offsets.nz,
        ),
        (
            placed[1][0] + offsets.px,
            placed[1][1] + offsets.py,
            placed[1][2] + offsets.pz,
        ),
    )


# ---- higher-level seams for the solve path ----
def bbox_of(points: list[Vec3]) -> BBox:
    """The axis-aligned bbox of a set of FOAM points."""
    xs = [p[0] for p in points]
    ys = [p[1] for p in points]
    zs = [p[2] for p in points]
    return (min(xs), min(ys), min(zs)), (max(xs), max(ys), max(zs))


def transform_geometry(
    points: list[Vec3],
    scale: float,
    flip: Flip,
    float_height: float,
    ground: bool = True,
) -> tuple[list[Vec3], BBox]:
    """Apply the solve-path transform to a set of FOAM vertices: scale each vertex
    by `scale` (uniform, so it commutes with the flip), then re-orient + re-seat by
    `flip`/`float_height`/`ground` via the same `bake_transform`/`transform_for_bake`
    the Setup preview uses. Returns the transformed vertices and the placed bbox.

    `float_height` is the raw elevation and `ground` the ground flag (pass the
    config's values directly — the seat/centre is derived from both, so a free-air
    object (`ground` off) is centred at the origin and `float_height` is ignored)."""
    scaled = [(p[0] * scale, p[1] * scale, p[2] * scale) for p in points]
    sb = bbox_of(scaled)
    t = bake_transform(sb, flip, float_height, ground)
    out = [transform_for_bake(p, t) for p in scaled]
    return out, place_flipped(sb, flip, float_height, ground)
