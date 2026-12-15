"""Tests for scripts/dataset/pack.py (D3: pack + splits + normalization + HDF5)."""
from __future__ import annotations

import hashlib
import json
import math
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

requires_h5 = pytest.mark.skipif(P.h5py is None, reason="h5py not installed")


# ------------------------------------------------------------ pure seams

def test_assign_iid_deterministic_and_small_shapes():
    assert P.assign_iid(["a"], seed=0) == {"a": "train"}
    assert set(P.assign_iid(["a", "b"], seed=0).values()) == {"train"}
    shapes = [f"s{i}" for i in range(10)]
    m1 = P.assign_iid(shapes, seed=0)
    m2 = P.assign_iid(list(reversed(shapes)), seed=0)
    assert m1 == m2  # input-order independent
    vals = list(m1.values())
    assert vals.count("test") == 1 and vals.count("val") == 1
    assert vals.count("train") == 8
    # larger sets: ~80/10/10
    big = [f"b{i}" for i in range(20)]
    mb = P.assign_iid(big, seed=0)
    assert list(mb.values()).count("val") == 2
    assert list(mb.values()).count("test") == 2
    assert list(mb.values()).count("train") == 16
    # seed changes the ordering
    assert P.assign_iid(shapes, seed=1) != m1


def test_build_splits_rules():
    metas = []
    for i, fam in enumerate(["box", "box", "t_shape", "gable", "tower"]):
        for az in (0.0, 180.0):
            for u in (5.0, 10.0, 20.0):
                metas.append({
                    "sample_id": f"sid-{i}-{int(az)}-{int(u)}",
                    "shape_id": f"sh-{i}",
                    "shape_family": fam,
                    "Re": 1e7 * u / 10.0,
                    "azimuth_deg": az,
                    "wind_speed_mps": u,
                })
    splits = P.build_splits(metas, seed=0)
    assert set(splits) == set(P.SPLIT_PROTOCOLS)
    for proto, man in splits.items():
        assert len(man["samples"]) == len(metas)
        assert all(r["split"] in P.SPLIT_NAMES for r in man["samples"])
        assert sum(man["counts"].values()) == len(metas)
    # iid: shape_id disjoint across train/val/test
    iid = splits["iid"]["samples"]
    by = {s: {r["shape_id"] for r in iid if r["split"] == s}
          for s in P.SPLIT_NAMES}
    assert by["train"] and by["val"] and by["test"]
    assert not (by["train"] & by["val"]) and not (by["train"] & by["test"])
    assert not (by["val"] & by["test"])
    assert sum(len(v) for v in by.values()) == 5
    # shape_ood: gable + tower always test; other families never test
    for r in splits["shape_ood"]["samples"]:
        if r["shape_family"] in P.SHAPE_OOD_FAMILIES:
            assert r["split"] == "test"
        else:
            assert r["split"] in ("train", "val")
    # yaw_ood: az 0 train, 180 test
    for r in splits["yaw_ood"]["samples"]:
        assert r["split"] == ("train" if r["azimuth_deg"] < 180 else "test")
    # re_ood: 10 train, 5/20 test
    for r in splits["re_ood"]["samples"]:
        assert r["split"] == ("train" if r["wind_speed_mps"] == 10.0 else "test")


def test_build_splits_two_and_one_speeds_single_shape():
    def meta(sid, fam, az, u):
        return {"sample_id": sid, "shape_id": "sh", "shape_family": fam,
                "Re": 1e6, "azimuth_deg": az, "wind_speed_mps": u}
    two = P.build_splits([meta("a", "box", 0.0, 5.0),
                          meta("b", "box", 0.0, 20.0)], seed=0)
    assert {r["sample_id"]: r["split"]
            for r in two["re_ood"]["samples"]} == {"a": "train", "b": "test"}
    one = P.build_splits([meta("a", "box", 0.0, 10.0)], seed=0)
    assert one["re_ood"]["samples"][0]["split"] == "train"
    assert one["iid"]["samples"][0]["split"] == "train"
    assert two["iid"]["samples"][0]["split"] == "train"


# ------------------------------------------------------------ case scan

def test_read_cases_rejects_hash_mismatch_and_missing_cases(tmp_path):
    root = tmp_path / "bad"
    with pytest.raises(ValueError):
        P.read_cases(root)
    sid, meta = F.make_sample(root, shape_id="box-1", family="box")
    meta["sample_id"] = "wcc-aero-v1-0000000000000000"
    (root / "cases" / f"{sid}.json").write_text(json.dumps(meta))
    with pytest.raises(ValueError, match="sample_id mismatch"):
        P.read_cases(root)

    # missing required metadata key -> ValueError, not a later KeyError
    root2 = tmp_path / "missing_key"
    sid2, meta2 = F.make_sample(root2, shape_id="box-1", family="box")
    del meta2["shape_family"]
    (root2 / "cases" / f"{sid2}.json").write_text(json.dumps(meta2))
    with pytest.raises(ValueError, match="missing metadata keys"):
        P.read_cases(root2)


def test_read_cases_partitions_accepted_and_rejected(tmp_path):
    F.make_sample(tmp_path, shape_id="box-1", family="box")
    F.make_sample(tmp_path, shape_id="box-2", family="box", azimuth=180.0,
                  status="rejected", reasons=["low_valid_fraction", "cd_drift_high"])
    out = P.read_cases(tmp_path)
    assert len(out["accepted"]) == 1 and len(out["rejected"]) == 1
    assert out["rejected_reasons"] == {"low_valid_fraction": 1,
                                       "cd_drift_high": 1}
    sid = out["accepted"][0]["sample_id"]
    assert out["npz_path"][sid].exists()


# ------------------------------------------------------------ full pack

def _artifact_hashes(root: Path) -> dict[str, str]:
    root = Path(root)
    files = [root / "wcc-aero-v1.h5", root / "index.jsonl", root / "README.md",
             root / "meta" / "schema.json",
             root / "meta" / "normalization.json",
             root / "meta" / "datasheet.md"]
    files += sorted((root / "splits").glob("*.json"))
    return {
        str(f.relative_to(root)).replace("\\", "/"):
            hashlib.sha256(f.read_bytes()).hexdigest()
        for f in files
    }


@requires_h5
def test_pack_artifacts_and_hdf5_layout(packed_dataset):
    root = packed_dataset
    import h5py

    for rel in ("wcc-aero-v1.h5", "index.jsonl", "meta/schema.json",
                "meta/normalization.json", "meta/datasheet.md", "README.md",
                "splits/iid.json", "splits/shape_ood.json",
                "splits/yaw_ood.json", "splits/re_ood.json"):
        assert (root / rel).exists(), rel

    # index.jsonl: one row per accepted sample (rejected excluded)
    rows = [json.loads(line) for line in
            (root / "index.jsonl").read_text().strip().splitlines()]
    assert len(rows) == 30
    assert all(r["sample_id"] != "box-rejected" for r in rows)
    assert all(r["qa_status"] == "accepted" for r in rows)
    row0 = rows[0]
    for key in ("sample_id", "shape_id", "shape_family", "Re", "log10_re",
                "azimuth_deg", "wind_speed_mps", "L_ref_m", "cd", "cl",
                "iterations", "residual_U", "residual_p", "cells", "splits"):
        assert key in row0
    assert set(row0["splits"]) == set(P.SPLIT_PROTOCOLS)

    # splits manifests
    for proto in P.SPLIT_PROTOCOLS:
        man = json.loads((root / "splits" / f"{proto}.json").read_text())
        assert man["protocol"] == proto
        assert sum(man["counts"].values()) == 30

    # schema.json contract
    schema = json.loads((root / "meta" / "schema.json").read_text())
    assert schema["schema_version"] == "wcc-aero/1.0"
    assert schema["counts"]["accepted"] == 30
    assert schema["counts"]["rejected"] == 1
    assert schema["counts"]["rejected_reasons"] == {"low_valid_fraction": 1}
    assert [c["name"] for c in schema["channels"]] == \
        [c["name"] for c in P.C.CHANNELS]

    # normalization: computed on the iid train split only (18 samples = 3
    # shapes x 2 azimuths x 3 speeds; train shapes used ux=1.0, held-out 3.0)
    norm = json.loads((root / "meta" / "normalization.json").read_text())
    assert norm["n_samples"] == 18
    assert norm["channels"]["velocity"]["mean"][0] == pytest.approx(1.0)
    assert norm["channels"]["velocity"]["max"][0] == pytest.approx(1.0)
    assert norm["channels"]["velocity"]["mean"][1] == pytest.approx(0.1, abs=1e-4)
    assert norm["channels"]["cp"]["mean"] == pytest.approx(0.1, abs=1e-4)
    assert norm["channels"]["sdf"]["mean"] == pytest.approx(1.0)
    assert 0.0 < norm["mask_fraction"] < 1.0
    assert norm["log10_re"]["min"] == pytest.approx(
        min(math.log10(P.C.reynolds(u, 20.0)) for u in (5.0, 10.0, 20.0))
    )

    # HDF5
    with h5py.File(root / "wcc-aero-v1.h5", "r") as f:
        for attr in ("schema", "grid", "frame", "normalization", "channels",
                     "license", "generator", "counts"):
            assert attr in f["meta"].attrs
        assert f["meta"].attrs["schema"] == "wcc-aero/1.0"
        lic = f["meta"].attrs["license"]
        if isinstance(lic, bytes):
            lic = lic.decode()
        assert lic == "CC-BY-4.0"
        assert int(f["train"].attrs["n_samples"]) == 18
        assert int(f["val"].attrs["n_samples"]) == 6
        assert int(f["test"].attrs["n_samples"]) == 6
        assert tuple(f["train/sdf"].shape[1:]) == (1, 96, 64, 48)
        assert f["train/sdf"].dtype == np.float16
        assert f["train/mask"].dtype == np.uint8
        assert tuple(f["train/velocity"].shape[1:]) == (3, 96, 64, 48)
        assert tuple(f["train/ped_velocity"].shape[1:]) == (2, 160, 128)
        assert tuple(f["train/ped_mask"].shape[1:]) == (160, 128)
        assert f["train/velocity"].chunks[0] == 1
        assert f["train/velocity"].compression == "gzip"
        # index columns
        for field in P.INDEX_FIELDS:
            assert field in f["index"]
            assert f["index"][field].shape[0] == 30
        ids = [x.decode() for x in f["index/sample_id"][:]]
        assert len(set(ids)) == 30
        # geometry for every accepted sample
        assert len(f["geometry"]) == 30
        g = f["geometry"][ids[0]]
        assert set(g.keys()) >= {"vertices", "faces", "surface"}
        assert g["surface"].shape == (P.C.SURFACE_POINTS, 6)

    # datasheet mentions counts + limitations
    ds = (root / "meta" / "datasheet.md").read_text()
    assert "30 accepted" in ds and "RANS" in ds and "CC-BY-4.0" in ds


@requires_h5
def test_pack_is_deterministic(tmp_path, packed_dataset):
    out2 = tmp_path / "repack"
    P.write_pack(packed_dataset, out2, seed=0, generator_version="test")
    assert _artifact_hashes(packed_dataset) == _artifact_hashes(out2)


@requires_h5
def test_pack_promotes_mixed_dtype_and_single_shape(tmp_path):
    root = tmp_path / "single"
    arrays = F.sample_arrays()
    arrays["k"] = arrays["k"].astype(np.float32)  # force promotion
    F.make_sample(root, shape_id="box-1", family="box", overrides=arrays)
    summary = P.write_pack(root, seed=0, generator_version="test")
    assert summary["accepted"] == 1
    assert summary["splits"]["iid"] == {"train": 1, "val": 0, "test": 0}
    import h5py
    with h5py.File(root / "wcc-aero-v1.h5", "r") as f:
        assert f["train/k"].dtype == np.float32
        assert f["train/velocity"].dtype == np.float16
        assert int(f["val"].attrs["n_samples"]) == 0
        assert "sdf" not in f["val"]

    # mixed dtypes inside one split (2 shapes -> both train): promotion
    root2 = tmp_path / "mixed"
    F.make_sample(root2, shape_id="box-1", family="box")
    mixed = F.sample_arrays()
    mixed["k"] = mixed["k"].astype(np.float32)
    F.make_sample(root2, shape_id="box-2", family="box", overrides=mixed)
    summary2 = P.write_pack(root2, seed=0, generator_version="test")
    assert summary2["splits"]["iid"] == {"train": 2, "val": 0, "test": 0}
    with h5py.File(root2 / "wcc-aero-v1.h5", "r") as f:
        assert f["train/k"].dtype == np.float32
        assert f["train/k"].shape[0] == 2
        assert f["train/cp"].dtype == np.float16

    # dtype is global across splits: train float32 k, val/test float16 k
    root3 = tmp_path / "crosssplit"
    F.build_standard_root(root3)
    # rewrite one iid-train sample's k to float32, repack
    iid_map = P.assign_iid([s[0] for s in F.STANDARD_SHAPES], seed=0)
    train_shape = next(s[0] for s in F.STANDARD_SHAPES
                       if iid_map[s[0]] == "train")
    cases = root3 / "cases"
    for jp in sorted(cases.glob("*.json")):
        meta = json.loads(jp.read_text())
        if meta["shape_id"] == train_shape and meta["azimuth_deg"] == 0.0 \
                and meta["wind_speed_mps"] == 10.0:
            npz = jp.with_suffix(".npz")
            with np.load(npz) as z:
                arrs = {k: np.array(z[k]) for k in z.files}
            arrs["k"] = arrs["k"].astype(np.float32)
            np.savez_compressed(npz, **arrs)
            break
    P.write_pack(root3, seed=0, generator_version="test")
    with h5py.File(root3 / "wcc-aero-v1.h5", "r") as f:
        for sp in ("train", "val", "test"):
            assert f[f"{sp}/k"].dtype == np.float32, sp


@requires_h5
def test_pack_cli(tmp_path, packed_dataset, capsys):
    out = tmp_path / "cliout"
    rc = P.main(["--root", str(packed_dataset), "--out", str(out),
                 "--seed", "0", "--generator-version", "test"])
    assert rc == 0
    text = capsys.readouterr().out
    assert "30 accepted, 1 rejected" in text
    assert (out / "wcc-aero-v1.h5").exists()
    rc2 = P.main(["--root", str(tmp_path / "missing")])
    assert rc2 == 1
