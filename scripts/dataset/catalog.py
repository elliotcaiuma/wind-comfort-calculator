"""Tolerant catalog of everything in ``<root>/cases/`` (stdlib only).

Unlike ``pack.read_cases`` (strict: any malformed case aborts the pack), the
catalog is a diagnostic index: it never aborts on a bad case and records every
entry it finds — accepted, rejected, malformed metadata, missing arrays, and
orphan NPZ (arrays written but metadata JSON missing = an interrupted export).

Artifacts (deterministic, sorted by ``(sample_id, filename stem)``):
  <root>/catalog.jsonl    one JSON row per case entry
  <root>/rejected.jsonl   subset with ``qa_status == "rejected"``

Row fields:
  sample_id, qa_status, qa_reasons, shape_id, shape_family, azimuth_deg,
  wind_speed_mps, Re, generator_version, created, npz_sha256, json_sha256,
  source_case_key, error

``qa_status`` is ``"accepted"``, ``"rejected"`` or ``"malformed"``; ``error``
is ``None`` or a short diagnostic string. The catalog is derived — deleting it
is always safe, ``cases/`` is the source of truth.
"""
from __future__ import annotations

import hashlib
import json
import math
import sys
from pathlib import Path

_SCRIPTS = Path(__file__).resolve().parents[1]
if str(_SCRIPTS) not in sys.path:
    sys.path.insert(0, str(_SCRIPTS))

from dataset import canonical as C
from dataset import _fsutil

CATALOG_NAME = "catalog.jsonl"
REJECTED_NAME = "rejected.jsonl"
ORPHAN_ERROR = "orphan npz: missing metadata json"

ROW_FIELDS = (
    "sample_id", "qa_status", "qa_reasons", "shape_id", "shape_family",
    "azimuth_deg", "wind_speed_mps", "Re", "generator_version", "created",
    "npz_sha256", "json_sha256", "source_case_key", "error",
)


def _sha256_file(path: Path) -> str | None:
    try:
        h = hashlib.sha256()
        with open(path, "rb") as f:
            for chunk in iter(lambda: f.read(1 << 20), b""):
                h.update(chunk)
        return h.hexdigest()
    except OSError:
        return None


def _base_row(stem: str) -> dict:
    return {
        "sample_id": stem,
        "qa_status": "malformed",
        "qa_reasons": [],
        "shape_id": None,
        "shape_family": None,
        "azimuth_deg": None,
        "wind_speed_mps": None,
        "Re": None,
        "generator_version": None,
        "created": None,
        "npz_sha256": None,
        "json_sha256": None,
        "source_case_key": None,
        "error": None,
    }


def _scan_one(cases: Path, stem: str) -> dict:
    row = _base_row(stem)
    jp = cases / f"{stem}.json"
    npz = cases / f"{stem}.npz"
    has_json = jp.is_file()
    has_npz = npz.is_file()
    if has_npz:
        row["npz_sha256"] = _sha256_file(npz)
    if has_json:
        row["json_sha256"] = _sha256_file(jp)

    if not has_json:
        if has_npz:
            row["error"] = ORPHAN_ERROR
        else:
            row["error"] = "no files"
        return row

    try:
        meta = json.loads(jp.read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        row["error"] = f"invalid JSON ({exc})"
        return row
    if not isinstance(meta, dict):
        row["error"] = "metadata is not an object"
        return row

    sid = meta.get("sample_id")
    valid_sid = isinstance(sid, str) and bool(sid)
    if valid_sid:
        row["sample_id"] = sid
    for key in ("shape_id", "shape_family", "generator_version", "created",
                "source_case_key"):
        val = meta.get(key)
        if val is not None:
            row[key] = val
    for key in ("azimuth_deg", "wind_speed_mps", "Re"):
        val = meta.get(key)
        if (isinstance(val, (int, float)) and not isinstance(val, bool)
                and math.isfinite(float(val))):
            row[key] = float(val)

    errors: list[str] = []
    required = ("sample_id", "schema_version", "shape_id", "shape_family", "Re",
                "log10_re", "azimuth_deg", "wind_speed_mps", "L_ref_m", "qa")
    missing = [k for k in required if k not in meta]
    if missing:
        errors.append(f"missing metadata keys {missing}")
    schema_ok = meta.get("schema_version") == C.SCHEMA_VERSION
    if not schema_ok:
        errors.append(
            f"schema_version {meta.get('schema_version')!r} != {C.SCHEMA_VERSION!r}"
        )
    sid_ok = valid_sid
    if not valid_sid:
        errors.append(f"invalid/missing sample_id in metadata ({sid!r})")
    elif sid != stem:
        errors.append(
            f"sample_id mismatch (meta={sid!r}, filename={stem!r})"
        )
    hash_ok = True
    if all(k in meta for k in C.SAMPLE_ID_KEYS):
        try:
            expected_sid = C.sample_id_for(
                {k: meta[k] for k in C.SAMPLE_ID_KEYS}
            )
        except (TypeError, ValueError):
            expected_sid = None
        if expected_sid is not None and valid_sid and sid != expected_sid:
            hash_ok = False
            errors.append(
                f"sample_id content hash mismatch "
                f"(meta={sid!r}, expected={expected_sid!r})"
            )
    structural = bool(missing) or not schema_ok or not sid_ok or not hash_ok

    qa = meta.get("qa")
    if not isinstance(qa, dict):
        errors.append("missing/invalid qa block")
        qa = None
    status = qa.get("status") if qa else None
    reasons = qa.get("reasons") if qa else None
    if qa is not None and status not in ("accepted", "rejected"):
        errors.append(f"invalid qa.status {status!r}")
        status = None
    if status is not None:
        if not isinstance(reasons, list) or not all(
            isinstance(r, str) for r in reasons
        ):
            errors.append("qa.reasons is not a list of strings")
            reasons = []
        else:
            unknown = sorted(set(reasons) - set(C.QA_REASON_CODES))
            if unknown:
                errors.append(f"unknown qa reason code(s): {unknown}")
        if status == "accepted" and reasons:
            errors.append("qa.status accepted with non-empty reasons")
        if status == "rejected" and not reasons:
            errors.append("qa.status rejected with empty reasons")
        row["qa_status"] = status
        row["qa_reasons"] = list(reasons)

    if status == "accepted" and not has_npz:
        errors.append("missing arrays npz for accepted sample")
        row["qa_status"] = "malformed"
    elif not has_npz:
        errors.append("missing arrays npz")

    if errors:
        row["error"] = "; ".join(errors)
        # Tolerant catalog: a rejected sample with a diagnostic error stays
        # "rejected" (flagged in `error`); structural/accepted-with-problems
        # rows are classified malformed.
        if (structural or row["qa_status"] == "accepted" or qa is None
                or status is None):
            row["qa_status"] = "malformed"
    return row


def is_orphan(row: dict) -> bool:
    """True for the interrupted-export residue row (NPZ present, JSON absent)."""
    return (
        row.get("qa_status") == "malformed"
        and row.get("error") == ORPHAN_ERROR
    )


def scan_cases_tolerant(root) -> list[dict]:
    """Scan ``<root>/cases/`` without ever aborting; returns sorted rows.

    A missing/empty ``cases/`` directory yields ``[]``.
    """
    cases = Path(root) / "cases"
    if not cases.is_dir():
        return []
    stems = sorted(
        {p.stem for p in cases.glob("*.json")}
        | {p.stem for p in cases.glob("*.npz")}
    )
    indexed = [(stem, _scan_one(cases, stem)) for stem in stems]
    indexed.sort(key=lambda item: (item[1]["sample_id"], item[0]))
    return [row for _stem, row in indexed]


def build_catalog(root) -> list[dict]:
    """Fresh catalog rows for ``root`` (in memory; does not write)."""
    return scan_cases_tolerant(root)


def summarize_catalog(rows: list[dict]) -> dict:
    counts = {"accepted": 0, "rejected": 0, "malformed": 0}
    reasons: dict[str, int] = {}
    for row in rows:
        status = row.get("qa_status")
        if status in counts:
            counts[status] += 1
        for reason in row.get("qa_reasons") or []:
            reasons[reason] = reasons.get(reason, 0) + 1
    return {
        "total": len(rows),
        "accepted": counts["accepted"],
        "rejected": counts["rejected"],
        "malformed": counts["malformed"],
        "errors": sum(1 for r in rows if r.get("error")),
        "reasons": dict(sorted(reasons.items())),
    }


def _jsonl(rows: list[dict]) -> str:
    if not rows:
        return ""
    return "".join(json.dumps(r, sort_keys=True, allow_nan=False) + "\n"
                   for r in rows)


def write_catalog(root, rows: list[dict] | None = None) -> dict:
    """Write ``catalog.jsonl`` + ``rejected.jsonl`` atomically; return summary."""
    root = Path(root)
    if rows is None:
        rows = build_catalog(root)
    rejected = [r for r in rows if r.get("qa_status") == "rejected"]
    _fsutil.atomic_write_text(root / CATALOG_NAME, _jsonl(rows))
    _fsutil.atomic_write_text(root / REJECTED_NAME, _jsonl(rejected))
    summary = summarize_catalog(rows)
    summary["catalog_path"] = str(root / CATALOG_NAME)
    summary["rejected_path"] = str(root / REJECTED_NAME)
    return summary


def read_catalog(root) -> list[dict]:
    """Read ``catalog.jsonl``; raises FileNotFoundError if not built yet."""
    path = Path(root) / CATALOG_NAME
    if not path.exists():
        raise FileNotFoundError(f"catalog not found: {path}")
    rows = []
    for line in path.read_text(encoding="utf-8").splitlines():
        if line.strip():
            rows.append(json.loads(line))
    return rows


def catalog_summary(root) -> dict:
    """Summary of the current ``<root>/cases/`` (in-memory scan, read-only)."""
    return summarize_catalog(scan_cases_tolerant(root))


def main(argv: list[str] | None = None) -> int:
    import argparse
    import sys

    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--root", default="data/dataset/wcc-aero-v1",
                    help="dataset root (scans <root>/cases/)")
    ap.add_argument("--no-write", action="store_true",
                    help="print the summary without writing catalog.jsonl")
    args = ap.parse_args(argv)
    if args.no_write:
        summary = catalog_summary(args.root)
    else:
        summary = write_catalog(args.root)
    print(json.dumps(summary, indent=2, sort_keys=True))
    return 0


if __name__ == "__main__":
    import sys
    sys.exit(main())

