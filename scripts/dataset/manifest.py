"""Pack manifest: deterministic commit record, checksum verification, freeze.

``manifest.json`` is written LAST by ``pack.py`` and lists every packed
artifact (relative path, size, sha256) plus the deterministic ``pack_id``
(sha256 over sorted ``(path, sha256)`` pairs of all artifacts except the
manifest itself). No timestamps, so re-packing identical cases produces an
identical manifest.

``FROZEN`` pins a verified pack to its manifest hash: while present, ``pack.py``
refuses to overwrite the pack unless forced, and ``verify_manifest`` checks the
marker still matches the manifest.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import subprocess
import sys
from pathlib import Path

_SCRIPTS = Path(__file__).resolve().parents[1]
if str(_SCRIPTS) not in sys.path:
    sys.path.insert(0, str(_SCRIPTS))

from dataset import canonical as C
from dataset import _fsutil

REPO = Path(__file__).resolve().parents[2]

MANIFEST_NAME = "manifest.json"
FROZEN_NAME = "FROZEN"
# One shared lock serialises pack publish and freeze in the same directory.
PACK_LOCK_NAME = ".pack.lock"
MANIFEST_VERSION = "1.0"
SPLIT_PROTOCOLS = ("iid", "shape_ood", "yaw_ood", "re_ood")


def artifact_paths(protocols=SPLIT_PROTOCOLS) -> list[str]:
    """Every artifact a packed dataset directory must contain (sorted)."""
    paths = [
        "README.md",
        "catalog.jsonl",
        "index.jsonl",
        "rejected.jsonl",
        "wcc-aero-v1.h5",
        "meta/datasheet.md",
        "meta/normalization.json",
        "meta/schema.json",
    ]
    paths += [f"meta/normalization/{p}.json" for p in protocols]
    paths += [f"splits/{p}.json" for p in protocols]
    return sorted(paths)


def sha256_file(path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def _git_sha() -> str | None:
    try:
        proc = subprocess.run(
            ["git", "rev-parse", "HEAD"], cwd=str(REPO),
            capture_output=True, text=True, timeout=10,
        )
    except (OSError, subprocess.SubprocessError):
        return None
    if proc.returncode != 0:
        return None
    sha = proc.stdout.strip()
    return sha or None


def compute_pack_id(files: list[dict]) -> str:
    """Deterministic pack identity over sorted (path, sha256) pairs."""
    h = hashlib.sha256()
    for entry in sorted(files, key=lambda f: f["path"]):
        h.update(entry["path"].encode("utf-8"))
        h.update(b"\0")
        h.update(entry["sha256"].encode("ascii"))
        h.update(b"\n")
    return h.hexdigest()


def build_manifest(out, *, counts: dict, seed: int, generator_version: str,
                   license_str: str, h5_summary: dict | None = None,
                   pack_version: str = "1.0", git_sha: str | None = None,
                   protocols=SPLIT_PROTOCOLS) -> dict:
    """Build (but do not write) the manifest for artifacts in ``out``."""
    out = Path(out)
    paths = artifact_paths(protocols)
    files = []
    for rel in paths:
        p = out / rel
        if not p.is_file():
            raise FileNotFoundError(f"manifest: missing artifact {rel} in {out}")
        files.append({
            "path": rel,
            "size": p.stat().st_size,
            "sha256": sha256_file(p),
        })
    by_path = {f["path"]: f["sha256"] for f in files}
    return {
        "manifest_version": MANIFEST_VERSION,
        "schema_version": C.SCHEMA_VERSION,
        "pack_version": pack_version,
        "pack_id": compute_pack_id(files),
        "generator_version": generator_version,
        "git_sha": _git_sha() if git_sha is None else git_sha,
        "seed": int(seed),
        "license": license_str,
        "counts": counts,
        "catalog_sha256": by_path.get("catalog.jsonl"),
        "h5": h5_summary,
        "files": files,
    }


def write_manifest(out, manifest: dict) -> Path:
    path = Path(out) / MANIFEST_NAME
    _fsutil.atomic_write_text(
        path, json.dumps(manifest, indent=2, sort_keys=True) + "\n"
    )
    return path


def read_manifest(out) -> dict | None:
    path = Path(out) / MANIFEST_NAME
    if not path.exists():
        return None
    return json.loads(path.read_text(encoding="utf-8"))


def is_frozen(out) -> dict | None:
    """Return the parsed FROZEN marker, or None if the pack is not frozen."""
    path = Path(out) / FROZEN_NAME
    if not path.exists():
        return None
    try:
        obj = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {"invalid": True}
    return obj if isinstance(obj, dict) else {"invalid": True}


def verify_manifest(out, *, check_frozen: bool = True,
                    protocols=SPLIT_PROTOCOLS) -> dict:
    """Verify every artifact against ``manifest.json`` (and ``FROZEN``)."""
    out = Path(out)
    report = {
        "ok": False,
        "errors": [],
        "warnings": [],
        "pack_id": None,
        "files": 0,
        "manifest_path": str(out / MANIFEST_NAME),
    }
    errors = report["errors"]
    mpath = out / MANIFEST_NAME
    if not mpath.is_file():
        errors.append(f"{MANIFEST_NAME} missing in {out}")
        return report
    try:
        man = json.loads(mpath.read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        errors.append(f"{MANIFEST_NAME}: invalid JSON ({exc})")
        return report
    if not isinstance(man, dict):
        errors.append(f"{MANIFEST_NAME}: not a JSON object")
        return report
    report["pack_id"] = man.get("pack_id")

    expected = artifact_paths(protocols)
    files = man.get("files")
    if not isinstance(files, list):
        errors.append(f"{MANIFEST_NAME}: files is not a list")
        files = []
    declared: dict[str, dict] = {}
    for i, entry in enumerate(files):
        if not isinstance(entry, dict) or "path" not in entry:
            errors.append(f"{MANIFEST_NAME}: files[{i}] malformed")
            continue
        rel = entry["path"]
        if rel in declared:
            errors.append(f"{MANIFEST_NAME}: duplicate entry {rel}")
        declared[rel] = entry
    report["files"] = len(declared)

    for rel in expected:
        if rel not in declared:
            errors.append(f"manifest missing artifact entry: {rel}")
    for rel in sorted(set(declared) - set(expected)):
        errors.append(f"manifest lists unexpected artifact: {rel}")

    fresh_entries = []
    for rel in expected:
        if rel not in declared:
            continue
        p = out / rel
        entry = declared[rel]
        if not p.is_file():
            errors.append(f"missing artifact: {rel}")
            continue
        actual_size = p.stat().st_size
        actual_sha = sha256_file(p)
        if entry.get("size") != actual_size:
            errors.append(
                f"{rel}: size {actual_size} != manifest {entry.get('size')}"
            )
        if entry.get("sha256") != actual_sha:
            errors.append(f"{rel}: sha256 mismatch")
        fresh_entries.append({"path": rel, "sha256": actual_sha})

    if len(fresh_entries) == len(expected):
        fresh_id = compute_pack_id(fresh_entries)
        if fresh_id != man.get("pack_id"):
            errors.append(
                f"pack_id mismatch: computed {fresh_id} != manifest "
                f"{man.get('pack_id')}"
            )
        declared_id = compute_pack_id([
            {"path": rel, "sha256": declared[rel].get("sha256", "")}
            for rel in expected
        ])
        if declared_id != man.get("pack_id"):
            errors.append("manifest pack_id does not match its own files list")

    if "catalog.jsonl" in declared and (out / "catalog.jsonl").is_file():
        if sha256_file(out / "catalog.jsonl") != man.get("catalog_sha256"):
            errors.append("catalog_sha256 does not match catalog.jsonl")

    if check_frozen:
        frozen = is_frozen(out)
        if frozen is not None:
            if frozen.get("invalid"):
                errors.append(f"{FROZEN_NAME}: invalid marker")
            else:
                if frozen.get("pack_id") != man.get("pack_id"):
                    errors.append(
                        f"{FROZEN_NAME}: pack_id {frozen.get('pack_id')} != "
                        f"manifest {man.get('pack_id')}"
                    )
                if frozen.get("manifest_sha256") != sha256_file(mpath):
                    errors.append(f"{FROZEN_NAME}: manifest sha256 mismatch")

    report["ok"] = not errors
    return report


def freeze(out, *, force: bool = False) -> dict:
    """Verify the pack and write the ``FROZEN`` marker (idempotent)."""
    out = Path(out)
    mpath = out / MANIFEST_NAME
    if not mpath.is_file():
        raise ValueError(f"cannot freeze: {MANIFEST_NAME} missing in {out}")
    with _fsutil.exclusive_lock(out / PACK_LOCK_NAME):
        report = verify_manifest(out, check_frozen=False)
        if not report["ok"]:
            raise ValueError(
                "cannot freeze: manifest verification failed: "
                + "; ".join(report["errors"][:5])
            )
        man = json.loads(mpath.read_text(encoding="utf-8"))
        marker = {
            "pack_id": man.get("pack_id"),
            "manifest_sha256": sha256_file(mpath),
            "schema_version": man.get("schema_version"),
            "manifest_version": man.get("manifest_version"),
        }
        fz = out / FROZEN_NAME
        if fz.is_file():
            try:
                old = json.loads(fz.read_text(encoding="utf-8"))
            except ValueError:
                old = None
            if old == marker:
                return {"frozen": True, "already": True, **marker}
            if not force:
                raise ValueError(
                    f"conflicting {FROZEN_NAME} marker in {out} "
                    f"(pack_id {old.get('pack_id') if isinstance(old, dict) else None}); "
                    "pass force=True to replace"
                )
        _fsutil.atomic_write_text(
            fz, json.dumps(marker, indent=2, sort_keys=True) + "\n"
        )
        return {"frozen": True, "already": False, **marker}


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("action", choices=["verify", "freeze", "show"])
    ap.add_argument("--out", default=str(REPO / "data" / "dataset" / "wcc-aero-v1"))
    ap.add_argument("--force", action="store_true")
    args = ap.parse_args(argv)
    if args.action == "verify":
        rep = verify_manifest(args.out)
        print(json.dumps(rep, indent=2, sort_keys=True))
        return 0 if rep["ok"] else 1
    if args.action == "freeze":
        try:
            res = freeze(args.out, force=args.force)
        except ValueError as exc:
            print(f"freeze: error: {exc}", file=sys.stderr)
            return 1
        print(json.dumps(res, indent=2, sort_keys=True))
        return 0
    man = read_manifest(args.out)
    if man is None:
        print(f"manifest: missing in {args.out}", file=sys.stderr)
        return 1
    print(json.dumps(man, indent=2, sort_keys=True))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
