# Datasets (tracked guide — dataset outputs are gitignored)

This folder holds generated WCC-Aero training datasets. Only this README is
tracked; `data/dataset/wcc-aero-v1/` (cases, packed HDF5, manifests) is
regenerable and ignored. The contract lives in
[`.claude/DATASET-SPEC.md`](../../.claude/DATASET-SPEC.md) (`schema_version`
`wcc-aero/1.0`).

## Lifecycle

```
OpenFOAM work case (run_dataset work tree, mutable)
  → export_sample      → <root>/cases/<sample_id>.npz + .json   (JSON written last = commit marker)
  → catalog            → <root>/catalog.jsonl + rejected.jsonl  (derived; all cases incl. malformed/orphans)
  → pack               → stage into out/.staging-<uuid>/ → publish artifacts → manifest.json LAST
  → validate           → errors gate release; warnings reported
  → freeze             → FROZEN marker (pins pack_id + manifest sha256)
  → loader             → ml/dataset.py (manifest verify optional, default on)
```

`cases/` is the source of truth. `catalog.jsonl` is derived — deleting it is
always safe. A `.npz` without its `.json` is an orphan (reported in the
catalog, skipped by `pack.py` — never packed, never fatal). Malformed cases
(bad JSON, sample_id mismatch, content-hash mismatch) abort packing naming
the offending row. Rejected samples are first-class catalog entries, never
packed.

## Commands (from the repo root, Windows host: `py -3`)

```bash
# 1. tolerant catalog of everything in cases/ (read-only with --no-write)
py -3 scripts/dataset/catalog.py --root data/dataset/wcc-aero-v1 --no-write

# 2. pack accepted samples (writes catalog.jsonl/rejected.jsonl even on abort)
py -3 scripts/dataset/pack.py --root data/dataset/wcc-aero-v1

#    zero accepted samples, or zero train samples in ANY protocol (iid /
#    shape_ood / yaw_ood / re_ood), aborts with exit code 2: catalog/rejected
#    are written (unless a valid pack already lives in the same dir — its
#    hashed catalog/rejected are left untouched with a note), NO HDF5 is
#    written, an existing valid pack is left untouched. Malformed cases abort
#    naming the offending catalog row; orphan NPZs are skipped.

# 3. validate the pack (cases, splits, HDF5, layout, manifest, sidecars, loader)
py -3 scripts/dataset/validate.py --root data/dataset/wcc-aero-v1

# 4. verify checksums / freeze / show manifest
py -3 scripts/dataset/manifest.py verify --out data/dataset/wcc-aero-v1
py -3 scripts/dataset/manifest.py freeze --out data/dataset/wcc-aero-v1
py -3 scripts/dataset/manifest.py show   --out data/dataset/wcc-aero-v1

# 5. load in Python
from ml.dataset import WccAeroDataset, read_sample_numpy, verify_pack, load_normalization
```

Packing is deterministic and idempotent: `pack_id` is the sha256 over sorted
`(relative_path, sha256)` pairs of every artifact except `manifest.json`; no
timestamps are recorded. Re-packing identical cases yields the same `pack_id`
and skips publishing. Full rebuild remains the model (no incremental packs).

Per-protocol normalization (`meta/normalization/<protocol>.json`,
`protocol ∈ iid|shape_ood|yaw_ood|re_ood`) is computed strictly from that
protocol's **train** IDs — the iid train split includes samples that
`yaw_ood`/`re_ood` hold out for test, so those protocols must not reuse
`meta/normalization.json`.

## Pack artifacts

| Path | Role |
|---|---|
| `cases/<sid>.npz` + `.json` | Source of truth (per-case sample) |
| `catalog.jsonl` | Derived index of all cases: `sample_id`, `qa_status` (`accepted`/`rejected`/`malformed`), `qa_reasons`, shape/wind fields, hashes, `source_case_key`, `error` |
| `rejected.jsonl` | Catalog subset with `qa_status == "rejected"` |
| `wcc-aero-v1.h5` | Packed accepted samples: `/meta`, `/train|/val|/test`, `/geometry/<sid>`, `/index` |
| `index.jsonl`, `splits/<protocol>.json` | Unchanged schema |
| `meta/schema.json`, `meta/datasheet.md`, `README.md` | Contract, data card, loading example |
| `meta/normalization.json`, `meta/normalization/<protocol>.json` | Train-only z-score stats |
| `manifest.json` | Deterministic commit record (checksums, `pack_id`, counts, h5 layout summary) |
| `FROZEN` | Optional freeze marker (`pack_id` + manifest sha256) |

## Frozen semantics

- `freeze` verifies the manifest first and writes `FROZEN` with the `pack_id`
  and manifest sha256. Re-freezing an identical pack is idempotent; a
  conflicting marker is refused unless `--force`.
- While `FROZEN` is present, `pack.py` refuses to overwrite the pack unless
  `--force` is passed. A forced repack removes the stale `FROZEN` marker (it
  pinned the old `pack_id`) — re-freeze after verifying the new pack. Delete
  `FROZEN` only if the pack is being retired.
- `manifest.py verify` checks `FROZEN` when present and fails on drift.

## Raw-case retention

- Work cases live in `run_dataset.py`'s `work` tree, never in the dataset root.
- Keep the full case until the pack is built and frozen. After that, keep
  compact evidence (`log.simpleFoam`, `forces.json`, `mesh_quality.json`,
  `case_info.json`, STL) under `evidence/<sid>/` and delete mesh/time
  directories. **Pending:** the automated compaction step in `run_dataset.py`
  is not implemented yet (it waits on M2 accepted solves); today the full work
  case is kept.
- `cases/<sid>.npz` + `.json` are never deleted until a new pack with the same
  samples is verified.

## Status (2026-12-16)

The pilot ran 14 solves; **all 14 are QA-rejected** (residuals U/p, Cd drift),
so `data/dataset/wcc-aero-v1/` currently holds no packed HDF5. `pack.py`
aborts cleanly with exit code 2 and leaves the tree untouched. Nothing in the
storage/validation/ML-scaffolding path requires running OpenFOAM solves —
tests use synthetic fixtures under `tests/python/_dataset_factory.py`.
