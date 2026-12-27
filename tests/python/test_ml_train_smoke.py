"""Torch-gated smoke tests for ml/train.py + ml/evaluate.py.

Training runs a 2-step CPU smoke on the synthetic packed fixture and then
evaluates the saved checkpoint on the test split (with baselines). No real
accuracy claims are made anywhere.
"""
from __future__ import annotations

import json
import math
from pathlib import Path

import numpy as np
import pytest

torch = pytest.importorskip("torch")

from ml.config import TrainConfig  # noqa: E402
from ml.dataset import WccAeroDataset, load_normalization  # noqa: E402
from ml.evaluate import (  # noqa: E402
    _collect,
    _resolve_max_samples,
    evaluate_checkpoint,
    load_checkpoint,
    model_from_checkpoint,
    normalizer_from_checkpoint,
)
from ml.train import _parse_set, main as train_main, train, warmup_cosine_factor  # noqa: E402


# ------------------------------------------------------------ pure helpers

def test_warmup_cosine_factor():
    # warmup_frac=0.1 over 100 steps -> 10 warmup steps
    assert warmup_cosine_factor(0, 100, 0.1, 0.0) == pytest.approx(0.1)
    assert warmup_cosine_factor(9, 100, 0.1, 0.0) == pytest.approx(1.0)
    assert warmup_cosine_factor(10, 100, 0.1, 0.0) == pytest.approx(1.0)
    # end of cosine hits min_ratio
    assert warmup_cosine_factor(100, 100, 0.1, 0.01) == pytest.approx(0.01, abs=1e-9)
    assert warmup_cosine_factor(200, 100, 0.1, 0.01) == pytest.approx(0.01, abs=1e-9)
    # cosine midpoint (step 10 + remaining/2) = half way between 1 and min_ratio
    mid = 10 + 45
    assert warmup_cosine_factor(mid, 100, 0.1, 0.01) == pytest.approx(0.505, abs=1e-6)
    # monotonically non-increasing after warmup
    vals = [warmup_cosine_factor(s, 50, 0.0, 0.0) for s in range(50)]
    assert all(vals[i] >= vals[i + 1] - 1e-12 for i in range(len(vals) - 1))
    # no warmup -> factor 1 at step 0
    assert warmup_cosine_factor(0, 50, 0.0, 0.0) == pytest.approx(1.0)
    # degenerate total steps
    assert warmup_cosine_factor(0, 0, 0.05, 0.0) == 1.0
    # warmup never drops below min_ratio
    assert warmup_cosine_factor(0, 100, 0.5, 0.2) == pytest.approx(0.2)


def test_train_config_roundtrip_and_validation(tmp_path):
    cfg = TrainConfig(run_id="r", base_width=8, levels=2, epochs=3)
    path = tmp_path / "cfg.json"
    cfg.save(path)
    back = TrainConfig.load(path)
    assert back.to_dict() == cfg.to_dict()
    assert back.model_kwargs() == {
        "in_ch": 3, "out_ch": 4, "base_width": 8, "levels": 2,
        "blocks_per_level": 2, "re_film": False, "re_input": True,
        "ped_head": True, "ped_width": 32,
    }
    with pytest.raises(ValueError):
        TrainConfig.from_dict({"not_a_field": 1})
    bad = TrainConfig(protocol="nope")
    with pytest.raises(ValueError):
        bad.validate()
    with pytest.raises(ValueError):
        TrainConfig(in_channels=2).validate()
    with pytest.raises(ValueError):
        TrainConfig(out_channels=5).validate()
    with pytest.raises(ValueError):
        TrainConfig(loss="huber").validate()
    with pytest.raises(ValueError):
        TrainConfig(batch_size=0).validate()
    with pytest.raises(ValueError):
        TrainConfig(lambda_data=-1.0).validate()
    with pytest.raises(ValueError):
        TrainConfig(lr=1e-4, lr_min=2e-4).validate()
    with pytest.raises(ValueError):
        TrainConfig(weight_decay=-1e-5).validate()
    with pytest.raises(ValueError):
        TrainConfig(grad_clip=-0.5).validate()
    with pytest.raises(ValueError):
        TrainConfig(num_workers=-1).validate()
    with pytest.raises(ValueError):
        TrainConfig(seed=True).validate()
    with pytest.raises(ValueError):
        TrainConfig(epochs=1.5).validate()
    assert TrainConfig().validate() is None


def test_parse_set():
    assert _parse_set("epochs=5") == ("epochs", 5)
    assert _parse_set("lr=1e-3") == ("lr", 0.001)
    assert _parse_set("device=cpu") == ("device", "cpu")
    assert _parse_set("normalize=false") == ("normalize", False)
    assert _parse_set("run_id=abc") == ("run_id", "abc")
    with pytest.raises(ValueError):
        _parse_set("epochs")
    with pytest.raises(ValueError):
        _parse_set("nope=1")


def test_train_cli_rejects_unknown_set(tmp_path):
    rc = train_main(["--data-root", str(tmp_path), "--set", "bogus=1"])
    assert rc == 1


# ------------------------------------------------------------ smoke

def _tiny_cfg(data_root, out_dir, **overrides) -> TrainConfig:
    base = dict(
        run_id="smoke",
        data_root=str(data_root),
        protocol="iid",
        output_dir=str(out_dir),
        base_width=4,
        levels=2,
        blocks_per_level=1,
        ped_width=8,
        batch_size=1,
        epochs=1,
        max_steps=2,
        amp=False,
        augment=False,
        num_workers=0,
        device="cpu",
        lr=1e-3,
    )
    base.update(overrides)
    return TrainConfig(**base)


def test_train_smoke_and_checkpoint_reload(packed_dataset, tmp_path):
    cfg = _tiny_cfg(packed_dataset, tmp_path / "runs")
    summary = train(cfg)
    run_dir = Path(summary["run_dir"])
    assert run_dir == tmp_path / "runs" / "smoke"
    assert summary["pack_id"]
    assert summary["global_step"] == 2
    assert summary["epochs_run"] == 1
    assert summary["parameters"] > 0
    assert summary["train_samples"] > 0
    assert summary["val_samples"] > 0
    assert summary["best_checkpoint"] is not None

    for name in ("config.json", "dataset_manifest.json", "split_manifest.json",
                 "normalization.json", "metrics.jsonl"):
        assert (run_dir / name).is_file(), name
    assert (run_dir / "checkpoints" / "last.pt").is_file()
    assert (run_dir / "checkpoints" / "best.pt").is_file()

    saved_cfg = json.loads((run_dir / "config.json").read_text(encoding="utf-8"))
    assert saved_cfg["run_id"] == "smoke"
    assert saved_cfg["base_width"] == 4
    man = json.loads((run_dir / "dataset_manifest.json").read_text(encoding="utf-8"))
    assert man["pack_id"] == summary["pack_id"]

    lines = [json.loads(x) for x in
             (run_dir / "metrics.jsonl").read_text(encoding="utf-8").splitlines()
             if x.strip()]
    assert len(lines) == 1
    line = lines[0]
    assert line["epoch"] == 1 and line["step"] == 2
    assert line["lr"] > 0
    assert math.isfinite(line["train"]["total"])
    val = line["val"]
    for k in ("velocity_rel_l2", "cp_rel_l2", "ped_velocity_rel_l2",
              "ped_speed_mae_mps", "lawson_exact", "loss_total",
              "loss_data", "loss_grad", "loss_wall", "loss_div", "loss_ped"):
        assert k in val, k
    assert val["velocity_rel_l2"] is None or math.isfinite(val["velocity_rel_l2"])

    # reload checkpoint
    ckpt = load_checkpoint(summary["best_checkpoint"])
    for k in ("model_state", "optimizer_state", "scheduler_state", "epoch",
              "global_step", "config", "normalization", "normalize_enabled",
              "pack_id", "split_manifest", "metrics"):
        assert k in ckpt, k
    assert ckpt["pack_id"] == summary["pack_id"]
    assert ckpt["split_manifest"]["protocol"] == "iid"
    assert ckpt["split_manifest"]["counts"] == {
        "train": summary["train_samples"], "val": summary["val_samples"],
        "test": ckpt["split_manifest"]["counts"]["test"],
    }

    # fixed inspection predictions written for the first test samples
    pred_dir = run_dir / "predictions"
    assert pred_dir.is_dir()
    idx = json.loads((pred_dir / "index.json").read_text(encoding="utf-8"))
    assert idx["sample_ids"] == summary["prediction_samples"]
    assert 1 <= len(idx["sample_ids"]) <= 4
    with np.load(pred_dir / f"{idx['sample_ids'][0]}.npz") as z:
        assert z["pred_volume"].shape == (4, 96, 64, 48)
        assert z["target_volume"].shape == (4, 96, 64, 48)
        assert z["pred_ped"].shape == (3, 160, 128)
        assert z["target_ped"].shape == (3, 160, 128)
        assert z["mask"].shape == (96, 64, 48)
        assert z["ped_mask"].shape == (160, 128)
        assert np.isfinite(z["pred_volume"]).all()
    model, loaded_cfg = model_from_checkpoint(ckpt)
    assert loaded_cfg.base_width == 4 and loaded_cfg.levels == 2
    norm = normalizer_from_checkpoint(ckpt)
    assert norm.enabled is True
    from ml.normalize import channel_stats

    raw_norm = load_normalization(packed_dataset, "iid")
    vm, vs = channel_stats(raw_norm, "velocity")
    assert np.allclose(norm.velocity_mean, vm)
    assert np.allclose(norm.velocity_std, vs)
    # reloaded model runs and produces finite outputs
    model.eval()
    with torch.no_grad():
        x = torch.zeros(1, 3, 96, 64, 48)
        x[:, 1] = 1.0
        out = model(x, ped_z_H=torch.tensor([0.075]))
    assert tuple(out["volume"].shape) == (1, 4, 96, 64, 48)
    assert torch.isfinite(out["volume"]).all()


def test_evaluate_checkpoint_report_and_pack_pin(packed_dataset, tmp_path):
    out_dir = tmp_path / "runs"
    cfg = _tiny_cfg(packed_dataset, out_dir, run_id="eval-smoke")
    summary = train(cfg)
    best = summary["best_checkpoint"]
    eval_path = tmp_path / "eval_iid.json"
    report = evaluate_checkpoint(
        best, protocol="iid", split="test", data_root=str(packed_dataset),
        out_path=str(eval_path), device="cpu", include_baselines=True,
        n_boot=10, seed=0, max_samples=2,
    )
    assert report["protocol"] == "iid" and report["split"] == "test"
    assert report["pack_id"] == summary["pack_id"]
    assert report["n_samples"] <= 2 and report["n_samples"] >= 1
    for key in ("volume", "pedestrian", "lawson", "loss", "baselines",
                "per_sample"):
        assert key in report, key
    vol = report["volume"]
    for key in ("velocity_rel_l2", "cp_rel_l2", "near_wake_velocity_rel_l2"):
        assert key in vol["bootstrap"]
        assert "lo" in vol["bootstrap"][key] and "hi" in vol["bootstrap"][key]
    assert "velocity_rel_l2" in vol["pooled"] and "cp_rel_l2" in vol["pooled"]
    ped = report["pedestrian"]
    for key in ("velocity_rel_l2", "speed_mae_mps", "p10_abs_error_mps"):
        assert key in ped["bootstrap"]
        assert key in ped["mean"]
    assert report["lawson"]["n"] >= 1
    assert len(report["lawson"]["confusion"]) == 5
    # baselines present on the same samples
    base = report["baselines"]
    assert base["freestream"]["n_samples"] == report["n_samples"]
    assert base["train_mean"]["n_samples"] == report["n_samples"]
    for name in ("freestream", "train_mean"):
        assert math.isfinite(base[name]["volume"]["pooled"]["velocity_rel_l2"])
        assert math.isfinite(base[name]["pedestrian"]["mean"]["speed_mae_mps"])
    # freestream prediction is constant (1,0,0), Cp=0 -> nonzero error on the fixture
    assert base["freestream"]["volume"]["pooled"]["velocity_rel_l2"] > 0
    assert len(report["per_sample"]) == report["n_samples"]
    # JSON written and sanitized (no NaN tokens)
    raw = eval_path.read_text(encoding="utf-8")
    assert "NaN" not in raw and "Infinity" not in raw
    parsed = json.loads(raw)
    assert parsed["n_samples"] == report["n_samples"]

    # checkpoint pack_id mismatch is refused (frozen-eval discipline)
    ckpt = load_checkpoint(best)
    ckpt["pack_id"] = "0" * 64
    bad_path = tmp_path / "bad.pt"
    torch.save(ckpt, str(bad_path))
    with pytest.raises(ValueError, match="pack_id"):
        evaluate_checkpoint(bad_path, protocol="iid", split="test",
                            data_root=str(packed_dataset), device="cpu",
                            include_baselines=False, max_samples=1, n_boot=1)

    # negative max_samples is rejected, never treated as "all"/0 samples
    with pytest.raises(ValueError, match="max_samples"):
        evaluate_checkpoint(best, protocol="iid", split="test",
                            data_root=str(packed_dataset), device="cpu",
                            include_baselines=False, max_samples=-1, n_boot=1)


def test_train_rejects_missing_pack(tmp_path):
    cfg = _tiny_cfg(tmp_path, tmp_path / "runs")
    with pytest.raises(ValueError, match="manifest"):
        train(cfg)


def test_train_no_val_protocol_still_writes_best(packed_dataset, tmp_path):
    # yaw_ood has no val split; best.pt must still exist (final epoch)
    cfg = _tiny_cfg(packed_dataset, tmp_path / "runs", run_id="yaw",
                    protocol="yaw_ood", max_steps=1)
    summary = train(cfg)
    assert summary["val_samples"] == 0
    assert summary["best_epoch"] == summary["epochs_run"]
    assert summary["best_checkpoint"] is not None
    assert Path(summary["best_checkpoint"]).is_file()
    assert Path(summary["last_checkpoint"]).is_file()
    assert summary["best_metrics"] == {}


def test_train_normalize_false_skips_stats_and_reused_run_id_resets_metrics(
        packed_dataset, tmp_path, monkeypatch):
    import ml.dataset as ml_dataset

    def _boom(*args, **kwargs):
        raise AssertionError(
            "load_normalization must not be called when normalize=False")

    monkeypatch.setattr(ml_dataset, "load_normalization", _boom)
    out = tmp_path / "runs"
    cfg = _tiny_cfg(packed_dataset, out, run_id="reuse", normalize=False)
    summary = train(cfg)
    run_dir = Path(summary["run_dir"])
    saved_cfg = json.loads((run_dir / "config.json").read_text(encoding="utf-8"))
    assert saved_cfg["device"] == "cpu"
    ckpt = load_checkpoint(summary["best_checkpoint"])
    assert ckpt["normalize_enabled"] is False
    assert ckpt["normalization"] is None

    cfg2 = _tiny_cfg(packed_dataset, out, run_id="reuse", normalize=False,
                     max_steps=1)
    train(cfg2)
    lines = [line for line in
             (run_dir / "metrics.jsonl").read_text(encoding="utf-8").splitlines()
             if line.strip()]
    # reused run_id resets metrics.jsonl instead of appending to the old run
    assert len(lines) == 1
    assert json.loads(lines[0])["step"] == 1


def test_resolve_max_samples_and_collect_partial_batch(packed_dataset):
    assert _resolve_max_samples(10, None) == 10
    assert _resolve_max_samples(10, 0) == 10
    assert _resolve_max_samples(10, 4) == 4
    assert _resolve_max_samples(10, 99) == 10
    with pytest.raises(ValueError, match="max_samples"):
        _resolve_max_samples(10, -1)

    from ml.model import make_model
    from ml.normalize import Normalizer

    cfg = _tiny_cfg(packed_dataset, Path("unused"))
    model = make_model(cfg)
    norm = Normalizer(load_normalization(packed_dataset, "iid"), enabled=True)
    ds = WccAeroDataset(Path(packed_dataset) / "wcc-aero-v1.h5",
                        split="train", protocol="iid", augment=False,
                        verify=False)
    assert len(ds) >= 3
    col = _collect(model, ds, norm, cfg, device="cpu", batch_size=2,
                   max_samples=3, collect_loss=True)
    assert col["n_samples"] == 3
    assert len(col["per_sample"]) == 3
    assert all(math.isfinite(v) for v in col["loss"].values())
    # exact batch boundary
    col2 = _collect(model, ds, norm, cfg, device="cpu", batch_size=2,
                    max_samples=2, collect_loss=False)
    assert col2["n_samples"] == 2
    assert col2["loss"] == {}
