"""WCC-Aero v1 dataset tooling (pure numpy — runs on the host and in the foam
container). Spec: `.claude/DATASET-SPEC.md`.

Modules:
  canonical      frame/grid/dimensionless-conversion/QA-contract seams (pure)
  grid_sampling  OpenFOAM polyMesh readers + general point sampler (moved from
                 scripts/sample_grid.py; `sample_grid.py` re-exports it)
  sdf_grid       signed-distance field, primitive SDFs, STL reader, surface points
  export_sample  one solved case -> canonical WCC-Aero v1 sample (NPZ + JSON)
  shapes         procedural building shape families -> closed PLY meshes
  plan           deterministic dataset plan (unique shapes + (azimuth, speed) samples)
  run_dataset    batch driver: mesh once per shape, solve many winds, resume-safe
  pack           read cases/ -> wcc-aero-v1.h5 (+ splits, per-protocol
                 normalization, index, schema, datasheet, README, catalog);
                 deterministic, staged publish, manifest last, aborts on zero
                 accepted / zero train in any protocol, skips orphan NPZs
  validate       schema/range/mask/QA checks, split invariants, HDF5 reload
                 smoke, QA recompute, sidecars, manifest/layout, loader contract
  catalog        tolerant index of cases/ (accepted/rejected/malformed/orphans)
  manifest       deterministic pack_id, checksum verification, freeze marker
  _fsutil        atomic writes + exclusive lock (stdlib only)
"""
