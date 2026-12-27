"""WCC-Aero v1 PyTorch Dataset loader (HDF5) + pure numpy helpers.

Importable without PyTorch for the pure parts (mirroring, input assembly,
index reading); `WccAeroDataset` requires torch (see ml/requirements.txt).

A sample returns:
    x            (3, 96, 64, 48) float32  [sdf, mask, log10(Re) broadcast]
    y            (4, 96, 64, 48) float32  [u_x, u_y, u_z, Cp] (dimensionless)
    mask         (96, 64, 48) bool        valid fluid voxels
    ped_velocity (2, 160, 128) float32    pedestrian-plane (u_x, u_y)/U_inf
    ped_cp       (1, 160, 128) float32
    ped_mask     (160, 128) bool
    ped_z_H      scalar float32            pedestrian-plane height 1.5 m in H units
    wind_speed   scalar float32            U_inf (m/s)
    log10_re, sample_id, shape_id
    (k, omega if include_komega=True)

Mirror augmentation (lateral y -> -y): flips the spatial y axis (volume axis
2 of C-order arrays; axis 1 for the 2D masks) and negates the u_y component,
which is a physical symmetry of the canonical frame.
"""
from __future__ import annotations

import json
import os
import sys
from pathlib import Path

import numpy as np

try:
    import h5py
except ImportError:  # pragma: no cover - h5py is required for the HDF5 parts
    h5py = None

try:
    import torch
    from torch.utils.data import Dataset as _TorchDataset
except ImportError:  # pragma: no cover - torch is optional for pure tests
    torch = None
    _TorchDataset = object

VOLUME_FIELDS = ("sdf", "mask", "velocity", "cp")
PED_FIELDS = ("ped_velocity", "ped_cp", "ped_mask")
DEFAULT_H5 = "wcc-aero-v1.h5"


def _decode(value) -> str:
    if isinstance(value, (bytes, np.bytes_)):
        return value.decode("utf-8")
    return str(value)


def _require_h5py():
    if h5py is None:
        raise ImportError(
            "h5py is required to read packed WCC-Aero v1 files "
            "(pip install h5py)"
        )
    return h5py


def read_meta(h5_path) -> dict:
    """Return the /meta attrs of a packed file with JSON attrs parsed."""
    h5py = _require_h5py()
    with h5py.File(h5_path, "r") as f:
        attrs = f["meta"].attrs
        out = {}
        for key in ("schema", "grid", "frame", "normalization", "channels",
                    "generator", "counts"):
            if key in attrs:
                raw = attrs[key]
                if isinstance(raw, bytes):
                    raw = raw.decode("utf-8")
                try:
                    out[key] = json.loads(raw)
                except (TypeError, ValueError):
                    out[key] = raw
        out["license"] = _decode(attrs["license"]) if "license" in attrs else None
    return out


def read_index(h5_path) -> dict[str, np.ndarray]:
    """Read the /index columnar arrays; string columns decoded to str."""
    h5py = _require_h5py()
    with h5py.File(h5_path, "r") as f:
        idx = f["index"]
        out: dict[str, np.ndarray] = {}
        for key in idx.keys():
            ds = idx[key]
            if h5py.check_string_dtype(ds.dtype) is not None:
                out[key] = np.array([_decode(x) for x in ds[:]], dtype=object)
            else:
                out[key] = np.asarray(ds[:])
    return out


def mirror_arrays(arrays: dict) -> dict:
    """Apply the lateral mirror (y -> -y) to a dict of field arrays.

    Volume arrays are (C, nx, ny, nz) or (nx, ny, nz) masks; pedestrian arrays
    are (C, nx, ny) or (nx, ny) masks. Velocity (component index 1 = u_y) is
    negated after the spatial flip. Other keys are copied unchanged.
    """
    out = {}
    for k, v in arrays.items():
        if not isinstance(v, np.ndarray):
            out[k] = v
            continue
        if k == "velocity":
            b = np.flip(v, axis=2).copy()
            b[1] *= -1
            out[k] = b
        elif k in ("sdf", "cp", "k", "omega"):
            out[k] = np.flip(v, axis=2).copy()
        elif k == "mask":
            out[k] = np.flip(v, axis=1).copy()
        elif k == "ped_velocity":
            b = np.flip(v, axis=2).copy()
            b[1] *= -1
            out[k] = b
        elif k == "ped_cp":
            out[k] = np.flip(v, axis=2).copy()
        elif k == "ped_mask":
            out[k] = np.flip(v, axis=1).copy()
        else:
            out[k] = v.copy()
    return out


def build_inputs(sdf: np.ndarray, mask: np.ndarray, log10_re: float) -> np.ndarray:
    """Assemble the (3, nx, ny, nz) float32 input tensor [sdf, mask, log10Re]."""
    sdf = np.asarray(sdf, dtype=np.float32)
    mask = np.asarray(mask, dtype=np.float32)
    if sdf.ndim != 4 or sdf.shape[0] != 1:
        raise ValueError(f"sdf must be (1, nx, ny, nz), got {sdf.shape}")
    if tuple(mask.shape) != tuple(sdf.shape[1:]):
        raise ValueError(f"mask shape {mask.shape} != {sdf.shape[1:]}")
    re = np.full_like(sdf, float(log10_re), dtype=np.float32)
    return np.concatenate([sdf, mask[None, ...], re], axis=0)


def load_manifest(root, protocol: str) -> dict:
    path = Path(root) / "splits" / f"{protocol}.json"
    if not path.exists():
        raise FileNotFoundError(f"split manifest not found: {path}")
    return json.loads(path.read_text(encoding="utf-8"))


def load_normalization(root, protocol: str = "iid") -> dict:
    """Load the train-only normalization stats for a split protocol."""
    if protocol not in ("iid", "shape_ood", "yaw_ood", "re_ood"):
        raise ValueError(f"unknown normalization protocol {protocol!r}")
    root = Path(root)
    path = root / "meta" / "normalization" / f"{protocol}.json"
    if not path.exists() and protocol == "iid":
        path = root / "meta" / "normalization.json"
    if not path.exists():
        raise FileNotFoundError(f"normalization not found: {path}")
    norm = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(norm, dict):
        raise ValueError(f"normalization {path} is not a JSON object")
    if norm.get("protocol") not in (None, protocol):
        raise ValueError(
            f"normalization {path} is for protocol {norm.get('protocol')!r}, "
            f"expected {protocol!r}"
        )
    if "split" in norm and norm["split"] != "train":
        raise ValueError(
            f"normalization {path} must be train-split stats, got "
            f"split={norm['split']!r}"
        )
    if not isinstance(norm.get("channels"), dict):
        raise ValueError(f"normalization {path} missing channels stats")
    return norm


def verify_pack(root) -> dict:
    """Verify a packed dataset directory against ``manifest.json``.

    Returns the ``dataset.manifest.verify_manifest`` report
    (``{"ok": bool, "errors": [...], "pack_id": ...}``).
    """
    root = Path(root)
    scripts = Path(__file__).resolve().parents[1] / "scripts"
    if str(scripts) not in sys.path:
        sys.path.insert(0, str(scripts))
    from dataset import manifest as MAN

    return MAN.verify_manifest(root)


def read_sample_numpy(h5_path, sample_id: str) -> dict:
    """Pure-numpy single-sample reader (no torch): fields + geometry arrays.

    Looks ``sample_id`` up in the ``/train|/val|/test`` sample-id attrs and
    returns its raw arrays keyed like the per-case NPZ (cast to the HDF5
    dataset dtypes, so float16 fields are returned promoted as stored).
    """
    h5py = _require_h5py()
    with h5py.File(h5_path, "r") as f:
        where = None
        for group in ("train", "val", "test"):
            if group not in f or "sample_ids" not in f[group].attrs:
                continue
            listed = [_decode(x) for x in json.loads(f[group].attrs["sample_ids"])]
            if sample_id in listed:
                where = (group, listed.index(sample_id))
                break
        if where is None:
            raise KeyError(f"sample_id {sample_id!r} not in {h5_path}")
        group, row = where
        out: dict = {}
        for name in ("sdf", "mask", "velocity", "cp", "k", "omega"):
            out[name] = np.asarray(f[group][name][row])
        for name in PED_FIELDS:
            out[name] = np.asarray(f[group][name][row])
        if "geometry" in f and sample_id in f["geometry"]:
            g = f["geometry"][sample_id]
            for name in ("vertices", "faces", "surface"):
                if name in g:
                    out[name] = np.asarray(g[name])
        return out


def load_raw_sample(f, group: str, row: int, include_komega: bool = False) -> dict:
    """Load one sample's numpy arrays from an open HDF5 file."""
    arrays = {}
    for name in VOLUME_FIELDS:
        arrays[name] = np.asarray(f[group][name][row], dtype=np.float32)
    for name in PED_FIELDS:
        arrays[name] = np.asarray(f[group][name][row], dtype=np.float32)
    if include_komega:
        for name in ("k", "omega"):
            arrays[name] = np.asarray(f[group][name][row], dtype=np.float32)
    return arrays


class WccAeroDataset(_TorchDataset):
    """PyTorch Dataset over a packed WCC-Aero v1 HDF5 file.

    Parameters
    ----------
    h5_path : str | Path
        Path to `wcc-aero-v1.h5` (sibling of `splits/` and `index.jsonl`).
    split : {"train", "val", "test"}
    protocol : {"iid", "shape_ood", "yaw_ood", "re_ood"}
        Which split manifest selects the sample set. Field tensors always read
        from the iid split groups (/train, /val, /test) by sample_id.
    augment : bool
        Apply the lateral mirror with probability 0.5 per __getitem__.
    include_komega : bool
        Also return `k` and `omega` targets.
    verify : bool
        Verify the sibling ``manifest.json`` (checksums) once on construction
        and raise ``ValueError`` on mismatch. Disable for speed on trusted
        local experiments.
    """

    def __init__(self, h5_path, split: str = "train", protocol: str = "iid",
                 augment: bool = False, include_komega: bool = False,
                 verify: bool = True):
        _require_h5py()
        if torch is None:
            raise ImportError(
                "PyTorch is required for WccAeroDataset; install "
                "ml/requirements.txt (the pure helpers in this module work "
                "without torch)."
            )
        if split not in ("train", "val", "test"):
            raise ValueError(f"invalid split {split!r}")
        self.h5_path = Path(h5_path)
        self.split = split
        self.protocol = protocol
        self.augment = bool(augment)
        self.include_komega = bool(include_komega)
        if verify:
            rep = verify_pack(self.h5_path.parent)
            if not rep["ok"]:
                raise ValueError(
                    "pack manifest verification failed: "
                    + "; ".join(rep["errors"][:5])
                )

        idx = read_index(self.h5_path)
        self._index = idx
        id_to_pos = {sid: i for i, sid in enumerate(idx["sample_id"])}
        manifest = load_manifest(self.h5_path.parent, protocol)
        ids = [r["sample_id"] for r in manifest["samples"]
               if r["split"] == split]
        missing = [sid for sid in ids if sid not in id_to_pos]
        if missing:
            raise ValueError(
                f"{len(missing)} manifest samples missing from index "
                f"(e.g. {missing[0]})"
            )
        # map sample_id -> (iid split group, row within that group)
        with h5py.File(self.h5_path, "r") as f:
            where: dict[str, tuple[str, int]] = {}
            for g in ("train", "val", "test"):
                if g not in f or "sample_ids" not in f[g].attrs:
                    continue
                listed = json.loads(f[g].attrs["sample_ids"])
                for row, sid in enumerate(listed):
                    where[sid] = (g, row)
        missing_where = [sid for sid in ids if sid not in where]
        if missing_where:
            raise ValueError(
                f"{len(missing_where)} samples missing from HDF5 split groups "
                f"(e.g. {missing_where[0]})"
            )
        self.items = [(sid, id_to_pos[sid], *where[sid]) for sid in ids]
        self._file = None
        self._pid = None

    def __len__(self) -> int:
        return len(self.items)

    def __getstate__(self):
        # h5py.File handles are not picklable; DataLoader workers (spawn on
        # Windows/macOS) pickle the dataset. Drop the handle; _open() reopens
        # it lazily per PID.
        state = self.__dict__.copy()
        state["_file"] = None
        state["_pid"] = None
        return state

    def _open(self):
        pid = os.getpid()
        if self._file is None or self._pid != pid:
            if self._file is not None:
                self._file.close()
            self._file = h5py.File(self.h5_path, "r")
            self._pid = pid
        return self._file

    def __getitem__(self, i: int) -> dict:
        sid, idx_pos, group, row = self.items[i]
        f = self._open()
        arrays = load_raw_sample(f, group, row, include_komega=self.include_komega)
        if self.augment and np.random.random() < 0.5:
            arrays = mirror_arrays(arrays)
        log10_re = float(self._index["log10_re"][idx_pos])
        ped_z_h = float(self._index["ped_z_H"][idx_pos])
        wind_speed = float(self._index["wind_speed"][idx_pos])
        x = build_inputs(arrays["sdf"], arrays["mask"], log10_re)
        y = np.concatenate([arrays["velocity"], arrays["cp"]], axis=0)
        out = {
            "x": torch.from_numpy(x),
            "y": torch.from_numpy(y),
            "mask": torch.from_numpy(arrays["mask"] > 0.5),
            "ped_velocity": torch.from_numpy(arrays["ped_velocity"]),
            "ped_cp": torch.from_numpy(arrays["ped_cp"]),
            "ped_mask": torch.from_numpy(arrays["ped_mask"] > 0.5),
            "log10_re": torch.tensor(log10_re, dtype=torch.float32),
            "ped_z_H": torch.tensor(ped_z_h, dtype=torch.float32),
            "wind_speed": torch.tensor(wind_speed, dtype=torch.float32),
            "sample_id": sid,
            "shape_id": _decode(self._index["shape_id"][idx_pos]),
        }
        if self.include_komega:
            out["k"] = torch.from_numpy(arrays["k"])
            out["omega"] = torch.from_numpy(arrays["omega"])
        return out
