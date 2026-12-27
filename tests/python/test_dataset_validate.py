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
    meta["qa"] = {"status": "rejected", "reasons": ["low_valid_fraction"]}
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


def test_validate_case_qa_recomputes_gates(tmp_path):
    root, sid = _single_case_root(tmp_path / "base")
    rep = V.validate_case_qa(root)
    assert rep["errors"] == []
    assert rep["checked"] == 1
    # accepted sample with exit_code 0: solver completion unverifiable
    assert rep["unverifiable_solver_incomplete"] == [sid]

    # metadata gate violated but reason missing
    jp = root / "cases" / f"{sid}.json"
    meta = json.loads(jp.read_text())
    meta["solver"]["residuals_final"]["U"] = 5e-3  # > 1e-3, accepted
    jp.write_text(json.dumps(meta))
    errs = V.validate_case_qa(root)["errors"]
    assert any("'residual_U_high' violated but reason missing" in e
               for e in errs)

    # now record the rejection consistently
    meta["qa"] = {"status": "rejected", "reasons": ["residual_U_high"]}
    jp.write_text(json.dumps(meta))
    assert V.validate_case_qa(root)["errors"] == []

    # unknown reason code + status/reasons inconsistency
    meta["qa"] = {"status": "accepted", "reasons": ["made_up"]}
    jp.write_text(json.dumps(meta))
    errs = V.validate_case_qa(root)["errors"]
    assert any("unknown qa reason code(s)" in e for e in errs)
    assert any("inconsistent with reasons" in e for e in errs)

    # non-zero exit code demands solver_incomplete
    meta["qa"] = {"status": "accepted", "reasons": []}
    meta["solver"]["exit_code"] = 1
    jp.write_text(json.dumps(meta))
    errs = V.validate_case_qa(root)["errors"]
    assert any("solver exit_code=1" in e and "solver_incomplete" in e
               for e in errs)
    # a rejected sample with the reason present is clean
    meta["qa"] = {"status": "rejected", "reasons": ["solver_incomplete"]}
    jp.write_text(json.dumps(meta))
    meta["solver"]["residuals_final"]["U"] = 1e-4  # restore passing gate
    jp.write_text(json.dumps(meta))
    rep = V.validate_case_qa(root)
    assert rep["errors"] == []
    assert rep["unverifiable_solver_incomplete"] == []


def test_validate_case_qa_array_gates_and_fp16_tolerance(tmp_path):
    # accepted sample whose arrays violate velocity_range
    root, sid = _single_case_root(tmp_path / "range", ux=10.0)
    errs = V.validate_case_qa(root)["errors"]
    assert any("'velocity_range' violated but reason missing" in e
               for e in errs)
    jp = root / "cases" / f"{sid}.json"
    meta = json.loads(jp.read_text())
    meta["qa"] = {"status": "rejected", "reasons": ["velocity_range"]}
    jp.write_text(json.dumps(meta))
    assert V.validate_case_qa(root)["errors"] == []

    # low valid fraction recomputed from mask
    root2, sid2 = _single_case_root(tmp_path / "lowmask")
    npz = root2 / "cases" / f"{sid2}.npz"
    with np.load(npz) as z:
        arrays = {k: np.array(z[k]) for k in z.files}
    mask = np.zeros(arrays["mask"].shape, dtype=np.uint8)
    mask[:4, :, :] = 1
    arrays["mask"] = mask
    np.savez_compressed(npz, **arrays)
    errs = V.validate_case_qa(root2)["errors"]
    assert any("'low_valid_fraction' violated but reason missing" in e
               for e in errs)

    # non-finite stored field demands non_finite_fields
    root3, sid3 = _single_case_root(tmp_path / "nan")
    npz = root3 / "cases" / f"{sid3}.npz"
    with np.load(npz) as z:
        arrays = {k: np.array(z[k]) for k in z.files}
    arrays["k"][0, 5, 5, 5] = np.float16(np.nan)
    np.savez_compressed(npz, **arrays)
    errs = V.validate_case_qa(root3)["errors"]
    assert any("'non_finite_fields' violated" in e for e in errs)


@requires_h5
def test_validate_sidecars_manifest_layout_loader_clean(tmp_path, packed_dataset):
    root, _sid = _single_case_root(tmp_path)
    P.write_pack(root, seed=0, generator_version="test")
    assert V.validate_sidecars(root)["errors"] == []
    assert V.validate_manifest(root)["errors"] == []
    assert V.validate_h5_layout(root)["errors"] == []
    assert V.validate_data_readme()["errors"] == []
    rep = V.validate_all(root)
    assert rep["errors"] == [], rep["errors"]
    # packed_dataset has all three iid splits non-empty
    loader = V.validate_loader_contract(packed_dataset)
    assert loader["errors"] == []
    assert [c["split"] for c in loader["checked"]] == ["train", "val", "test"]


@requires_h5
def test_validate_sidecars_detects_missing_and_wrong_sidecars(tmp_path):
    root, _sid = _single_case_root(tmp_path)
    P.write_pack(root, seed=0, generator_version="test")
    # delete a per-protocol normalization file
    (root / "meta" / "normalization" / "re_ood.json").unlink()
    assert any("meta/normalization/re_ood.json: missing" in e
               for e in V.validate_sidecars(root)["errors"])
    # schema channel order wrong
    P.write_pack(root, seed=0, generator_version="test", force=True)
    sp = root / "meta" / "schema.json"
    schema = json.loads(sp.read_text())
    schema["channels"] = list(reversed(schema["channels"]))
    sp.write_text(json.dumps(schema))
    assert any("channels" in e for e in V.validate_sidecars(root)["errors"])
    # datasheet counts wrong
    P.write_pack(root, seed=0, generator_version="test", force=True)
    dp = root / "meta" / "datasheet.md"
    dp.write_text(dp.read_text().replace("1 accepted", "99 accepted"))
    assert any("datasheet.md: accepted count" in e
               for e in V.validate_sidecars(root)["errors"])
    # README missing
    (root / "README.md").unlink()
    assert any("README.md: missing" in e
               for e in V.validate_sidecars(root)["errors"])


@requires_h5
def test_validate_manifest_detects_tamper_and_equality_mismatch(tmp_path):
    root, _sid = _single_case_root(tmp_path)
    P.write_pack(root, seed=0, generator_version="test")
    assert V.validate_manifest(root)["ok"]
    # tamper a sidecar byte -> sha256 mismatch
    (root / "meta" / "datasheet.md").write_bytes(
        (root / "meta" / "datasheet.md").read_bytes() + b"\n")
    assert any("sha256 mismatch" in e
               for e in V.validate_manifest(root)["errors"])
    # restore by re-packing with force, then break geometry keys
    P.write_pack(root, seed=0, generator_version="test", force=True)
    import h5py
    sid = json.loads((root / "index.jsonl").read_text().splitlines()[0])[
        "sample_id"]
    with h5py.File(root / "wcc-aero-v1.h5", "a") as f:
        del f["geometry"][sid]
    errs = V.validate_manifest(root)["errors"]
    assert any("/geometry keys != accepted IDs" in e for e in errs)


@requires_h5
def test_validate_h5_layout_detects_uncompressed_dataset(tmp_path):
    root, _sid = _single_case_root(tmp_path)
    P.write_pack(root, seed=0, generator_version="test")
    assert V.validate_h5_layout(root)["errors"] == []
    import h5py
    with h5py.File(root / "wcc-aero-v1.h5", "a") as f:
        data = f["train/cp"][:]
        del f["train/cp"]
        f.create_dataset("train/cp", data=data)  # no chunks/compression
    errs = V.validate_h5_layout(root)["errors"]
    assert any("/train/cp: compression None" in e for e in errs)
    assert any("/train/cp: shuffle not enabled" in e for e in errs)


def test_validate_splits_guards_non_dict_and_non_numeric(tmp_path):
    root = tmp_path / "root"
    for i in range(3):
        F.make_sample(root, shape_id=f"box-{i}", family="box", azimuth=0.0)
    P.write_pack(root, seed=0, generator_version="test")
    ids = V.validate_cases(root)["accepted_ids"]
    p = root / "splits" / "iid.json"
    orig = p.read_text(encoding="utf-8")
    p.write_text("[]", encoding="utf-8")
    rep = V.validate_splits(root, ids)
    assert any("not a JSON object" in e for e in rep["errors"])
    man = json.loads(orig)
    man["samples"][0]["Re"] = "abc"
    p.write_text(json.dumps(man), encoding="utf-8")
    rep = V.validate_splits(root, ids)
    assert any("non-numeric Re" in e for e in rep["errors"])


@requires_h5
def test_validate_h5_guards_corrupt_attrs(tmp_path):
    root, _sid = _single_case_root(tmp_path)
    P.write_pack(root, seed=0, generator_version="test")
    import h5py
    with h5py.File(root / "wcc-aero-v1.h5", "a") as f:
        f["meta"].attrs["normalization"] = "[]"
        f["train"].attrs["sample_ids"] = "{not json"
    errs = V.validate_h5(root)["errors"]
    assert any("normalization is not a JSON object" in e for e in errs)
    assert any("invalid sample_ids attr" in e for e in errs)


@requires_h5
def test_validate_sidecars_rejects_bad_schema_norm_and_datasheet(tmp_path):
    root, _sid = _single_case_root(tmp_path)
    P.write_pack(root, seed=0, generator_version="test")
    sp = root / "meta" / "schema.json"
    schema = json.loads(sp.read_text(encoding="utf-8"))
    schema["channels"][0]["dtype"] = "float32"
    sp.write_text(json.dumps(schema), encoding="utf-8")
    assert any("dtype" in e for e in V.validate_sidecars(root)["errors"])

    P.write_pack(root, seed=0, generator_version="test", force=True)
    npth = root / "meta" / "normalization" / "iid.json"
    norm = json.loads(npth.read_text(encoding="utf-8"))
    norm["channels"]["velocity"]["max"] = "oops"
    norm.pop("log10_re")
    npth.write_text(json.dumps(norm), encoding="utf-8")
    errs = V.validate_sidecars(root)["errors"]
    assert any("velocity.max has non-finite" in e for e in errs)
    assert any("log10_re stats missing" in e for e in errs)

    # sample_ids must match the protocol's train split IDs
    P.write_pack(root, seed=0, generator_version="test", force=True)
    norm = json.loads(npth.read_text(encoding="utf-8"))
    assert norm.get("sample_ids")
    norm["sample_ids"] = ["not-a-train-sample"]
    npth.write_text(json.dumps(norm), encoding="utf-8")
    errs = V.validate_sidecars(root)["errors"]
    assert any("sample_ids do not match" in e for e in errs)
    norm.pop("sample_ids")
    npth.write_text(json.dumps(norm), encoding="utf-8")
    assert any("sample_ids missing" in e
               for e in V.validate_sidecars(root)["errors"])

    P.write_pack(root, seed=0, generator_version="test", force=True)
    dp = root / "meta" / "datasheet.md"
    dp.write_text(
        dp.read_text(encoding="utf-8").replace(
            "**Samples:** 1 accepted", "**Samples:** 11 accepted"),
        encoding="utf-8",
    )
    assert any("accepted count 11 != pack 1" in e
               for e in V.validate_sidecars(root)["errors"])


@requires_h5
def test_validate_manifest_compares_index_columns(tmp_path):
    root, _sid = _single_case_root(tmp_path)
    P.write_pack(root, seed=0, generator_version="test")
    p = root / "index.jsonl"
    row = json.loads(p.read_text(encoding="utf-8").splitlines()[0])
    row["cd"] = float(row["cd"]) + 1.0
    row["splits"]["iid"] = "test" if row["splits"]["iid"] != "test" else "train"
    p.write_text(json.dumps(row) + "\n", encoding="utf-8")
    errs = V.validate_manifest(root)["errors"]
    assert any("cd" in e and "/index/cd" in e for e in errs)
    assert any("/index/split_iid" in e for e in errs)


@requires_h5
def test_validate_manifest_checks_index_seed_status_and_ped_z(tmp_path):
    root, _sid = _single_case_root(tmp_path)
    P.write_pack(root, seed=0, generator_version="test")
    p = root / "index.jsonl"
    row = json.loads(p.read_text(encoding="utf-8").splitlines()[0])
    row["seed"] = "abc"
    row["qa_status"] = "rejected"
    row["L_ref_m"] = float(row["L_ref_m"]) * 2.0
    p.write_text(json.dumps(row) + "\n", encoding="utf-8")
    errs = V.validate_manifest(root)["errors"]
    assert any("/index/seed" in e for e in errs)
    assert any("qa_status" in e and "/index/status" in e for e in errs)
    assert any("PED_Z_M/L_ref_m" in e and "/index/ped_z_H" in e
               for e in errs)


def test_validate_splits_guards_empty_re_ood_missing_sid_and_val_rows(
        tmp_path, packed_dataset):
    ids = V.validate_cases(packed_dataset)["accepted_ids"]
    base_splits = packed_dataset / "splits"

    # re_ood with no samples at all -> clear error, no IndexError
    d = tmp_path / "empty_re"
    shutil.copytree(base_splits, d / "splits")
    p = d / "splits" / "re_ood.json"
    man = json.loads(p.read_text())
    man["samples"] = []
    man["counts"] = {s: 0 for s in P.SPLIT_NAMES}
    p.write_text(json.dumps(man))
    rep = V.validate_splits(d, ids)
    assert any("re_ood: no samples in manifest" in e
               for e in rep["errors"])

    # row with null sample_id -> reported, no TypeError in sorted(...)
    d = tmp_path / "null_sid"
    shutil.copytree(base_splits, d / "splits")
    p = d / "splits" / "iid.json"
    man = json.loads(p.read_text())
    man["samples"][0]["sample_id"] = None
    p.write_text(json.dumps(man))
    rep = V.validate_splits(d, ids)
    assert any("invalid sample_id" in e for e in rep["errors"])

    # val rows in yaw_ood / re_ood are rejected
    for proto in ("yaw_ood", "re_ood"):
        d = tmp_path / f"val_{proto}"
        shutil.copytree(base_splits, d / "splits")
        p = d / "splits" / f"{proto}.json"
        man = json.loads(p.read_text())
        row = next(r for r in man["samples"] if r["split"] == "train")
        row["split"] = "val"
        man["counts"] = {
            s: sum(1 for r in man["samples"] if r["split"] == s)
            for s in P.SPLIT_NAMES
        }
        p.write_text(json.dumps(man))
        rep = V.validate_splits(d, ids)
        assert any(f"{proto}: val split must be empty" in e
                   for e in rep["errors"])
