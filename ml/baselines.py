"""Naive baselines for WCC-Aero v1 evaluation (numpy + h5py).

Every model result is reported next to:
  - freestream: û = (1, 0, 0), Cp = 0 everywhere;
  - train-mean: masked mean target field over the protocol's train split
    (overall and per wind speed).

Baseline predictions are physical dimensionless fields on the canonical grids
(volume ``(4, 96, 64, 48)``, pedestrian ``(3, 160, 128)`` = [ûx, ûy, Cp]).
"""
from __future__ import annotations

import json
from pathlib import Path

import numpy as np

from ml.config import PED_DIMS, VOLUME_DIMS

try:
    import h5py
except ImportError:  # pragma: no cover - h5py is required for the h5 helpers
    h5py = None


def _require_h5py():
    if h5py is None:
        raise ImportError("h5py is required for train-mean baselines")
    return h5py


def freestream_baseline() -> dict:
    """Constant freestream prediction: û = (1, 0, 0), Cp = 0."""
    vol = np.zeros((4,) + tuple(VOLUME_DIMS), dtype=np.float32)
    vol[0] = 1.0
    ped = np.zeros((3,) + tuple(PED_DIMS), dtype=np.float32)
    ped[0] = 1.0
    return {"volume": vol, "ped": ped}


def speed_key(wind_speed: float) -> str:
    # 12 significant digits (vs. %g's 6) so distinct speeds cannot collide.
    return f"{float(wind_speed):.12g}"


def compute_train_mean_baseline(h5_path, protocol: str = "iid") -> dict:
    """Masked mean of the train-split target fields for ``protocol``.

    Returns ``{"protocol", "n_train", "overall": {"volume", "ped"},
    "by_speed": {"5": {"volume", "ped"}, ...}, "speeds": [...]}``.
    Volume fields average only over valid voxels (mask == 1); pedestrian
    fields only over ``ped_mask == 1``.
    """
    h5py = _require_h5py()
    h5_path = Path(h5_path)
    root = h5_path.parent
    man = json.loads((root / "splits" / f"{protocol}.json")
                     .read_text(encoding="utf-8"))
    train_ids = [r["sample_id"] for r in man["samples"]
                 if r["split"] == "train"]
    if not train_ids:
        raise ValueError(f"protocol {protocol!r} has no train samples")
    with h5py.File(h5_path, "r") as f:
        idx = f["index"]
        speeds = idx["wind_speed"][:]
        id_to_pos = {}
        for i, sid in enumerate(idx["sample_id"][:]):
            s = sid.decode() if isinstance(sid, (bytes, np.bytes_)) else str(sid)
            id_to_pos[s] = i
        where = {}
        for g in ("train", "val", "test"):
            if g not in f or "sample_ids" not in f[g].attrs:
                continue
            for row, sid in enumerate(json.loads(f[g].attrs["sample_ids"])):
                where[sid] = (g, row)

        # accumulators
        def _new_acc():
            return {
                "vol_sum": np.zeros((4,) + tuple(VOLUME_DIMS), dtype=np.float64),
                "vol_cnt": np.zeros(tuple(VOLUME_DIMS), dtype=np.float64),
                "ped_sum": np.zeros((3,) + tuple(PED_DIMS), dtype=np.float64),
                "ped_cnt": np.zeros(tuple(PED_DIMS), dtype=np.float64),
                "n": 0,
            }

        overall = _new_acc()
        by_speed: dict[str, dict] = {}
        for sid in train_ids:
            if sid not in where:
                raise KeyError(f"train sample {sid!r} missing from HDF5")
            g, row = where[sid]
            pos = id_to_pos[sid]
            speed = float(speeds[pos])
            key = speed_key(speed)
            acc = by_speed.setdefault(key, _new_acc())
            vol_mask = np.asarray(f[g]["mask"][row]) > 0.5
            ped_mask = np.asarray(f[g]["ped_mask"][row]) > 0.5
            vel = np.asarray(f[g]["velocity"][row], dtype=np.float64)
            cp = np.asarray(f[g]["cp"][row], dtype=np.float64)
            pvel = np.asarray(f[g]["ped_velocity"][row], dtype=np.float64)
            pcp = np.asarray(f[g]["ped_cp"][row], dtype=np.float64)
            for a in (overall, acc):
                for c in range(3):
                    a["vol_sum"][c][vol_mask] += vel[c][vol_mask]
                    a["ped_sum"][c][ped_mask] += (
                        pvel[c][ped_mask] if c < 2 else pcp[0][ped_mask]
                    )
                a["vol_sum"][3][vol_mask] += cp[0][vol_mask]
                a["vol_cnt"][vol_mask] += 1.0
                a["ped_cnt"][ped_mask] += 1.0
                a["n"] += 1

        def _finalize(acc):
            vol = np.zeros((4,) + tuple(VOLUME_DIMS), dtype=np.float32)
            valid = acc["vol_cnt"] > 0
            for c in range(4):
                vol[c][valid] = (acc["vol_sum"][c][valid]
                                 / acc["vol_cnt"][valid])
            ped = np.zeros((3,) + tuple(PED_DIMS), dtype=np.float32)
            pvalid = acc["ped_cnt"] > 0
            for c in range(3):
                ped[c][pvalid] = (acc["ped_sum"][c][pvalid]
                                  / acc["ped_cnt"][pvalid])
            return {"volume": vol, "ped": ped}

        return {
            "protocol": protocol,
            "n_train": len(train_ids),
            "overall": _finalize(overall),
            "by_speed": {k: _finalize(v) for k, v in by_speed.items()},
            "speeds": sorted(float(k) for k in by_speed),
        }


def train_mean_for_speed(baseline: dict, wind_speed: float) -> dict:
    """Pick the per-speed train-mean field, falling back to the overall mean."""
    key = speed_key(wind_speed)
    by_speed = baseline.get("by_speed") or {}
    if key in by_speed:
        return by_speed[key]
    return baseline["overall"]
