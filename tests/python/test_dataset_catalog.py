"""Tests for scripts/dataset/catalog.py (tolerant case catalog)."""
from __future__ import annotations

import hashlib
import json
import sys
from pathlib import Path

import numpy as np
import pytest

REPO = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(REPO / "scripts"))
sys.path.insert(0, str(Path(__file__).resolve().parent))

from dataset import canonical as C  # noqa: E402
from dataset import catalog as CAT  # noqa: E402
from _dataset_factory import make_sample  # noqa: E402


def _sha(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def test_empty_and_missing_root(tmp_path):
    assert CAT.scan_cases_tolerant(tmp_path / "nope") == []
    root = tmp_path / "empty"
    (root / "cases").mkdir(parents=True)
    assert CAT.scan_cases_tolerant(root) == []
    summary = CAT.write_catalog(root)
    assert summary["total"] == 0
    assert summary["accepted"] == summary["rejected"] == summary["malformed"] == 0
    assert (root / CAT.CATALOG_NAME).read_text() == ""
    assert (root / CAT.REJECTED_NAME).read_text() == ""
    assert CAT.read_catalog(root) == []


def test_catalog_accepted_rejected_malformed_orphan(tmp_path):
    root = tmp_path / "ds"
    acc_id, acc_meta = make_sample(root, shape_id="box-1", family="box",
                                   azimuth=0.0, speed=10.0)
    rej_id, rej_meta = make_sample(
        root, shape_id="box-1", family="box", azimuth=180.0, speed=10.0,
        status="rejected", reasons=["low_valid_fraction", "cd_drift_high"],
    )
    cases = root / "cases"

    # source_case_key recorded from metadata when present
    jp = cases / f"{acc_id}.json"
    meta = json.loads(jp.read_text())
    meta["source_case_key"] = "box-1__az0__u10"
    jp.write_text(json.dumps(meta))

    # malformed JSON
    (cases / "bad-json.json").write_text("{not json")
    # orphan NPZ (metadata JSON missing)
    np.savez_compressed(cases / "orphan.npz", mask=np.zeros(2, dtype=np.uint8))
    # accepted metadata whose arrays are missing
    miss_meta = dict(meta)
    miss_meta["sample_id"] = "miss-1"
    (cases / "miss-1.json").write_text(json.dumps(miss_meta))
    # unknown qa reason code
    unk_id, _ = make_sample(
        root, shape_id="box-1", family="box", azimuth=45.0, speed=10.0,
        status="rejected", reasons=["totally_made_up"],
    )

    rows = CAT.build_catalog(root)
    by_sid = {r["sample_id"]: r for r in rows}
    assert len(rows) == 6
    # deterministic sort by sample_id
    assert [r["sample_id"] for r in rows] == sorted(by_sid)

    acc = by_sid[acc_id]
    assert acc["qa_status"] == "accepted"
    assert acc["qa_reasons"] == []
    assert acc["shape_id"] == "box-1"
    assert acc["shape_family"] == "box"
    assert acc["azimuth_deg"] == pytest.approx(0.0)
    assert acc["wind_speed_mps"] == pytest.approx(10.0)
    assert acc["Re"] == pytest.approx(acc_meta["Re"])
    assert acc["generator_version"] == "test"
    assert acc["created"] == "2026-12-15T00:00:00Z"
    assert acc["source_case_key"] == "box-1__az0__u10"
    assert acc["npz_sha256"] == _sha(cases / f"{acc_id}.npz")
    assert acc["json_sha256"] == _sha(jp)
    assert acc["error"] is None

    rej = by_sid[rej_id]
    assert rej["qa_status"] == "rejected"
    assert rej["qa_reasons"] == ["low_valid_fraction", "cd_drift_high"]
    assert rej["error"] is None

    bad = by_sid["bad-json"]
    assert bad["qa_status"] == "malformed"
    assert "invalid JSON" in bad["error"]
    assert bad["json_sha256"] is not None and bad["npz_sha256"] is None

    orph = by_sid["orphan"]
    assert orph["qa_status"] == "malformed"
    assert "orphan npz" in orph["error"]
    assert orph["npz_sha256"] is not None

    miss = by_sid["miss-1"]
    assert miss["qa_status"] == "malformed"
    assert "missing arrays npz" in miss["error"]

    unknown = by_sid[unk_id]
    assert unknown["qa_status"] == "rejected"
    assert "unknown qa reason code" in unknown["error"]
    assert unknown["error"] is not None

    summary = CAT.write_catalog(root)
    assert summary["total"] == 6
    assert summary["accepted"] == 1
    assert summary["rejected"] == 2
    assert summary["malformed"] == 3
    assert summary["errors"] == 4  # bad-json, orphan, miss-1, unknown-reason
    assert summary["reasons"] == {
        "cd_drift_high": 1,
        "low_valid_fraction": 1,
        "totally_made_up": 1,
    }
    # rejected.jsonl is exactly the qa_status == "rejected" subset
    rej_rows = CAT.read_catalog(root)
    rej_lines = [
        json.loads(line)
        for line in (root / CAT.REJECTED_NAME).read_text().splitlines()
        if line
    ]
    assert sorted(r["sample_id"] for r in rej_lines) == sorted([rej_id, unk_id])
    assert [r["sample_id"] for r in rej_rows] == [r["sample_id"] for r in rows]
    # no temp files left behind
    assert not list(root.glob("*.tmp"))
    assert not list(cases.glob("*.tmp"))


def test_catalog_accepted_with_reasons_is_flagged(tmp_path):
    root = tmp_path / "ds"
    sid, _ = make_sample(root, shape_id="box-1", family="box",
                         status="accepted", reasons=["cd_drift_high"])
    row = CAT.build_catalog(root)[0]
    assert row["sample_id"] == sid
    assert "accepted with non-empty reasons" in row["error"]


def test_catalog_rejected_with_missing_npz_keeps_rejected(tmp_path):
    root = tmp_path / "ds"
    sid, _ = make_sample(root, shape_id="box-1", family="box",
                         status="rejected", reasons=["cd_drift_high"])
    (root / "cases" / f"{sid}.npz").unlink()
    row = CAT.build_catalog(root)[0]
    assert row["qa_status"] == "rejected"
    assert "missing arrays npz" in row["error"]
    assert row["npz_sha256"] is None


def test_catalog_sample_id_mismatch_is_malformed(tmp_path):
    root = tmp_path / "ds"
    sid, _ = make_sample(root, shape_id="box-1", family="box")
    cases = root / "cases"
    (cases / f"{sid}.json").rename(cases / "renamed.json")
    (cases / f"{sid}.npz").rename(cases / "renamed.npz")
    row = CAT.build_catalog(root)[0]
    assert row["qa_status"] == "malformed"
    assert "sample_id mismatch" in row["error"]


@pytest.mark.parametrize("bad_sid", [123, "", None])
def test_catalog_invalid_sample_id_type_is_malformed(tmp_path, bad_sid):
    root = tmp_path / "ds"
    sid, _ = make_sample(root, shape_id="box-1", family="box")
    cases = root / "cases"
    meta = json.loads((cases / f"{sid}.json").read_text())
    meta["sample_id"] = bad_sid
    (cases / f"{sid}.json").write_text(json.dumps(meta))
    row = CAT.build_catalog(root)[0]
    assert row["qa_status"] == "malformed"
    assert "invalid/missing sample_id" in row["error"]


def test_catalog_cli_no_write_leaves_files_absent(tmp_path, capsys):
    root = tmp_path / "ds"
    make_sample(root, shape_id="box-1", family="box",
                status="rejected", reasons=["cd_drift_high"])
    rc = CAT.main(["--root", str(root), "--no-write"])
    assert rc == 0
    out = json.loads(capsys.readouterr().out)
    assert out["total"] == 1 and out["rejected"] == 1
    assert not (root / CAT.CATALOG_NAME).exists()
    rc = CAT.main(["--root", str(root)])
    assert rc == 0
    assert (root / CAT.CATALOG_NAME).exists()


def test_orphan_row_marked_by_is_orphan(tmp_path):
    root = tmp_path / "ds"
    (root / "cases").mkdir(parents=True)
    np.savez_compressed(root / "cases" / "orphan.npz",
                        mask=np.zeros(2, dtype=np.uint8))
    row = CAT.build_catalog(root)[0]
    assert CAT.is_orphan(row)
    assert row["error"] == CAT.ORPHAN_ERROR


def test_catalog_content_hash_mismatch_is_malformed(tmp_path):
    root = tmp_path / "ds"
    sid, _ = make_sample(root, shape_id="box-1", family="box")
    jp = root / "cases" / f"{sid}.json"
    meta = json.loads(jp.read_text())
    # filename/sample_id still agree, but the sample-id content hash does not
    meta["azimuth_deg"] = 45.0
    jp.write_text(json.dumps(meta))
    row = CAT.build_catalog(root)[0]
    assert row["qa_status"] == "malformed"
    assert "content hash mismatch" in row["error"]


def test_catalog_non_finite_numbers_become_null_and_written_json_is_strict(
        tmp_path):
    root = tmp_path / "ds"
    sid, _ = make_sample(root, shape_id="box-1", family="box")
    jp = root / "cases" / f"{sid}.json"
    meta = json.loads(jp.read_text())
    meta["Re"] = float("inf")  # derived field, not in the sample-id hash
    jp.write_text(json.dumps(meta))  # json.dumps emits Infinity
    rows = CAT.scan_cases_tolerant(root)
    assert len(rows) == 1
    assert rows[0]["Re"] is None
    CAT.write_catalog(root, rows)
    text = (root / CAT.CATALOG_NAME).read_text(encoding="utf-8")
    assert "Infinity" not in text and "NaN" not in text
    parsed = json.loads(text.splitlines()[0])
    assert parsed["Re"] is None
