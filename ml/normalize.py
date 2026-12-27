"""Z-score normalization for WCC-Aero v1 targets.

Stats come from `meta/normalization/<protocol>.json` (train-only, valid
voxels for volume fields, `ped_mask` for pedestrian fields). Applied to the
training targets and model outputs (normalized space); inverted before any
metric is reported. Inputs `x = [sdf, mask, log10Re]` are not normalized.

Numpy methods work on unbatched channel-first arrays (`(4, ...)` / `(3, ...)`)
and on batched ones (`(B, 4, ...)` / `(B, 3, ...)`). Torch methods (`*_t`)
expect batched tensors. All methods are identities when `enabled=False`
(the unnormalized ablation) while still exposing the train velocity RMS
scales (`velocity_rms`) used to normalize the gradient-loss channels and
`velocity_scale`/`zero_velocity_norm` mapping model space to physical û.
"""
from __future__ import annotations

from pathlib import Path

import numpy as np

try:
    import torch
except ImportError:  # pragma: no cover - torch is optional for pure tests
    torch = None

Y_CHANNELS = ("velocity", "cp")
PED_CHANNELS = ("ped_velocity", "ped_cp")


def channel_stats(norm: dict, name: str) -> tuple[np.ndarray, np.ndarray]:
    """Return ``(mean, std)`` as 1-D float64 arrays for a normalization channel.

    Scalar channels (JSON number) become length-1 arrays; non-positive or
    non-finite std falls back to 1.0 so normalization can never divide by zero.
    """
    channels = norm.get("channels") if isinstance(norm, dict) else None
    if not isinstance(channels, dict) or name not in channels:
        raise KeyError(f"normalization channel {name!r} missing")
    ch = channels[name]
    mean, std = ch.get("mean"), ch.get("std")
    if mean is None or std is None:
        raise ValueError(f"normalization channel {name!r} has empty stats")
    mean = np.atleast_1d(np.asarray(mean, dtype=np.float64))
    std = np.atleast_1d(np.asarray(std, dtype=np.float64))
    if mean.shape != std.shape:
        raise ValueError(f"normalization channel {name!r} mean/std shape mismatch")
    if not (np.all(np.isfinite(mean)) and np.all(np.isfinite(std))):
        raise ValueError(f"normalization channel {name!r} has non-finite stats")
    std = np.where(std > 1e-12, std, 1.0)
    return mean, std


class Normalizer:
    """Apply / invert train-only z-score normalization for WCC-Aero targets.

    Parameters
    ----------
    norm : dict | None
        Parsed `meta/normalization/<protocol>.json` (or the raw dict embedded
        in a checkpoint). Required when ``enabled=True``; when ``None`` and
        disabled, all stats are identity.
    enabled : bool
        False reproduces the "unnormalized" ablation: apply/invert are
        identities, but the train RMS scales (velocity_std) are still exposed
        for the physics losses.
    """

    def __init__(self, norm: dict | None = None, *, enabled: bool = True):
        if enabled and norm is None:
            raise ValueError("Normalizer(enabled=True) requires normalization stats")
        self.raw = norm
        if norm is not None:
            vm, vs = channel_stats(norm, "velocity")
            cm, cs = channel_stats(norm, "cp")
            pvm, pvs = channel_stats(norm, "ped_velocity")
            pcm, pcs = channel_stats(norm, "ped_cp")
            if vm.shape != (3,) or pvm.shape != (2,):
                raise ValueError("velocity / ped_velocity stats must have 3 / 2 components")
            if cm.shape != (1,) or pcs.shape != (1,):
                raise ValueError("cp / ped_cp stats must be scalar")
            self.velocity_mean, self.velocity_std = vm, vs
            self.cp_mean, self.cp_std = cm, cs
            self.ped_velocity_mean, self.ped_velocity_std = pvm, pvs
            self.ped_cp_mean, self.ped_cp_std = pcm, pcs
        else:
            self.velocity_mean = np.zeros(3)
            self.velocity_std = np.ones(3)
            self.cp_mean = np.zeros(1)
            self.cp_std = np.ones(1)
            self.ped_velocity_mean = np.zeros(2)
            self.ped_velocity_std = np.ones(2)
            self.ped_cp_mean = np.zeros(1)
            self.ped_cp_std = np.ones(1)
        self.enabled = bool(enabled and norm is not None)

    # ------------------------------------------------------------ numpy

    @property
    def velocity_scale(self) -> np.ndarray:
        """Per-component scale that maps the model's velocity space to physical
        dimensionless û: ``u = (pred - zero_velocity_norm) * velocity_scale``.

        The train RMS std when normalization is enabled; ones when disabled
        (the unnormalized ablation stores predictions already in physical û).
        """
        if not self.enabled:
            return np.ones(3, dtype=np.float64)
        return self.velocity_std.copy()

    @property
    def velocity_rms(self) -> np.ndarray:
        """Per-component train RMS scale of û (always the train std)."""
        return self.velocity_std.copy()

    @property
    def ped_base_affine(self) -> tuple[np.ndarray, np.ndarray]:
        """``(scale, bias)`` mapping volume model space to pedestrian model
        space for ``[u_x, u_y, Cp]``:
        ``ped_norm = vol_norm * scale + bias`` (identity when disabled)."""
        if not self.enabled:
            return np.ones(3, dtype=np.float64), np.zeros(3, dtype=np.float64)
        vol_mean = np.concatenate([self.velocity_mean, self.cp_mean])
        vol_std = np.concatenate([self.velocity_std, self.cp_std])
        # pedestrian channels are [u_x, u_y, Cp] = volume channels [0, 1, 3]
        sel = [0, 1, 3]
        ped_mean = np.concatenate([self.ped_velocity_mean, self.ped_cp_mean])
        ped_std = np.concatenate([self.ped_velocity_std, self.ped_cp_std])
        scale = vol_std[sel] / ped_std
        bias = (vol_mean[sel] - ped_mean) / ped_std
        return scale, bias

    @property
    def zero_velocity_norm(self) -> np.ndarray:
        """Model-space value that maps back to physical zero velocity."""
        if not self.enabled:
            return np.zeros(3, dtype=np.float64)
        return -self.velocity_mean / self.velocity_std

    def _y_params(self, arr: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
        mean = np.concatenate([self.velocity_mean, self.cp_mean])
        std = np.concatenate([self.velocity_std, self.cp_std])
        if arr.ndim == 4:
            return mean.reshape(4, 1, 1, 1), std.reshape(4, 1, 1, 1)
        if arr.ndim == 5:
            return mean.reshape(1, 4, 1, 1, 1), std.reshape(1, 4, 1, 1, 1)
        raise ValueError(f"expected y with 4 or 5 dims, got shape {arr.shape}")

    def _ped_params(self, arr: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
        mean = np.concatenate([self.ped_velocity_mean, self.ped_cp_mean])
        std = np.concatenate([self.ped_velocity_std, self.ped_cp_std])
        if arr.ndim == 3:
            return mean.reshape(3, 1, 1), std.reshape(3, 1, 1)
        if arr.ndim == 4:
            return mean.reshape(1, 3, 1, 1), std.reshape(1, 3, 1, 1)
        raise ValueError(f"expected ped array with 3 or 4 dims, got shape {arr.shape}")

    def normalize_y(self, arr: np.ndarray) -> np.ndarray:
        arr = np.asarray(arr)
        if not self.enabled:
            return arr.copy()
        mean, std = self._y_params(arr)
        return ((arr - mean) / std).astype(arr.dtype, copy=False)

    def denormalize_y(self, arr: np.ndarray) -> np.ndarray:
        arr = np.asarray(arr)
        if not self.enabled:
            return arr.copy()
        mean, std = self._y_params(arr)
        return (arr * std + mean).astype(arr.dtype, copy=False)

    def normalize_ped(self, arr: np.ndarray) -> np.ndarray:
        arr = np.asarray(arr)
        if not self.enabled:
            return arr.copy()
        mean, std = self._ped_params(arr)
        return ((arr - mean) / std).astype(arr.dtype, copy=False)

    def denormalize_ped(self, arr: np.ndarray) -> np.ndarray:
        arr = np.asarray(arr)
        if not self.enabled:
            return arr.copy()
        mean, std = self._ped_params(arr)
        return (arr * std + mean).astype(arr.dtype, copy=False)

    # ------------------------------------------------------------ torch

    @staticmethod
    def _require_torch():
        if torch is None:
            raise ImportError("PyTorch is required for Normalizer tensor methods")
        return torch

    def _tensor(self, values: np.ndarray, ref) -> "torch.Tensor":
        return torch.as_tensor(values, dtype=ref.dtype, device=ref.device)

    def _y_t_params(self, ref):
        mean = np.concatenate([self.velocity_mean, self.cp_mean])
        std = np.concatenate([self.velocity_std, self.cp_std])
        mean_t = self._tensor(mean, ref).view(1, 4, 1, 1, 1)
        std_t = self._tensor(std, ref).view(1, 4, 1, 1, 1)
        return mean_t, std_t

    def _ped_t_params(self, ref):
        mean = np.concatenate([self.ped_velocity_mean, self.ped_cp_mean])
        std = np.concatenate([self.ped_velocity_std, self.ped_cp_std])
        mean_t = self._tensor(mean, ref).view(1, 3, 1, 1)
        std_t = self._tensor(std, ref).view(1, 3, 1, 1)
        return mean_t, std_t

    def normalize_y_t(self, t):
        """Normalize batched y (B, 4, ...) tensor."""
        self._require_torch()
        if not self.enabled:
            return t
        if t.ndim != 5:
            raise ValueError(f"expected batched y (B,4,...), got shape {tuple(t.shape)}")
        mean, std = self._y_t_params(t)
        return (t - mean) / std

    def denormalize_y_t(self, t):
        self._require_torch()
        if not self.enabled:
            return t
        if t.ndim != 5:
            raise ValueError(f"expected batched y (B,4,...), got shape {tuple(t.shape)}")
        mean, std = self._y_t_params(t)
        return t * std + mean

    def normalize_ped_t(self, t):
        """Normalize batched ped targets (B, 3, ...) tensor."""
        self._require_torch()
        if not self.enabled:
            return t
        if t.ndim != 4:
            raise ValueError(f"expected batched ped (B,3,...), got shape {tuple(t.shape)}")
        mean, std = self._ped_t_params(t)
        return (t - mean) / std

    def denormalize_ped_t(self, t):
        self._require_torch()
        if not self.enabled:
            return t
        if t.ndim != 4:
            raise ValueError(f"expected batched ped (B,3,...), got shape {tuple(t.shape)}")
        mean, std = self._ped_t_params(t)
        return t * std + mean

    def velocity_scale_t(self, ref):
        """(1, 3, 1, 1, 1) tensor mapping model velocity space to physical û."""
        self._require_torch()
        return self._tensor(self.velocity_scale, ref).view(1, 3, 1, 1, 1)

    def zero_velocity_norm_t(self, ref):
        """(1, 3, 1, 1, 1) normalized-space value equivalent to zero û."""
        self._require_torch()
        return self._tensor(self.zero_velocity_norm, ref).view(1, 3, 1, 1, 1)

    def velocity_rms_t(self, ref):
        """(1, 3, 1, 1, 1) train velocity RMS scales (physics-loss channels)."""
        self._require_torch()
        return self._tensor(self.velocity_rms, ref).view(1, 3, 1, 1, 1)

    # ------------------------------------------------------------ factory

    @classmethod
    def from_json(cls, path, *, enabled: bool = True) -> "Normalizer":
        import json
        return cls(json.loads(Path(path).read_text(encoding="utf-8")),
                   enabled=enabled)
