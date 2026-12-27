"""Evaluation for WCC-Aero v1 surrogates: per-protocol reports + baselines.

Reports physical dimensionless metrics on the protocol's split with
cluster-bootstrap confidence intervals over ``shape_id`` (samples of one shape
correlate), next to the freestream and train-mean baselines on the same
samples. No metric is reported without the baselines.

CLI::

    py -3 -m ml.evaluate --checkpoint data/experiments/<run>/checkpoints/best.pt \\
        --protocol iid --split test --out data/experiments/<run>/eval/iid.json
"""
from __future__ import annotations

import argparse
import contextlib
import json
import math
import os
import random
import tempfile
from pathlib import Path

import numpy as np

from ml.config import TrainConfig
from ml.losses import compute_losses
from ml.metrics import (
    cluster_bootstrap_ci,
    lawson_agreement,
    pedestrian_metrics,
    sample_ped_from_volume,
    to_jsonable,
    volume_metrics,
)
from ml.normalize import Normalizer

try:
    import torch
    from torch.utils.data import DataLoader
except ImportError:  # pragma: no cover - torch is optional for pure tests
    torch = None
    DataLoader = None


def _require_torch():
    if torch is None:
        raise ImportError("PyTorch is required for ml.evaluate (pip install torch)")
    return torch


# ------------------------------------------------------------ device / amp

def resolve_device(device="auto"):
    """Resolve ``"auto" | "cpu" | "cuda" | "cuda:N"`` (or torch.device)."""
    _require_torch()
    if isinstance(device, torch.device):
        return device
    name = str(device or "auto")
    if name == "auto":
        return torch.device("cuda" if torch.cuda.is_available() else "cpu")
    if name == "cpu":
        return torch.device("cpu")
    if name.startswith("cuda"):
        if not torch.cuda.is_available():
            raise ValueError(f"device {name!r} requested but CUDA is unavailable")
        return torch.device(name)
    raise ValueError(f"unknown device {name!r}")


@contextlib.contextmanager
def amp_context(device, enabled: bool):
    """Autocast context: bf16/fp16 on CUDA when enabled, no-op elsewhere.

    Runs under ``torch.cuda.device(device)`` so a resolved ``cuda:N`` index
    selects the right autocast dtype and device state.
    """
    if torch is None or device.type != "cuda" or not enabled:
        yield
        return
    with torch.cuda.device(device):
        dtype = (torch.bfloat16 if torch.cuda.is_bf16_supported()
                 else torch.float16)
        with torch.autocast("cuda", dtype=dtype):
            yield


# ------------------------------------------------------------ checkpoint

def load_checkpoint(path, map_location="cpu") -> dict:
    _require_torch()
    return torch.load(str(path), map_location=map_location, weights_only=False)


def model_from_checkpoint(ckpt: dict):
    """Rebuild ``(model, TrainConfig)`` from a training checkpoint dict."""
    from ml.model import make_model

    cfg = TrainConfig.from_dict(ckpt["config"])
    model = make_model(cfg)
    state = ckpt.get("model_state")
    if state is None:
        raise ValueError("checkpoint has no model_state")
    model.load_state_dict(state)
    return model, cfg


def normalizer_from_checkpoint(ckpt: dict) -> Normalizer:
    enabled = bool(ckpt.get("normalize_enabled", True))
    norm_raw = ckpt.get("normalization")
    if enabled and norm_raw is None:
        raise ValueError("checkpoint has normalize_enabled=True but no normalization")
    return Normalizer(norm_raw, enabled=enabled)


# ------------------------------------------------------------ helpers

def _nanmean(values) -> float:
    arr = np.asarray([v for v in values], dtype=np.float64)
    arr = arr[np.isfinite(arr)]
    if arr.size == 0:
        return float("nan")
    return float(np.mean(arr))


def _pooled_rel_l2(err2: np.ndarray, t2: np.ndarray) -> float:
    den = math.sqrt(float(np.sum(t2)))
    if den <= 1e-12:
        return float("nan")
    return math.sqrt(float(np.sum(err2))) / den


def _new_pool(n_channels: int) -> dict:
    return {
        "err2": np.zeros(n_channels, dtype=np.float64),
        "t2": np.zeros(n_channels, dtype=np.float64),
    }


def _accumulate_pool(pool: dict, pred, target, mask, n_channels: int):
    p = np.asarray(pred, dtype=np.float64)
    t = np.asarray(target, dtype=np.float64)
    m = np.asarray(mask, dtype=bool)
    for c in range(n_channels):
        d = p[c][m] - t[c][m]
        pool["err2"][c] += float(np.sum(d * d))
        pool["t2"][c] += float(np.sum(t[c][m] * t[c][m]))


def _seed_worker(worker_id: int) -> None:
    """Seed a DataLoader worker's numpy / python RNGs from torch's base seed."""
    seed = int(torch.initial_seed()) % (2 ** 32)
    np.random.seed(seed)
    random.seed(seed)


def make_loader(dataset, batch_size: int, shuffle: bool = False,
                num_workers: int = 0, seed: int = 0):
    _require_torch()
    gen = torch.Generator()
    gen.manual_seed(int(seed))
    nw = int(num_workers)
    return DataLoader(
        dataset, batch_size=int(batch_size), shuffle=shuffle,
        num_workers=nw,
        generator=gen if shuffle else None,
        worker_init_fn=_seed_worker if nw > 0 else None,
    )


def _resolve_max_samples(n_total: int, max_samples) -> int:
    """0/None = all samples; positive caps; negative raises."""
    if max_samples is None:
        return int(n_total)
    m = int(max_samples)
    if m < 0:
        raise ValueError("max_samples must be >= 0 (0 = all samples)")
    return min(m, int(n_total)) if m > 0 else int(n_total)


def _to_device(batch: dict, device) -> dict:
    out = {}
    for k, v in batch.items():
        out[k] = v.to(device) if torch.is_tensor(v) else v
    return out


def _collect(model, dataset, normalizer, cfg, device, *, batch_size=4,
             max_samples=0, num_workers=0, collect_loss=True) -> dict:
    """Run the model over ``dataset`` and collect per-sample + pooled metrics."""
    _require_torch()
    device = resolve_device(device)
    model.eval()
    n_total = _resolve_max_samples(len(dataset), max_samples)
    loader = make_loader(dataset, batch_size, num_workers=num_workers)
    pooled_vol = _new_pool(4)
    pooled_ped = _new_pool(3)
    loss_sums = {k: 0.0 for k in ("total", "data", "grad", "wall", "div", "ped")}
    n_loss = 0
    seen = 0
    per_sample = []
    pred_cats, true_cats = [], []
    with torch.no_grad():
        for batch in loader:
            if seen >= n_total:
                break
            b = int(batch["x"].shape[0])
            take = min(b, n_total - seen)
            if take <= 0:
                break
            if take < b:
                # Truncate a partially-used batch so the forward pass and loss
                # averages cover only the samples actually counted.
                batch = {
                    k: (v[:take] if isinstance(v, (list, tuple))
                        else (v[:take] if torch.is_tensor(v) else v))
                    for k, v in batch.items()
                }
                b = take
            x = batch["x"].to(device)
            ped_z = batch["ped_z_H"].to(device)
            with amp_context(device, cfg.amp):
                out = model(x, ped_z_H=ped_z)
            pred_vol = out["volume"].float()
            pred_ped = out["ped"].float() if out.get("ped") is not None else None
            if collect_loss:
                bdev = _to_device(batch, device)
                losses = compute_losses(
                    pred_vol, pred_ped, bdev, normalizer, cfg
                )
                for k in loss_sums:
                    loss_sums[k] += float(losses[k].detach().cpu()) * b
                n_loss += b
            vol_phys = normalizer.denormalize_y_t(pred_vol).float().cpu().numpy()
            ped_phys = (normalizer.denormalize_ped_t(pred_ped).float().cpu().numpy()
                        if pred_ped is not None else None)

            y_np = batch["y"].numpy()
            mask_np = batch["mask"].numpy() > 0.5
            sdf_np = batch["x"][:, 0].numpy()
            ped_t = torch.cat([batch["ped_velocity"], batch["ped_cp"]], dim=1).numpy()
            ped_m = batch["ped_mask"].numpy() > 0.5
            ped_z_np = batch["ped_z_H"].numpy()
            u_inf = batch["wind_speed"].numpy()

            for i in range(b):
                if seen >= n_total:
                    break
                seen += 1
                vm = volume_metrics(vol_phys[i], y_np[i], mask_np[i], sdf=sdf_np[i])
                _accumulate_pool(pooled_vol, vol_phys[i], y_np[i], mask_np[i], 4)
                if ped_phys is not None:
                    pp = ped_phys[i]
                else:
                    pp = sample_ped_from_volume(vol_phys[i], mask_np[i],
                                                float(ped_z_np[i]))
                pm = pedestrian_metrics(pp, ped_t[i], ped_m[i], float(u_inf[i]))
                _accumulate_pool(pooled_ped, pp, ped_t[i], ped_m[i], 3)
                pred_cats.append(pm.get("lawson_pred"))
                true_cats.append(pm.get("lawson_target"))
                per_sample.append({
                    "sample_id": batch["sample_id"][i],
                    "shape_id": batch["shape_id"][i],
                    "volume": vm,
                    "pedestrian": pm,
                })
    loss = ({k: (loss_sums[k] / n_loss if n_loss else float("nan"))
             for k in loss_sums} if collect_loss else {})
    return {
        "n_samples": seen,
        "per_sample": per_sample,
        "pooled_volume": {
            "velocity_rel_l2": _pooled_rel_l2(pooled_vol["err2"][:3],
                                              pooled_vol["t2"][:3]),
            "cp_rel_l2": _pooled_rel_l2(pooled_vol["err2"][3:],
                                        pooled_vol["t2"][3:]),
        },
        "pooled_ped": {
            "velocity_rel_l2": _pooled_rel_l2(pooled_ped["err2"][:2],
                                              pooled_ped["t2"][:2]),
            "cp_rel_l2": _pooled_rel_l2(pooled_ped["err2"][2:],
                                        pooled_ped["t2"][2:]),
        },
        "lawson_cats": {"pred": pred_cats, "target": true_cats},
        "loss": loss,
    }


def save_inspection_predictions(model, dataset, normalizer, cfg, device,
                                out_dir, max_samples=4) -> list[str]:
    """Write a small fixed set of per-sample predictions for inspection.

    Takes the first ``max_samples`` samples of ``dataset`` (deterministic
    order) and writes ``<out_dir>/<sample_id>.npz`` (physical dimensionless
    ``pred_volume``/``target_volume``, ``pred_ped``/``target_ped``, ``mask``,
    ``ped_mask``) plus ``<out_dir>/index.json``. Returns the saved sample IDs.
    """
    _require_torch()
    device = resolve_device(device)
    out = Path(out_dir)
    out.mkdir(parents=True, exist_ok=True)
    n = _resolve_max_samples(len(dataset), max_samples)
    saved: list[str] = []
    if n <= 0:
        (out / "index.json").write_text(
            json.dumps({"sample_ids": []}, indent=2, sort_keys=True) + "\n",
            encoding="utf-8")
        return saved
    loader = make_loader(dataset, 1)
    model.eval()
    with torch.no_grad():
        for i, batch in enumerate(loader):
            if i >= n:
                break
            x = batch["x"].to(device)
            ped_z = batch["ped_z_H"].to(device)
            with amp_context(device, cfg.amp):
                res = model(x, ped_z_H=ped_z)
            vol = normalizer.denormalize_y_t(
                res["volume"].float()).cpu().numpy()[0].astype(np.float32)
            if res.get("ped") is not None:
                ped = normalizer.denormalize_ped_t(
                    res["ped"].float()).cpu().numpy()[0].astype(np.float32)
            else:
                ped = sample_ped_from_volume(
                    vol, batch["mask"].numpy()[0].astype(bool),
                    float(batch["ped_z_H"][0])).astype(np.float32)
            sid = str(batch["sample_id"][0])
            target_ped = torch.cat(
                [batch["ped_velocity"], batch["ped_cp"]], dim=1
            ).numpy()[0].astype(np.float32)
            np.savez_compressed(
                out / f"{sid}.npz",
                pred_volume=vol,
                target_volume=batch["y"].numpy()[0].astype(np.float32),
                pred_ped=ped,
                target_ped=target_ped,
                mask=batch["mask"].numpy()[0].astype(bool),
                ped_mask=batch["ped_mask"].numpy()[0].astype(bool),
                sample_id=np.array(sid),
            )
            saved.append(sid)
    (out / "index.json").write_text(
        json.dumps({"sample_ids": saved}, indent=2, sort_keys=True) + "\n",
        encoding="utf-8")
    return saved


def validation_metrics(model, dataset, normalizer, cfg, device="cpu",
                       batch_size=None, max_samples=0, num_workers=0) -> dict:
    """Compact validation metrics used for checkpoint selection / early stop.

    Keys: pooled volume ``velocity_rel_l2`` / ``cp_rel_l2``, mean near-wake
    ``wake_velocity_rel_l2``, pooled pedestrian ``ped_velocity_rel_l2``,
    mean ``ped_speed_mae_mps`` / ``ped_p10_abs_error_mps``, ``lawson_exact``
    and the mean loss terms ``loss_total`` ... ``loss_ped``.
    """
    bs = int(batch_size or cfg.batch_size)
    col = _collect(model, dataset, normalizer, cfg, device, batch_size=bs,
                   max_samples=max_samples, num_workers=num_workers)
    per = col["per_sample"]
    wake = [(r["volume"].get("near_wake") or {}).get("velocity_rel_l2")
            for r in per]
    ag = lawson_agreement(col["lawson_cats"]["pred"], col["lawson_cats"]["target"])
    out = {
        "n_samples": col["n_samples"],
        "velocity_rel_l2": col["pooled_volume"]["velocity_rel_l2"],
        "cp_rel_l2": col["pooled_volume"]["cp_rel_l2"],
        "wake_velocity_rel_l2": _nanmean(wake),
        "ped_velocity_rel_l2": col["pooled_ped"]["velocity_rel_l2"],
        "ped_speed_mae_mps": _nanmean(r["pedestrian"]["speed_mae_mps"] for r in per),
        "ped_p10_abs_error_mps": _nanmean(r["pedestrian"]["p10_abs_error_mps"]
                                          for r in per),
        "lawson_exact": ag["exact"],
    }
    for k, v in col["loss"].items():
        out[f"loss_{k}"] = v
    return out


# ------------------------------------------------------------ baselines

def _evaluate_baselines(dataset, h5_path, protocol, n_samples, *,
                        baseline=None, n_boot=1000, seed=0) -> dict:
    from ml.baselines import (
        compute_train_mean_baseline,
        freestream_baseline,
        train_mean_for_speed,
    )

    fs = freestream_baseline()
    tm = baseline if baseline is not None else compute_train_mean_baseline(
        h5_path, protocol)
    n = _resolve_max_samples(len(dataset), n_samples)
    out = {}
    for name in ("freestream", "train_mean"):
        pool = _new_pool(4)
        vol_vel, vol_cp, wake_l, ped_vel, ped_mae, ped_p10 = [], [], [], [], [], []
        shapes = []
        for i in range(n):
            s = dataset[i]
            y = s["y"].numpy()
            mask = s["mask"].numpy() > 0.5
            sdf = s["x"][0].numpy()
            ped_t = np.concatenate([s["ped_velocity"].numpy(),
                                    s["ped_cp"].numpy()], axis=0)
            ped_m = s["ped_mask"].numpy() > 0.5
            u_inf = float(s["wind_speed"])
            if name == "freestream":
                pv, pp = fs["volume"], fs["ped"]
            else:
                fld = train_mean_for_speed(tm, u_inf)
                pv, pp = fld["volume"], fld["ped"]
            vm = volume_metrics(pv, y, mask, sdf=sdf)
            _accumulate_pool(pool, pv, y, mask, 4)
            pm = pedestrian_metrics(pp, ped_t, ped_m, u_inf)
            vol_vel.append(vm["velocity_rel_l2"])
            vol_cp.append(vm["cp_rel_l2"])
            wake_l.append((vm.get("near_wake") or {}).get("velocity_rel_l2"))
            ped_vel.append(pm["velocity_rel_l2"])
            ped_mae.append(pm["speed_mae_mps"])
            ped_p10.append(pm["p10_abs_error_mps"])
            shapes.append(s["shape_id"])
        out[name] = {
            "n_samples": n,
            "volume": {
                "pooled": {
                    "velocity_rel_l2": _pooled_rel_l2(pool["err2"][:3],
                                                      pool["t2"][:3]),
                    "cp_rel_l2": _pooled_rel_l2(pool["err2"][3:],
                                                pool["t2"][3:]),
                },
                "mean": {
                    "velocity_rel_l2": _nanmean(vol_vel),
                    "cp_rel_l2": _nanmean(vol_cp),
                    "near_wake_velocity_rel_l2": _nanmean(wake_l),
                },
                "bootstrap": {
                    "velocity_rel_l2": cluster_bootstrap_ci(
                        shapes, vol_vel, n_boot=n_boot, seed=seed),
                },
            },
            "pedestrian": {
                "mean": {
                    "velocity_rel_l2": _nanmean(ped_vel),
                    "speed_mae_mps": _nanmean(ped_mae),
                    "p10_abs_error_mps": _nanmean(ped_p10),
                },
                "bootstrap": {
                    "velocity_rel_l2": cluster_bootstrap_ci(
                        shapes, ped_vel, n_boot=n_boot, seed=seed),
                    "speed_mae_mps": cluster_bootstrap_ci(
                        shapes, ped_mae, n_boot=n_boot, seed=seed),
                    "p10_abs_error_mps": cluster_bootstrap_ci(
                        shapes, ped_p10, n_boot=n_boot, seed=seed),
                },
            },
        }
    return out


# ------------------------------------------------------------ full report

def evaluate_dataset(model, dataset, normalizer, cfg, device="cpu", *,
                     batch_size=4, include_baselines=True, baseline=None,
                     n_boot=1000, seed=0, max_samples=0, num_workers=0) -> dict:
    """Full evaluation report over ``dataset`` (one protocol/split)."""
    device = resolve_device(device)
    col = _collect(model, dataset, normalizer, cfg, device,
                   batch_size=batch_size, max_samples=max_samples,
                   num_workers=num_workers)
    per = col["per_sample"]
    shapes = [r["shape_id"] for r in per]

    def _vals(getter):
        return [getter(r) for r in per]

    vol_vel = _vals(lambda r: r["volume"]["velocity_rel_l2"])
    vol_cp = _vals(lambda r: r["volume"]["cp_rel_l2"])
    wake = _vals(lambda r: (r["volume"].get("near_wake") or {}).get(
        "velocity_rel_l2"))
    ped_vel = _vals(lambda r: r["pedestrian"]["velocity_rel_l2"])
    ped_cp = _vals(lambda r: r["pedestrian"]["cp_rel_l2"])
    ped_mae = _vals(lambda r: r["pedestrian"]["speed_mae_mps"])
    ped_p10 = _vals(lambda r: r["pedestrian"]["p10_abs_error_mps"])

    def _boot(values):
        return cluster_bootstrap_ci(shapes, values, n_boot=n_boot, seed=seed)

    report = {
        "n_samples": col["n_samples"],
        "volume": {
            "pooled": dict(col["pooled_volume"]),
            "mean": {
                "velocity_rel_l2": _nanmean(vol_vel),
                "cp_rel_l2": _nanmean(vol_cp),
                "near_wake_velocity_rel_l2": _nanmean(wake),
            },
            "bootstrap": {
                "velocity_rel_l2": _boot(vol_vel),
                "cp_rel_l2": _boot(vol_cp),
                "near_wake_velocity_rel_l2": _boot(wake),
            },
        },
        "pedestrian": {
            "pooled": dict(col["pooled_ped"]),
            "mean": {
                "velocity_rel_l2": _nanmean(ped_vel),
                "cp_rel_l2": _nanmean(ped_cp),
                "speed_mae_mps": _nanmean(ped_mae),
                "p10_abs_error_mps": _nanmean(ped_p10),
            },
            "bootstrap": {
                "velocity_rel_l2": _boot(ped_vel),
                "speed_mae_mps": _boot(ped_mae),
                "p10_abs_error_mps": _boot(ped_p10),
            },
        },
        "lawson": lawson_agreement(col["lawson_cats"]["pred"],
                                   col["lawson_cats"]["target"]),
        "loss": col["loss"],
        "per_sample": per,
    }
    if include_baselines:
        report["baselines"] = _evaluate_baselines(
            dataset, dataset.h5_path, dataset.protocol, col["n_samples"],
            baseline=baseline, n_boot=n_boot, seed=seed,
        )
    return report


def evaluate_checkpoint(checkpoint_path, protocol=None, split="test",
                        data_root=None, out_path=None, device="cpu",
                        include_baselines=True, n_boot=1000, seed=0,
                        batch_size=None, max_samples=0) -> dict:
    """Evaluate a saved checkpoint on a protocol/split and optionally write JSON.

    Verifies the dataset pack manifest and that the checkpoint's ``pack_id``
    matches the current pack (frozen-eval discipline); raises ``ValueError``
    otherwise.
    """
    _require_torch()
    from ml.dataset import WccAeroDataset, verify_pack

    ckpt = load_checkpoint(checkpoint_path)
    model, cfg = model_from_checkpoint(ckpt)
    device = resolve_device(device)
    model = model.to(device)
    normalizer = normalizer_from_checkpoint(ckpt)
    protocol = protocol or cfg.protocol
    raw_root = data_root or cfg.data_root
    if not raw_root:
        raise ValueError("no data_root given and checkpoint config has no data_root")
    root = Path(raw_root)
    rep = verify_pack(root)
    if not rep["ok"]:
        raise ValueError("pack manifest verification failed: "
                         + "; ".join(rep["errors"][:5]))
    ckpt_pack = ckpt.get("pack_id")
    if ckpt_pack is None:
        raise ValueError("checkpoint has no pack_id; cannot pin evaluation")
    if rep.get("pack_id") and ckpt_pack != rep["pack_id"]:
        raise ValueError(
            f"checkpoint pack_id {ckpt_pack} != dataset pack_id {rep['pack_id']}"
        )
    h5_path = root / "wcc-aero-v1.h5"
    dataset = WccAeroDataset(h5_path, split=split, protocol=protocol,
                             augment=False, verify=False)
    report = evaluate_dataset(
        model, dataset, normalizer, cfg, device=device,
        batch_size=int(batch_size or cfg.batch_size),
        include_baselines=include_baselines, n_boot=n_boot, seed=seed,
        max_samples=max_samples,
    )
    report = to_jsonable(report)
    report["checkpoint"] = str(checkpoint_path)
    report["protocol"] = protocol
    report["split"] = split
    report["pack_id"] = rep.get("pack_id")
    if out_path:
        out_path = Path(out_path)
        out_path.parent.mkdir(parents=True, exist_ok=True)
        fd, tmp = tempfile.mkstemp(
            dir=str(out_path.parent), prefix=out_path.name + ".",
            suffix=".tmp",
        )
        try:
            with os.fdopen(fd, "w", encoding="utf-8") as fh:
                fh.write(json.dumps(report, indent=2, sort_keys=True) + "\n")
            os.replace(tmp, out_path)
        except BaseException:
            try:
                os.unlink(tmp)
            except OSError:
                pass
            raise
    return report


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description="Evaluate a WCC-Aero v1 checkpoint")
    ap.add_argument("--checkpoint", required=True)
    ap.add_argument("--protocol", default=None)
    ap.add_argument("--split", default="test")
    ap.add_argument("--data-root", default=None)
    ap.add_argument("--out", default=None)
    ap.add_argument("--device", default="cpu")
    ap.add_argument("--no-baselines", action="store_true")
    ap.add_argument("--n-boot", type=int, default=1000)
    ap.add_argument("--seed", type=int, default=0)
    ap.add_argument("--max-samples", type=int, default=0)
    args = ap.parse_args(argv)
    report = evaluate_checkpoint(
        args.checkpoint, protocol=args.protocol, split=args.split,
        data_root=args.data_root, out_path=args.out, device=args.device,
        include_baselines=not args.no_baselines, n_boot=args.n_boot,
        seed=args.seed, max_samples=args.max_samples,
    )
    # print a compact summary (the full report is in the JSON file)
    summary = {k: report[k] for k in
               ("n_samples", "protocol", "split", "pack_id") if k in report}
    for key in ("volume", "pedestrian"):
        if key in report:
            summary[key] = {kk: report[key].get(kk)
                            for kk in ("pooled", "mean") if kk in report[key]}
    if "lawson" in report:
        summary["lawson"] = {k: report["lawson"].get(k)
                             for k in ("n", "exact", "within_one", "kappa")}
    print(json.dumps(summary, indent=2, sort_keys=True))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
