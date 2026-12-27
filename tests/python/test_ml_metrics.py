"""Tests for ml/metrics.py (pure numpy)."""
from __future__ import annotations

import math

import numpy as np
import pytest

from ml.config import PED_DIMS, PED_EXTENTS, VOLUME_DIMS, VOLUME_EXTENTS
from ml.metrics import (
    LAWSON_CATEGORIES,
    LAWSON_THRESHOLDS_M,
    cluster_bootstrap_ci,
    component_rel_l2,
    lawson_agreement,
    lawson_category,
    near_wake_mask,
    ped_grid_points,
    pedestrian_metrics,
    percentile_linear,
    rel_l2,
    rmse,
    sample_ped_from_volume,
    sample_volume_at_points,
    to_jsonable,
    volume_metrics,
)


def test_rel_l2_rmse_masked_and_degenerate():
    t = np.array([1.0, 2.0, 3.0])
    p = np.array([2.0, 2.0, 3.0])
    assert rel_l2(p, t) == pytest.approx(1.0 / math.sqrt(14.0))
    assert rmse(p, t) == pytest.approx(1.0 / math.sqrt(3.0))
    mask = np.array([False, True, True])
    assert rel_l2(p, t, mask) == 0.0
    assert rmse(p, t, mask) == 0.0
    assert math.isnan(rel_l2(t, np.zeros_like(t)))  # zero target norm
    assert math.isnan(rmse(p, t, np.zeros(3, dtype=bool)))  # empty
    with pytest.raises(ValueError):
        rel_l2(np.zeros(2), np.zeros(3))
    # broadcast mask over channels: channel-first (2,3) with mask (3,)
    pred = np.ones((2, 3))
    targ = np.zeros((2, 3))
    targ[:, 0] = 1.0  # only first voxel valid
    m3 = np.array([True, False, False])
    assert rel_l2(pred, targ, m3) == 0.0
    assert component_rel_l2(pred, targ, m3) == pytest.approx([0.0, 0.0])
    assert component_rel_l2(pred, targ) == pytest.approx([math.sqrt(2.0),
                                                          math.sqrt(2.0)])


def test_percentile_linear_and_lawson_categories():
    assert percentile_linear([0, 1, 2, 3, 4], 10.0) == pytest.approx(0.4)
    assert percentile_linear([], 10.0) != percentile_linear([], 10.0)  # NaN
    assert lawson_category(2.49) == "sitting"
    assert lawson_category(2.5) == "sitting"
    assert lawson_category(2.51) == "standing"
    assert lawson_category(4.0) == "standing"
    assert lawson_category(4.01) == "strolling"
    assert lawson_category(6.0) == "strolling"
    assert lawson_category(6.01) == "fast-walking"
    assert lawson_category(8.0) == "fast-walking"
    assert lawson_category(8.01) == "uncomfortable"
    assert lawson_category(10.0) == "uncomfortable"
    assert lawson_category(55.0) == "uncomfortable"
    assert lawson_category(float("nan")) is None
    assert lawson_category(None) is None
    # thresholds mirror app/src/data/metrics.ts
    assert LAWSON_THRESHOLDS_M == (2.5, 4.0, 6.0, 8.0, 10.0)
    assert LAWSON_CATEGORIES == ("sitting", "standing", "strolling",
                                 "fast-walking", "uncomfortable")


def test_lawson_agreement_perfect_offdiag_and_empty():
    cats = ["sitting", "standing", "strolling"]
    perfect = lawson_agreement(cats, cats)
    assert perfect["n"] == 3
    assert perfect["exact"] == 1.0
    assert perfect["within_one"] == 1.0
    assert perfect["kappa"] == pytest.approx(1.0)
    conf = np.array(perfect["confusion"])
    assert conf.shape == (5, 5)
    assert conf[0, 0] == 1 and conf[1, 1] == 1 and conf[2, 2] == 1

    # pred rows x true cols: strolling pred vs sitting true
    ag = lawson_agreement(["strolling", "sitting"], ["sitting", "standing"])
    conf = np.array(ag["confusion"])
    assert conf[2, 0] == 1
    assert conf[0, 1] == 1
    assert ag["exact"] == 0.0
    assert ag["within_one"] == 0.5  # one pair off by one, one by two
    # unknown entries skipped
    ag2 = lawson_agreement(["sitting", None, "weird"], ["sitting", "standing", "sitting"])
    assert ag2["n"] == 1 and ag2["exact"] == 1.0
    empty = lawson_agreement([], [])
    assert empty["n"] == 0
    assert math.isnan(empty["exact"]) and math.isnan(empty["kappa"])


def test_near_wake_mask():
    sdf = np.zeros((8, 4, 4))
    sdf[:, :, :] = 0.25
    sdf[6] = 0.75  # too far from wall
    sdf[7] = -0.1  # solid
    mask = np.ones((8, 4, 4), dtype=bool)
    w = near_wake_mask(sdf, mask, x0=4.0, sdf_max=0.5, extent_x=(0.0, 8.0))
    # cells x = 0.5..3.5 are upstream (<=4), 4.5,5.5 downstream & near; 6.5 far, 7.5 solid
    assert w[4:6].all()
    assert not w[:4].any()
    assert not w[6:].any()
    # channel-first sdf/mask accepted
    w2 = near_wake_mask(sdf[None], mask[None].astype(np.float32),
                        x0=4.0, sdf_max=0.5, extent_x=(0.0, 8.0))
    assert np.array_equal(w, w2)
    with pytest.raises(ValueError):
        near_wake_mask(np.zeros((4, 4, 4)), np.ones((5, 4, 4), dtype=bool))


def _random_volume(seed=0):
    rng = np.random.default_rng(seed)
    return rng.normal(size=(4,) + tuple(VOLUME_DIMS)).astype(np.float64)


def test_volume_metrics_perfect_shapes_and_empty_mask():
    t = _random_volume(1)
    mask = np.ones(VOLUME_DIMS, dtype=bool)
    mask[:4, :4, :4] = False
    vm = volume_metrics(t, t, mask, sdf=np.ones(VOLUME_DIMS) * 0.25)
    assert vm["n_valid"] == int(mask.sum())
    assert vm["velocity_rel_l2"] == 0.0
    assert vm["cp_rel_l2"] == 0.0
    assert vm["velocity_magnitude_rmse"] == 0.0
    assert vm["near_wake"] is not None
    assert vm["near_wake"]["velocity_rel_l2"] == 0.0
    expected_wake = near_wake_mask(np.ones(VOLUME_DIMS) * 0.25, mask)
    assert vm["near_wake"]["n_valid"] == int(expected_wake.sum())

    # wrong shape -> error
    with pytest.raises(ValueError):
        volume_metrics(t[:3], t[:3], mask)
    with pytest.raises(ValueError):
        volume_metrics(t, t, np.ones((2, 2), dtype=bool))
    # no valid voxels -> NaNs and near_wake None
    vm0 = volume_metrics(t, t, np.zeros(VOLUME_DIMS, dtype=bool))
    assert vm0["n_valid"] == 0
    assert math.isnan(vm0["velocity_rel_l2"])
    assert math.isnan(vm0["cp_rel_l2"])
    assert vm0["near_wake"] is None
    # no near-wake voxels
    vm_nw = volume_metrics(t, t, mask, sdf=np.full(VOLUME_DIMS, 0.9))
    assert vm_nw["near_wake"] is None
    # no sdf -> near_wake None
    assert volume_metrics(t, t, mask)["near_wake"] is None


def test_pedestrian_metrics_and_lawson():
    nx, ny = PED_DIMS
    rng = np.random.default_rng(3)
    target = rng.normal(size=(3, nx, ny))
    target[0] = np.abs(target[0]) + 0.1  # positive ûx -> speed positive
    mask = np.ones((nx, ny), dtype=bool)
    mask[:16, :16] = False
    u_inf = 10.0
    pm = pedestrian_metrics(target, target, mask, u_inf)
    assert pm["n_valid"] == int(mask.sum())
    assert pm["velocity_rel_l2"] == 0.0
    assert pm["cp_rel_l2"] == 0.0
    assert pm["speed_mae_mps"] == 0.0
    assert pm["p10_abs_error_mps"] == 0.0
    assert pm["p10_pred_mps"] == pytest.approx(pm["p10_target_mps"])
    assert pm["lawson_pred"] == pm["lawson_target"] == lawson_category(pm["p10_pred_mps"])
    # speed p10 scales with u_inf: p10 = 10 * p10(û)
    speeds = np.sqrt(target[0] ** 2 + target[1] ** 2)
    expected_p10 = 10.0 * percentile_linear(speeds[mask], 10.0)
    assert pm["p10_target_mps"] == pytest.approx(expected_p10)
    # perturbed prediction has nonzero errors
    pred = target.copy()
    pred[0] += 0.5
    pm2 = pedestrian_metrics(pred, target, mask, u_inf)
    assert pm2["speed_mae_mps"] > 0
    assert pm2["p10_abs_error_mps"] > 0
    assert pm2["velocity_rel_l2"] > 0
    # empty mask -> NaNs
    pm0 = pedestrian_metrics(target, target, np.zeros((nx, ny), dtype=bool), u_inf)
    assert pm0["n_valid"] == 0
    assert math.isnan(pm0["velocity_rel_l2"])
    assert pm0["lawson_pred"] is None
    with pytest.raises(ValueError):
        pedestrian_metrics(target[:2], target[:2], mask, u_inf)


def test_cluster_bootstrap_ci():
    clusters = ["a", "a", "b", "b"]
    values = [1.0, 1.0, 3.0, 3.0]
    ci = cluster_bootstrap_ci(clusters, values, n_boot=200, seed=0)
    assert ci["estimate"] == pytest.approx(2.0)
    assert ci["n_values"] == 4
    assert ci["n_clusters"] == 2
    assert ci["n_boot"] == 200
    assert math.isfinite(ci["lo"]) and math.isfinite(ci["hi"])
    assert 1.0 - 1e-9 <= ci["lo"] <= ci["hi"] <= 3.0 + 1e-9
    # deterministic for the same seed
    ci2 = cluster_bootstrap_ci(clusters, values, n_boot=200, seed=0)
    assert ci == ci2
    # NaN values dropped; empty -> NaN estimate
    ci_nan = cluster_bootstrap_ci(["a", "b", "c"], [1.0, float("nan"), 3.0],
                                  n_boot=10)
    assert ci_nan["n_values"] == 2 and ci_nan["n_clusters"] == 2
    empty = cluster_bootstrap_ci([], [], n_boot=5)
    assert math.isnan(empty["estimate"]) and empty["n_values"] == 0
    # n_boot=0 -> no interval
    no_boot = cluster_bootstrap_ci(clusters, values, n_boot=0)
    assert no_boot["estimate"] == pytest.approx(2.0)
    assert math.isnan(no_boot["lo"]) and math.isnan(no_boot["hi"])
    with pytest.raises(ValueError):
        cluster_bootstrap_ci(["a"], [1.0, 2.0])


def test_sample_volume_at_points_exact_and_clamped():
    # channel 0 = x coordinate at cell centres, channel 1 = constant
    dims = VOLUME_DIMS
    (x0, x1), (y0, y1), (z0, z1) = VOLUME_EXTENTS
    xs = x0 + (np.arange(dims[0]) + 0.5) * ((x1 - x0) / dims[0])
    vol = np.zeros((2,) + tuple(dims), dtype=np.float64)
    vol[0] = xs[:, None, None]
    vol[1] = 7.0
    pts = np.array([[0.3, 0.2, 1.1], [1.7, -1.4, 2.9], [4.9, 2.9, 3.9]])
    vals = sample_volume_at_points(vol, pts)
    assert vals.shape == (2, 3)
    assert np.allclose(vals[0], pts[:, 0])  # linear field exact in interior
    assert np.allclose(vals[1], 7.0)
    # edge clamping: far outside maps to edge cell centre value
    out = sample_volume_at_points(vol, np.array([[-100.0, 0.0, 0.0],
                                                 [100.0, 0.0, 0.0]]))
    assert out[0, 0] == pytest.approx(xs[0])
    assert out[0, 1] == pytest.approx(xs[-1])
    with pytest.raises(ValueError):
        sample_volume_at_points(vol[0], pts)  # 3-dim not allowed
    with pytest.raises(ValueError):
        sample_volume_at_points(vol, np.zeros((3, 2)))


def test_ped_grid_points_and_sample_ped_from_volume():
    pts = ped_grid_points(1.5 / 20.0)
    assert pts.shape == (PED_DIMS[0], PED_DIMS[1], 3)
    (x0, x1), (y0, y1) = PED_EXTENTS
    assert pts[0, 0, 0] == pytest.approx(x0 + 0.5 * (x1 - x0) / PED_DIMS[0])
    assert pts[0, 0, 1] == pytest.approx(y0 + 0.5 * (y1 - y0) / PED_DIMS[1])
    assert np.allclose(pts[..., 2], 1.5 / 20.0)

    rng = np.random.default_rng(4)
    vol = rng.normal(size=(4,) + tuple(VOLUME_DIMS))
    mask = np.ones(VOLUME_DIMS, dtype=np.float64)
    mask[:2] = 0.0
    ped = sample_ped_from_volume(vol, mask, 0.075)
    assert ped.shape == (3,) + tuple(PED_DIMS)
    pts_flat = pts.reshape(-1, 3)
    sel = np.stack([vol[0], vol[1], vol[3]])
    expected = sample_volume_at_points(sel, pts_flat).reshape(3, *PED_DIMS)
    mvals = sample_volume_at_points(mask[None], pts_flat).reshape(PED_DIMS)
    assert np.allclose(ped, expected * mvals[None])
    # mask=None leaves values unmasked
    ped_nomask = sample_ped_from_volume(vol, None, 0.075)
    assert np.allclose(ped_nomask, expected)


def test_to_jsonable():
    out = to_jsonable({
        "a": np.array([1.0, float("nan")]),
        "b": np.float32(float("inf")),
        "c": np.int64(3),
        "d": np.bool_(True),
        "e": [1.5, float("nan")],
        "f": (np.float64(2.0),),
    })
    assert out["a"] == [1.0, None]
    assert out["b"] is None
    assert out["c"] == 3 and isinstance(out["c"], int)
    assert out["d"] is True
    assert out["e"] == [1.5, None]
    assert out["f"] == [2.0]
