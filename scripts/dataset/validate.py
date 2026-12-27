#!/usr/bin/env python3
"""Validate a packed WCC-Aero v1 dataset against `DATASET-SPEC.md`.

Checks:
  cases     per-case schema/dtypes/shapes, sample-id content hash, finiteness,
            SDF clip range, mask consistency (mask=0 => fields 0), value
            ranges, QA summary table (accepted/rejected by reason)
  splits    every accepted sample assigned once; protocol invariants (no
            shape_id overlap for iid/shape_ood; yaw_ood azimuth rule; re_ood
            speed rule)
  hdf5      reload smoke: meta attrs, index, split tensor shapes/dtypes,
            sample ordering + content vs NPZ, geometry groups, normalization
            train-only sample count

Exit code 0 iff no errors. Rejected samples are summarized, not errors.
"""
from __future__ import annotations

import argparse
import json
import math
import re
import sys
from pathlib import Path

import numpy as np

REPO = Path(__file__).resolve().parents[2]
if str(REPO / "scripts") not in sys.path:
    sys.path.insert(0, str(REPO / "scripts"))

from dataset import canonical as C  # noqa: E402
from dataset import catalog as CAT  # noqa: E402
from dataset import manifest as MAN  # noqa: E402
from dataset import pack as P  # noqa: E402

DATA_README = REPO / "data" / "dataset" / "README.md"

# Float channels that carry z-score stats in meta/normalization*.json.
NORM_CHANNELS = (
    "sdf", "velocity", "cp", "k", "omega", "ped_velocity", "ped_cp",
)

try:
    import h5py
except ImportError:  # pragma: no cover
    h5py = None

_REQUIRED_META_KEYS = (
    "sample_id", "schema_version", "generator_version", "shape_id",
    "shape_family", "geometry_hash", "azimuth_deg", "elevation_deg",
    "wind_speed_mps", "L_ref_m", "nu_m2ps", "rho_kgm3", "Re", "log10_re",
    "p_ref_kin", "solver", "qa", "grid", "channels", "created", "seed",
)


def _finite_all(arr: np.ndarray) -> bool:
    return bool(np.isfinite(np.asarray(arr, dtype=np.float64)).all())


# --------------------------------------------------------------- cases

def validate_cases(root) -> dict:
    root = Path(root)
    cases = root / "cases"
    report = {
        "cases": 0,
        "accepted": 0,
        "rejected": 0,
        "rejected_reasons": {},
        "accepted_ids": [],
        "errors": [],
        "warnings": [],
    }
    if not cases.is_dir():
        report["errors"].append(f"cases directory not found: {cases}")
        return report

    for jp in sorted(cases.glob("*.json")):
        report["cases"] += 1
        try:
            meta = json.loads(jp.read_text(encoding="utf-8"))
        except Exception as exc:  # noqa: BLE001
            report["errors"].append(f"{jp.name}: invalid JSON ({exc})")
            continue
        if not isinstance(meta, dict):
            report["errors"].append(f"{jp.name}: metadata is not an object")
            continue
        missing = [k for k in _REQUIRED_META_KEYS if k not in meta]
        if missing:
            report["errors"].append(f"{jp.name}: missing metadata keys {missing}")
        if meta.get("schema_version") != C.SCHEMA_VERSION:
            report["errors"].append(
                f"{jp.name}: schema_version {meta.get('schema_version')!r} "
                f"!= {C.SCHEMA_VERSION!r}"
            )
        # sample_id content-hash check
        try:
            core = {k: meta[k] for k in C.SAMPLE_ID_KEYS}
            expect = C.sample_id_for(core)
            sid = meta.get("sample_id")
            if sid != expect or sid != jp.stem:
                report["errors"].append(
                    f"{jp.name}: sample_id mismatch (meta={sid!r}, "
                    f"filename={jp.stem!r}, content_hash={expect!r})"
                )
        except KeyError as exc:
            report["errors"].append(f"{jp.name}: missing sample-id key {exc}")
            sid = None

        qa = meta.get("qa") if isinstance(meta.get("qa"), dict) else {}
        status = qa.get("status")
        if status not in ("accepted", "rejected"):
            report["errors"].append(f"{jp.name}: invalid qa.status {status!r}")
            continue
        accepted = status == "accepted"
        if accepted:
            report["accepted"] += 1
            if sid:
                report["accepted_ids"].append(sid)
        else:
            report["rejected"] += 1
            for reason in qa.get("reasons") or ["unspecified"]:
                report["rejected_reasons"][reason] = (
                    report["rejected_reasons"].get(reason, 0) + 1
                )

        npz = cases / f"{jp.stem}.npz"
        if not npz.exists():
            msg = f"{jp.name}: missing arrays {npz.name}"
            (report["errors"] if accepted else report["warnings"]).append(msg)
            continue
        try:
            with np.load(npz, allow_pickle=False) as z:
                arrays = {k: np.array(z[k]) for k in z.files}
        except Exception as exc:  # noqa: BLE001
            report["errors"].append(f"{jp.name}: cannot read NPZ ({exc})")
            continue

        contract = P.array_contract_errors(arrays)
        for err in contract:
            bucket = report["errors"] if accepted else report["warnings"]
            bucket.append(f"{jp.stem}: {err}")
        if not accepted or contract:
            continue

        # finiteness on every float array
        for name in ("sdf", "velocity", "cp", "k", "omega",
                     "ped_velocity", "ped_cp", "vertices", "surface"):
            if not _finite_all(arrays[name]):
                report["errors"].append(f"{jp.stem}: {name} has non-finite values")

        # SDF clip range
        lo_clip, hi_clip = C.SDF_CLIP
        sdf = np.asarray(arrays["sdf"], dtype=np.float64)
        if sdf.min() < lo_clip - 1e-3 or sdf.max() > hi_clip + 1e-3:
            report["errors"].append(
                f"{jp.stem}: sdf range [{sdf.min():.4g}, {sdf.max():.4g}] "
                f"outside clip {list(C.SDF_CLIP)}"
            )

        # mask consistency: mask == 0 => fields exactly 0
        mask = np.asarray(arrays["mask"], dtype=bool)
        if mask.shape != tuple(C.CANON_DIMS):
            report["errors"].append(f"{jp.stem}: mask shape {mask.shape} bad")
        else:
            solid = ~mask
            if solid.any():
                for name in ("velocity", "cp", "k", "omega"):
                    a = arrays[name]
                    if np.any(a[:, solid] != 0):
                        report["errors"].append(
                            f"{jp.stem}: {name} non-zero where mask=0"
                        )
        pmask = np.asarray(arrays["ped_mask"], dtype=bool)
        if pmask.shape != tuple(C.PED_DIMS):
            report["errors"].append(f"{jp.stem}: ped_mask shape {pmask.shape} bad")
        else:
            psolid = ~pmask
            if psolid.any():
                for name in ("ped_velocity", "ped_cp"):
                    a = arrays[name].reshape(arrays[name].shape[0], -1)
                    if np.any(a[:, psolid.ravel()] != 0):
                        report["errors"].append(
                            f"{jp.stem}: {name} non-zero where ped_mask=0"
                        )

        # value ranges over valid voxels
        if mask.shape == tuple(C.CANON_DIMS) and mask.any():
            vel = np.asarray(arrays["velocity"], dtype=np.float64)
            v = vel[:, mask]
            umag = np.sqrt((v * v).sum(axis=0))
            if float(umag.max()) >= C.QA_MAX_ABS_UHAT:
                report["errors"].append(
                    f"{jp.stem}: max |u_hat| {umag.max():.3g} >= "
                    f"{C.QA_MAX_ABS_UHAT}"
                )
            cp = np.asarray(arrays["cp"], dtype=np.float64).reshape(-1)
            if float(np.abs(cp[mask.ravel()]).max()) >= C.QA_MAX_ABS_CP:
                report["errors"].append(
                    f"{jp.stem}: max |Cp| {np.abs(cp[mask.ravel()]).max():.3g} >= "
                    f"{C.QA_MAX_ABS_CP}"
                )
    return report


# --------------------------------------------------------------- splits

def validate_splits(root, accepted_ids=None) -> dict:
    root = Path(root)
    report = {"protocols": {}, "errors": [], "warnings": []}
    if accepted_ids is None:
        accepted_ids = []
        cases = root / "cases"
        if cases.is_dir():
            for jp in sorted(cases.glob("*.json")):
                try:
                    m = json.loads(jp.read_text(encoding="utf-8"))
                except Exception:  # noqa: BLE001
                    continue
                if (m.get("qa") or {}).get("status") == "accepted":
                    accepted_ids.append(m.get("sample_id", jp.stem))
    accepted_set = set(accepted_ids)

    for protocol in P.SPLIT_PROTOCOLS:
        errors_before = len(report["errors"])
        path = root / "splits" / f"{protocol}.json"
        if not path.exists():
            report["errors"].append(f"splits/{protocol}.json: missing")
            continue
        try:
            man = json.loads(path.read_text(encoding="utf-8"))
        except Exception as exc:  # noqa: BLE001
            report["errors"].append(f"splits/{protocol}.json: invalid JSON ({exc})")
            continue
        if not isinstance(man, dict):
            report["errors"].append(
                f"splits/{protocol}.json: manifest is not a JSON object"
            )
            continue
        if man.get("protocol") != protocol:
            report["errors"].append(
                f"splits/{protocol}.json: protocol field {man.get('protocol')!r}"
            )
        rows = man.get("samples")
        if not isinstance(rows, list):
            report["errors"].append(f"splits/{protocol}.json: samples not a list")
            continue
        by_split: dict[str, list[dict]] = {s: [] for s in P.SPLIT_NAMES}
        seen = set()
        for i, row in enumerate(rows):
            if not isinstance(row, dict):
                report["errors"].append(f"{protocol}[{i}]: row not an object")
                continue
            bad_row = False
            for key in ("sample_id", "shape_id", "shape_family", "Re",
                        "azimuth_deg", "wind_speed_mps", "split"):
                if key not in row:
                    report["errors"].append(f"{protocol}[{i}]: missing {key}")
                    bad_row = True
            for key in ("Re", "azimuth_deg", "wind_speed_mps"):
                if key in row and _as_num(row.get(key)) is None:
                    report["errors"].append(
                        f"{protocol}[{i}]: non-numeric {key} {row.get(key)!r}"
                    )
                    bad_row = True
            split = row.get("split")
            if split not in by_split:
                report["errors"].append(f"{protocol}[{i}]: bad split {split!r}")
                continue
            sid = row.get("sample_id")
            if not isinstance(sid, str) or not sid:
                report["errors"].append(
                    f"{protocol}[{i}]: invalid sample_id {sid!r}"
                )
                bad_row = True
            else:
                if sid in seen:
                    report["errors"].append(
                        f"{protocol}: duplicate sample_id {sid}"
                    )
                seen.add(sid)
                if sid not in accepted_set:
                    report["errors"].append(
                        f"{protocol}: unknown/rejected sample_id {sid}"
                    )
            if not bad_row:
                by_split[split].append(row)

        missing = sorted(accepted_set - seen)
        extra = sorted(seen - accepted_set)
        if missing:
            report["errors"].append(
                f"{protocol}: {len(missing)} accepted samples not in manifest "
                f"(e.g. {missing[0]})"
            )
        if extra:
            report["errors"].append(f"{protocol}: {len(extra)} extra samples")
        counts = {s: len(by_split[s]) for s in P.SPLIT_NAMES}
        if man.get("counts") != counts:
            report["errors"].append(
                f"{protocol}: counts {man.get('counts')} != computed {counts}"
            )

        def shape_set(s: str) -> set:
            return {r.get("shape_id") for r in by_split[s]}

        if protocol in ("iid", "shape_ood"):
            names = list(P.SPLIT_NAMES)
            for a in range(len(names)):
                for b in range(a + 1, len(names)):
                    overlap = shape_set(names[a]) & shape_set(names[b])
                    if overlap:
                        report["errors"].append(
                            f"{protocol}: shape_id overlap between {names[a]} "
                            f"and {names[b]}: {sorted(overlap)[:3]}"
                        )
        elif protocol == "yaw_ood":
            cutoff = P.YAW_OOD_CUTOFF_DEG
            if by_split["val"]:
                report["errors"].append(
                    "yaw_ood: val split must be empty (train/test only)"
                )
            bad_tr = [r["sample_id"] for r in by_split["train"]
                      if float(r["azimuth_deg"]) >= cutoff]
            bad_te = [r["sample_id"] for r in by_split["test"]
                      if float(r["azimuth_deg"]) < cutoff]
            if bad_tr:
                report["errors"].append(
                    f"yaw_ood: {len(bad_tr)} train rows with azimuth >= {cutoff}"
                )
            if bad_te:
                report["errors"].append(
                    f"yaw_ood: {len(bad_te)} test rows with azimuth < {cutoff}"
                )
            tr_keys = {(r["shape_id"], float(r["azimuth_deg"]))
                       for r in by_split["train"]}
            te_keys = {(r["shape_id"], float(r["azimuth_deg"]))
                       for r in by_split["test"]}
            if tr_keys & te_keys:
                report["errors"].append("yaw_ood: test condition seen in train")
        elif protocol == "re_ood":
            if by_split["val"]:
                report["errors"].append(
                    "re_ood: val split must be empty (train/test only)"
                )
            tr_keys = {(r["shape_id"], float(r["wind_speed_mps"]))
                       for r in by_split["train"]}
            te_keys = {(r["shape_id"], float(r["wind_speed_mps"]))
                       for r in by_split["test"]}
            if tr_keys & te_keys:
                report["errors"].append("re_ood: test condition seen in train")
            speeds = sorted({float(r["wind_speed_mps"])
                             for s in P.SPLIT_NAMES for r in by_split[s]})
            if len(speeds) == 0:
                report["errors"].append("re_ood: no samples in manifest")
            elif len(speeds) == 1:
                if by_split["test"]:
                    report["errors"].append(
                        "re_ood: single speed must stay in train, not test"
                    )
            elif len(speeds) == 2:
                tr_sp = {float(r["wind_speed_mps"]) for r in by_split["train"]}
                te_sp = {float(r["wind_speed_mps"]) for r in by_split["test"]}
                if tr_sp & te_sp:
                    report["errors"].append("re_ood: train and test share a speed")
                if tr_sp != {speeds[0]} or te_sp != {speeds[-1]}:
                    report["errors"].append(
                        f"re_ood: 2-speed rule wants train={speeds[0]} "
                        f"test={speeds[-1]}, got train={sorted(tr_sp)} "
                        f"test={sorted(te_sp)}"
                    )
            else:
                extremes = {speeds[0], speeds[-1]}
                tr_sp = {float(r["wind_speed_mps"]) for r in by_split["train"]}
                te_sp = {float(r["wind_speed_mps"]) for r in by_split["test"]}
                if tr_sp & te_sp:
                    report["errors"].append("re_ood: train and test share a speed")
                if tr_sp & extremes:
                    report["errors"].append(
                        "re_ood: train contains an extreme speed"
                    )
                if not te_sp <= extremes:
                    report["errors"].append(
                        "re_ood: test contains a non-extreme speed"
                    )

        report["protocols"][protocol] = {
            "counts": counts,
            "ok": len(report["errors"]) == errors_before,
        }
    return report


# --------------------------------------------------------------- hdf5

def validate_h5(root) -> dict:
    root = Path(root)
    report = {"errors": [], "warnings": [], "counts": {}, "h5": None}
    path = root / "wcc-aero-v1.h5"
    if not path.exists():
        report["errors"].append(f"missing {path}")
        return report
    if h5py is None:
        report["errors"].append("h5py not installed; cannot validate HDF5")
        return report
    report["h5"] = str(path)
    try:
        f = h5py.File(path, "r")
    except Exception as exc:  # noqa: BLE001
        report["errors"].append(f"cannot open HDF5 ({exc})")
        return report
    with f:
        for grp in ("meta", "train", "val", "test", "geometry", "index"):
            if grp not in f:
                report["errors"].append(f"missing group /{grp}")
        if "meta" not in f or "index" not in f:
            return report

        # meta attrs
        for attr in ("schema", "grid", "frame", "normalization", "channels",
                     "license", "generator", "counts"):
            if attr not in f["meta"].attrs:
                report["errors"].append(f"/meta attr missing: {attr}")
        if "schema" in f["meta"].attrs:
            got = f["meta"].attrs["schema"]
            if isinstance(got, bytes):
                got = got.decode()
            if got != C.SCHEMA_VERSION:
                report["errors"].append(
                    f"/meta schema {got!r} != {C.SCHEMA_VERSION!r}"
                )
        norm = None
        if "normalization" in f["meta"].attrs:
            raw = f["meta"].attrs["normalization"]
            if isinstance(raw, bytes):
                raw = raw.decode()
            try:
                norm = json.loads(raw)
                if not isinstance(norm, dict):
                    report["errors"].append(
                        "/meta normalization is not a JSON object"
                    )
                    norm = None
            except Exception as exc:  # noqa: BLE001
                report["errors"].append(f"/meta normalization invalid JSON ({exc})")
        if "channels" in f["meta"].attrs:
            raw = f["meta"].attrs["channels"]
            if isinstance(raw, bytes):
                raw = raw.decode()
            try:
                channels = json.loads(raw)
                names = [c["name"] for c in channels]
                expect = [c["name"] for c in C.CHANNELS]
                if names != expect:
                    report["errors"].append(
                        f"/meta channels order {names} != {expect}"
                    )
            except Exception as exc:  # noqa: BLE001
                report["errors"].append(f"/meta channels invalid ({exc})")

        # index
        idx = f["index"]
        for field in P.INDEX_FIELDS:
            if field not in idx:
                report["errors"].append(f"/index missing {field}")
        if "sample_id" not in idx:
            return report
        raw_ids = idx["sample_id"][:]
        sids = [x.decode() if isinstance(x, (bytes, np.bytes_)) else str(x)
                for x in raw_ids]
        n = len(sids)
        if len(set(sids)) != n:
            report["errors"].append("/index sample_id has duplicates")
        for field in P.INDEX_FIELDS:
            if field in idx and idx[field].shape[0] != n:
                report["errors"].append(
                    f"/index/{field}: length {idx[field].shape[0]} != {n}"
                )
        if "split_iid" in idx:
            split_iid = [
                x.decode() if isinstance(x, (bytes, np.bytes_)) else str(x)
                for x in idx["split_iid"][:]
            ]
            for sp in set(split_iid):
                if sp not in P.SPLIT_NAMES:
                    report["errors"].append(f"/index/split_iid bad value {sp!r}")
        else:
            split_iid = []

        # split groups
        for sp in P.SPLIT_NAMES:
            if sp not in f:
                continue
            grp = f[sp]
            expected = [sids[i] for i in range(n)
                        if i < len(split_iid) and split_iid[i] == sp]
            got_attr = int(grp.attrs.get("n_samples", -1))
            if got_attr != len(expected):
                report["errors"].append(
                    f"/{sp}: n_samples {got_attr} != index count {len(expected)}"
                )
            if "sample_ids" in grp.attrs:
                try:
                    listed = json.loads(grp.attrs["sample_ids"])
                except Exception as exc:  # noqa: BLE001
                    report["errors"].append(
                        f"/{sp}: invalid sample_ids attr ({exc})"
                    )
                    listed = None
                if listed is not None and listed != expected:
                    report["errors"].append(
                        f"/{sp}: sample_ids attr does not match index order"
                    )
            report["counts"][sp] = len(expected)
            if not expected:
                continue
            checked: list[str] = []
            for name in P.FIXED_ARRAYS:
                if name not in grp:
                    report["errors"].append(f"/{sp}/{name}: missing")
                    continue
                ds = grp[name]
                want = (len(expected),) + P.channel_shape(name)
                if tuple(ds.shape) != want:
                    report["errors"].append(
                        f"/{sp}/{name}: shape {tuple(ds.shape)} != {want}"
                    )
                    continue
                if str(ds.dtype) not in P.allowed_dtypes(name):
                    report["errors"].append(
                        f"/{sp}/{name}: dtype {ds.dtype} not allowed"
                    )
                    continue
                checked.append(name)
            # reload check: every packed row matches its per-case NPZ array
            for pos, sid in enumerate(expected):
                npz = root / "cases" / f"{sid}.npz"
                if not npz.exists():
                    report["errors"].append(f"cases/{sid}.npz missing")
                    continue
                with np.load(npz, allow_pickle=False) as z:
                    for name in checked:
                        ds = grp[name]
                        if name not in z.files:
                            report["errors"].append(
                                f"cases/{sid}.npz missing {name}"
                            )
                            continue
                        arr = np.asarray(z[name], dtype=ds.dtype)
                        if not np.array_equal(np.asarray(ds[pos]), arr):
                            report["errors"].append(
                                f"/{sp}/{name}[{pos}] != cases/{sid}.npz"
                            )

        # geometry groups
        if "geometry" in f:
            for sid in sids:
                if sid not in f["geometry"]:
                    report["errors"].append(f"/geometry/{sid} missing")
                    continue
                g = f["geometry"][sid]
                for name in P.GEOMETRY_ARRAYS:
                    if name not in g:
                        report["errors"].append(f"/geometry/{sid}/{name} missing")
                if {"vertices", "faces", "surface"} <= set(g.keys()):
                    if g["vertices"].ndim != 2 or g["vertices"].shape[1] != 3:
                        report["errors"].append(f"/geometry/{sid}/vertices bad shape")
                    if g["faces"].ndim != 2 or g["faces"].shape[1] != 3:
                        report["errors"].append(f"/geometry/{sid}/faces bad shape")
                    if tuple(g["surface"].shape) != (C.SURFACE_POINTS, 6):
                        report["errors"].append(f"/geometry/{sid}/surface bad shape")

        # normalization: train-only sample count + finite stats
        if norm is not None:
            n_train = sum(1 for s in split_iid if s == "train")
            if norm.get("n_samples") != n_train:
                report["errors"].append(
                    f"normalization n_samples {norm.get('n_samples')} != "
                    f"train count {n_train} (stats must be train-only)"
                )
            try:
                vm = norm["channels"]["velocity"]["mean"]
                vals = vm if isinstance(vm, list) else [vm]
                if not all(v is not None and np.isfinite(v) for v in vals):
                    report["errors"].append(
                        "normalization velocity mean not finite"
                    )
            except Exception:  # noqa: BLE001
                report["errors"].append("normalization missing velocity stats")
    return report


# --------------------------------------------------------------- case QA

def _as_num(value):
    """Finite float or None (bools are not numbers here)."""
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    v = float(value)
    return v if math.isfinite(v) else None


def validate_case_qa(root) -> dict:
    """Recompute the §6 QA gate outcomes derivable from metadata/arrays.

    Checks that ``qa.status == "accepted"`` iff ``qa.reasons`` is empty, that
    every reason is a known code, and that each gate derivable from the stored
    metadata/arrays agrees with the recorded reasons. ``solver_incomplete``
    can only be disproved from a recorded non-zero exit code; otherwise the
    sample is listed under ``unverifiable_solver_incomplete`` (never silently
    passed).
    """
    root = Path(root)
    cases = root / "cases"
    report = {
        "checked": 0,
        "errors": [],
        "warnings": [],
        "unverifiable_solver_incomplete": [],
    }
    if not cases.is_dir():
        report["errors"].append(f"cases directory not found: {cases}")
        return report

    for jp in sorted(cases.glob("*.json")):
        stem = jp.stem
        try:
            meta = json.loads(jp.read_text(encoding="utf-8"))
        except Exception:  # noqa: BLE001 - validate_cases reports invalid JSON
            continue
        if not isinstance(meta, dict):
            continue
        qa = meta.get("qa")
        if not isinstance(qa, dict):
            continue
        status = qa.get("status")
        reasons = qa.get("reasons")
        if status not in ("accepted", "rejected"):
            continue
        if not isinstance(reasons, list) or not all(
            isinstance(r, str) for r in reasons
        ):
            report["errors"].append(
                f"{stem}: qa.reasons is not a list of strings"
            )
            continue
        report["checked"] += 1
        reasons_set = set(reasons)
        if len(reasons_set) != len(reasons):
            report["errors"].append(f"{stem}: duplicate qa reason codes")
        unknown = sorted(reasons_set - set(C.QA_REASON_CODES))
        if unknown:
            report["errors"].append(
                f"{stem}: unknown qa reason code(s) {unknown}"
            )
        if (status == "accepted") != (not reasons):
            report["errors"].append(
                f"{stem}: qa.status {status!r} inconsistent with reasons "
                f"{reasons}"
            )

        def expect(code: str, want: bool) -> None:
            if want and code not in reasons_set:
                report["errors"].append(
                    f"{stem}: gate {code!r} violated but reason missing"
                )
            elif not want and code in reasons_set:
                report["errors"].append(
                    f"{stem}: reason {code!r} recorded but gate passes"
                )

        solver = meta.get("solver") if isinstance(meta.get("solver"), dict) \
            else {}
        # solver_incomplete: only a non-zero exit code is recorded evidence
        exit_code = solver.get("exit_code")
        if isinstance(exit_code, int) and not isinstance(exit_code, bool):
            if exit_code != 0:
                if "solver_incomplete" not in reasons_set:
                    report["errors"].append(
                        f"{stem}: solver exit_code={exit_code} but reason "
                        "'solver_incomplete' missing"
                    )
            else:
                report["unverifiable_solver_incomplete"].append(stem)
        else:
            report["unverifiable_solver_incomplete"].append(stem)

        # mesh quality gates
        cells = _as_num(solver.get("cells"))
        if cells is None:
            expect("missing_mesh_quality", True)
            expect("mesh_not_ok", False)
            expect("too_many_cells", False)
        else:
            expect("missing_mesh_quality", False)
            expect("mesh_not_ok", solver.get("mesh_ok") is not True)
            expect("too_many_cells", int(cells) > C.QA_MAX_CELLS)

        # residual gates
        rf = solver.get("residuals_final")
        rf = rf if isinstance(rf, dict) else {}
        ru, rp = _as_num(rf.get("U")), _as_num(rf.get("p"))
        if ru is None or rp is None:
            expect("missing_residuals", True)
            expect("residual_U_high", False)
            expect("residual_p_high", False)
        else:
            expect("missing_residuals", False)
            expect("residual_U_high", not (ru <= C.QA_MAX_RESIDUAL))
            expect("residual_p_high", not (rp <= C.QA_MAX_RESIDUAL))

        # Cd drift gate
        cd_drift = _as_num(solver.get("cd_drift"))
        if cd_drift is None:
            expect("missing_cd_drift", True)
            expect("cd_drift_high", False)
        else:
            expect("missing_cd_drift", False)
            expect("cd_drift_high", not (cd_drift <= C.QA_MAX_CD_DRIFT))

        # array-derived gates (when the NPZ is present and readable)
        npz = cases / f"{stem}.npz"
        if not npz.is_file():
            continue
        try:
            with np.load(npz, allow_pickle=False) as z:
                arrays = {k: np.array(z[k]) for k in z.files}
        except Exception:  # noqa: BLE001 - validate_cases reports this
            continue
        audit = ("sdf", "velocity", "cp", "k", "omega",
                 "ped_velocity", "ped_cp", "vertices", "surface")
        nonfinite = any(
            nm in arrays and not _finite_all(arrays[nm]) for nm in audit
        )
        expect("non_finite_fields", nonfinite)

        mask = np.asarray(arrays.get("mask", np.zeros(0)), dtype=bool)
        if mask.shape != tuple(C.CANON_DIMS):
            continue
        expect(
            "low_valid_fraction",
            not (float(mask.mean()) >= C.QA_MIN_VALID_FRACTION),
        )
        if nonfinite or not mask.any():
            continue
        vel = arrays.get("velocity")
        cp = arrays.get("cp")
        if not isinstance(vel, np.ndarray) or vel.shape != (3, *C.CANON_DIMS):
            continue
        v = np.asarray(vel, dtype=np.float64)[:, mask]
        u_max = float(np.sqrt((v * v).sum(axis=0)).max())
        if u_max >= C.QA_MAX_ABS_UHAT:
            expect("velocity_range", True)
        elif u_max < 0.99 * C.QA_MAX_ABS_UHAT:
            # fp16 cast tolerance: only forbid when comfortably below
            expect("velocity_range", False)
        if not isinstance(cp, np.ndarray) or cp.size != mask.size:
            continue
        c_arr = np.asarray(cp, dtype=np.float64).reshape(-1)
        c_max = float(np.abs(c_arr[mask.ravel()]).max())
        if c_max >= C.QA_MAX_ABS_CP:
            expect("cp_range", True)
        elif c_max < 0.99 * C.QA_MAX_ABS_CP:
            expect("cp_range", False)
    return report


# --------------------------------------------------------------- sidecars

def validate_sidecars(root) -> dict:
    """Check meta/schema.json, normalization files, datasheet and README."""
    root = Path(root)
    report = {"errors": [], "warnings": []}
    errors = report["errors"]

    # schema.json vs canonical channels/grid
    schema = None
    schema_p = root / "meta" / "schema.json"
    if not schema_p.is_file():
        errors.append("meta/schema.json: missing")
    else:
        try:
            schema = json.loads(schema_p.read_text(encoding="utf-8"))
        except Exception as exc:  # noqa: BLE001
            errors.append(f"meta/schema.json: invalid JSON ({exc})")
    if isinstance(schema, dict):
        if schema.get("schema_version") != C.SCHEMA_VERSION:
            errors.append(
                f"meta/schema.json: schema_version "
                f"{schema.get('schema_version')!r} != {C.SCHEMA_VERSION!r}"
            )
        ch = schema.get("channels")
        names = [c.get("name") for c in ch if isinstance(c, dict)] \
            if isinstance(ch, list) else None
        expect_names = [c["name"] for c in C.CHANNELS]
        if names != expect_names:
            errors.append(
                f"meta/schema.json: channels {names} != {expect_names}"
            )
        elif isinstance(ch, list):
            for got, want in zip(ch, C.CHANNELS, strict=True):
                for key in ("group", "dtype"):
                    if got.get(key) != want[key]:
                        errors.append(
                            f"meta/schema.json: channel {want['name']!r} "
                            f"{key} {got.get(key)!r} != {want[key]!r}"
                        )
                got_shape = got.get("shape")
                want_shape = list(want["shape"])
                if not isinstance(got_shape, list) or got_shape != want_shape:
                    errors.append(
                        f"meta/schema.json: channel {want['name']!r} shape "
                        f"{got_shape!r} != {want_shape!r}"
                    )
        grid = schema.get("grid") if isinstance(schema.get("grid"), dict) \
            else {}
        vol = grid.get("volume") if isinstance(grid.get("volume"), dict) \
            else {}
        ped = grid.get("pedestrian") if isinstance(grid.get("pedestrian"),
                                                  dict) else {}
        if vol.get("dims") != list(C.CANON_DIMS):
            errors.append(
                f"meta/schema.json: volume dims {vol.get('dims')} != "
                f"{list(C.CANON_DIMS)}"
            )
        if ped.get("dims") != list(C.PED_DIMS):
            errors.append(
                f"meta/schema.json: pedestrian dims {ped.get('dims')} != "
                f"{list(C.PED_DIMS)}"
            )
        try:
            same_grid = (
                json.dumps(grid, sort_keys=True)
                == json.dumps(P.dataset_grid(), sort_keys=True)
            )
        except Exception:  # noqa: BLE001
            same_grid = False
        if not same_grid:
            errors.append(
                "meta/schema.json: grid block does not match canonical grid"
            )

    # split counts + train IDs (for train-only normalization checks)
    split_counts: dict[str, dict] = {}
    split_train_ids: dict[str, list[str]] = {}
    for protocol in MAN.SPLIT_PROTOCOLS:
        sp = root / "splits" / f"{protocol}.json"
        if not sp.is_file():
            continue
        try:
            man = json.loads(sp.read_text(encoding="utf-8"))
        except Exception:  # noqa: BLE001 - validate_splits reports this
            continue
        if isinstance(man, dict) and isinstance(man.get("counts"), dict):
            split_counts[protocol] = man["counts"]
        rows = man.get("samples") if isinstance(man, dict) else None
        if isinstance(rows, list):
            split_train_ids[protocol] = sorted(
                str(r["sample_id"]) for r in rows
                if isinstance(r, dict) and r.get("split") == "train"
                and "sample_id" in r
            )

    # normalization files: finite stats, protocol tag, train-only n_samples
    norm_files = [("meta/normalization.json", "iid")] + [
        (f"meta/normalization/{p}.json", p) for p in MAN.SPLIT_PROTOCOLS
    ]
    for rel, protocol in norm_files:
        p = root / rel
        if not p.is_file():
            errors.append(f"{rel}: missing")
            continue
        try:
            nrm = json.loads(p.read_text(encoding="utf-8"))
        except Exception as exc:  # noqa: BLE001
            errors.append(f"{rel}: invalid JSON ({exc})")
            continue
        if not isinstance(nrm, dict):
            errors.append(f"{rel}: not a JSON object")
            continue
        if nrm.get("split") != "train":
            errors.append(f"{rel}: split {nrm.get('split')!r} != 'train'")
        if nrm.get("protocol") != protocol:
            errors.append(
                f"{rel}: protocol {nrm.get('protocol')!r} != {protocol!r}"
            )
        channels = nrm.get("channels")
        if not isinstance(channels, dict):
            errors.append(f"{rel}: channels missing")
        else:
            for ch_name in NORM_CHANNELS:
                if ch_name not in channels:
                    errors.append(f"{rel}: channel {ch_name!r} missing")
            def _bad_stats(stats: dict, keys) -> list[str]:
                bad_keys = []
                for key in keys:
                    val = stats.get(key)
                    vals = val if isinstance(val, list) else [val]
                    bad = [
                        v for v in vals
                        if not isinstance(v, (int, float))
                        or isinstance(v, bool)
                        or not math.isfinite(float(v))
                    ]
                    if bad:
                        bad_keys.append(key)
                return bad_keys

            for ch_name, stats in channels.items():
                if not isinstance(stats, dict):
                    errors.append(f"{rel}: {ch_name} stats not an object")
                    continue
                for key in _bad_stats(stats, ("mean", "std", "min", "max")):
                    errors.append(
                        f"{rel}: {ch_name}.{key} has non-finite values"
                    )
            lre = nrm.get("log10_re")
            if not isinstance(lre, dict):
                errors.append(f"{rel}: log10_re stats missing")
            else:
                for key in _bad_stats(lre, ("mean", "std", "min", "max")):
                    errors.append(
                        f"{rel}: log10_re.{key} has non-finite values"
                    )
        if protocol in split_counts and split_counts[protocol].get(
            "train"
        ) is not None:
            want = split_counts[protocol]["train"]
            if nrm.get("n_samples") != want:
                errors.append(
                    f"{rel}: n_samples {nrm.get('n_samples')} != {protocol} "
                    f"train count {want} (stats must be train-only)"
                )
        if protocol in split_train_ids:
            want_ids = split_train_ids[protocol]
            got_ids = nrm.get("sample_ids")
            if not isinstance(got_ids, list):
                errors.append(
                    f"{rel}: sample_ids missing (must list the {protocol} "
                    "train IDs the stats were computed from)"
                )
            elif sorted(str(x) for x in got_ids) != want_ids:
                errors.append(
                    f"{rel}: sample_ids do not match the {protocol} train "
                    "split IDs (stats must be train-only)"
                )

    # index.jsonl rows (accepted set)
    index_rows = None
    idx_path = root / "index.jsonl"
    if not idx_path.is_file():
        errors.append("index.jsonl: missing")
    else:
        try:
            index_rows = [
                json.loads(line) for line in
                idx_path.read_text(encoding="utf-8").splitlines()
                if line.strip()
            ]
        except Exception as exc:  # noqa: BLE001
            errors.append(f"index.jsonl: invalid JSON ({exc})")

    # catalog + datasheet counts vs schema
    cat_rows = None
    cat_p = root / CAT.CATALOG_NAME
    if cat_p.is_file():
        try:
            cat_rows = CAT.read_catalog(root)
        except Exception as exc:  # noqa: BLE001
            errors.append(f"{CAT.CATALOG_NAME}: invalid JSONL ({exc})")
    elif (root / "cases").is_dir():
        cat_rows = CAT.build_catalog(root)
    if cat_rows is not None:
        cs = CAT.summarize_catalog(cat_rows)
        if index_rows is not None and cs["accepted"] != len(index_rows):
            errors.append(
                f"catalog accepted {cs['accepted']} != index.jsonl rows "
                f"{len(index_rows)}"
            )
        if isinstance(schema, dict) and isinstance(schema.get("counts"),
                                                     dict):
            sc = schema["counts"]
            if sc.get("accepted") != cs["accepted"]:
                errors.append(
                    f"meta/schema.json accepted {sc.get('accepted')} != "
                    f"catalog accepted {cs['accepted']}"
                )
            if sc.get("rejected") != cs["rejected"]:
                errors.append(
                    f"meta/schema.json rejected {sc.get('rejected')} != "
                    f"catalog rejected {cs['rejected']}"
                )
            if isinstance(sc.get("splits"), dict):
                for protocol in MAN.SPLIT_PROTOCOLS:
                    if protocol in split_counts and \
                            sc["splits"].get(protocol) != split_counts[protocol]:
                        errors.append(
                            f"meta/schema.json splits[{protocol!r}] "
                            f"{sc['splits'].get(protocol)} != splits/{protocol}"
                            f".json counts {split_counts[protocol]}"
                        )

    # datasheet: present, non-empty, counts match catalog/pack
    ds = root / "meta" / "datasheet.md"
    if not ds.is_file():
        errors.append("meta/datasheet.md: missing")
    else:
        text = ds.read_text(encoding="utf-8")
        if not text.strip():
            errors.append("meta/datasheet.md: empty")
        elif cat_rows is not None:
            cs = CAT.summarize_catalog(cat_rows)
            m_line = re.search(
                r"\*\*Samples:\*\*\s+(\d+)\s+accepted,\s+(\d+)\s+rejected",
                text,
            )
            if not m_line:
                errors.append(
                    "meta/datasheet.md: missing '**Samples:** N accepted, "
                    "M rejected' line"
                )
            else:
                got_acc, got_rej = int(m_line.group(1)), int(m_line.group(2))
                if got_acc != cs["accepted"]:
                    errors.append(
                        f"meta/datasheet.md: accepted count {got_acc} != "
                        f"pack {cs['accepted']}"
                    )
                if got_rej != cs["rejected"]:
                    errors.append(
                        f"meta/datasheet.md: rejected count {got_rej} != "
                        f"pack {cs['rejected']}"
                    )

    # pack README
    readme = root / "README.md"
    if not readme.is_file():
        errors.append("README.md: missing")
    elif not readme.read_text(encoding="utf-8").strip():
        errors.append("README.md: empty")
    return report


# --------------------------------------------------------------- manifest

_INDEX_NUMERIC_MAP = (
    ("Re", "Re"),
    ("log10_re", "log10_re"),
    ("wind_speed_mps", "wind_speed"),
    ("L_ref_m", "L_ref"),
    ("azimuth_deg", "azimuth"),
    ("cd", "cd"),
    ("cl", "cl"),
    ("iterations", "iterations"),
    ("residual_U", "residual_U"),
    ("residual_p", "residual_p"),
    ("cells", "cells"),
)


def _decode_str_col(values) -> list[str]:
    return [
        x.decode() if isinstance(x, (bytes, np.bytes_)) else str(x)
        for x in values
    ]


def _same_num(json_val, h5_val) -> bool:
    if json_val is None:
        return bool(np.isnan(h5_val))
    if isinstance(json_val, bool) or not isinstance(json_val, (int, float)):
        return False
    v = float(json_val)
    if not math.isfinite(v) or not np.isfinite(float(h5_val)):
        return False
    return math.isclose(v, float(h5_val), rel_tol=1e-9, abs_tol=1e-9)


def _compare_index_columns(f, index_rows: list[dict], errors: list[str]):
    """Row-for-row equality between index.jsonl and HDF5 /index columns."""
    idx = f["index"]
    n = len(index_rows)
    for _, hkey in _INDEX_NUMERIC_MAP:
        if hkey in idx and len(idx[hkey]) != n:
            errors.append(
                f"/index/{hkey} length {len(idx[hkey])} != "
                f"index.jsonl rows {n}"
            )
    for hkey in ("seed", "shape_id", "shape_family", "split_iid", "status",
                 "ped_z_H"):
        if hkey in idx and len(idx[hkey]) != n:
            errors.append(
                f"/index/{hkey} length {len(idx[hkey])} != index.jsonl "
                f"rows {n}"
            )
    if "ped_z_H" in idx:
        col = np.asarray(idx["ped_z_H"][:], dtype=np.float64)
        for i, row in enumerate(index_rows):
            if i >= len(col):
                break
            lref = row.get("L_ref_m")
            if (isinstance(lref, bool) or not isinstance(lref, (int, float))
                    or not math.isfinite(float(lref)) or float(lref) <= 0):
                errors.append(
                    f"index.jsonl row {i} ({row.get('sample_id')}): invalid "
                    f"L_ref_m {lref!r} for ped_z_H check"
                )
            elif not _same_num(C.PED_Z_M / float(lref), col[i]):
                errors.append(
                    f"index.jsonl row {i} ({row.get('sample_id')}): "
                    f"PED_Z_M/L_ref_m {C.PED_Z_M / float(lref)!r} != "
                    f"/index/ped_z_H {float(col[i])!r}"
                )
    for jkey, hkey in _INDEX_NUMERIC_MAP:
        if hkey not in idx:
            continue
        col = np.asarray(idx[hkey][:], dtype=np.float64)
        for i, row in enumerate(index_rows):
            if i >= len(col):
                break
            if not _same_num(row.get(jkey), col[i]):
                errors.append(
                    f"index.jsonl row {i} ({row.get('sample_id')}): {jkey} "
                    f"{row.get(jkey)!r} != /index/{hkey} {float(col[i])!r}"
                )
    if "seed" in idx:
        col = np.asarray(idx["seed"][:])
        for i, row in enumerate(index_rows):
            if i >= len(col):
                break
            v = row.get("seed")
            if v is None or isinstance(v, bool) or not isinstance(v, int):
                errors.append(
                    f"index.jsonl row {i} ({row.get('sample_id')}): seed "
                    f"{v!r} != /index/seed {col[i]!r}"
                )
            elif int(v) != int(col[i]):
                errors.append(
                    f"index.jsonl row {i} ({row.get('sample_id')}): seed "
                    f"{v!r} != /index/seed {int(col[i])!r}"
                )
    for jkey, hkey in (("shape_id", "shape_id"),
                       ("shape_family", "shape_family"),
                       ("qa_status", "status")):
        if hkey not in idx:
            continue
        col = _decode_str_col(idx[hkey][:])
        for i, row in enumerate(index_rows):
            if i >= len(col):
                break
            if row.get(jkey) != col[i]:
                errors.append(
                    f"index.jsonl row {i} ({row.get('sample_id')}): {jkey} "
                    f"{row.get(jkey)!r} != /index/{hkey} {col[i]!r}"
                )
    if "split_iid" in idx:
        col = _decode_str_col(idx["split_iid"][:])
        for i, row in enumerate(index_rows):
            if i >= len(col):
                break
            splits = row.get("splits") if isinstance(row.get("splits"),
                                                     dict) else {}
            if splits.get("iid") != col[i]:
                errors.append(
                    f"index.jsonl row {i} ({row.get('sample_id')}): "
                    f"splits.iid {splits.get('iid')!r} != /index/split_iid "
                    f"{col[i]!r}"
                )


def validate_manifest(root) -> dict:
    """Verify manifest checksums + index/geometry/catalog equality."""
    root = Path(root)
    report = {
        "ok": False,
        "pack_id": None,
        "files": 0,
        "errors": [],
        "warnings": [],
    }
    errors = report["errors"]
    rep = MAN.verify_manifest(root)
    report["errors"].extend(rep["errors"])
    report["warnings"].extend(rep["warnings"])
    report["pack_id"] = rep.get("pack_id")
    report["files"] = rep.get("files", 0)

    index_sids = None
    index_rows = None
    idx_path = root / "index.jsonl"
    if not idx_path.is_file():
        errors.append("index.jsonl: missing")
    else:
        try:
            index_rows = [
                json.loads(line) for line in
                idx_path.read_text(encoding="utf-8").splitlines()
                if line.strip()
            ]
            index_sids = [
                r.get("sample_id") for r in index_rows if isinstance(r, dict)
            ]
        except Exception as exc:  # noqa: BLE001
            errors.append(f"index.jsonl: invalid JSON ({exc})")

    catalog_rows = None
    catalog_sids = None
    cat_p = root / CAT.CATALOG_NAME
    if not cat_p.is_file():
        errors.append(f"{CAT.CATALOG_NAME}: missing")
    else:
        try:
            catalog_rows = CAT.read_catalog(root)
            catalog_sids = [
                r.get("sample_id") for r in catalog_rows
                if r.get("qa_status") == "accepted"
            ]
        except Exception as exc:  # noqa: BLE001
            errors.append(f"{CAT.CATALOG_NAME}: invalid JSONL ({exc})")

    if index_sids is not None and catalog_sids is not None:
        if sorted(index_sids) != sorted(catalog_sids):
            missing = sorted(set(catalog_sids) - set(index_sids))
            extra = sorted(set(index_sids) - set(catalog_sids))
            errors.append(
                f"index.jsonl != catalog accepted set (missing={missing[:3]}, "
                f"extra={extra[:3]})"
            )

    man = MAN.read_manifest(root)
    if isinstance(man, dict) and index_sids is not None:
        counts = man.get("counts") if isinstance(man.get("counts"), dict) \
            else {}
        if counts.get("accepted") != len(index_sids):
            errors.append(
                f"manifest counts.accepted {counts.get('accepted')} != "
                f"index rows {len(index_sids)}"
            )
        if catalog_rows is not None:
            cs = CAT.summarize_catalog(catalog_rows)
            if counts.get("rejected") != cs["rejected"]:
                errors.append(
                    f"manifest counts.rejected {counts.get('rejected')} != "
                    f"catalog rejected {cs['rejected']}"
                )
            if counts.get("malformed") != cs["malformed"]:
                errors.append(
                    f"manifest counts.malformed {counts.get('malformed')} != "
                    f"catalog malformed {cs['malformed']}"
                )

    if h5py is None:
        report["warnings"].append(
            "h5py not installed; skipped HDF5 index/geometry equality"
        )
    else:
        h5p = root / "wcc-aero-v1.h5"
        if not h5p.is_file():
            errors.append(f"missing {h5p}")
        else:
            try:
                with h5py.File(h5p, "r") as f:
                    h5_sids = None
                    if "index" in f and "sample_id" in f["index"]:
                        h5_sids = [
                            x.decode() if isinstance(x, (bytes, np.bytes_))
                            else str(x)
                            for x in f["index"]["sample_id"][:]
                        ]
                    else:
                        errors.append("/index/sample_id missing in HDF5")
                    if h5_sids is not None and index_sids is not None \
                            and h5_sids != index_sids:
                        errors.append(
                            "/index/sample_id column != index.jsonl "
                            "order/content"
                        )
                    elif h5_sids is not None and index_rows is not None:
                        _compare_index_columns(f, index_rows, errors)
                    if h5_sids is not None and catalog_sids is not None \
                            and sorted(h5_sids) != sorted(catalog_sids):
                        errors.append(
                            "/index/sample_id != catalog accepted set"
                        )
                    if "geometry" in f and h5_sids is not None:
                        gkeys = set(f["geometry"].keys())
                        if gkeys != set(h5_sids):
                            missing = sorted(set(h5_sids) - gkeys)
                            extra = sorted(gkeys - set(h5_sids))
                            errors.append(
                                f"/geometry keys != accepted IDs "
                                f"(missing={missing[:3]}, extra={extra[:3]})"
                            )
                        allowed_geom = set(P.GEOMETRY_ARRAYS)
                        for sid in gkeys & set(h5_sids):
                            extra = sorted(
                                set(f["geometry"][sid].keys()) - allowed_geom
                            )
                            if extra:
                                errors.append(
                                    f"/geometry/{sid}: unexpected datasets "
                                    f"{extra}"
                                )
                    allowed_root = {
                        "meta", "train", "val", "test", "geometry", "index"
                    }
                    extra_root = sorted(set(f.keys()) - allowed_root)
                    if extra_root:
                        errors.append(
                            f"HDF5 unexpected root members: {extra_root}"
                        )
                    allowed_split = set(P.FIXED_ARRAYS)
                    for sp in P.SPLIT_NAMES:
                        if sp in f:
                            extra = sorted(set(f[sp].keys()) - allowed_split)
                            if extra:
                                errors.append(
                                    f"/{sp}: unexpected datasets {extra}"
                                )
                    if "index" in f:
                        extra = sorted(
                            set(f["index"].keys()) - set(P.INDEX_FIELDS)
                        )
                        if extra:
                            errors.append(
                                f"/index: unexpected datasets {extra}"
                            )
            except Exception as exc:  # noqa: BLE001
                errors.append(f"cannot read HDF5 for equality checks ({exc})")

    report["ok"] = not errors
    return report


# --------------------------------------------------------------- h5 layout

def validate_h5_layout(root) -> dict:
    """Check chunk ``(1, ...)``, gzip 4, shuffle, track_times=False."""
    root = Path(root)
    report = {"errors": [], "warnings": [], "checked": 0}
    path = root / "wcc-aero-v1.h5"
    if not path.is_file():
        report["errors"].append(f"missing {path}")
        return report
    if h5py is None:
        report["errors"].append("h5py not installed; cannot validate layout")
        return report
    try:
        f = h5py.File(path, "r")
    except Exception as exc:  # noqa: BLE001
        report["errors"].append(f"cannot open HDF5 ({exc})")
        return report
    with f:
        def check(ds, name, want_chunks=None, compressed=True):
            report["checked"] += 1
            if want_chunks is not None and \
                    tuple(ds.chunks or ()) != tuple(want_chunks):
                report["errors"].append(
                    f"{name}: chunks {ds.chunks} != {tuple(want_chunks)}"
                )
            if compressed:
                if ds.compression != "gzip":
                    report["errors"].append(
                        f"{name}: compression {ds.compression!r} != 'gzip'"
                    )
                elif ds.compression_opts != 4:
                    report["errors"].append(
                        f"{name}: gzip level {ds.compression_opts} != 4"
                    )
                if not ds.shuffle:
                    report["errors"].append(f"{name}: shuffle not enabled")
            # h5py's get_obj_track_times() reports True on a read handle
            # regardless; the object-header creation time is only non-zero
            # when times are tracked.
            if h5py.h5o.get_info(ds.id).ctime != 0:
                report["errors"].append(
                    f"{name}: track_times is enabled (ctime stored)"
                )

        for sp in P.SPLIT_NAMES:
            if sp not in f:
                continue
            for name in P.FIXED_ARRAYS:
                if name in f[sp]:
                    check(
                        f[sp][name], f"/{sp}/{name}",
                        want_chunks=(1,) + P.channel_shape(name),
                    )
        if "geometry" in f:
            for sid in f["geometry"].keys():
                g = f["geometry"][sid]
                for name in P.GEOMETRY_ARRAYS:
                    if name in g:
                        check(g[name], f"/geometry/{sid}/{name}")
        if "index" in f:
            for name in f["index"].keys():
                check(f["index"][name], f"/index/{name}", compressed=False)
    return report


# --------------------------------------------------------------- loader

def validate_loader_contract(root) -> dict:
    """Reload one sample per iid split through the numpy-only reader."""
    root = Path(root)
    report = {"errors": [], "warnings": [], "checked": []}
    errors = report["errors"]
    h5p = root / "wcc-aero-v1.h5"
    if not h5p.is_file():
        errors.append(f"missing {h5p}")
        return report
    if h5py is None:
        errors.append("h5py not installed; cannot validate loader contract")
        return report
    if str(REPO) not in sys.path:
        sys.path.insert(0, str(REPO))
    try:
        from ml import dataset as D
    except Exception as exc:  # noqa: BLE001
        errors.append(f"cannot import ml.dataset ({exc})")
        return report
    sp_path = root / "splits" / "iid.json"
    if not sp_path.is_file():
        errors.append("splits/iid.json: missing")
        return report
    try:
        man = json.loads(sp_path.read_text(encoding="utf-8"))
    except Exception as exc:  # noqa: BLE001
        errors.append(f"splits/iid.json: invalid JSON ({exc})")
        return report
    by_split: dict[str, list[str]] = {s: [] for s in P.SPLIT_NAMES}
    for row in man.get("samples") or []:
        if isinstance(row, dict) and row.get("split") in by_split \
                and row.get("sample_id"):
            by_split[row["split"]].append(row["sample_id"])
    fields = ("sdf", "mask", "velocity", "cp", "k", "omega",
              "ped_velocity", "ped_cp", "ped_mask",
              "vertices", "faces", "surface")
    for split in P.SPLIT_NAMES:
        if not by_split[split]:
            report["warnings"].append(
                f"no {split} samples in iid split; loader check skipped"
            )
            continue
        sid = by_split[split][0]
        try:
            got = D.read_sample_numpy(h5p, sid)
        except Exception as exc:  # noqa: BLE001
            errors.append(f"read_sample_numpy({sid}): {exc}")
            continue
        npz = root / "cases" / f"{sid}.npz"
        if not npz.is_file():
            errors.append(f"cases/{sid}.npz missing")
            continue
        with np.load(npz, allow_pickle=False) as z:
            for name in fields:
                if name not in got:
                    errors.append(f"loader sample {sid}: missing {name}")
                    continue
                if name not in z.files:
                    errors.append(f"cases/{sid}.npz missing {name}")
                    continue
                arr = np.asarray(got[name])
                ref = np.asarray(z[name]).astype(arr.dtype)
                if not np.array_equal(arr, ref):
                    errors.append(
                        f"loader sample {sid}: {name} != cases/{sid}.npz"
                    )
        report["checked"].append({"split": split, "sample_id": sid})
    return report


def validate_data_readme() -> dict:
    """The tracked dataset guide must exist in the repo."""
    report = {"errors": [], "warnings": [], "path": str(DATA_README)}
    if not DATA_README.is_file():
        report["errors"].append(
            f"data/dataset/README.md missing: {DATA_README}"
        )
    elif not DATA_README.read_text(encoding="utf-8").strip():
        report["errors"].append(f"data/dataset/README.md is empty: {DATA_README}")
    return report


# --------------------------------------------------------------- combine

def validate_all(root, check_h5: bool = True) -> dict:
    cases = validate_cases(root)
    case_qa = validate_case_qa(root)
    splits = validate_splits(root, cases["accepted_ids"])
    if check_h5:
        h5 = validate_h5(root)
        h5_layout = validate_h5_layout(root)
        manifest = validate_manifest(root)
        sidecars = validate_sidecars(root)
        loader = validate_loader_contract(root)
    else:
        h5 = {"errors": [], "warnings": [], "counts": {}, "h5": None}
        h5_layout = {"errors": [], "warnings": [], "checked": 0}
        manifest = {"ok": False, "pack_id": None, "files": 0,
                    "errors": [], "warnings": []}
        sidecars = {"errors": [], "warnings": []}
        loader = {"errors": [], "warnings": [], "checked": []}
    data_readme = validate_data_readme()
    sections = (cases, case_qa, splits, h5, h5_layout, manifest, sidecars,
                loader, data_readme)
    errors = [e for sec in sections for e in sec["errors"]]
    warnings = [w for sec in sections for w in sec["warnings"]]
    return {
        "cases": cases,
        "case_qa": case_qa,
        "splits": splits,
        "h5": h5,
        "h5_layout": h5_layout,
        "manifest": manifest,
        "sidecars": sidecars,
        "loader": loader,
        "data_readme": data_readme,
        "errors": errors,
        "warnings": warnings,
    }


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--root", default=str(REPO / "data" / "dataset" / "wcc-aero-v1"))
    ap.add_argument("--no-h5", action="store_true",
                    help="skip all packed-artifact checks (HDF5, layout, "
                         "manifest, sidecars, loader)")
    args = ap.parse_args(argv)

    rep = validate_all(args.root, check_h5=not args.no_h5)
    c = rep["cases"]
    print(f"cases: {c['cases']} total ({c['accepted']} accepted, "
          f"{c['rejected']} rejected)")
    if c["rejected_reasons"]:
        print("QA rejection reasons:")
        for reason, count in sorted(c["rejected_reasons"].items()):
            print(f"  {reason}: {count}")
    for proto, info in rep["splits"]["protocols"].items():
        cnt = info["counts"]
        print(f"split {proto}: train={cnt['train']} val={cnt['val']} "
              f"test={cnt['test']}" + ("" if info["ok"] else "  [errors]"))
    if rep["h5"]["h5"]:
        cnt = rep["h5"]["counts"]
        print(f"hdf5: train={cnt.get('train', 0)} val={cnt.get('val', 0)} "
              f"test={cnt.get('test', 0)}")
    if rep["manifest"].get("pack_id"):
        print(f"manifest: pack_id {rep['manifest']['pack_id']} "
              f"({rep['manifest']['files']} artifacts)")
    qa = rep["case_qa"]
    if qa["checked"]:
        unv = len(qa["unverifiable_solver_incomplete"])
        print(f"qa: checked {qa['checked']} "
              f"({unv} solver_incomplete unverifiable from metadata)")
    for w in rep["warnings"]:
        print(f"warning: {w}")
    for e in rep["errors"]:
        print(f"error: {e}")
    print(f"{len(rep['errors'])} error(s), {len(rep['warnings'])} warning(s)")
    return 0 if not rep["errors"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
