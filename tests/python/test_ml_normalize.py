"""Tests for ml/normalize.py (pure numpy + optional torch tensor methods)."""
from __future__ import annotations

import json

import numpy as np
import pytest

from ml.normalize import Normalizer, channel_stats

NORM = {
    "protocol": "iid",
    "split": "train",
    "channels": {
        "velocity": {"mean": [1.0, -2.0, 0.5], "std": [2.0, 1.0, 4.0]},
        "cp": {"mean": 0.25, "std": 0.5},
        "ped_velocity": {"mean": [0.5, 0.0], "std": [1.0, 2.0]},
        "ped_cp": {"mean": -0.1, "std": 0.2},
    },
}


def test_normalizer_requires_stats_when_enabled():
    with pytest.raises(ValueError):
        Normalizer(None, enabled=True)
    n = Normalizer(None, enabled=False)
    assert n.enabled is False


def test_channel_stats_errors_and_floor():
    with pytest.raises(KeyError):
        channel_stats(NORM, "missing")
    bad = {"channels": {"velocity": {"mean": [0, 0, 0], "std": [0, -1, 1e-14]}}}
    mean, std = channel_stats(bad, "velocity")
    assert np.allclose(mean, 0.0)
    assert np.allclose(std, 1.0)  # non-positive / tiny std floored to 1
    with pytest.raises(ValueError):
        channel_stats({"channels": {"velocity": {"mean": [0, 0], "std": [1, 1, 1]}}},
                      "velocity")  # mean/std length mismatch
    with pytest.raises(ValueError):
        channel_stats({"channels": {"cp": {"mean": None, "std": 1}}}, "cp")
    # Normalizer requires velocity = 3 components and ped_velocity = 2
    bad_vec = {"channels": {
        "velocity": {"mean": [0, 0], "std": [1, 1]},
        "cp": {"mean": 0, "std": 1},
        "ped_velocity": {"mean": [0, 0], "std": [1, 1]},
        "ped_cp": {"mean": 0, "std": 1},
    }}
    with pytest.raises(ValueError):
        Normalizer(bad_vec)


def test_normalize_y_roundtrip_unbatched_and_batched():
    n = Normalizer(NORM)
    rng = np.random.default_rng(0)
    arr = rng.normal(size=(4, 2, 3, 4)).astype(np.float32)
    norm = n.normalize_y(arr)
    back = n.denormalize_y(norm)
    assert np.allclose(back, arr, atol=1e-5)
    # exact known mapping
    exact = np.zeros((4, 1, 1, 1), dtype=np.float64)
    exact[0] = 1.0
    exact[1] = -2.0
    exact[2] = 0.5
    exact[3] = 0.25
    assert np.allclose(n.normalize_y(exact), 0.0)
    batched = rng.normal(size=(2, 4, 2, 3, 4))
    assert np.allclose(n.denormalize_y(n.normalize_y(batched)), batched)
    with pytest.raises(ValueError):
        n.normalize_y(np.zeros((4, 2, 3)))  # 3 dims unsupported


def test_normalize_ped_roundtrip_and_channel_concat():
    n = Normalizer(NORM)
    arr = np.zeros((3, 2, 2), dtype=np.float64)
    arr[0] = 0.5
    arr[1] = 0.0
    arr[2] = -0.1
    assert np.allclose(n.normalize_ped(arr), 0.0)
    rng = np.random.default_rng(1)
    ped = rng.normal(size=(3, 5, 4))
    assert np.allclose(n.denormalize_ped(n.normalize_ped(ped)), ped)
    batched = rng.normal(size=(2, 3, 5, 4))
    assert np.allclose(n.denormalize_ped(n.normalize_ped(batched)), batched)
    with pytest.raises(ValueError):
        n.normalize_ped(np.zeros((3, 2)))


def test_disabled_normalizer_is_identity_but_keeps_rms_scales():
    n = Normalizer(NORM, enabled=False)
    arr = np.arange(4 * 2 * 2 * 2, dtype=np.float64).reshape(4, 2, 2, 2)
    assert np.array_equal(n.normalize_y(arr), arr)
    assert np.array_equal(n.denormalize_y(arr), arr)
    ped = arr[:3]
    assert np.array_equal(n.normalize_ped(ped), ped)
    assert np.array_equal(n.denormalize_ped(ped), ped)
    assert np.allclose(n.velocity_scale, 1.0)
    assert np.allclose(n.zero_velocity_norm, 0.0)
    assert np.allclose(n.velocity_rms, [2.0, 1.0, 4.0])


def test_enabled_scales_and_zero_velocity_norm():
    n = Normalizer(NORM)
    assert np.allclose(n.velocity_scale, [2.0, 1.0,4.0])
    assert np.allclose(n.velocity_rms, [2.0, 1.0, 4.0])
    assert np.allclose(n.zero_velocity_norm, [-0.5, 2.0, -0.125])
    # mapping model value back to physical velocity: u = (pred - zero)*scale
    zero = n.zero_velocity_norm
    assert np.allclose((zero - n.zero_velocity_norm) * n.velocity_scale, 0.0)
    # a model-space prediction for physical û = (1.5, mean_y, mean_z) maps back
    pred = np.array([
        (1.5 - n.velocity_mean[0]) / n.velocity_std[0],
        (n.velocity_mean[1] - n.velocity_mean[1]) / n.velocity_std[1],
        (n.velocity_mean[2] - n.velocity_mean[2]) / n.velocity_std[2],
    ])
    phys = (pred - n.zero_velocity_norm) * n.velocity_scale
    assert np.allclose(phys, [1.5, -2.0, 0.5])


def test_ped_base_affine_maps_volume_space_to_ped_space():
    n = Normalizer(NORM)
    scale, bias = n.ped_base_affine
    assert np.allclose(scale, [2.0, 0.5, 2.5])
    assert np.allclose(bias, [0.5, -1.0, 1.75])
    # round-trip: physical ped field <-> volume model space
    phys_ped = np.array([3.0, -1.0, 0.4], dtype=np.float64).reshape(3, 1, 1)
    phys_vol = np.array([3.0, -1.0, 0.0, 0.4],
                        dtype=np.float64).reshape(4, 1, 1, 1)
    ped_model = n.normalize_ped(phys_ped)
    vol_model = n.normalize_y(phys_vol)[[0, 1, 3], 0]
    s3 = scale.reshape(3, 1, 1)
    b3 = bias.reshape(3, 1, 1)
    assert np.allclose(vol_model * s3 + b3, ped_model)
    # disabled normalizer -> identity affine
    sd, bd = Normalizer(NORM, enabled=False).ped_base_affine
    assert np.allclose(sd, [1.0, 1.0, 1.0]) and np.allclose(bd, [0.0, 0.0, 0.0])


def test_from_json(tmp_path):
    path = tmp_path / "norm.json"
    path.write_text(json.dumps(NORM), encoding="utf-8")
    n = Normalizer.from_json(path)
    assert np.allclose(n.velocity_mean, [1.0, -2.0, 0.5])
    n2 = Normalizer.from_json(path, enabled=False)
    assert n2.enabled is False


def test_torch_tensor_methods_match_numpy():
    torch = pytest.importorskip("torch")
    n = Normalizer(NORM)
    rng = np.random.default_rng(2)
    y = rng.normal(size=(2, 4, 3, 2, 2)).astype(np.float32)
    t = torch.from_numpy(y)
    tn = n.normalize_y_t(t)
    assert torch.allclose(tn, torch.from_numpy(n.normalize_y(y)), atol=1e-5)
    assert torch.allclose(n.denormalize_y_t(tn), t, atol=1e-5)
    ped = rng.normal(size=(2, 3, 4, 3)).astype(np.float32)
    pt = torch.from_numpy(ped)
    ptn = n.normalize_ped_t(pt)
    assert torch.allclose(ptn, torch.from_numpy(n.normalize_ped(ped)), atol=1e-5)
    assert torch.allclose(n.denormalize_ped_t(ptn), pt, atol=1e-5)
    vs = n.velocity_scale_t(t)
    zv = n.zero_velocity_norm_t(t)
    rms = n.velocity_rms_t(t)
    assert tuple(vs.shape) == (1, 3, 1, 1, 1)
    assert tuple(zv.shape) == (1, 3, 1, 1, 1)
    assert tuple(rms.shape) == (1, 3, 1, 1, 1)
    assert torch.allclose(vs.flatten(), torch.tensor([2.0, 1.0, 4.0]))
    assert torch.allclose(zv.flatten(), torch.tensor([-0.5, 2.0, -0.125]))
    assert torch.allclose(rms.flatten(), torch.tensor([2.0, 1.0, 4.0]))
    with pytest.raises(ValueError):
        n.normalize_y_t(torch.zeros(4, 3, 2, 2))
    # disabled tensor methods are identity
    nd = Normalizer(NORM, enabled=False)
    assert torch.equal(nd.normalize_y_t(t), t)
    assert torch.allclose(nd.velocity_scale_t(t), torch.ones(1, 3, 1, 1, 1))
