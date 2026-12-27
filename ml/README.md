# WCC-Aero v1 — ML tooling

The dataset spec lives in `.claude/DATASET-SPEC.md` and the storage guide in
`data/dataset/README.md`. Install: `pip install -r ml/requirements.txt`
(host-side; the foam container only runs OpenFOAM + the numpy-only dataset
exporter). No module requires a solved case to be tested — the tests run on
the synthetic packed fixture (`tests/python/test_ml_*.py`; torch-gated tests
skip cleanly when PyTorch is absent).

## Modules

- `config.py` — `TrainConfig` dataclass (JSON round-trip, `validate()`,
  `model_kwargs()`), canonical grid constants (`VOLUME_*`, `PED_*`), protocols.
  Pure stdlib.
- `dataset.py` — PyTorch `Dataset` over the packed `wcc-aero-v1.h5` file
  (train/val/test = iid split; `protocol=` selects `iid`, `shape_ood`,
  `yaw_ood`, `re_ood` manifests). Returns `x = [sdf, mask, log10Re]`,
  `y = [u_x, u_y, u_z, Cp]` (dimensionless, canonical frame), the fluid
  `mask`, the pedestrian-plane targets (`ped_velocity`, `ped_cp`, `ped_mask`,
  `ped_z_H`, `wind_speed`), and (optionally) `k`/`omega`. `augment=True`
  applies the lateral y -> -y mirror (spatially flips arrays and negates u_y).
- `normalize.py` — `Normalizer(norm, enabled=True)`: z-score apply/invert for
  volume (`y`, 4 ch) and pedestrian (`ped_*`, 3 ch) targets from
  `meta/normalization/<protocol>.json` (train-only stats); numpy
  (`normalize_y`, `denormalize_y`, `normalize_ped`, `denormalize_ped`) and
  torch batched (`*_t`) methods. `enabled=False` is the unnormalized ablation
  (identity transforms, but `velocity_rms` still exposes the train scales).
  `velocity_scale`/`zero_velocity_norm` map model space <-> physical û for the
  physics losses, `velocity_rms` gives the per-channel train RMS scales used
  by `L_grad`, and `ped_base_affine` maps the volume prediction into
  pedestrian model space for the head's residual base.
- `model.py` — `trilinear_sample` (cell-centre grid, edge clamp, mirrors the
  numpy sampler in `metrics.py`), `ResidualBlock3D`, `UNet3D` (3D residual
  U-Net, widths `base*2^i` for i=0..levels, optional bottleneck Re FiLM from
  the mean `log10Re` channel, output masked to 0 at `mask==0`),
  `PedestrianHead` (coarse 20x16 sampling of full-res decoder features +
  SDF/mask at `z = ped_z_H`, 3 bilinear x2 upsample stages, zero-init residual
  conv over the trilinearly interpolated volume `[ûx, ûy, Cp]` mapped from
  volume model space into pedestrian model space by `set_ped_base_affine`),
  `WccAeroNet` (`forward(x, ped_z_H) -> {"volume", "ped"}`; `re_input=False`
  zeroes the `log10Re` channel for the "no Re conditioning" ablation),
  `make_model(cfg)`, `count_parameters`.
- `losses.py` — masked Charbonnier/MSE data loss (`masked_loss`),
  forward-difference velocity-gradient loss in H units (`gradient_loss`,
  each component's error divided by its train velocity RMS),
  wall no-slip band (`wall_band_loss`), central-difference divergence
  (`divergence_loss`), and `compute_losses(pred_vol, pred_ped, batch,
  normalizer, cfg)` returning `{"total", "data", "grad", "wall", "div",
  "ped"}` with
  `L = λ_data·L_data + λ_grad·L_grad + λ_wall·L_wall + λ_div·L_div +
  λ_ped·L_ped`. Physics terms act on the physical û recovered via the
  normalizer; all terms are divided by valid-element counts. The λ weights
  are the fixed plan defaults (1.0/0.1/0.01/0.01/1.0), not auto-derived.
- `metrics.py` — pure numpy: `rel_l2`, `component_rel_l2`, `rmse`,
  `percentile_linear`, Lawson LDDC `lawson_category`/`lawson_agreement`
  (thresholds mirror `app/src/data/metrics.ts`: 2.5/4.0/6.0/8.0/10.0 m/s on
  the 10th-percentile pedestrian speed), `near_wake_mask`, `volume_metrics`,
  `pedestrian_metrics` (speed MAE/RMSE in m/s, p10 error, Lawson categories),
  `cluster_bootstrap_ci` (resamples `shape_id` clusters),
  `sample_volume_at_points`, `ped_grid_points`, `sample_ped_from_volume`
  (derive a pedestrian prediction from a volume prediction when there is no
  pedestrian head), `to_jsonable`.
- `baselines.py` — `freestream_baseline` (û=(1,0,0), Cp=0),
  `compute_train_mean_baseline(h5_path, protocol)` (masked mean train field,
  overall + per `wind_speed`), `train_mean_for_speed`.
- `train.py` — `train(cfg)` + CLI (`py -3 -m ml.train --data-root ...
  --protocol iid --run-id ... --set epochs=5`). Verifies the pack manifest
  (pins `pack_id`), loads the protocol's normalization, AdamW + warmup-cosine
  (`warmup_cosine_factor`), gradient clip, AMP on CUDA (bf16, else fp16 +
  GradScaler; disabled on CPU), validation each epoch, `best.pt` on
  lexicographic `(val velocity rel-L2, val Cp rel-L2)` and `last.pt` every
  epoch, `metrics.jsonl`. Checkpoints embed config, normalization stats,
  `pack_id`, and the split manifest. Protocols without a val split
  (`yaw_ood`, `re_ood`) publish the final epoch as `best.pt`. Run dir
  `<output_dir>/<run_id>/` holds `config.json`, `dataset_manifest.json`,
  `split_manifest.json`, `normalization.json`, `metrics.jsonl`,
  `checkpoints/{best,last}.pt`, and `predictions/` (a fixed set of up to four
  test-split predictions with targets for inspection).
- `evaluate.py` — `validation_metrics` (checkpoint-selection metrics),
  `evaluate_dataset` (full report: pooled/mean volume + pedestrian metrics,
  cluster-bootstrap CIs over `shape_id`, Lawson agreement/confusion/kappa,
  loss terms, per-sample metrics, and the freestream + train-mean baselines on
  the same samples), `save_inspection_predictions`,
  `evaluate_checkpoint` (verifies the pack manifest and refuses a checkpoint
  whose `pack_id` does not match the current pack; writes sanitized JSON to
  `eval/<protocol>.json`), `load_checkpoint`, `model_from_checkpoint`,
  `normalizer_from_checkpoint`, `resolve_device`.
  CLI: `py -3 -m ml.evaluate --checkpoint <best.pt> --protocol iid --split
  test --out data/experiments/<run>/eval/iid.json`.

## Status

The storage pipeline and the ML scaffolding are complete and verified on the
synthetic fixture (forward shapes, perfect-target zero losses, one optimizer
step, checkpoint reload, evaluation report + baselines). No real accuracy
claims yet: the 14 pilot solves are all QA-rejected, so first real training
(M2) waits for accepted samples. The full plan lives in
`C:\Users\elliotcai\.claude\plans\no-need-to-solve-greedy-shamir.md`
(Part B).
