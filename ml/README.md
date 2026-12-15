# WCC-Aero v1 — ML tooling

- `dataset.py` — PyTorch `Dataset` over the packed `wcc-aero-v1.h5` file
  (train/val/test = iid split; `protocol=` selects `iid`, `shape_ood`,
  `yaw_ood`, `re_ood` manifests). Returns `x = [sdf, mask, log10Re]`,
  `y = [u_x, u_y, u_z, Cp]` (dimensionless, canonical frame), the fluid
  `mask`, the pedestrian-plane targets, and (optionally) `k`/`omega`.
  `augment=True` applies the lateral y -> -y mirror (spatially flips arrays and
  negates u_y).
- Pure numpy helpers (`mirror_arrays`, `build_inputs`, `read_index`,
  `read_meta`, `load_manifest`, `load_raw_sample`) import without PyTorch
  (`read_index`/`read_meta`/`load_raw_sample` read the HDF5 file and need
  `h5py`; `mirror_arrays`/`build_inputs`/`load_manifest` need only numpy).

Install: `pip install -r ml/requirements.txt` (host-side; the foam container
only runs OpenFOAM + the numpy-only dataset exporter).

The dataset spec lives in `.claude/DATASET-SPEC.md`; baselines and training
scripts land in later stages (D4 pilot / D6 baseline).
