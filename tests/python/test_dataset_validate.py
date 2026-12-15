"""Tests for scripts/dataset/validate.py (D3 validation + reload smoke)."""
from __future__ import annotations

import json
import shutil
import sys
from pathlib import Path

import numpy as np
import pytest

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[1]
for p in (str(HERE), str(REPO / "scripts")):
    if p not in sys.path:
        sys.path.insert(0, p)

import _dataset_factory as F  # noqa: E402
from dataset import pack as P  # noqa: E402
from dataset import validate as V  # noqa: E402

requires_h5 = pytest.mark.skipif(V.h5py is None, reason="h5py not installed")


@requires_h5
def test_validate_clean_dataset_passes(packed_dataset, capsys):
    rep = V.validate_all(packed_dataset)
    assert rep["errors"] == []
    c = rep["cases"]
    assert c["accepted"] == 30 and c["rejected"] == 1
    assert c["rejected_reasons"] == {"low_valid_fraction": 1}
    for proto in P.SPLIT_PROTOCOLS:
        assert rep["splits"]["protocols"][proto]["ok"]
    assert rep["h5"]["counts"] == {"train": 18, "val": 6, "test": 6}
    rc = V.main(["--root", str(packed_dataset)])
    assert rc == 0
    out = capsys.readouterr().out
    assert "0 error(s)" in out and "low_valid_fraction: 1" in out


def _single_case_root(tmp_path, **kwargs):
    root = tmp_path / "root"
    sid, _meta = F.make_sample(root, shape_id="box-1", family="box", **kwargs)
    return root, sid


def test_validate_cases_rejected_sample_contract_is_warning(tmp_path):
    root, sid = _single_case_root(tmp_path)
    # turn it into a rejected case with a corrupt NPZ; must not be an error
    jp = root / "cases" / f"{sid}.json"
    meta = json.loads(jp.read_text())
    meta["qa"] = {"status": "rejected", "reasons": ["solver_failed"]}
    jp.write_text(json.dumps(meta))
    npz = root / "cases" / f"{sid}.npz"
    with np.load(npz) as z:
        arrays = {k: np.array(z[k]) for k in z.files}
    arrays["cp"] = arrays["cp"][:, :-1]
    np.savez_compressed(npz, **arrays)
    rep = V.validate_cases(root)
    assert rep["errors"] == []
    assert any("cp: shape" in w for w in rep["warnings"])


def test_validate_cases_catches_mask_inconsistency(tmp_path):
    root, sid = _single_case_root(tmp_path)
    npz = root / "cases" / f"{sid}.npz"
    with np.load(npz) as z:
        arrays = {k: np.array(z[k]) for k in z.files}
    # mask=0 at the solid corner but velocity is non-zero there
    arrays["velocity"][0, 0, 0, 0] = 0.5
    np.savez_compressed(npz, **arrays)
    rep = V.validate_cases(root)
    assert any("non-zero where mask=0" in e for e in rep["errors"])


def test_validate_cases_catches_nonfinite_range_shape_and_hash(tmp_path):
    # non-finite
    root, sid = _single_case_root(tmp_path / "nan")
    npz = root / "cases" / f"{sid}.npz"
    with np.load(npz) as z:
        arrays = {k: np.array(z[k]) for k in z.files}
    arrays["k"][0, 5, 5, 5] = np.float16(np.nan)
    np.savez_compressed(npz, **arrays)
    assert any("non-finite" in e for e in V.validate_cases(root)["errors"])

    # velocity range (valid voxel)
    root, sid = _single_case_root(tmp_path / "range", ux=10.0)
    assert any("max |u_hat|" in e for e in V.validate_cases(root)["errors"])

    # Cp range (covers the flattened-index error-message path)
    root, sid = _single_case_root(tmp_path / "cprange")
    npz = root / "cases" / f"{sid}.npz"
    with np.load(npz) as z:
        arrays = {k: np.array(z[k]) for k in z.files}
    arrays["cp"][0, 5, 5, 5] = np.float16(50.0)
    np.savez_compressed(npz, **arrays)
    assert any("max |Cp|" in e for e in V.validate_cases(root)["errors"])

    # array shape contract
    root, sid = _single_case_root(tmp_path / "shape")
    npz = root / "cases" / f"{sid}.npz"
    with np.load(npz) as z:
        arrays = {k: np.array(z[k]) for k in z.files}
    arrays["cp"] = arrays["cp"][:, :-1]
    np.savez_compressed(npz, **arrays)
    assert any("cp: shape" in e for e in V.validate_cases(root)["errors"])

    # tampered sample id
    root, sid = _single_case_root(tmp_path / "hash")
    jp = root / "cases" / f"{sid}.json"
    meta = json.loads(jp.read_text())
    meta["sample_id"] = "wcc-aero-v1-ffffffffffffffff"
    (root / "cases" / "wcc-aero-v1-ffffffffffffffff.json").write_text(
        json.dumps(meta))
    jp.unlink()
    assert any("sample_id mismatch" in e for e in V.validate_cases(root)["errors"])


@requires_h5
def test_validate_splits_catches_overlap_and_rule_violations(tmp_path,
                                                              packed_dataset):
    ids = V.validate_cases(packed_dataset)["accepted_ids"]
    base_splits = packed_dataset / "splits"

    # iid: move a test sample into train -> shape_id overlap + count mismatch
    d = tmp_path / "iid"
    shutil.copytree(base_splits, d / "splits")
    p = d / "splits" / "iid.json"
    man = json.loads(p.read_text())
    row = next(r for r in man["samples"] if r["split"] == "test")
    row["split"] = "train"
    man["counts"] = {s: sum(1 for r in man["samples"] if r["split"] == s)
                     for s in P.SPLIT_NAMES}
    p.write_text(json.dumps(man))
    rep = V.validate_splits(d, ids)
    assert any("shape_id overlap" in e for e in rep["errors"])

    # yaw_ood: put a test sample at azimuth < 180
    d = tmp_path / "yaw"
    shutil.copytree(base_splits, d / "splits")
    p = d / "splits" / "yaw_ood.json"
    man = json.loads(p.read_text())
    row = next(r for r in man["samples"] if r["split"] == "test")
    row["azimuth_deg"] = 0.0
    p.write_text(json.dumps(man))
    rep = V.validate_splits(d, ids)
    assert any("yaw_ood: 1 test rows with azimuth <" in e
               for e in rep["errors"])

    # re_ood: put a middle speed in test
    d = tmp_path / "re"
    shutil.copytree(base_splits, d / "splits")
    p = d / "splits" / "re_ood.json"
    man = json.loads(p.read_text())
    row = next(r for r in man["samples"] if r["split"] == "train")
    row["split"] = "test"
    man["counts"] = {s: sum(1 for r in man["samples"] if r["split"] == s)
                     for s in P.SPLIT_NAMES}
    p.write_text(json.dumps(man))
    rep = V.validate_splits(d, ids)
    assert any("re_ood: test contains a non-extreme speed" in e
               for e in rep["errors"])

    # missing sample from a manifest
    d = tmp_path / "missing"
    shutil.copytree(base_splits, d / "splits")
    p = d / "splits" / "shape_ood.json"
    man = json.loads(p.read_text())
    man["samples"].pop()
    p.write_text(json.dumps(man))
    rep = V.validate_splits(d, ids)
    assert any("accepted samples not in manifest" in e for e in rep["errors"])

    # malformed row must be reported, not crash the yaw/re rule checks
    d = tmp_path / "malformed"
    shutil.copytree(base_splits, d / "splits")
    p = d / "splits" / "yaw_ood.json"
    man = json.loads(p.read_text())
    del man["samples"][0]["azimuth_deg"]
    p.write_text(json.dumps(man))
    rep = V.validate_splits(d, ids)
    assert any("missing azimuth_deg" in e for e in rep["errors"])

    # re_ood 2-speed rule: train must be min, test must be max
    d = tmp_path / "two_speed"
    shutil.copytree(base_splits, d / "splits")
    p = d / "splits" / "re_ood.json"
    man = json.loads(p.read_text())
    two = [r for r in man["samples"] if r["wind_speed_mps"] in (5.0, 20.0)]
    for r in two:
        r["split"] = "test" if r["wind_speed_mps"] == 5.0 else "train"
    man["samples"] = two
    man["counts"] = {s: sum(1 for r in two if r["split"] == s)
                     for s in P.SPLIT_NAMES}
    p.write_text(json.dumps(man))
    rep = V.validate_splits(d, ids)
    assert any("2-speed rule wants train=5.0 test=20.0" in e
               for e in rep["errors"])


@requires_h5
def test_validate_h5_catches_missing_dataset_and_bad_normalization(tmp_path):
    root, _sid = _single_case_root(tmp_path)
    P.write_pack(root, seed=0, generator_version="test")
    assert V.validate_h5(root)["errors"] == []

    import h5py
    h5_path = root / "wcc-aero-v1.h5"
    with h5py.File(h5_path, "a") as f:
        del f["train/cp"]
        norm = json.loads(f["meta"].attrs["normalization"])
        norm["n_samples"] = 999
        f["meta"].attrs["normalization"] = json.dumps(norm)
    errors = V.validate_h5(root)["errors"]
    assert any("/train/cp: missing" in e for e in errors)
    assert any("normalization n_samples 999 != train count 1" in e
               for e in errors)


@requires_h5
def test_validate_h5_catches_ordering_and_index_corruption(tmp_path):
    root = tmp_path / "root"
    # 8 shapes -> a multi-row train split so a MIDDLE row can be tampered
    for i in range(8):
        F.make_sample(root, shape_id=f"box-{i}", family="box",
                      azimuth=0.0)
    P.write_pack(root, seed=0, generator_version="test")
    assert V.validate_h5(root)["errors"] == []
    # tamper a middle field value in the HDF5 -> must flag that row
    import h5py
    with h5py.File(root / "wcc-aero-v1.h5", "a") as f:
        assert f["train/cp"].shape[0] >= 3
        f["train/cp"][1, 0, 0, 0, 0] = 7.0
    errors = V.validate_h5(root)["errors"]
    assert any("/train/cp[1]" in e and "!= cases/" in e for e in errors)
