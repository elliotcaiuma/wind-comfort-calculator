"""Tests for scripts/transform_geometry.py — the FOAM z-up flip/place/domain
port. These mirror the vectors in app/tests/bakeConfig.test.ts so the Python
solve-side math and the TypeScript viewer-side math can't drift."""
from __future__ import annotations

import sys
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(REPO / "scripts"))

import transform_geometry as tg  # noqa: E402

Flip = tg.Flip
Offsets = tg.Offsets


def _near(a, b):
    return all(abs(x - y) < 1e-9 for x, y in zip(a, b, strict=True))


def _box(mn, mx):
    return (tuple(mn), tuple(mx))


# ------------------------------------------------------------------ apply_flip

def test_apply_flip_identity():
    assert tg.apply_flip((1, 2, 3), Flip()) == (1, 2, 3)


def test_apply_flip_basis_vectors():
    assert _near(tg.apply_flip((1, 0, 0), Flip(z=1)), (0, 1, 0))
    assert _near(tg.apply_flip((0, 1, 0), Flip(x=1)), (0, 0, 1))
    assert _near(tg.apply_flip((1, 0, 0), Flip(y=1)), (0, 0, -1))


def test_apply_flip_two_turns_is_180():
    assert _near(tg.apply_flip((1, 0, 0), Flip(z=2)), (-1, 0, 0))


def test_apply_flip_four_turns_is_identity():
    assert _near(tg.apply_flip((1, 2, 3), Flip(z=4)), (1, 2, 3))


def test_apply_flip_tips_up_face_down():
    assert _near(tg.apply_flip((0, 0, 1), Flip(x=2)), (0, 0, -1))


def test_apply_flip_composes_x_before_z():
    assert _near(tg.apply_flip((1, 0, 0), Flip(x=1, z=1)), (0, 1, 0))


def test_apply_flip_pins_composition_order():
    # one turn about each axis: x→y→z gives [3,2,-1]
    assert _near(tg.apply_flip((1, 2, 3), Flip(x=1, y=1, z=1)), (3, 2, -1))


# -------------------------------------------------------- object_max_dim / scale

def test_object_max_dim():
    assert tg.object_max_dim(_box([0, 0, 0], [2, 3, 4])) == 4
    assert tg.object_max_dim(_box([0, 0, 0], [4, 3, 2])) == 4


def test_scale_box():
    assert tg.scale_box(_box([1, 2, 3], [4, 5, 6]), 2) == _box([2, 4, 6], [8, 10, 12])
    assert tg.scale_box(_box([-1, 0, 5], [1, 2, 7]), 0.5) == _box([-0.5, 0, 2.5], [0.5, 1, 3.5])


# -------------------------------------------------------------- place_flipped

def test_place_flipped_noop():
    placed = tg.place_flipped(_box([-1, -1, 0], [1, 1, 3]), Flip())
    assert placed == _box([-1, -1, 0], [1, 1, 3])


def test_place_flipped_reseats():
    placed = tg.place_flipped(_box([5, 7, 2], [6, 9, 4]), Flip())
    assert placed == _box([-0.5, -1, 0], [0.5, 1, 2])


def test_place_flipped_centres_xy():
    placed = tg.place_flipped(_box([3, -1, 5], [8, 2, 11]), Flip())
    assert abs(placed[0][0] + placed[1][0]) < 1e-9
    assert abs(placed[0][1] + placed[1][1]) < 1e-9


def test_place_flipped_90_z_swaps_extents():
    placed = tg.place_flipped(_box([0, 0, 0], [2, 1, 1]), Flip(z=1))
    assert placed == _box([-0.5, -1, 0], [0.5, 1, 1])


def test_place_flipped_lays_tall_box_down():
    placed = tg.place_flipped(_box([0, 0, 0], [1, 1, 4]), Flip(x=1))
    assert placed == _box([-0.5, -2, 0], [0.5, 2, 1])


def test_place_flipped_permutes_three_distinct_extents():
    placed = tg.place_flipped(_box([0, 0, 0], [3, 5, 7]), Flip(y=1))
    assert placed == _box([-3.5, -2.5, 0], [3.5, 2.5, 3])


def test_place_flipped_always_grounds():
    for f in [Flip(), Flip(x=1), Flip(y=1), Flip(z=1), Flip(x=2)]:
        assert tg.place_flipped(_box([3, -1, 5], [8, 2, 11]), f)[0][2] == 0


# ------------------------------------------- place_flipped / bake_transform float

def test_place_flipped_float_seats_at_height():
    placed = tg.place_flipped(_box([-1, -1, 0], [1, 1, 3]), Flip(), 7)
    assert placed == _box([-1, -1, 7], [1, 1, 10])


def test_bake_transform_corners_map_to_place_flipped_with_float():
    bbox = _box([3, -1, 2], [9, 4, 11])
    t = tg.bake_transform(bbox, Flip(x=1, y=2, z=1), 5)
    placed = tg.place_flipped(bbox, Flip(x=1, y=2, z=1), 5)
    mn = [float("inf")] * 3
    mx = [float("-inf")] * 3
    for x in (bbox[0][0], bbox[1][0]):
        for y in (bbox[0][1], bbox[1][1]):
            for z in (bbox[0][2], bbox[1][2]):
                p = tg.transform_for_bake((x, y, z), t)
                for a in range(3):
                    mn[a] = min(mn[a], p[a])
                    mx[a] = max(mx[a], p[a])
    assert tuple(mn) == placed[0]
    assert tuple(mx) == placed[1]
    assert placed[0][2] == 5


# ----------------------------------------------------------------- domain_box

def test_domain_box_symmetric():
    sym = Offsets(3, 3, 3, 3, 3, 0)  # medium preset for maxDim 2
    d = tg.domain_box(_box([-1, -1, 0], [1, 1, 3]), sym, True)
    assert d == _box([-4, -4, 0], [4, 4, 6])


def test_domain_box_ground_on_floors_at_zero():
    off = Offsets(3, 2, 4, 1, 5, 2)
    d = tg.domain_box(_box([-1, -1, 0], [1, 1, 3]), off, True)
    assert d == _box([-3, -2, 0], [4, 5, 8])


def test_domain_box_ground_off_floors_below_object():
    off = Offsets(3, 2, 4, 1, 5, 2)
    d = tg.domain_box(_box([-1, -1, 0], [1, 1, 3]), off, False)
    assert d == _box([-3, -2, -2], [4, 5, 8])


def test_domain_box_floated_keeps_floor_at_ground():
    off = Offsets(3, 2, 4, 1, 5, 2)
    d = tg.domain_box(_box([-1, -1, 2], [1, 1, 5]), off, True)
    assert d[0][2] == 0
    assert d[1][2] == 10


# ----------------------------------- bake_transform / transform_for_bake invariant

def test_transform_for_bake_maps_8_corners():
    bbox = _box([3, -1, 2], [9, 4, 11])
    for f in [Flip(), Flip(x=1), Flip(y=1, z=1), Flip(x=2, y=3, z=1)]:
        t = tg.bake_transform(bbox, f)
        placed = tg.place_flipped(bbox, f)
        mn = [float("inf")] * 3
        mx = [float("-inf")] * 3
        for x in (bbox[0][0], bbox[1][0]):
            for y in (bbox[0][1], bbox[1][1]):
                for z in (bbox[0][2], bbox[1][2]):
                    p = tg.transform_for_bake((x, y, z), t)
                    for a in range(3):
                        mn[a] = min(mn[a], p[a])
                        mx[a] = max(mx[a], p[a])
        assert tuple(mn) == placed[0]
        assert tuple(mx) == placed[1]


def test_transform_for_bake_identity():
    bbox = _box([-1, -1, 0], [1, 1, 3])
    t = tg.bake_transform(bbox, Flip())
    assert tg.transform_for_bake((0.5, -0.5, 2), t) == (0.5, -0.5, 2)


# -------------------------------------------------- higher-level solve seams

def test_transform_geometry_scales_and_places():
    # a 1-unit cube scaled x0.001 (mm→m) with identity flip: still a 0.001 cube,
    # grounded + centred.
    pts = [(0, 0, 0), (1, 0, 0), (0, 1, 0), (0, 0, 1), (1, 1, 1)]
    out, placed = tg.transform_geometry(pts, 0.001, Flip(), 0.0)
    assert placed == _box([-0.0005, -0.0005, 0], [0.0005, 0.0005, 0.001])
    assert len(out) == len(pts)


# --------------------------------------------------------------- seat_height

def test_seat_height_ground_uses_float_height():
    assert tg.seat_height(True, 7.0) == 7.0


def test_seat_height_free_air_seats_at_zero():
    # "no ground → no elevation" — a free-air solve ignores floatHeight.
    assert tg.seat_height(False, 7.0) == 0.0


def test_transform_geometry_free_air_seats_at_zero():
    # seat_height(False, h)=0 → the transform grounds the object regardless of h.
    pts = [(0, 0, 0), (1, 0, 0), (0, 1, 0), (0, 0, 1), (1, 1, 1)]
    out, placed = tg.transform_geometry(pts, 1.0, Flip(), 0.0)
    assert placed[0][2] == 0


# ---------------------------- free-air (ground off) — the z-midpoint centring
# The free-air placement (Phase 7) centres the object's z-midpoint at the origin
# (there is no ground plane to seat from), mirroring the TS `reseatDz`. The
# grounded path above (seat at float_height) must stay byte-identical — these
# add the ground=False branch.

def test_place_flipped_free_air_centers_z_at_origin():
    # a box whose z spans [5, 11] (midpoint 8): free-air re-seats the z-midpoint
    # to 0, so it spans [-3, 3]; x/y are still centred on the origin.
    placed = tg.place_flipped(_box([3, -1, 5], [8, 2, 11]), Flip(), 0.0, False)
    assert placed == _box([-2.5, -1.5, -3], [2.5, 1.5, 3])


def test_place_flipped_free_air_ignores_float_height():
    # free-air has no ground to float above: float_height is inert.
    placed = tg.place_flipped(_box([3, -1, 5], [8, 2, 11]), Flip(), 99.0, False)
    assert placed == _box([-2.5, -1.5, -3], [2.5, 1.5, 3])


def test_bake_transform_free_air_maps_corners_to_centred_bbox():
    bbox = _box([3, -1, 2], [9, 4, 11])
    f = Flip(x=1, y=2, z=1)
    t = tg.bake_transform(bbox, f, 5, False)
    placed = tg.place_flipped(bbox, f, 5, False)
    # free-air: the placed z-midpoint is exactly 0 (float_height ignored).
    assert (placed[0][2] + placed[1][2]) / 2 == 0
    mn = [float("inf")] * 3
    mx = [float("-inf")] * 3
    for x in (bbox[0][0], bbox[1][0]):
        for y in (bbox[0][1], bbox[1][1]):
            for z in (bbox[0][2], bbox[1][2]):
                p = tg.transform_for_bake((x, y, z), t)
                for a in range(3):
                    mn[a] = min(mn[a], p[a])
                    mx[a] = max(mx[a], p[a])
    assert tuple(mn) == placed[0]
    assert tuple(mx) == placed[1]


def test_transform_geometry_free_air_centers_z_at_origin():
    # a unit cube at the origin, free-air: the z-midpoint (0.5) moves to 0, so
    # the placed cube spans [-0.5, 0.5] in every axis.
    pts = [(0, 0, 0), (1, 0, 0), (0, 1, 0), (0, 0, 1), (1, 1, 1)]
    out, placed = tg.transform_geometry(pts, 1.0, Flip(), 0.0, False)
    assert placed == _box([-0.5, -0.5, -0.5], [0.5, 0.5, 0.5])
    assert len(out) == len(pts)
