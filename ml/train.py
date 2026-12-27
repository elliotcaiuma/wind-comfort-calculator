"""Training loop for WCC-Aero v1 surrogates.

AdamW + warmup-cosine, gradient clipping, mixed precision on CUDA, validation
per epoch, ``best.pt``/``last.pt`` checkpoints, ``metrics.jsonl`` curve. All
run outputs go under ``<output_dir>/<run_id>/`` (gitignored):

    config.json            resolved TrainConfig (+ device)
    dataset_manifest.json  the pack's manifest.json (pins the pack_id)
    split_manifest.json    splits/<protocol>.json
    normalization.json     train-only stats used (or null if normalize=False)
    metrics.jsonl          one line per epoch: train losses, val metrics, lr
    checkpoints/last.pt    saved every epoch
    checkpoints/best.pt    saved on best (val velocity rel-L2, val Cp rel-L2)
    predictions/           small fixed inspection set (first test samples)
    eval/<protocol>.json   written separately by ml/evaluate.py

Checkpoint selection: lexicographic minimum of (val global velocity rel-L2,
val Cp rel-L2); NaN treated as +inf.

CLI::

    py -3 -m ml.train --config run.json --data-root data/dataset/wcc-aero-v1 \\
        --protocol iid --run-id my-run --set epochs=5 --set max_steps=20
"""
from __future__ import annotations

import argparse
import contextlib
import json
import math
import os
import random
import shutil
import tempfile
from datetime import datetime, timezone
from pathlib import Path

import numpy as np

from ml.config import PROTOCOLS, TrainConfig
from ml.losses import compute_losses
from ml.metrics import to_jsonable
from ml.model import count_parameters, make_model, set_ped_base_affine
from ml.normalize import Normalizer

try:
    import torch
    from torch.utils.data import DataLoader
except ImportError:  # pragma: no cover - torch is optional for pure tests
    torch = None
    DataLoader = None

LOSS_KEYS = ("total", "data", "grad", "wall", "div", "ped")


def _require_torch():
    if torch is None:
        raise ImportError("PyTorch is required for ml.train (pip install torch)")
    return torch


# ------------------------------------------------------------ pure helpers

def set_seed(seed: int) -> None:
    seed = int(seed)
    random.seed(seed)
    np.random.seed(seed)
    if torch is not None:
        torch.manual_seed(seed)
        if torch.cuda.is_available():
            torch.cuda.manual_seed_all(seed)


def warmup_cosine_factor(step: int, total_steps: int,
                         warmup_frac: float = 0.05,
                         min_ratio: float = 0.0) -> float:
    """LR multiplier for a 0-based optimizer ``step``.

    Linear warmup over ``floor(warmup_frac * total_steps)`` steps (at least 1
    if ``warmup_frac > 0``) from ``1/warmup_steps`` to 1, then cosine decay
    from 1 to ``min_ratio`` over the remaining steps.
    """
    total_steps = int(total_steps)
    if total_steps <= 0:
        return 1.0
    step = max(0, int(step))
    if warmup_frac > 0.0:
        warmup_steps = max(1, int(math.floor(float(warmup_frac) * total_steps)))
    else:
        warmup_steps = 0
    if step < warmup_steps:
        return max(float(min_ratio), (step + 1) / float(warmup_steps))
    remaining = max(1, total_steps - warmup_steps)
    progress = min(1.0, max(0.0, (step - warmup_steps) / float(remaining)))
    cosine = 0.5 * (1.0 + math.cos(math.pi * progress))
    return float(min_ratio) + (1.0 - float(min_ratio)) * cosine


def _val_key(vm: dict) -> tuple[float, float]:
    def _num(name):
        v = vm.get(name)
        try:
            f = float(v)
        except (TypeError, ValueError):
            return float("inf")
        return f if math.isfinite(f) else float("inf")
    return (_num("velocity_rel_l2"), _num("cp_rel_l2"))


def _amp_dtype(device, cfg):
    if torch is None or device.type != "cuda" or not cfg.amp:
        return None
    with torch.cuda.device(device):
        return torch.bfloat16 if torch.cuda.is_bf16_supported() else torch.float16


def _make_scaler(device, cfg, amp_dtype):
    if amp_dtype != torch.float16:
        return None
    with torch.cuda.device(device):
        try:
            return torch.amp.GradScaler(str(device), enabled=True)
        except (AttributeError, TypeError):  # pragma: no cover - older torch
            return torch.cuda.amp.GradScaler(enabled=True)


def _atomic_write_text(path, text: str) -> None:
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(
        dir=str(path.parent), prefix=path.name + ".", suffix=".tmp"
    )
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            fh.write(text)
        os.replace(tmp, path)
    except BaseException:
        try:
            os.unlink(tmp)
        except OSError:
            pass
        raise


def _atomic_torch_save(obj, path) -> None:
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(
        dir=str(path.parent), prefix=path.name + ".", suffix=".tmp"
    )
    os.close(fd)
    try:
        torch.save(obj, tmp)
        os.replace(tmp, path)
    except BaseException:
        try:
            os.unlink(tmp)
        except OSError:
            pass
        raise


def _device_ctx(device):
    if torch is not None and device.type == "cuda":
        return torch.cuda.device(device)
    return contextlib.nullcontext()


def _batch_to_device(batch: dict, device) -> dict:
    out = {}
    for k, v in batch.items():
        out[k] = v.to(device) if torch.is_tensor(v) else v
    return out


def _default_run_id(protocol: str) -> str:
    stamp = datetime.now(timezone.utc).strftime("%Y%m%d-%H%M%S")
    return f"wcc-{protocol}-{stamp}"


# ------------------------------------------------------------ training

def train(cfg: TrainConfig) -> dict:
    """Run one training experiment described by ``cfg``; returns a summary."""
    _require_torch()
    from ml.dataset import WccAeroDataset, load_manifest, load_normalization, verify_pack
    from ml.evaluate import (
        amp_context,
        make_loader,
        resolve_device,
        save_inspection_predictions,
        validation_metrics,
    )

    cfg.validate()
    if not cfg.data_root:
        raise ValueError("TrainConfig.data_root is required")
    root = Path(cfg.data_root)
    rep = verify_pack(root)
    if not rep["ok"]:
        raise ValueError("pack manifest verification failed: "
                         + "; ".join(rep["errors"][:5]))
    pack_id = rep.get("pack_id")
    if not pack_id:
        raise ValueError("pack manifest has no pack_id")
    h5_path = root / "wcc-aero-v1.h5"

    norm_raw = load_normalization(root, cfg.protocol) if cfg.normalize else None
    normalizer = Normalizer(norm_raw, enabled=cfg.normalize)

    set_seed(cfg.seed)
    device = resolve_device(cfg.device)

    train_ds = WccAeroDataset(h5_path, split="train", protocol=cfg.protocol,
                              augment=cfg.augment, verify=False)
    val_ds = WccAeroDataset(h5_path, split="val", protocol=cfg.protocol,
                            augment=False, verify=False)
    test_ds = WccAeroDataset(h5_path, split="test", protocol=cfg.protocol,
                             augment=False, verify=False)
    if len(train_ds) == 0:
        raise ValueError(f"protocol {cfg.protocol!r} has no train samples in {root}")

    run_id = cfg.run_id or _default_run_id(cfg.protocol)
    run_dir = Path(cfg.output_dir) / run_id
    ckpt_dir = run_dir / "checkpoints"
    (run_dir / "eval").mkdir(parents=True, exist_ok=True)
    ckpt_dir.mkdir(parents=True, exist_ok=True)

    run_cfg_dict = cfg.to_dict()
    run_cfg_dict["run_id"] = run_id
    run_cfg_dict["data_root"] = str(root)
    run_cfg_dict["device"] = str(device)
    _atomic_write_text(run_dir / "config.json",
                       json.dumps(run_cfg_dict, indent=2, sort_keys=True) + "\n")
    dataset_manifest = json.loads(
        (root / "manifest.json").read_text(encoding="utf-8"))
    _atomic_write_text(run_dir / "dataset_manifest.json",
                       json.dumps(dataset_manifest, indent=2, sort_keys=True)
                       + "\n")
    split_manifest = load_manifest(root, cfg.protocol)
    _atomic_write_text(run_dir / "split_manifest.json",
                       json.dumps(split_manifest, indent=2, sort_keys=True)
                       + "\n")
    _atomic_write_text(run_dir / "normalization.json",
                       json.dumps(norm_raw if cfg.normalize else None,
                                  indent=2, sort_keys=True) + "\n")

    train_loader = make_loader(train_ds, cfg.batch_size, shuffle=True,
                               num_workers=cfg.num_workers, seed=cfg.seed)
    total_steps = (int(cfg.max_steps) if cfg.max_steps > 0
                   else int(cfg.epochs) * len(train_loader))
    min_ratio = float(cfg.lr_min) / float(cfg.lr)

    model = make_model(cfg).to(device)
    if model.ped is not None:
        # Map the volume prediction from volume model space into pedestrian
        # model space before adding the head's residual.
        scale, bias = normalizer.ped_base_affine
        set_ped_base_affine(model.ped, scale, bias)
    optimizer = torch.optim.AdamW(model.parameters(), lr=cfg.lr,
                                  weight_decay=cfg.weight_decay)
    scheduler = torch.optim.lr_scheduler.LambdaLR(
        optimizer,
        lr_lambda=lambda step: warmup_cosine_factor(
            step, total_steps, cfg.warmup_frac, min_ratio),
    )
    amp_dtype = _amp_dtype(device, cfg)
    scaler = _make_scaler(device, cfg, amp_dtype)

    metrics_path = run_dir / "metrics.jsonl"
    # Start a fresh curve: reusing a run_id must not append to an old run's
    # metrics.jsonl.
    metrics_path.write_text("", encoding="utf-8")
    best_key = None
    best_epoch = None
    best_metrics = None
    best_path = ckpt_dir / "best.pt"
    last_path = ckpt_dir / "last.pt"
    since_best = 0
    global_step = 0
    epochs_run = 0
    stop = False

    def _checkpoint(epoch: int, vm: dict) -> dict:
        ckpt = {
            "model_state": model.state_dict(),
            "optimizer_state": optimizer.state_dict(),
            "scheduler_state": scheduler.state_dict(),
            "epoch": epoch,
            "global_step": global_step,
            "config": run_cfg_dict,
            "normalization": norm_raw if cfg.normalize else None,
            "normalize_enabled": bool(cfg.normalize),
            "pack_id": pack_id,
            "split_manifest": split_manifest,
            "metrics": vm,
            "best": {
                "epoch": best_epoch,
                "metrics": best_metrics,
            },
        }
        return ckpt

    for epoch in range(1, int(cfg.epochs) + 1):
        model.train()
        sums = {k: 0.0 for k in LOSS_KEYS}
        n_seen = 0
        for batch in train_loader:
            batch = _batch_to_device(batch, device)
            with amp_context(device, cfg.amp):
                out = model(batch["x"], ped_z_H=batch["ped_z_H"])
            pred_vol = out["volume"].float()
            pred_ped = out["ped"].float() if out.get("ped") is not None else None
            losses = compute_losses(pred_vol, pred_ped, batch, normalizer, cfg)
            loss = losses["total"]
            with _device_ctx(device):
                optimizer.zero_grad(set_to_none=True)
                if scaler is not None and scaler.is_enabled():
                    scaler.scale(loss).backward()
                    if cfg.grad_clip > 0:
                        scaler.unscale_(optimizer)
                        torch.nn.utils.clip_grad_norm_(model.parameters(),
                                                       cfg.grad_clip)
                    scaler.step(optimizer)
                    scaler.update()
                else:
                    loss.backward()
                    if cfg.grad_clip > 0:
                        torch.nn.utils.clip_grad_norm_(model.parameters(),
                                                       cfg.grad_clip)
                    optimizer.step()
                scheduler.step()
            global_step += 1
            b = int(batch["x"].shape[0])
            n_seen += b
            for k in LOSS_KEYS:
                sums[k] += float(losses[k].detach().cpu()) * b
            if cfg.max_steps > 0 and global_step >= int(cfg.max_steps):
                stop = True
                break
        epochs_run = epoch
        train_loss = {k: (sums[k] / n_seen if n_seen else float("nan"))
                      for k in LOSS_KEYS}
        vm = {}
        if len(val_ds) > 0:
            vm = validation_metrics(model, val_ds, normalizer, cfg, device,
                                    batch_size=cfg.batch_size)
        line = {
            "epoch": epoch,
            "step": global_step,
            "lr": float(optimizer.param_groups[0]["lr"]),
            "train": train_loss,
            "val": vm,
        }
        with metrics_path.open("a", encoding="utf-8") as fh:
            fh.write(json.dumps(to_jsonable(line), sort_keys=True) + "\n")

        if vm:
            key = _val_key(vm)
            if best_key is None or key < best_key:
                best_key = key
                best_epoch = epoch
                best_metrics = vm
                since_best = 0
                _atomic_torch_save(_checkpoint(epoch, vm), best_path)
            else:
                since_best += 1
        _atomic_torch_save(_checkpoint(epoch, vm), last_path)

        if (not stop and cfg.early_stop_patience > 0 and vm
                and since_best >= int(cfg.early_stop_patience)):
            break
        if stop:
            break

    # Protocols with no val split (yaw_ood, re_ood) have nothing to select on:
    # publish the final epoch as best.pt so evaluation always has a checkpoint.
    if best_epoch is None and last_path.exists():
        shutil.copyfile(last_path, best_path)
        best_epoch = epochs_run
        best_metrics = {}

    prediction_ids = []
    predictions_dir = run_dir / "predictions"
    if len(test_ds) > 0:
        if best_path.exists():
            ckpt = torch.load(str(best_path), map_location=device,
                              weights_only=False)
            model.load_state_dict(ckpt["model_state"])
        prediction_ids = save_inspection_predictions(
            model, test_ds, normalizer, cfg, device, predictions_dir,
            max_samples=4)

    return {
        "run_id": run_id,
        "run_dir": str(run_dir),
        "pack_id": pack_id,
        "protocol": cfg.protocol,
        "device": str(device),
        "parameters": count_parameters(model),
        "train_samples": len(train_ds),
        "val_samples": len(val_ds),
        "epochs_run": epochs_run,
        "global_step": global_step,
        "best_epoch": best_epoch,
        "best_metrics": best_metrics,
        "best_checkpoint": str(best_path) if best_path.exists() else None,
        "last_checkpoint": str(last_path) if last_path.exists() else None,
        "metrics_path": str(metrics_path),
        "predictions_dir": str(predictions_dir) if prediction_ids else None,
        "prediction_samples": prediction_ids,
    }


# ------------------------------------------------------------ CLI

def _parse_set(raw: str):
    if "=" not in raw:
        raise ValueError(f"--set expects KEY=VALUE, got {raw!r}")
    key, value = raw.split("=", 1)
    key = key.strip()
    value = value.strip()
    if key not in TrainConfig.__dataclass_fields__:
        raise ValueError(f"unknown TrainConfig key {key!r}")
    try:
        parsed = json.loads(value)
    except ValueError:
        parsed = value
    return key, parsed


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description="Train a WCC-Aero v1 surrogate")
    ap.add_argument("--config", default=None,
                    help="JSON file of TrainConfig overrides")
    ap.add_argument("--data-root", default=None)
    ap.add_argument("--protocol", default=None, choices=list(PROTOCOLS))
    ap.add_argument("--run-id", default=None)
    ap.add_argument("--output-dir", default=None)
    ap.add_argument("--set", action="append", default=[], metavar="KEY=VALUE",
                    help="override a TrainConfig field (repeatable)")
    args = ap.parse_args(argv)

    try:
        cfg = TrainConfig()
        if args.config:
            cfg = TrainConfig.load(args.config)
        if args.data_root is not None:
            cfg.data_root = args.data_root
        if args.protocol is not None:
            cfg.protocol = args.protocol
        if args.run_id is not None:
            cfg.run_id = args.run_id
        if args.output_dir is not None:
            cfg.output_dir = args.output_dir
        for item in args.set:
            key, value = _parse_set(item)
            setattr(cfg, key, value)
        summary = train(cfg)
    except (ValueError, FileNotFoundError) as exc:
        print(f"train: error: {exc}")
        return 1
    print(json.dumps(to_jsonable(summary), indent=2, sort_keys=True))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
