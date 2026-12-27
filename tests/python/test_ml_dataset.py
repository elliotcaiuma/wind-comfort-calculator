"""Tests for ml/dataset.py (WCC-Aero v1 loader + pure numpy helpers)."""
from __future__ import annotations

import sys
from pathlib import Path

import numpy as np
import pytest

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[1]
for p in (str(HERE), str(REPO)):
    if p not in sys.path:
        sys.path.insert(0, p)

from ml import dataset as D  # noqa: E402

requires_torch = pytest.mark.skipif(D.torch is None, reason="torch not installed")
requires_h5 = pytest.mark.skipif(D.h5py is None, reason="h5py not installed")


# ------------------------------------------------------------ pure helpers

def test_mirror_arrays_semantics_and_involution():
    rng = np.random.default_rng(0)
    arrays = {
        "sdf": rng.standard_normal((1, 4, 6, 2)).astype(np.float16),
        "mask": np.ones((4, 6, 2), dtype=np.uint8),
        "velocity": rng.standard_normal((3, 4, 6, 2)).astype(np.float16),
        "cp": rng.standard_normal((1, 4, 6, 2)).astype(np.float16),
        "ped_velocity": rng.standard_normal((2, 5, 3)).astype(np.float16),
        "ped_cp": rng.standard_normal((1, 5, 3)).astype(np.float16),
        "ped_mask": np.ones((5, 3), dtype=np.uint8),
    }
    m = D.mirror_arrays(arrays)
    # volume arrays flip the y axis (axis 2 for (C,x,y,z)) and negate u_y
    np.testing.assert_array_equal(m["sdf"], np.flip(arrays["sdf"], axis=2))
    np.testing.assert_array_equal(m["mask"], np.flip(arrays["mask"], axis=1))
    np.testing.assert_array_equal(m["velocity"][0],
                                  np.flip(arrays["velocity"][0], axis=1))
    np.testing.assert_array_equal(
        m["velocity"][1], -np.flip(arrays["velocity"][1], axis=1))
    np.testing.assert_array_equal(m["velocity"][2],
                                  np.flip(arrays["velocity"][2], axis=1))
    np.testing.assert_array_equal(m["cp"], np.flip(arrays["cp"], axis=2))
    # pedestrian arrays flip the y axis (axis 2 for (C,x,y))
    np.testing.assert_array_equal(m["ped_velocity"][0],
                                  np.flip(arrays["ped_velocity"][0], axis=1))
    np.testing.assert_array_equal(
        m["ped_velocity"][1], -np.flip(arrays["ped_velocity"][1], axis=1))
    np.testing.assert_array_equal(m["ped_mask"],
                                  np.flip(arrays["ped_mask"], axis=1))
    # involution
    back = D.mirror_arrays(m)
    for k in arrays:
        np.testing.assert_array_equal(back[k], arrays[k], err_msg=k)


def test_build_inputs():
    sdf = np.arange(4, dtype=np.float16).reshape(1, 1, 2, 2)
    mask = np.array([[[1, 0], [1, 1]]], dtype=np.uint8)
    x = D.build_inputs(sdf, mask, 7.5)
    assert x.shape == (3, 1, 2, 2)
    assert x.dtype == np.float32
    np.testing.assert_array_equal(x[0], sdf[0].astype(np.float32))
    np.testing.assert_array_equal(x[1], mask.astype(np.float32))
    np.testing.assert_array_equal(x[2], np.full((1, 2, 2), 7.5, np.float32))
    with pytest.raises(ValueError):
        D.build_inputs(sdf[0], mask, 1.0)
    with pytest.raises(ValueError):
        D.build_inputs(sdf, mask[:, :-1], 1.0)


@requires_h5
def test_read_sample_numpy_and_normalization(packed_dataset):
    h5 = packed_dataset / "wcc-aero-v1.h5"
    man = D.load_manifest(packed_dataset, "iid")
    sid = next(r["sample_id"] for r in man["samples"]
               if r["split"] == "train")
    got = D.read_sample_numpy(h5, sid)
    for key in ("sdf", "mask", "velocity", "cp", "k", "omega",
                "ped_velocity", "ped_cp", "ped_mask",
                "vertices", "faces", "surface"):
        assert key in got, key
    with np.load(packed_dataset / "cases" / f"{sid}.npz") as z:
        for key in got:
            ref = np.asarray(z[key]).astype(got[key].dtype)
            np.testing.assert_array_equal(got[key], ref, err_msg=key)
    with pytest.raises(KeyError):
        D.read_sample_numpy(h5, "no-such-sample")

    nrm_iid = D.load_normalization(packed_dataset, "iid")
    assert nrm_iid["protocol"] == "iid" and nrm_iid["n_samples"] == 18
    nrm_re = D.load_normalization(packed_dataset, "re_ood")
    assert nrm_re["protocol"] == "re_ood" and nrm_re["n_samples"] == 10
    assert nrm_re["channels"]["velocity"]["mean"][0] == pytest.approx(1.8)
    with pytest.raises(ValueError):
        D.load_normalization(packed_dataset, "nope")


@requires_h5
def test_verify_pack_ok_and_tamper(tmp_path):
    import _dataset_factory as F
    from dataset import pack as P

    root = tmp_path / "root"
    F.make_sample(root, shape_id="box-1", family="box")
    P.write_pack(root, seed=0, generator_version="test")
    rep = D.verify_pack(root)
    assert rep["ok"] is True and rep["pack_id"]
    (root / "README.md").write_bytes((root / "README.md").read_bytes()
                                     + b"tamper")
    rep = D.verify_pack(root)
    assert rep["ok"] is False
    assert any("sha256 mismatch" in e for e in rep["errors"])


@requires_h5
def test_read_meta_index_and_raw_sample(packed_dataset):
    meta = D.read_meta(packed_dataset / "wcc-aero-v1.h5")
    assert meta["schema"] == "wcc-aero/1.0"
    assert "grid" in meta and "channels" in meta and "normalization" in meta
    idx = D.read_index(packed_dataset / "wcc-aero-v1.h5")
    assert len(idx["sample_id"]) == 30
    for key in ("sample_id", "shape_id", "shape_family", "Re", "log10_re",
                "wind_speed", "L_ref", "azimuth", "cd", "cl", "iterations",
                "residual_U", "residual_p", "cells", "seed", "status",
                "split_iid", "ped_z_H"):
        assert key in idx
    assert idx["status"][0] == "accepted"
    assert set(idx["split_iid"]) == {"train", "val", "test"}
    # manifest row count matches index for the iid train split
    man = D.load_manifest(packed_dataset, "iid")
    train_ids = [r["sample_id"] for r in man["samples"] if r["split"] == "train"]
    assert len(train_ids) == 18
    assert set(train_ids) <= set(idx["sample_id"])

    # raw sample matches its per-case NPZ
    import h5py
    with h5py.File(packed_dataset / "wcc-aero-v1.h5", "r") as f:
        sid0 = [x.decode() for x in f["index/sample_id"][:]][0]
        group = "train" if sid0 in set(train_ids) else None
        # find which group holds sid0 via sample_ids attr
        for g in ("train", "val", "test"):
            listed = [x for x in __import__("json").loads(f[g].attrs["sample_ids"])]
            if sid0 in listed:
                group, row = g, listed.index(sid0)
                break
        raw = D.load_raw_sample(f, group, row)
    assert raw["sdf"].shape == (1, 96, 64, 48)
    assert raw["velocity"].shape == (3, 96, 64, 48)
    assert raw["ped_velocity"].shape == (2, 160, 128)
    with np.load(packed_dataset / "cases" / f"{sid0}.npz") as z:
        np.testing.assert_array_equal(raw["velocity"],
                                      z["velocity"].astype(np.float32))
        np.testing.assert_array_equal(raw["cp"], z["cp"].astype(np.float32))
    x = D.build_inputs(raw["sdf"], raw["mask"], float(idx["log10_re"][0]))
    assert x.shape == (3, 96, 64, 48) and x.dtype == np.float32
    assert np.all(x[1] == raw["mask"])
    y = np.concatenate([raw["velocity"], raw["cp"]], axis=0)
    assert y.shape == (4, 96, 64, 48)


# ------------------------------------------------------------ torch dataset

@requires_torch
@requires_h5
def test_torch_dataset_splits_protocols_and_shapes(packed_dataset):
    h5 = packed_dataset / "wcc-aero-v1.h5"
    ds = D.WccAeroDataset(h5, split="train", protocol="iid")
    assert len(ds) == 18
    item = ds[0]
    assert tuple(item["x"].shape) == (3, 96, 64, 48)
    assert tuple(item["y"].shape) == (4, 96, 64, 48)
    assert tuple(item["mask"].shape) == (96, 64, 48)
    assert item["mask"].dtype == D.torch.bool
    assert tuple(item["ped_velocity"].shape) == (2, 160, 128)
    assert tuple(item["ped_cp"].shape) == (1, 160, 128)
    assert tuple(item["ped_mask"].shape) == (160, 128)
    assert item["x"].dtype == D.torch.float32
    assert float(item["log10_re"]) == pytest.approx(
        float(ds._index["log10_re"][ds.items[0][1]]))
    assert float(item["ped_z_H"]) == pytest.approx(
        float(ds._index["ped_z_H"][ds.items[0][1]]))
    assert float(item["wind_speed"]) == pytest.approx(
        float(ds._index["wind_speed"][ds.items[0][1]]))
    assert item["ped_z_H"].dtype == D.torch.float32
    assert item["wind_speed"].dtype == D.torch.float32
    assert item["sample_id"] in set(ds._index["sample_id"])
    assert isinstance(item["shape_id"], str)

    assert len(D.WccAeroDataset(h5, split="val")) == 6
    assert len(D.WccAeroDataset(h5, split="test")) == 6
    assert len(D.WccAeroDataset(h5, split="test", protocol="shape_ood")) == 12
    assert len(D.WccAeroDataset(h5, split="test", protocol="yaw_ood")) == 15
    assert len(D.WccAeroDataset(h5, split="test", protocol="re_ood")) == 20
    item_ko = D.WccAeroDataset(h5, split="train", include_komega=True)[0]
    assert tuple(item_ko["k"].shape) == (1, 96, 64, 48)
    assert tuple(item_ko["omega"].shape) == (1, 96, 64, 48)


@requires_torch
@requires_h5
def test_torch_dataset_mirror_augmentation(packed_dataset, monkeypatch):
    h5 = packed_dataset / "wcc-aero-v1.h5"
    monkeypatch.setattr(D.np.random, "random", lambda: 0.0)  # always mirror
    ds = D.WccAeroDataset(h5, split="train", augment=True)
    base = D.WccAeroDataset(h5, split="train", augment=False)
    a = ds[0]
    b = base[0]
    # synthetic train field: u_x=1, u_y=0.1 -> mirror keeps ux, negates uy
    assert float(a["y"][0, a["mask"]].mean()) == pytest.approx(1.0)
    assert float(a["y"][1, a["mask"]].mean()) == pytest.approx(-0.1, abs=1e-4)
    assert float(b["y"][1, b["mask"]].mean()) == pytest.approx(0.1, abs=1e-4)
    monkeypatch.setattr(D.np.random, "random", lambda: 0.9)  # never mirror
    c = ds[0]
    assert float(c["y"][1, c["mask"]].mean()) == pytest.approx(0.1, abs=1e-4)
