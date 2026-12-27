#!/usr/bin/env python3
"""Pack WCC-Aero v1 per-case NPZ/JSON exports into a training-ready HDF5.

Reads `<root>/cases/<sample_id>.{npz,json}`, keeps only QA-accepted samples,
writes:
  <out>/wcc-aero-v1.h5       stacked field arrays per iid split + geometry +
                             columnar index + /meta attrs
  <out>/index.jsonl          one metadata row per accepted sample
  <out>/splits/<protocol>.json   iid, shape_ood, yaw_ood, re_ood manifests
  <out>/meta/schema.json     channel/grid/layout contract
  <out>/meta/normalization.json  iid train-only channel statistics
  <out>/meta/normalization/<protocol>.json  per-protocol train-only stats
  <out>/meta/datasheet.md    dataset card
  <out>/README.md            loading example
  <out>/catalog.jsonl, rejected.jsonl  catalog copy (also kept at <root>/)
  <out>/manifest.json        deterministic checksum manifest (written LAST)

Stage-then-publish: every artifact is written into `<out>/.staging-<uuid>/`,
checksummed into the manifest, then moved into place with the manifest last.
Zero accepted samples, or zero train samples in ANY protocol, writes only the
catalog and aborts with exit code 2 — no HDF5, an existing valid pack is never
touched (when `out == root` and a valid pack already exists, its hashed
catalog/rejected are left untouched and a note is printed). Orphan NPZ cases
(missing metadata JSON) are reported in the catalog but do not abort packing;
malformed cases abort naming the offending row. Forcing a repack over an
existing pack also removes a stale `FROZEN` marker (it pinned the old pack).
A frozen pack (`manifest.is_frozen(out)`) refuses to repack unless `force=True`.

Contract: `.claude/DATASET-SPEC.md`. Deterministic ordering (sorted sample_id)
and no timestamps — re-packing the same cases produces identical artifacts.
"""
from __future__ import annotations

import hashlib
import json
import math
import os
import shutil
import sys
import uuid
import zipfile
from pathlib import Path

import numpy as np

try:  # h5py is host-side only (the foam container has numpy only)
    import h5py
except ImportError:  # pragma: no cover - exercised only without h5py
    h5py = None

REPO = Path(__file__).resolve().parents[2]
if str(REPO / "scripts") not in sys.path:
    sys.path.insert(0, str(REPO / "scripts"))

from dataset import canonical as C  # noqa: E402
from dataset import catalog as CAT  # noqa: E402
from dataset import manifest as MAN  # noqa: E402
from dataset import _fsutil  # noqa: E402

PACK_VERSION = "1.0"
ZERO_ACCEPTED_EXIT = 2


class PackError(ValueError):
    """Pack aborted; ``exit_code`` distinguishes zero-accepted (2) from errors."""

    def __init__(self, message: str, exit_code: int = 1):
        super().__init__(message)
        self.exit_code = exit_code

# Fixed-shape arrays stacked per split (spec §4 minus the variable-length
# geometry arrays, which live once per sample under /geometry/<sample_id>/).
FIXED_ARRAYS = (
    "sdf", "mask", "velocity", "cp", "k", "omega",
    "ped_velocity", "ped_cp", "ped_mask",
)
GEOMETRY_ARRAYS = ("vertices", "faces", "surface")
ALL_ARRAYS = FIXED_ARRAYS + GEOMETRY_ARRAYS

SPLIT_PROTOCOLS = ("iid", "shape_ood", "yaw_ood", "re_ood")
SPLIT_NAMES = ("train", "val", "test")

# shape_ood holds out whole families (spec §7): gable + the three existing
# registry buildings.
SHAPE_OOD_FAMILIES = ("gable", "tower", "lowrise", "block")
# yaw_ood: train azimuths < 180 deg, test >= 180 deg (unseen half of the rose).
YAW_OOD_CUTOFF_DEG = 180.0

# Allowed on-disk dtypes per channel (from canonical.CHANNELS).
_ALLOWED_DTYPES = {
    "float16": {"float16"},
    "float16|float32": {"float16", "float32"},
    "uint8": {"uint8"},
    "float32": {"float32"},
    "int32": {"int32"},
}
_CHANNEL_BY_NAME = {ch["name"]: ch for ch in C.CHANNELS}

INDEX_FIELDS = (
    "sample_id", "shape_id", "shape_family", "Re", "log10_re", "wind_speed",
    "L_ref", "azimuth", "cd", "cl", "iterations", "residual_U", "residual_p",
    "cells", "seed", "status", "split_iid", "ped_z_H",
)


# --------------------------------------------------------------- contract

def channel_shape(name: str) -> tuple | None:
    """Expected tensor shape for a fixed array, or None for variable-length."""
    spec = _CHANNEL_BY_NAME[name]
    shape = spec["shape"]
    if any(isinstance(s, str) for s in shape):
        return None
    return tuple(int(s) for s in shape)


def allowed_dtypes(name: str) -> set[str]:
    return _ALLOWED_DTYPES[_CHANNEL_BY_NAME[name]["dtype"]]


_allowed_dtypes = allowed_dtypes


def array_contract_errors(arrays: dict) -> list[str]:
    """Check a sample's array dict against the spec §4 channel contract."""
    errors: list[str] = []
    for ch in C.CHANNELS:
        name = ch["name"]
        if name not in arrays:
            errors.append(f"missing array '{name}'")
            continue
        arr = arrays[name]
        if not isinstance(arr, np.ndarray):
            errors.append(f"{name}: not a numpy array")
            continue
        dtype_name = str(arr.dtype)
        if dtype_name not in _allowed_dtypes(name):
            errors.append(
                f"{name}: dtype {dtype_name} not in {sorted(_allowed_dtypes(name))}"
            )
        tmpl = ch["shape"]
        if name == "vertices":
            if arr.ndim != 2 or arr.shape[1] != 3 or arr.shape[0] < 3:
                errors.append(f"vertices: bad shape {arr.shape} (want (V,3), V>=3)")
        elif name == "faces":
            if arr.ndim != 2 or arr.shape[1] != 3 or arr.shape[0] < 1:
                errors.append(f"faces: bad shape {arr.shape} (want (F,3), F>=1)")
        else:
            want = tuple(int(s) for s in tmpl)
            if tuple(arr.shape) != want:
                errors.append(f"{name}: shape {arr.shape} != {want}")
    return errors


def _npz_dtype(npz_path: Path, name: str) -> np.dtype:
    """Peek at an array's dtype inside an .npz without decompressing the data."""
    with zipfile.ZipFile(npz_path) as zf:
        member = f"{name}.npy"
        if member not in zf.namelist():
            raise ValueError(f"{npz_path}: missing member {member}")
        with zf.open(member) as f:
            version = np.lib.format.read_magic(f)
            if version == (1, 0):
                shape, _fortran, dtype = np.lib.format.read_array_header_1_0(f)
            elif version == (2, 0):
                shape, _fortran, dtype = np.lib.format.read_array_header_2_0(f)
            else:
                shape, _fortran, dtype = np.lib.format._read_array_header(f, version)
    if name in ("vertices", "faces"):
        # Variable-length arrays are not preallocated; dtype only.
        return np.dtype(dtype)
    del shape
    return np.dtype(dtype)


# --------------------------------------------------------------- case scan

def _core_of(meta: dict) -> dict:
    return {k: meta[k] for k in C.SAMPLE_ID_KEYS}


_REQUIRED_CASE_KEYS = (
    "sample_id", "schema_version", "shape_id", "shape_family", "Re",
    "log10_re", "azimuth_deg", "wind_speed_mps", "L_ref_m", "qa",
)


def read_cases(root) -> dict:
    """Validate case files under `<root>/cases/` and partition accepted/rejected.

    Raises ValueError on any structural inconsistency (missing metadata key,
    schema version mismatch, sample_id that does not match the content hash or
    filename, missing NPZ for an accepted case). Returns:
      accepted: list of accepted metadata dicts (sorted by sample_id)
      rejected: list of rejected metadata dicts (sorted by sample_id)
      rejected_reasons: {reason: count}
      npz_path: {sample_id: Path}
    """
    root = Path(root)
    cases = root / "cases"
    if not cases.is_dir():
        raise ValueError(f"no cases directory at {cases}")
    accepted, rejected, reasons = [], [], {}
    npz_paths: dict[str, Path] = {}
    metas = []
    for jp in sorted(cases.glob("*.json")):
        try:
            meta = json.loads(jp.read_text(encoding="utf-8"))
        except Exception as exc:  # noqa: BLE001
            raise ValueError(f"{jp}: invalid JSON ({exc})") from exc
        if not isinstance(meta, dict):
            raise ValueError(f"{jp}: metadata is not an object")
        if meta.get("schema_version") != C.SCHEMA_VERSION:
            raise ValueError(
                f"{jp}: schema_version {meta.get('schema_version')!r} != "
                f"{C.SCHEMA_VERSION!r}"
            )
        missing_meta = [k for k in _REQUIRED_CASE_KEYS if k not in meta]
        if missing_meta:
            raise ValueError(f"{jp}: missing metadata keys {missing_meta}")
        try:
            core = _core_of(meta)
            expect = C.sample_id_for(core)
        except KeyError as exc:
            raise ValueError(f"{jp}: missing sample-id key {exc}") from exc
        sid = meta.get("sample_id")
        if sid != jp.stem or sid != expect:
            raise ValueError(
                f"{jp}: sample_id mismatch (meta={sid!r}, filename={jp.stem!r}, "
                f"content_hash={expect!r})"
            )
        qa = meta.get("qa")
        if not isinstance(qa, dict) or qa.get("status") not in ("accepted", "rejected"):
            raise ValueError(f"{jp}: missing/invalid qa block")
        qa_reasons = qa.get("reasons")
        if not isinstance(qa_reasons, list) or not all(
            isinstance(r, str) for r in qa_reasons
        ):
            raise ValueError(f"{jp}: qa.reasons is not a list of strings")
        unknown_reasons = sorted(set(qa_reasons) - set(C.QA_REASON_CODES))
        if unknown_reasons:
            raise ValueError(
                f"{jp}: unknown qa reason code(s) {unknown_reasons}"
            )
        if (qa["status"] == "accepted") != (not qa_reasons):
            raise ValueError(
                f"{jp}: qa.status {qa['status']!r} inconsistent with "
                f"reasons {qa_reasons}"
            )
        for key in ("Re", "log10_re", "azimuth_deg", "wind_speed_mps",
                    "L_ref_m"):
            v = meta.get(key)
            if (isinstance(v, bool) or not isinstance(v, (int, float))
                    or not math.isfinite(float(v))):
                raise ValueError(
                    f"{jp}: {key} must be a finite number, got {v!r}"
                )
        if float(meta["L_ref_m"]) <= 0:
            raise ValueError(f"{jp}: L_ref_m must be > 0")
        solver = meta.get("solver")
        if solver is not None and not isinstance(solver, dict):
            raise ValueError(f"{jp}: solver must be a JSON object")
        seed_val = meta.get("seed")
        if (seed_val is not None
                and (isinstance(seed_val, bool)
                     or not isinstance(seed_val, int))):
            raise ValueError(f"{jp}: seed must be an integer or null")
        npz = cases / f"{sid}.npz"
        if qa["status"] == "accepted" and not npz.exists():
            raise ValueError(f"{jp}: accepted sample is missing {npz.name}")
        metas.append((sid, meta, npz, qa))

    metas.sort(key=lambda t: t[0])
    for sid, meta, npz, qa in metas:
        npz_paths[sid] = npz
        if qa["status"] == "accepted":
            accepted.append(meta)
        else:
            rejected.append(meta)
            for reason in qa.get("reasons") or ["unspecified"]:
                reasons[reason] = reasons.get(reason, 0) + 1
    return {
        "accepted": accepted,
        "rejected": rejected,
        "rejected_reasons": dict(sorted(reasons.items())),
        "npz_path": npz_paths,
    }


# --------------------------------------------------------------- splits

def assign_iid(shape_ids, seed: int = 0) -> dict[str, str]:
    """Deterministic shape-level 80/10/10 split.

    Unique shape_ids are ordered by sha256(f"{seed}:{shape_id}") so the
    assignment is independent of input order and Python version. With fewer
    than 3 shapes everything goes to train (no held-out shapes possible).
    """
    unique = sorted(set(shape_ids))
    n = len(unique)
    if n == 0:
        return {}
    if n < 3:
        return {s: "train" for s in unique}
    order = sorted(
        unique,
        key=lambda s: hashlib.sha256(f"{seed}:{s}".encode("utf-8")).hexdigest(),
    )
    n_test = max(1, int(round(0.1 * n)))
    n_val = max(1, int(round(0.1 * n)))
    out = {}
    for s in order[:n_val]:
        out[s] = "val"
    for s in order[n_val:n_val + n_test]:
        out[s] = "test"
    for s in order[n_val + n_test:]:
        out[s] = "train"
    return out


def _split_for(protocol: str, meta: dict, iid_map: dict[str, str],
               speeds: list[float]) -> str:
    if protocol == "iid":
        return iid_map[meta["shape_id"]]
    if protocol == "shape_ood":
        if meta["shape_family"] in SHAPE_OOD_FAMILIES:
            return "test"
        return "val" if iid_map[meta["shape_id"]] == "val" else "train"
    if protocol == "yaw_ood":
        return "train" if float(meta["azimuth_deg"]) < YAW_OOD_CUTOFF_DEG else "test"
    if protocol == "re_ood":
        if len(speeds) < 2:
            return "train"
        u = float(meta["wind_speed_mps"])
        if len(speeds) == 2:
            return "train" if u == speeds[0] else "test"
        # >=3 speeds: train on the middle speed(s), test on both extremes
        return "test" if u in (speeds[0], speeds[-1]) else "train"
    raise ValueError(f"unknown protocol {protocol!r}")


def build_splits(metas: list[dict], seed: int = 0) -> dict:
    """Return {protocol: manifest} for the four split protocols."""
    iid_map = assign_iid([m["shape_id"] for m in metas], seed)
    speeds = sorted({float(m["wind_speed_mps"]) for m in metas})
    by_id = {m["sample_id"]: m for m in metas}
    out = {}
    for protocol in SPLIT_PROTOCOLS:
        rows = []
        for sid in sorted(by_id):
            m = by_id[sid]
            rows.append({
                "sample_id": sid,
                "shape_id": m["shape_id"],
                "shape_family": m["shape_family"],
                "Re": m["Re"],
                "azimuth_deg": m["azimuth_deg"],
                "wind_speed_mps": m["wind_speed_mps"],
                "split": _split_for(protocol, m, iid_map, speeds),
            })
        counts = {s: sum(1 for r in rows if r["split"] == s)
                  for s in SPLIT_NAMES}
        out[protocol] = {
            "protocol": protocol,
            "seed": int(seed),
            "counts": counts,
            "samples": rows,
        }
    return out


# --------------------------------------------------------------- normalization

class _Acc:
    """Streaming per-channel (optionally per-component) stats."""

    def __init__(self, ncomp: int):
        self.ncomp = ncomp
        self.n = 0
        self.sum = np.zeros(ncomp, dtype=np.float64)
        self.sumsq = np.zeros(ncomp, dtype=np.float64)
        self.min = np.full(ncomp, np.inf, dtype=np.float64)
        self.max = np.full(ncomp, -np.inf, dtype=np.float64)

    def update(self, values: np.ndarray) -> None:
        """values shape (ncomp, K) — one row per component."""
        if values.shape[0] != self.ncomp:
            raise ValueError("component mismatch")
        vals = values.astype(np.float64, copy=False)
        if vals.shape[1] == 0:
            return
        self.n += vals.shape[1]
        self.sum += vals.sum(axis=1)
        self.sumsq += (vals * vals).sum(axis=1)
        self.min = np.minimum(self.min, vals.min(axis=1))
        self.max = np.maximum(self.max, vals.max(axis=1))

    def finish(self, *, n_valid: int | None = None) -> dict:
        if self.n == 0:
            return {"mean": None, "std": None, "min": None, "max": None}
        mean = self.sum / self.n
        var = np.maximum(self.sumsq / self.n - mean * mean, 0.0)
        std = np.sqrt(var)
        fmt = (lambda a: [float(x) for x in a]) if self.ncomp > 1 else (
            lambda a: float(a[0]))
        out = {
            "mean": fmt(mean),
            "std": fmt(std),
            "min": fmt(self.min),
            "max": fmt(self.max),
        }
        if n_valid is not None:
            out["n_valid"] = int(n_valid)
        return out


def make_normalization() -> dict:
    """Empty accumulator set (see `normalization_update`)."""
    return {
        "sdf": _Acc(1),
        "velocity": _Acc(3),
        "cp": _Acc(1),
        "k": _Acc(1),
        "omega": _Acc(1),
        "ped_velocity": _Acc(2),
        "ped_cp": _Acc(1),
        "mask_sum": 0,
        "mask_n": 0,
        "ped_mask_sum": 0,
        "ped_mask_n": 0,
        "_log10_re": [],
    }


def normalization_update(acc: dict, arrays: dict, log10_re: float) -> None:
    sdf = np.asarray(arrays["sdf"], dtype=np.float64).reshape(-1)
    acc["sdf"].update(sdf[None, :])
    mask = np.asarray(arrays["mask"], dtype=bool).reshape(-1)
    acc["mask_sum"] += int(mask.sum())
    acc["mask_n"] += int(mask.size)
    for name, sl in (("velocity", "velocity"), ("cp", "cp"), ("k", "k"),
                     ("omega", "omega")):
        arr = np.asarray(arrays[name], dtype=np.float64)
        flat = arr.reshape(arr.shape[0], -1)
        acc[sl].update(flat[:, mask])
    pmask = np.asarray(arrays["ped_mask"], dtype=bool).reshape(-1)
    acc["ped_mask_sum"] += int(pmask.sum())
    acc["ped_mask_n"] += int(pmask.size)
    pv = np.asarray(arrays["ped_velocity"], dtype=np.float64)
    acc["ped_velocity"].update(pv.reshape(pv.shape[0], -1)[:, pmask])
    pcp = np.asarray(arrays["ped_cp"], dtype=np.float64).reshape(-1)
    acc["ped_cp"].update(pcp[None, pmask])
    acc["_log10_re"].append(float(log10_re))


def normalization_finish(acc: dict, n_samples: int,
                         protocol: str = "iid",
                         sample_ids: list[str] | None = None) -> dict:
    n_valid = acc["velocity"].n
    out = {
        "split": "train",
        "protocol": protocol,
        "n_samples": int(n_samples),
        "sample_ids": sorted(sample_ids) if sample_ids is not None else [],
        "note": (
            f"Computed on the {protocol} train split only, over valid voxels "
            "(mask==1; pedestrian arrays over ped_mask==1) except sdf (all "
            "voxels). Fields are already dimensionless; no per-sample "
            "normalization is applied."
        ),
        "channels": {
            "sdf": acc["sdf"].finish(),
            "velocity": acc["velocity"].finish(n_valid=n_valid),
            "cp": acc["cp"].finish(),
            "k": acc["k"].finish(),
            "omega": acc["omega"].finish(),
            "ped_velocity": acc["ped_velocity"].finish(n_valid=acc["ped_mask_sum"]),
            "ped_cp": acc["ped_cp"].finish(),
        },
        "mask_fraction": (
            float(acc["mask_sum"] / acc["mask_n"]) if acc["mask_n"] else None
        ),
        "ped_mask_fraction": (
            float(acc["ped_mask_sum"] / acc["ped_mask_n"])
            if acc["ped_mask_n"] else None
        ),
        "log10_re": _scalar_stats(acc["_log10_re"]),
    }
    return out


def _scalar_stats(vals: list[float]) -> dict:
    if not vals:
        return {"mean": None, "std": None, "min": None, "max": None}
    a = np.asarray(vals, dtype=np.float64)
    return {
        "mean": float(a.mean()),
        "std": float(a.std()),
        "min": float(a.min()),
        "max": float(a.max()),
    }


# --------------------------------------------------------------- layout

def dataset_grid() -> dict:
    """Dataset-level grid spec (pedestrian z_H is per-sample)."""
    g = C.grid_spec(1.0)
    g["pedestrian"]["z_H"] = (
        "per-sample: PED_Z_M / L_ref_m (see /index/ped_z_H)"
    )
    return g


def _h5_json(obj) -> str:
    return json.dumps(obj, sort_keys=True, separators=(",", ":"),
                      allow_nan=False)


def _atomic_write_text(path: Path, text: str) -> None:
    _fsutil.atomic_write_text(path, text)


def _atomic_write_json(path: Path, obj) -> None:
    _atomic_write_text(
        path, json.dumps(obj, indent=2, sort_keys=True, allow_nan=False) + "\n"
    )


def _solver_field(meta: dict, *path, default=None):
    cur = meta.get("solver") or {}
    for key in path:
        if not isinstance(cur, dict):
            return default
        cur = cur.get(key)
    return default if cur is None else cur


def _fnum(x) -> float:
    try:
        v = float(x)
    except (TypeError, ValueError):
        return float("nan")
    return v


def _seed_of(meta: dict) -> int:
    """Consistent seed convention for HDF5 + index.jsonl: absent/null -> 0."""
    v = meta.get("seed")
    if isinstance(v, bool) or not isinstance(v, int):
        return 0
    return int(v)


def _solver_of(meta: dict) -> dict:
    s = meta.get("solver")
    return s if isinstance(s, dict) else {}


def _index_row(meta: dict, splits: dict) -> dict:
    s = _solver_of(meta)
    return {
        "sample_id": meta["sample_id"],
        "shape_id": meta["shape_id"],
        "shape_family": meta["shape_family"],
        "shape_params": meta.get("shape_params"),
        "geometry_hash": meta.get("geometry_hash"),
        "azimuth_deg": meta["azimuth_deg"],
        "wind_speed_mps": meta["wind_speed_mps"],
        "L_ref_m": meta["L_ref_m"],
        "Re": meta["Re"],
        "log10_re": meta["log10_re"],
        "p_ref_kin": meta.get("p_ref_kin"),
        "cd": s.get("cd"),
        "cl": s.get("cl"),
        "iterations": s.get("iterations"),
        "residual_U": (s.get("residuals_final") or {}).get("U"),
        "residual_p": (s.get("residuals_final") or {}).get("p"),
        "cells": s.get("cells"),
        "qa_status": (meta.get("qa") or {}).get("status"),
        "qa_reasons": (meta.get("qa") or {}).get("reasons", []),
        "created": meta.get("created"),
        "seed": _seed_of(meta),
        "splits": {
            p: next(r["split"] for r in splits[p]["samples"]
                    if r["sample_id"] == meta["sample_id"])
            for p in SPLIT_PROTOCOLS
        },
    }


def write_schema(out: Path, accepted: list[dict], rejected: list[dict],
                 rejected_reasons: dict, splits: dict, license_str: str,
                 generator_version: str, seed: int) -> None:
    families: dict[str, int] = {}
    shapes: dict[str, set] = {}
    for m in accepted:
        fam = m["shape_family"]
        families[fam] = families.get(fam, 0) + 1
        shapes.setdefault(fam, set()).add(m["shape_id"])
    schema = {
        "dataset": "WCC-Aero v1",
        "schema_version": C.SCHEMA_VERSION,
        "pack_version": PACK_VERSION,
        "generator_version": generator_version,
        "seed": int(seed),
        "license": license_str,
        "grid": dataset_grid(),
        "channels": C.CHANNELS,
        "field_arrays": list(FIXED_ARRAYS),
        "geometry_arrays": list(GEOMETRY_ARRAYS),
        "hdf5": {
            "field_datasets": "/<split>/<array> for split in train,val,test "
                              "and array in field_arrays (sample-major, "
                              "chunk=1 sample, shuffle+gzip 4)",
            "geometry": "/geometry/<sample_id>/{vertices,faces,surface}",
            "index": "/index/<field> with fields: " + ", ".join(INDEX_FIELDS),
            "meta_attrs": [
                "schema", "grid", "frame", "normalization", "channels",
                "license", "generator", "counts",
            ],
        },
        "splits": {
            "iid": "shape_id-level 80/10/10 train/val/test (seed-hashed "
                   "deterministic ordering); <3 shapes -> all train",
            "shape_ood": "test = whole held-out families "
                         f"{list(SHAPE_OOD_FAMILIES)}; val = iid-val shapes "
                         "among the remaining families; train = rest",
            "yaw_ood": f"train azimuth < {YAW_OOD_CUTOFF_DEG:g} deg; "
                       f"test >= {YAW_OOD_CUTOFF_DEG:g} deg",
            "re_ood": "train = middle wind speed(s); test = min and max "
                      "speeds (2 speeds: train min, test max; 1 speed: all "
                      "train)",
        },
        "normalization": (
            "meta/normalization.json (iid train split only); "
            "meta/normalization/<protocol>.json carries each protocol's "
            "own train-only stats"
        ),
        "counts": {
            "accepted": len(accepted),
            "rejected": len(rejected),
            "rejected_reasons": rejected_reasons,
            "families": dict(sorted(families.items())),
            "shapes": sum(len(v) for v in shapes.values()),
            "splits": {p: splits[p]["counts"] for p in SPLIT_PROTOCOLS},
        },
    }
    _atomic_write_json(out / "meta" / "schema.json", schema)


def write_datasheet(out: Path, accepted: list[dict], rejected: list[dict],
                    rejected_reasons: dict, splits: dict, norm: dict,
                    license_str: str, generator_version: str, *,
                    catalog_rows: list[dict] | None = None) -> None:
    cat_sum = CAT.summarize_catalog(catalog_rows) if catalog_rows is not None \
        else None
    fam_counts: dict[str, int] = {}
    fam_shapes: dict[str, set] = {}
    for m in accepted:
        fam = m["shape_family"]
        fam_counts[fam] = fam_counts.get(fam, 0) + 1
        fam_shapes.setdefault(fam, set()).add(m["shape_id"])
    speeds = sorted({float(m["wind_speed_mps"]) for m in accepted})
    azimuths = sorted({float(m["azimuth_deg"]) for m in accepted})
    res = [m["Re"] for m in accepted]
    hs = [float(m["L_ref_m"]) for m in accepted]
    cells = [_solver_of(m).get("cells") for m in accepted
             if _solver_of(m).get("cells") is not None]
    iters = [_solver_of(m).get("iterations") for m in accepted
             if _solver_of(m).get("iterations") is not None]

    def rng(vals, fmt="{:g}"):
        if not vals:
            return "n/a"
        return f"{fmt.format(min(vals))} – {fmt.format(max(vals))}"

    lines = [
        "# WCC-Aero v1 — Dataset Datasheet",
        "",
        f"**Schema version:** `{C.SCHEMA_VERSION}` · "
        f"**Generator:** `{generator_version}` · **License:** {license_str}",
        "",
        "One steady RANS solve of a single ground-mounted building equals one "
        "training example, stored in a wind-aligned canonical frame.",
        "",
        "## Provenance",
        "",
        "- **Solver:** OpenFOAM 2412 `simpleFoam`, steady RANS, k-omega SST "
        "with wall functions (5 surface layers), standard air "
        f"(nu = {C.NU_AIR:g} m^2/s, rho = {C.RHO_AIR:g} kg/m^3).",
        "- **Wind:** horizontal (elevation 0), single building, ground-mounted.",
        "- **Canonical frame:** +x = wind direction, +y = lateral (left of "
        "wind), +z = up; origin = building footprint centre at ground; "
        "lengths in H = L_ref = building height.",
        "- **Dimensionless targets:** velocity/U_inf, "
        "Cp = 2*(p_kin - p_ref)/U_inf^2, k/U_inf^2, omega*H/U_inf; "
        "`sdf` (signed distance, H units) and `mask` are inputs.",
        "- **Volume grid:** 96 x 64 x 48, x in [-2.5, 5] H, y in [-3, 3] H, "
        "z in [0, 4] H.",
        "- **Pedestrian plane:** 160 x 128 at physical z = 1.5 m.",
        "",
        f"- **Samples:** {len(accepted)} accepted, {len(rejected)} rejected "
        f"(excluded; reasons: {rejected_reasons or 'none'})"
        + (f", {cat_sum['malformed']} malformed (catalog only)."
           if cat_sum and cat_sum["malformed"] else "."),
        f"- **Unique shapes:** {sum(len(v) for v in fam_shapes.values())}; "
        f"**wind speeds (m/s):** {speeds}; "
        f"**azimuths (deg):** {azimuths}",
        f"- **Re range:** {rng(res, '{:.3g}')}; **H range (m):** {rng(hs)}; "
        f"**cells:** {rng(cells, '{:.0f}')}; "
        f"**iterations:** {rng(iters, '{:.0f}')}.",
        "",
        "### Shape families",
        "",
        "| family | shapes | samples |",
        "|---|---|---|",
    ]
    for fam in sorted(fam_counts):
        lines.append(f"| {fam} | {len(fam_shapes[fam])} | {fam_counts[fam]} |")
    lines += [
        "",
        "## Files",
        "",
        "- `wcc-aero-v1.h5` — packed training file (fields per iid split, "
        "geometry per sample, index, meta attrs).",
        "- `cases/<sample_id>.{npz,json}` — per-sample atomic artifacts.",
        "- `index.jsonl` — metadata scalars + split membership per sample.",
        "- `splits/{iid,shape_ood,yaw_ood,re_ood}.json` — split manifests.",
        "- `meta/schema.json`, `meta/normalization.json`, "
        "`meta/normalization/<protocol>.json`, `meta/datasheet.md`.",
        "- `catalog.jsonl` / `rejected.jsonl` — every case in `cases/` "
        "(accepted, rejected, malformed) and the rejected subset.",
        "- `manifest.json` — checksum manifest (`pack_id`, per-file sha256); "
        "`FROZEN` pins a verified pack.",
        "",
        "## Splits",
        "",
        "| protocol | train | val | test |",
        "|---|---|---|---|",
    ]
    for p in SPLIT_PROTOCOLS:
        c = splits[p]["counts"]
        lines.append(f"| {p} | {c['train']} | {c['val']} | {c['test']} |")
    lines += [
        "",
        "- `iid`: shape_id-level 80/10/10; all azimuths/speeds of a shape "
        "stay together.",
        "- `shape_ood`: whole held-out families "
        f"({', '.join(SHAPE_OOD_FAMILIES)}).",
        f"- `yaw_ood`: train azimuth < {YAW_OOD_CUTOFF_DEG:g} deg, "
        f"test >= {YAW_OOD_CUTOFF_DEG:g} deg.",
        "- `re_ood`: train middle speed(s), test min/max speeds.",
        "",
        "## Normalization",
        "",
        "`meta/normalization.json` holds iid train-split-only channel "
        f"statistics ({norm['n_samples']} samples); "
        "`meta/normalization/<protocol>.json` holds stats computed strictly "
        "from that protocol's own train split (no test-shape leakage). Fields "
        "are dimensionless; no per-sample normalization is applied.",
        "",
    ]
    reasons_table = (cat_sum or {}).get("reasons") or rejected_reasons or {}
    if reasons_table:
        lines += [
            "## Rejections",
            "",
            "| reason | rejected cases |",
            "|---|---|",
        ]
        for reason, count in sorted(reasons_table.items()):
            lines.append(f"| {reason} | {count} |")
        lines.append("")
    lines += [
        "## Limitations",
        "",
        "- **RANS-consistent, not experimental truth:** steady RANS k-omega "
        "SST with wall functions; Cd carries the ~+15 % RANS bluff-body "
        "bias (`.claude/SOLVER-LIMITATIONS.md`); the velocity field is far "
        "more accurate.",
        "- Single ground-mounted building only; horizontal wind (elevation 0); "
        "standard air; no terrain/roughness; one geometry per solve.",
        "- Not a replacement for CFD for engineering decisions.",
        "",
        "## Intended use",
        "",
        "Training and benchmarking surrogate models for building airflow and "
        "pedestrian wind comfort; research and education.",
        "",
        "## License & citation",
        "",
        f"- Dataset: {license_str}. Code (generator, packer, loaders): MIT.",
        "- Citation: WCC-Aero v1, wind-comfort-calculator "
        "(github.com/elliotcaiuma/wind-comfort-calculator).",
        "",
    ]
    _atomic_write_text(out / "meta" / "datasheet.md", "\n".join(lines))


def write_readme(out: Path) -> None:
    text = """# WCC-Aero v1

Packed training dataset for building airflow (RANS k-omega SST, canonical
wind-aligned grid). See `meta/datasheet.md` and `meta/schema.json`.

```python
import h5py, numpy as np

with h5py.File("wcc-aero-v1.h5", "r") as f:
    sdf = f["train/sdf"][0]        # (1, 96, 64, 48) float16
    mask = f["train/mask"][0]      # (96, 64, 48) uint8
    vel = f["train/velocity"][0]   # (3, 96, 64, 48) float16, canonical frame
    cp = f["train/cp"][0]          # (1, 96, 64, 48) float16
    ids = f["index/sample_id"][:]  # bytes -> decode utf-8
    log10_re = f["index/log10_re"][:]
```
"""
    _atomic_write_text(out / "README.md", text)


# --------------------------------------------------------------- hdf5 write

def _require_h5py():
    if h5py is None:
        raise RuntimeError("h5py is required for pack/validate-h5 (host-side)")
    return h5py


def _has_pack_artifacts(out: Path) -> bool:
    return (out / "wcc-aero-v1.h5").exists() or \
        (out / MAN.MANIFEST_NAME).exists()


def _write_abort_catalog(root: Path, out: Path, rows: list[dict]) -> None:
    """Write catalog/rejected on a pack abort without disturbing an existing
    valid pack in ``out``."""
    same = root.resolve() == out.resolve()
    if _has_pack_artifacts(out):
        if not same:
            CAT.write_catalog(root, rows)
        else:
            # The existing manifest hashes catalog.jsonl/rejected.jsonl, so
            # rewriting them here would invalidate the published pack.
            print(
                f"pack: note: existing pack in {out} left untouched; "
                "catalog/rejected not rewritten (manifest hashes them)",
                file=sys.stderr,
            )
        return
    CAT.write_catalog(root, rows)
    if not same:
        CAT.write_catalog(out, rows)


def write_pack(root, out=None, *, seed: int = 0,
               generator_version: str | None = None,
               license_str: str = "CC-BY-4.0",
               force: bool = False) -> dict:
    """Pack accepted cases under `<root>/cases/` into `<out>/` artifacts."""
    h5 = _require_h5py()
    root = Path(root)
    out = Path(out) if out is not None else root

    frozen = MAN.is_frozen(out)
    if frozen is not None and not force:
        raise PackError(
            f"{out} is frozen (pack_id {frozen.get('pack_id')}); "
            "pass force=True to repack", 1,
        )

    cat_rows = CAT.build_catalog(root)
    cat_sum = CAT.summarize_catalog(cat_rows)
    malformed = [r for r in cat_rows if r["qa_status"] == "malformed"]
    # Orphan NPZs (arrays written, metadata JSON missing = interrupted export)
    # are reported in the catalog but never abort the pack: there is no
    # metadata to pack. Every other malformed row aborts naming the row.
    hard_malformed = [r for r in malformed if not CAT.is_orphan(r)]
    if hard_malformed:
        _write_abort_catalog(root, out, cat_rows)
        r0 = hard_malformed[0]
        raise PackError(
            f"{len(hard_malformed)} malformed case(s) in cases/ "
            f"(e.g. {r0['sample_id']}: {r0['error']})", 1,
        )

    out.mkdir(parents=True, exist_ok=True)
    with _fsutil.exclusive_lock(out / MAN.PACK_LOCK_NAME):
        # Re-check under the lock (freeze uses the same lock).
        frozen = MAN.is_frozen(out)
        if frozen is not None and not force:
            raise PackError(
                f"{out} is frozen (pack_id {frozen.get('pack_id')}); "
                "pass force=True to repack", 1,
            )
        scanned = read_cases(root)
        accepted = scanned["accepted"]
        rejected = scanned["rejected"]
        npz_paths = scanned["npz_path"]
        rejected_reasons = scanned["rejected_reasons"]
        if not accepted:
            _write_abort_catalog(root, out, cat_rows)
            raise PackError(
                f"no accepted samples in {root / 'cases'} "
                f"({len(rejected)} rejected, {cat_sum['malformed']} "
                "malformed); catalog written, no HDF5 pack written",
                ZERO_ACCEPTED_EXIT,
            )
        if generator_version is None:
            versions = sorted({m.get("generator_version", "dev")
                               for m in accepted})
            generator_version = versions[0] if len(versions) == 1 else \
                "+".join(versions)
        gen_ver = generator_version or "dev"

        splits = build_splits(accepted, seed)
        iid_split = {r["sample_id"]: r["split"]
                     for r in splits["iid"]["samples"]}
        train_ids = {
            p: {r["sample_id"] for r in splits[p]["samples"]
                if r["split"] == "train"}
            for p in SPLIT_PROTOCOLS
        }
        empty_train = [p for p in SPLIT_PROTOCOLS if not train_ids[p]]
        if empty_train:
            _write_abort_catalog(root, out, cat_rows)
            raise PackError(
                f"no train samples for protocol(s) {', '.join(empty_train)} "
                "(no iid-train samples when 'iid' is listed); cannot compute "
                "train-only normalization (no HDF5 pack written)",
                ZERO_ACCEPTED_EXIT,
            )

        by_split = {s: [m for m in accepted if iid_split[m["sample_id"]] == s]
                    for s in SPLIT_NAMES}
        pos_in_split = {}
        for s in SPLIT_NAMES:
            for i, m in enumerate(by_split[s]):
                pos_in_split[m["sample_id"]] = (s, i)

        norm_accs = {p: make_normalization() for p in SPLIT_PROTOCOLS}
        train_counts = {p: 0 for p in SPLIT_PROTOCOLS}

        staging = out / f".staging-{uuid.uuid4().hex}"
        staging.mkdir(parents=True)
        try:
            h5_path = staging / "wcc-aero-v1.h5"
            with h5.File(h5_path, "w") as f:
                # ---- preallocate split field datasets
                # One dtype per array across ALL accepted samples (promotion
                # of the per-sample NPZ dtypes), so /train/k and /val/k can
                # never disagree.
                global_dtypes: dict[str, np.dtype] = {}
                for name in FIXED_ARRAYS:
                    dts = sorted({str(_npz_dtype(npz_paths[m["sample_id"]], name))
                                  for m in accepted})
                    global_dtypes[name] = (
                        np.result_type(*[np.dtype(d) for d in dts])
                        if dts else np.dtype("float16")
                    )
                dsets: dict[str, dict[str, object]] = {
                    s: {} for s in SPLIT_NAMES
                }
                for s in SPLIT_NAMES:
                    grp = f.create_group(s)
                    metas_s = by_split[s]
                    grp.attrs["n_samples"] = len(metas_s)
                    grp.attrs["sample_ids"] = _h5_json(
                        [m["sample_id"] for m in metas_s]
                    )
                    if not metas_s:
                        continue
                    for name in FIXED_ARRAYS:
                        sample_shape = channel_shape(name)
                        dtype = global_dtypes[name]
                        ds = grp.create_dataset(
                            name,
                            shape=(len(metas_s),) + sample_shape,
                            dtype=dtype,
                            chunks=(1,) + sample_shape,
                            compression="gzip",
                            compression_opts=4,
                            shuffle=True,
                            track_times=False,
                        )
                        dsets[s][name] = ds

                geometry_grp = f.create_group("geometry")

                # ---- stream samples: fill arrays, geometry, train stats
                for m in accepted:
                    sid = m["sample_id"]
                    with np.load(npz_paths[sid], allow_pickle=False) as z:
                        arrays = {k: np.array(z[k]) for k in z.files}
                    errors = array_contract_errors(arrays)
                    if errors:
                        raise PackError(
                            f"{sid}: array contract violation: {errors}", 1
                        )
                    s, i = pos_in_split[sid]
                    for name in FIXED_ARRAYS:
                        ds = dsets[s][name]
                        ds[i] = arrays[name].astype(ds.dtype, copy=False)
                    g = geometry_grp.create_group(sid)
                    for gname, chunk_n in (("vertices", 1024), ("faces", 2048),
                                           ("surface", 1024)):
                        arr = arrays[gname]
                        g.create_dataset(
                            gname,
                            data=arr,
                            chunks=(min(chunk_n, max(1, arr.shape[0])),
                                    arr.shape[1]),
                            compression="gzip",
                            compression_opts=4,
                            shuffle=True,
                            track_times=False,
                        )
                    for proto in SPLIT_PROTOCOLS:
                        if sid in train_ids[proto]:
                            normalization_update(
                                norm_accs[proto], arrays, m["log10_re"]
                            )
                            train_counts[proto] += 1

                norms = {
                    p: normalization_finish(
                        norm_accs[p], train_counts[p], protocol=p,
                        sample_ids=sorted(train_ids[p]),
                    )
                    for p in SPLIT_PROTOCOLS
                }
                norm = norms["iid"]

                # ---- index (all accepted samples, sorted by sample_id)
                idx = f.create_group("index")
                str_dt = h5.string_dtype(encoding="utf-8")
                cols = {name: [] for name in INDEX_FIELDS}
                for m in accepted:
                    s = _solver_of(m)
                    cols["sample_id"].append(m["sample_id"])
                    cols["shape_id"].append(m["shape_id"])
                    cols["shape_family"].append(m["shape_family"])
                    cols["Re"].append(_fnum(m.get("Re")))
                    cols["log10_re"].append(_fnum(m.get("log10_re")))
                    cols["wind_speed"].append(_fnum(m.get("wind_speed_mps")))
                    cols["L_ref"].append(_fnum(m.get("L_ref_m")))
                    cols["azimuth"].append(_fnum(m.get("azimuth_deg")))
                    cols["cd"].append(_fnum(s.get("cd")))
                    cols["cl"].append(_fnum(s.get("cl")))
                    cols["iterations"].append(_fnum(s.get("iterations")))
                    cols["residual_U"].append(
                        _fnum((s.get("residuals_final") or {}).get("U"))
                    )
                    cols["residual_p"].append(
                        _fnum((s.get("residuals_final") or {}).get("p"))
                    )
                    cols["cells"].append(_fnum(s.get("cells")))
                    cols["seed"].append(_seed_of(m))
                    cols["status"].append((m.get("qa") or {}).get("status", ""))
                    cols["split_iid"].append(iid_split[m["sample_id"]])
                    cols["ped_z_H"].append(
                        _fnum(C.PED_Z_M / float(m["L_ref_m"]))
                    )
                idx.create_dataset(
                    "sample_id",
                    data=np.array(cols["sample_id"], dtype=object),
                    dtype=str_dt, track_times=False,
                )
                idx.create_dataset(
                    "shape_id",
                    data=np.array(cols["shape_id"], dtype=object),
                    dtype=str_dt, track_times=False,
                )
                idx.create_dataset(
                    "shape_family",
                    data=np.array(cols["shape_family"], dtype=object),
                    dtype=str_dt, track_times=False,
                )
                idx.create_dataset(
                    "status",
                    data=np.array(cols["status"], dtype=object),
                    dtype=str_dt, track_times=False,
                )
                idx.create_dataset(
                    "split_iid",
                    data=np.array(cols["split_iid"], dtype=object),
                    dtype=str_dt, track_times=False,
                )
                for name in ("Re", "log10_re", "wind_speed", "L_ref", "azimuth",
                             "cd", "cl", "iterations", "residual_U",
                             "residual_p", "cells", "ped_z_H"):
                    idx.create_dataset(
                        name,
                        data=np.array(cols[name], dtype=np.float64),
                        track_times=False,
                    )
                idx.create_dataset(
                    "seed", data=np.array(cols["seed"], dtype=np.int64),
                    track_times=False,
                )

                # ---- /meta attrs
                mg = f.create_group("meta")
                grid = dataset_grid()
                mg.attrs["schema"] = C.SCHEMA_VERSION
                mg.attrs["grid"] = _h5_json(grid)
                mg.attrs["frame"] = _h5_json(grid["frame"])
                mg.attrs["normalization"] = _h5_json(norm)
                mg.attrs["channels"] = _h5_json(C.CHANNELS)
                mg.attrs["license"] = license_str
                mg.attrs["generator"] = _h5_json({
                    "generator_version": gen_ver,
                    "pack_version": PACK_VERSION,
                    "seed": int(seed),
                })
                mg.attrs["counts"] = _h5_json({
                    "accepted": len(accepted),
                    "rejected": len(rejected),
                    "rejected_reasons": rejected_reasons,
                    "splits": {p: splits[p]["counts"]
                               for p in SPLIT_PROTOCOLS},
                })

            # ---- sidecar artifacts into the staging dir
            rows = [_index_row(m, splits) for m in accepted]
            lines = [json.dumps(r, sort_keys=True, separators=(",", ":"),
                                allow_nan=False) for r in rows]
            _atomic_write_text(
                staging / "index.jsonl",
                "\n".join(lines) + ("\n" if lines else ""),
            )
            for protocol in SPLIT_PROTOCOLS:
                _atomic_write_json(
                    staging / "splits" / f"{protocol}.json",
                    splits[protocol],
                )
                _atomic_write_json(
                    staging / "meta" / "normalization" / f"{protocol}.json",
                    norms[protocol],
                )
            _atomic_write_json(staging / "meta" / "normalization.json", norm)
            write_schema(staging, accepted, rejected, rejected_reasons, splits,
                         license_str, gen_ver, seed)
            write_datasheet(staging, accepted, rejected, rejected_reasons,
                            splits, norm, license_str, gen_ver,
                            catalog_rows=cat_rows)
            write_readme(staging)
            CAT.write_catalog(staging, cat_rows)

            counts = {
                "accepted": len(accepted),
                "rejected": len(rejected),
                "rejected_reasons": rejected_reasons,
                "malformed": cat_sum["malformed"],
                "splits": {p: splits[p]["counts"] for p in SPLIT_PROTOCOLS},
            }
            h5_summary = {
                "path": "wcc-aero-v1.h5",
                "datasets": {name: str(global_dtypes[name])
                             for name in FIXED_ARRAYS},
                "sample_shapes": {name: list(channel_shape(name))
                                  for name in FIXED_ARRAYS},
                "chunk": "one sample: (1, ...)",
                "compression": {"name": "gzip", "level": 4, "shuffle": True},
                "track_times": False,
                "geometry_arrays": list(GEOMETRY_ARRAYS),
                "index_fields": list(INDEX_FIELDS),
                "split_counts": {s: len(by_split[s]) for s in SPLIT_NAMES},
            }
            man = MAN.build_manifest(
                staging, counts=counts, seed=seed,
                generator_version=gen_ver, license_str=license_str,
                h5_summary=h5_summary, pack_version=PACK_VERSION,
            )
            MAN.write_manifest(staging, man)

            existing = None
            if (out / MAN.MANIFEST_NAME).is_file():
                try:
                    existing = MAN.read_manifest(out)
                except (OSError, ValueError):
                    existing = None
            if (isinstance(existing, dict)
                    and existing.get("pack_id") == man["pack_id"]
                    and MAN.verify_manifest(out, check_frozen=False)["ok"]):
                # identical pack already published — nothing to move, but keep
                # the source root's catalog fresh when --out != --root
                if root.resolve() != out.resolve():
                    CAT.write_catalog(root, cat_rows)
                return {
                    "accepted": len(accepted),
                    "rejected": len(rejected),
                    "malformed": cat_sum["malformed"],
                    "rejected_reasons": rejected_reasons,
                    "splits": {p: splits[p]["counts"]
                               for p in SPLIT_PROTOCOLS},
                    "pack_id": man["pack_id"],
                    "skipped": True,
                    "out": str(out),
                    "h5": str(out / "wcc-aero-v1.h5"),
                }

            # ---- publish: artifacts first, manifest LAST (commit marker).
            # A crash mid-publish leaves the old manifest mismatching the new
            # artifacts, which verify_manifest detects; a repack repairs it.
            for rel in MAN.artifact_paths():
                dst = out / rel
                dst.parent.mkdir(parents=True, exist_ok=True)
                os.replace(staging / rel, dst)
            os.replace(staging / MAN.MANIFEST_NAME,
                       out / MAN.MANIFEST_NAME)
            # A forced repack over a frozen pack drops the stale FROZEN marker
            # (it pinned the previous pack_id/hash). Done after the manifest
            # swap so a crash before this point is still caught by verify.
            frozen_marker = out / MAN.FROZEN_NAME
            if frozen_marker.exists():
                frozen_marker.unlink()
        finally:
            if staging.exists():
                shutil.rmtree(staging, ignore_errors=True)

    if root.resolve() != out.resolve():
        CAT.write_catalog(root, cat_rows)

    return {
        "accepted": len(accepted),
        "rejected": len(rejected),
        "malformed": cat_sum["malformed"],
        "rejected_reasons": rejected_reasons,
        "splits": {p: splits[p]["counts"] for p in SPLIT_PROTOCOLS},
        "pack_id": man["pack_id"],
        "skipped": False,
        "out": str(out),
        "h5": str(out / "wcc-aero-v1.h5"),
    }


# --------------------------------------------------------------- CLI

def main(argv: list[str] | None = None) -> int:
    import argparse

    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--root", default=str(REPO / "data" / "dataset" / "wcc-aero-v1"),
                    help="dataset root containing cases/ (default: repo "
                         "data/dataset/wcc-aero-v1)")
    ap.add_argument("--out", default=None,
                    help="output directory (default: same as --root)")
    ap.add_argument("--seed", type=int, default=0)
    ap.add_argument("--generator-version", default=None)
    ap.add_argument("--license", default="CC-BY-4.0", dest="license_str")
    ap.add_argument("--force", action="store_true",
                    help="repack even if the output directory is FROZEN")
    args = ap.parse_args(argv)
    try:
        summary = write_pack(
            args.root, args.out, seed=args.seed,
            generator_version=args.generator_version,
            license_str=args.license_str,
            force=args.force,
        )
    except PackError as exc:
        print(f"pack: error: {exc}", file=sys.stderr)
        return exc.exit_code
    except (ValueError, RuntimeError) as exc:
        print(f"pack: error: {exc}", file=sys.stderr)
        return 1
    print(f"pack: {summary['accepted']} accepted, {summary['rejected']} rejected"
          + (f" ({summary['rejected_reasons']})" if summary["rejected"] else ""))
    for p, c in summary["splits"].items():
        print(f"  {p}: train={c['train']} val={c['val']} test={c['test']}")
    print(f"  {'unchanged' if summary.get('skipped') else 'wrote'} "
          f"{summary['h5']}  pack_id={summary['pack_id']}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
