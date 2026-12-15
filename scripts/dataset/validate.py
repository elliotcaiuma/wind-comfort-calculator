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
import sys
from pathlib import Path

import numpy as np

REPO = Path(__file__).resolve().parents[2]
if str(REPO / "scripts") not in sys.path:
    sys.path.insert(0, str(REPO / "scripts"))

from dataset import canonical as C  # noqa: E402
from dataset import pack as P  # noqa: E402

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
            meta = json.loads(jp.read_text())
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
                    m = json.loads(jp.read_text())
                except Exception:  # noqa: BLE001
                    continue
                if (m.get("qa") or {}).get("status") == "accepted":
                    accepted_ids.append(m.get("sample_id", jp.stem))
    accepted_set = set(accepted_ids)

    for protocol in P.SPLIT_PROTOCOLS:
        path = root / "splits" / f"{protocol}.json"
        if not path.exists():
            report["errors"].append(f"splits/{protocol}.json: missing")
            continue
        try:
            man = json.loads(path.read_text())
        except Exception as exc:  # noqa: BLE001
            report["errors"].append(f"splits/{protocol}.json: invalid JSON ({exc})")
            continue
        if man.get("protocol") != protocol:
            report["errors"].append(
                f"splits/{protocol}.json: protocol field {man.get('protocol')!r}"
            )
        rows = man.get("samples")
        if not isinstance(rows, list):
            report["errors"].append(f"splits/{protocol}.json: samples not a list")
            continue
        errors_before = len(report["errors"])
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
            split = row.get("split")
            if split not in by_split:
                report["errors"].append(f"{protocol}[{i}]: bad split {split!r}")
                continue
            sid = row.get("sample_id")
            if sid in seen:
                report["errors"].append(f"{protocol}: duplicate sample_id {sid}")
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
            tr_keys = {(r["shape_id"], float(r["wind_speed_mps"]))
                       for r in by_split["train"]}
            te_keys = {(r["shape_id"], float(r["wind_speed_mps"]))
                       for r in by_split["test"]}
            if tr_keys & te_keys:
                report["errors"].append("re_ood: test condition seen in train")
            speeds = sorted({float(r["wind_speed_mps"])
                             for s in P.SPLIT_NAMES for r in by_split[s]})
            if len(speeds) == 1:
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
                listed = json.loads(grp.attrs["sample_ids"])
                if listed != expected:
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


# --------------------------------------------------------------- combine

def validate_all(root, check_h5: bool = True) -> dict:
    cases = validate_cases(root)
    splits = validate_splits(root, cases["accepted_ids"])
    h5 = validate_h5(root) if check_h5 else {"errors": [], "warnings": [],
                                             "counts": {}, "h5": None}
    errors = cases["errors"] + splits["errors"] + h5["errors"]
    warnings = cases["warnings"] + splits["warnings"] + h5["warnings"]
    return {
        "cases": cases,
        "splits": splits,
        "h5": h5,
        "errors": errors,
        "warnings": warnings,
    }


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--root", default=str(REPO / "data" / "dataset" / "wcc-aero-v1"))
    ap.add_argument("--no-h5", action="store_true",
                    help="skip the packed HDF5 reload check")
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
    for w in rep["warnings"]:
        print(f"warning: {w}")
    for e in rep["errors"]:
        print(f"error: {e}")
    print(f"{len(rep['errors'])} error(s), {len(rep['warnings'])} warning(s)")
    return 0 if not rep["errors"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
