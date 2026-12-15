"""Tests for scripts/dataset/canonical.py (pure seams, no files)."""
from __future__ import annotations

import math
import sys
from pathlib import Path

import numpy as np
import pytest

REPO = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(REPO / "scripts"))

from dataset import canonical as C  # noqa: E402


def test_grid_axes_and_spacing():
    axes, spacing = C.grid_axes(C.CANON_DIMS, C.CANON_EXTENTS)
    assert spacing.shape == (3,)
    np.testing.assert_allclose(spacing, [7.5 / 96, 6.0 / 64, 4.0 / 48])
    assert len(axes[0]) == 96 and len(axes[1]) == 64 and len(axes[2]) == 48
    # cell centres at lo + (i+0.5)*s
    np.testing.assert_allclose(axes[0][0], -2.5 + 0.5 * spacing[0])
    np.testing.assert_allclose(axes[2][-1], 4.0 - 0.5 * spacing[2])


def test_canonical_grid_is_c_order_z_fastest():
    pts, spacing = C.canonical_grid()
    assert pts.shape == (96 * 64 * 48, 3)
    axes, _ = C.grid_axes(C.CANON_DIMS, C.CANON_EXTENTS)
    # flat order C-order over (ix, iy, iz): index 0 = (0,0,0), index 1 = z++
    np.testing.assert_allclose(pts[0], [axes[0][0], axes[1][0], axes[2][0]])
    np.testing.assert_allclose(pts[1], [axes[0][0], axes[1][0], axes[2][1]])
    np.testing.assert_allclose(pts[48], [axes[0][0], axes[1][1], axes[2][0]])
    np.testing.assert_allclose(pts[48 * 64], [axes[0][1], axes[1][0], axes[2][0]])
    # extents respected
    assert pts[:, 0].min() > -2.5 and pts[:, 0].max() < 5.0
    assert pts[:, 2].min() > 0.0 and pts[:, 2].max() < 4.0


def test_pedestrian_grid_z_uses_physical_height_over_H():
    pts10, sp = C.pedestrian_grid(10.0)
    assert pts10.shape == (160 * 128, 3)
    np.testing.assert_allclose(sp, [6.0 / 160, 5.0 / 128])
    np.testing.assert_allclose(pts10[:, 2], 0.15)  # 1.5 m / 10 m
    pts20, _ = C.pedestrian_grid(20.0)
    np.testing.assert_allclose(pts20[:, 2], 0.075)


@pytest.mark.parametrize("az", [0.0, 30.0, 90.0, 180.0, 225.0, 315.0])
def test_frame_round_trip(az):
    rng = np.random.default_rng(0)
    p = rng.normal(size=(50, 3))
    q = C.canonical_to_world(p, az)
    back = C.world_to_canonical(q, az)
    np.testing.assert_allclose(back, p, atol=1e-12)
    v = rng.normal(size=(50, 3))
    np.testing.assert_allclose(
        C.world_velocity_to_canonical(C.canonical_velocity_to_world(v, az), az),
        v, atol=1e-12,
    )


def test_wind_axis_maps_to_solver_direction():
    # canonical +x must map to the solver wind direction d(az)
    for az in (0.0, 30.0, 90.0, 135.0):
        d = np.array([math.cos(math.radians(az)), math.sin(math.radians(az)), 0.0])
        np.testing.assert_allclose(C.canonical_to_world([1.0, 0.0, 0.0], az), d,
                                   atol=1e-12)
        # world wind velocity (d*U) becomes (U, 0, 0) when canonicalized
        np.testing.assert_allclose(
            C.world_velocity_to_canonical(d * 7.0, az), [7.0, 0.0, 0.0], atol=1e-12
        )


def test_domain_offsets_at_az_zero_match_canonical_box():
    H = 10.0
    bbox = ((-5.0, -5.0, 0.0), (5.0, 5.0, 10.0))  # 1H cube at origin
    offs = C.domain_offsets_for_bbox(bbox, H, 0.0)
    np.testing.assert_allclose(
        [offs["nx"], offs["px"], offs["ny"], offs["py"], offs["nz"], offs["pz"]],
        [20.0, 45.0, 25.0, 25.0, 0.0, 30.0], atol=1e-9,
    )


def test_domain_offsets_contain_rotated_canonical_box_at_az45():
    H = 10.0
    az = 45.0
    # small 0.5H x 0.5H footprint fits the rotated AABB for every azimuth
    bbox = ((-2.5, -2.5, 0.0), (2.5, 2.5, 10.0))
    offs = C.domain_offsets_for_bbox(bbox, H, az)
    lo = (-2.5 - offs["nx"], -2.5 - offs["ny"], 0.0 - offs["nz"])
    hi = (2.5 + offs["px"], 2.5 + offs["py"], 10.0 + offs["pz"])
    aabb_lo, aabb_hi = C.domain_world_aabb_H(az)
    np.testing.assert_allclose(lo, np.array(aabb_lo) * H, atol=1e-9)
    np.testing.assert_allclose(hi, np.array(aabb_hi) * H, atol=1e-9)
    # the rotated canonical box corners are inside the world AABB
    corners = C.canonical_to_world(C.canonical_domain_corners_H() * H, az)
    assert (corners >= np.array(lo) - 1e-9).all()
    assert (corners <= np.array(hi) + 1e-9).all()


def test_domain_offsets_reject_too_large_footprint():
    with pytest.raises(ValueError):
        C.domain_offsets_for_bbox(((-100.0, -100.0, 0.0), (100.0, 100.0, 10.0)), 10.0, 45.0)


def test_domain_world_aabb_union_eight_azimuths_is_square():
    azs = [float(a) for a in range(0, 360, 45)]
    lo, hi = C.domain_world_aabb_union_H(azs)
    R = (5.0 + 3.0) / math.sqrt(2.0)  # 5.656854...
    np.testing.assert_allclose(lo, [-R, -R, 0.0], atol=1e-12)
    np.testing.assert_allclose(hi, [R, R, 4.0], atol=1e-12)
    with pytest.raises(ValueError):
        C.domain_world_aabb_union_H([])


def test_domain_offsets_union_contains_rotated_canonical_box_all_azimuths():
    H = 10.0
    azs = [float(a) for a in range(0, 360, 45)]
    bbox = ((-5.0, -5.0, 0.0), (5.0, 5.0, H))  # 1H x 1H footprint at origin
    offs = C.domain_offsets_union_for_bbox(bbox, H, azs)
    lo = np.array([-5.0 - offs["nx"], -5.0 - offs["ny"], 0.0 - offs["nz"]])
    hi = np.array([5.0 + offs["px"], 5.0 + offs["py"], H + offs["pz"]])
    corners_c = C.canonical_domain_corners_H() * H
    for az in azs:
        w = C.canonical_to_world(corners_c, az)
        assert (w >= lo - 1e-9).all() and (w <= hi + 1e-9).all()
    # union at a single azimuth == the single-azimuth seam
    one = C.domain_offsets_union_for_bbox(bbox, H, [0.0])
    assert one == C.domain_offsets_for_bbox(bbox, H, 0.0)
    # the union is at least as large as the az=0 box on every side
    assert offs["px"] >= one["px"] and offs["nx"] >= one["nx"]
    # a footprint too big for the union raises
    with pytest.raises(ValueError):
        C.domain_offsets_union_for_bbox(
            ((-100.0, -100.0, 0.0), (100.0, 100.0, H)), H, azs
        )


def test_nondimensionalize_uniform_flow():
    az = 30.0
    U, H = 10.0, 20.0
    d = np.array([math.cos(math.radians(az)), math.sin(math.radians(az)), 0.0])
    U_world = np.tile(d * U, (10, 1))
    # invalid entries carry a wild p so a p_ref averaged over ALL points
    # (instead of only valid ones) would be visibly wrong
    p_kin = np.array([3.0] * 8 + [1e6, -1e6])
    valid = np.array([True] * 8 + [False, False])
    k = np.full(10, 1.5e-4 * U * U)
    omega = np.full(10, 127.6 * U / H)
    nd = C.nondimensionalize(U_world, p_kin, U, H, az, valid, k=k, omega=omega)
    np.testing.assert_allclose(nd["velocity"][valid], np.tile([1.0, 0.0, 0.0], (8, 1)),
                               atol=1e-12)
    np.testing.assert_allclose(nd["cp"][valid], 0.0, atol=1e-12)
    np.testing.assert_allclose(nd["k"][valid], 1.5e-4, atol=1e-15)
    np.testing.assert_allclose(nd["omega"][valid], 127.6, atol=1e-9)
    # invalid entries are zeroed
    assert (nd["velocity"][~valid] == 0.0).all()
    assert (nd["cp"][~valid] == 0.0).all()
    assert (nd["k"][~valid] == 0.0).all()
    assert (nd["omega"][~valid] == 0.0).all()
    assert nd["p_ref"] == pytest.approx(3.0)


def test_nondimensionalize_explicit_p_ref_and_cp_sign():
    U = 10.0
    U_world = np.array([[U, 0, 0], [0, 0, 0]])
    p = np.array([0.0, 50.0])  # p_kin; U^2 = 100 => cp = 2*(p - p_ref)/100
    valid = np.array([True, False])
    nd = C.nondimensionalize(U_world, p, U, 5.0, 0.0, valid, p_ref=0.0)
    np.testing.assert_allclose(nd["cp"], [0.0, 0.0])  # second is invalid
    nd2 = C.nondimensionalize(U_world, p, U, 5.0, 0.0, np.array([True, True]),
                              p_ref=0.0)
    np.testing.assert_allclose(nd2["cp"], [0.0, 1.0])


def test_reynolds_and_ids():
    assert C.reynolds(10.0, 10.0) == pytest.approx(10.0 * 10.0 / 1.5e-5)
    a = C.content_hash16({"b": 1, "a": [1, 2]})
    b = C.content_hash16({"a": [1, 2], "b": 1})
    assert a == b and len(a) == 16
    assert C.content_hash16({"a": 1}) != a
    core = {
        "schema_version": C.SCHEMA_VERSION,
        "geometry_hash": "0" * 64,
        "azimuth_deg": 0.0,
        "wind_speed_mps": 10.0,
        "L_ref_m": 10.0,
        "nu_m2ps": C.NU_AIR,
        "generator_version": "test",
    }
    sid = C.sample_id_for(core)
    assert sid.startswith("wcc-aero-v1-") and len(sid) == len("wcc-aero-v1-") + 16
    assert sid == "wcc-aero-v1-" + C.content_hash16(core)
    # the 7-key core is enforced: missing or extra keys raise
    with pytest.raises(ValueError):
        C.sample_id_for({**core, "extra": 1})
    bad = dict(core)
    del bad["geometry_hash"]
    with pytest.raises(ValueError):
        C.sample_id_for(bad)
    with pytest.raises(ValueError):
        C.sample_id_for({"x": 1})
