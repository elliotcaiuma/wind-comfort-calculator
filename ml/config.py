"""Training / evaluation configuration for WCC-Aero v1 surrogates.

Pure standard-library module (no numpy / torch) so it can be imported by
every layer. Geometry constants mirror `.claude/DATASET-SPEC.md` §3 and
`scripts/dataset/canonical.py`.
"""
from __future__ import annotations

import json
import os
import tempfile
from dataclasses import asdict, dataclass, fields
from pathlib import Path

PROTOCOLS = ("iid", "shape_ood", "yaw_ood", "re_ood")
SPLITS = ("train", "val", "test")

# Canonical grids (H units) — keep in sync with scripts/dataset/canonical.py.
VOLUME_DIMS = (96, 64, 48)
VOLUME_EXTENTS = ((-2.5, 5.0), (-3.0, 3.0), (0.0, 4.0))
PED_DIMS = (160, 128)
PED_EXTENTS = ((-1.5, 4.5), (-2.5, 2.5))
PED_Z_M = 1.5

# Dimensionless channels of the training target `y`.
TARGET_CHANNELS = ("u_x", "u_y", "u_z", "cp")
PED_TARGET_CHANNELS = ("u_x", "u_y", "cp")


def mean_cell_spacing() -> float:
    """Mean canonical volume cell spacing in H units (~0.0851 H)."""
    return sum((hi - lo) / n for (lo, hi), n in
               zip(VOLUME_EXTENTS, VOLUME_DIMS, strict=True)) / 3.0


@dataclass
class TrainConfig:
    """Hyper-parameters for one training run (JSON-serialisable)."""

    run_id: str = ""
    seed: int = 0
    data_root: str = ""
    protocol: str = "iid"
    output_dir: str = "data/experiments"

    # ---- model (ml/model.py: WccAeroNet) ----
    in_channels: int = 3
    out_channels: int = 4
    base_width: int = 16
    levels: int = 3
    blocks_per_level: int = 2
    re_film: bool = False
    re_input: bool = True       # False zeroes the log10Re channel (no-Re ablation)
    ped_head: bool = True
    ped_width: int = 32

    # ---- optimisation (ml/train.py) ----
    batch_size: int = 4
    epochs: int = 200
    lr: float = 3e-4
    lr_min: float = 1e-6
    warmup_frac: float = 0.05
    weight_decay: float = 1e-5
    grad_clip: float = 1.0
    amp: bool = True
    num_workers: int = 0
    early_stop_patience: int = 30
    max_steps: int = 0          # 0 = no step cap (smoke tests set a small cap)
    device: str = "auto"        # "auto" | "cpu" | "cuda" | "cuda:N"

    # ---- data (ml/dataset.py / ml/normalize.py) ----
    augment: bool = True        # lateral mirror augmentation (train only)
    normalize: bool = True      # z-score targets from meta/normalization/<protocol>.json

    # ---- loss (ml/losses.py) ----
    loss: str = "charbonnier"   # "charbonnier" | "mse"
    charbonnier_eps: float = 1e-3
    lambda_data: float = 1.0
    lambda_grad: float = 0.1
    lambda_wall: float = 0.01
    lambda_div: float = 0.01
    lambda_ped: float = 1.0
    wall_band_cells: float = 1.0   # wall no-slip band thickness in mean cell spacings

    # ------------------------------------------------------------ helpers

    def validate(self) -> None:
        """Raise ValueError on invalid values (call before training)."""
        if self.protocol not in PROTOCOLS:
            raise ValueError(f"protocol must be one of {PROTOCOLS}, got {self.protocol!r}")
        if self.loss not in ("charbonnier", "mse"):
            raise ValueError(f"loss must be 'charbonnier' or 'mse', got {self.loss!r}")
        for name in ("seed", "batch_size", "epochs", "base_width", "levels",
                     "blocks_per_level", "ped_width", "num_workers",
                     "early_stop_patience", "max_steps", "in_channels",
                     "out_channels"):
            v = getattr(self, name)
            if isinstance(v, bool) or not isinstance(v, int):
                raise ValueError(f"{name} must be an integer, got {v!r}")
        # The model reads x = [sdf, mask, log10Re] and predicts 4 channels
        # [u_x, u_y, u_z, Cp]; other widths would fail mid-forward.
        if int(self.in_channels) != 3 or int(self.out_channels) != 4:
            raise ValueError("in_channels must be 3 and out_channels must be 4")
        for name in ("batch_size", "epochs", "base_width", "ped_width",
                     "blocks_per_level"):
            if int(getattr(self, name)) < 1:
                raise ValueError(f"{name} must be >= 1")
        if int(self.levels) < 1:
            raise ValueError("levels must be >= 1")
        if self.num_workers < 0:
            raise ValueError("num_workers must be >= 0")
        if self.lr <= 0 or self.lr_min < 0:
            raise ValueError("lr must be > 0 and lr_min >= 0")
        if float(self.lr_min) > float(self.lr):
            raise ValueError("lr_min must be <= lr")
        if float(self.weight_decay) < 0 or float(self.grad_clip) < 0:
            raise ValueError("weight_decay and grad_clip must be >= 0")
        if not (0.0 <= float(self.warmup_frac) < 1.0):
            raise ValueError("warmup_frac must be in [0, 1)")
        if self.max_steps < 0 or self.early_stop_patience < 0:
            raise ValueError("max_steps and early_stop_patience must be >= 0")
        for name in ("lambda_data", "lambda_grad", "lambda_wall",
                     "lambda_div", "lambda_ped"):
            if float(getattr(self, name)) < 0:
                raise ValueError(f"{name} must be >= 0")
        if self.charbonnier_eps <= 0:
            raise ValueError("charbonnier_eps must be > 0")

    def to_dict(self) -> dict:
        return asdict(self)

    @classmethod
    def from_dict(cls, data: dict) -> "TrainConfig":
        data = dict(data)
        known = {f.name for f in fields(cls)}
        unknown = sorted(set(data) - known)
        if unknown:
            raise ValueError(f"unknown TrainConfig keys: {unknown}")
        return cls(**data)

    def save(self, path) -> None:
        path = Path(path)
        path.parent.mkdir(parents=True, exist_ok=True)
        fd, tmp = tempfile.mkstemp(
            dir=str(path.parent), prefix=path.name + ".", suffix=".tmp"
        )
        try:
            with os.fdopen(fd, "w", encoding="utf-8") as fh:
                fh.write(json.dumps(self.to_dict(), indent=2, sort_keys=True)
                         + "\n")
            os.replace(tmp, path)
        except BaseException:
            try:
                os.unlink(tmp)
            except OSError:
                pass
            raise

    @classmethod
    def load(cls, path) -> "TrainConfig":
        return cls.from_dict(json.loads(Path(path).read_text(encoding="utf-8")))

    def model_kwargs(self) -> dict:
        return {
            "in_ch": self.in_channels,
            "out_ch": self.out_channels,
            "base_width": self.base_width,
            "levels": self.levels,
            "blocks_per_level": self.blocks_per_level,
            "re_film": self.re_film,
            "re_input": self.re_input,
            "ped_head": self.ped_head,
            "ped_width": self.ped_width,
        }
