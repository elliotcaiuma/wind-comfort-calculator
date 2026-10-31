# Phase 2 — Pre-bake the tower matrix + grouped selector

Status: **in progress (2026-10-31).** P2.0 ✅ `5c89f7e` · P2.1 ✅ `2ccc537` · P2.2 ✅ pilot
done (results + re-plan in §7/§11). Next: P2.3 full 500-iter batch.
Follows the repo standing rules: one commit per step, fact-check each step, cases on
ext4 `~/wind-comfort/cases/`, viewer on :5174 (never 5173), OpenFOAM via
`scripts/foam_env.sh`.

---

## 1. Context & goal

Phase 1 + 1.5 + 1.6 + 1.7 shipped the viewer (streamlines, vectors, slices, force
arrows, wind indicator, ground/float, mesh-quality, flow plane/density/vector-size,
Cartesian/Spherical camera readout). But there are only **2 baked cases** (tower
smooth, 10 m/s, az 270, el 0 — on-ground + float). A "building wind comfort" demo
needs a browsable matrix of directions and speeds.

**Phase 2 goal:** bake the full **tower_smooth × 8 azimuths × 3 speeds** matrix
(horizontal flow only), driven by a new `scripts/prebake.py`, and replace the flat
case-picker with a **grouped selector** so dozens of cases are browsable. Ship a
500-iter first pass, then supersede in place at 1500 iters.

## 2. Locked decisions (user, 2026-10-31)

| Decision | Choice |
|---|---|
| Buildings/facades | **tower_smooth only** (lowrise/block/facades → Phase 5) |
| Elevations | **el = 0 only** (horizontal — the wind-comfort/Lawson core) |
| Iterations | **500 first pass → supersede at 1500** (key doesn't depend on iters, so re-bake overwrites in place) |
| Selector UI | **Grouped selector** (building → speed → direction → ground/float) |

**Coordinate convention (from now on):** the camera/geometry readout uses the polar
**θ / φ / r** convention (θ = polar angle from up, φ = azimuth, r = radius — already
the standard since Phase 1.7). Wind direction in the data/panel remains **az/el**
(unambiguous, matches the sidecar `windDirection="az=…;el=…"` string).

## 3. Current state (verified 2026-10-31)

- **Pipeline** (per case): `make_case.py --case-dir DIR --building tower --facade
  smooth --speed S --az A --el 0 --iters N --procs 16` (prepare) → `run_case.sh DIR
  [--mesh-from DIR2]` (blockMesh → snappyHexMesh → promote → checkMesh/check_mesh →
  finalise → decomposePar → `mpirun -np 16 simpleFoam -parallel` → reconstructPar →
  foamToVTK + `sample_grid.py` → `postprocess_forces.py` → `convert_building_cfd.py`).
- **Meshes**: 9 exist (`{tower,lowrise,block}×{smooth,balconies,fins}.ply`), dims in
  `data/buildings.json` (tower 30×20×50 m). **No azimuth in the filename** — direction
  is a case parameter (PLAN-FORCES-3D D4).
- **Baked**: `dc799526c5707992` (on-ground, 1.51 M cells, 3000 iters, Cd 1.463),
  `a259bd795ce5ff75` (float h=15, 0.51 M cells, 1000 iters, Cd 1.401). Cache `~10 MB`
  per npz → 24 cases ≈ **250 MB**, inside the 300 MB site budget.
- **No `prebake.py` yet.** Machine: 22 cores / 22 GB; mesh guard 2.5 M cells.

## 4. ⚠ Key finding — mesh reuse is NOT direction-independent today

`make_case.py::wake_box(d, …)` (line 166) builds the downstream **wake refinement
box** along the flow direction `d`. So the snapped mesh carries a direction-specific
refinement region: a mesh snapped for az=270 has its (1 1)-refined wake box toward
−y, which is **wrong** for az=0. The `run_case.sh --mesh-from` comment ("valid for
the same building, any direction/speed") is therefore **incorrect** as written —
mesh reuse across azimuths silently puts the wake refinement in the wrong place.

**Decision to resolve in the pilot (P2.0):**
- **(A, recommended)** make the wake refinement **direction-independent** — replace
  `wake_box` with a symmetric box around the building (or gate it behind a
  `--wake-refine` flag off by default). Then **one snappy run serves all 8 azimuths ×
  3 speeds**, and `--mesh-from` is genuinely correct. Small `make_case.py` change.
- **(B)** keep the direction-specific wake box and **snap per-azimuth** (8 snappy
  runs, one per az; reuse each az's mesh across its 3 speeds). Correct but ~7 extra
  snappy runs.

Recommend **(A)** — it is what `--mesh-from` already assumes, keeps compute down, and
the wake (1 1) refinement is a coarse second-order effect for a demo.

## 5. The bake matrix

`tower_smooth`, el=0, az ∈ {0, 45, 90, 135, 180, 225, 270, 315} (8), speed ∈ {5, 10, 15}
m/s (3) → **24 cases**. `dc799…` (az 270 @ 10 m/s) is already baked at 3000 iters, so
**23 new runs** remain (it is simply left as-is; it already exceeds the 1500 target).

The cache key recipe (16-char SHA256 over app_state incl. `windSpeed`, `windDirection`,
`buildingConfig`, `floatHeight` only when floating) is **unchanged** — `prebake.py`
precomputes it (reusing `convert_building_cfd.cache_key`) to skip already-baked keys.

## 6. Stages (one commit each; TDD seams ★ get tests first)

### P2.0 — resolve mesh reuse (prereq)
Make the mesh direction-independent per §4(A): `wake_box` → symmetric refinement box
(or `--wake-refine off`), unit-test `make_case.py` wake-box output is invariant under
azimuth. Then `--mesh-from` is safe across directions. **Acceptance:** a mesh snapped
once is byte-identical regardless of az; `wake_box(d)` == `wake_box(d')` for the same
building.

### P2.1 ★ — `scripts/prebake.py` (batch driver)
- Matrix definition (tower smooth, el 0, 8 az, 3 speeds) + **skip-by-key** (precompute
  `cache_key` per case, skip if `<key>.npz` exists — idempotent/resume).
- **Mesh reuse**: snap once (reuse `dc799…`'s existing mesh, or snap fresh), then pass
  `--mesh-from` for the remaining 23.
- Drives `make_case.py` (prepare) → `run_case.sh` per case; `--iters` param (500 first
  pass, 1500 supersede).
- Writes `data/prebake_state.json` progress (per-key status: skipped / ran / failed).
- **Tests:** matrix enumeration + key skip logic + resume (pure parts) — headless, no
  OpenFOAM.

### P2.2 — pilot (measure before the batch)
Run **2–3 cases** (e.g. az 0/90/180 @ 10 m/s, 500 iters) to measure real per-run
wall-clock / peak RAM / cell count, confirm `--mesh-from` gives a sane Cd (within the
[0.9, 1.5] gate) for a non-270 azimuth, and confirm the wake-box fix. Re-plan the
batch wall-clock from these numbers.

### P2.3 — tower batch @ 500 iters → stage
Run all 24 (23 new + reuse dc799…) at 500 iters, resume-safe; `stage_public.py` →
manifest; spot-check ~8 cases (Cd within gate, npz/sidecar intact, Lawson badge
sane). Ship this as the browsable matrix.

### P2.4 — grouped selector UI (`app/src/ui/`)
Replace the flat picker: a **building/facade** group → **speed** group → **direction**
(az, with the 45° compass) → reuse `findCase`/`caseFromSidecar`/`findModeKey`
(`data/cases.ts`). Ground/float toggle stays. Fact-check on :5174 (72→24 cases appear
grouped; selecting swaps case; direction labels correct).

### P2.5 — supersede @ 1500 iters
Re-run the 24 at 1500 iters (skip if a key already at ≥1500 — dc799… at 3000 stays),
re-stage. Final quality pass.

### P2.6 — README + GIF (defer to Phase 4 if it drags)
Results-first README draft + one screenshot + a 10-second viewer GIF (feeds LinkedIn
post #1/#3). May fold into Phase 4 (deploy/launch) if time is short.

## 7. Compute estimate (measured in P2.2)

**Measured (pilot, 3 cases, 16 procs, 1.303 M cells):** seed (incl. 92.5 s snappy)
~20 min; mesh-reuse cases **~15 min each** @ 500 iters. Peak RAM: 7 GB stayed free
(solve added ~3 GB) — 16 procs is comfortable; no drop to 12 needed.
- **P2.3 first pass:** 20 new cases (4 of 24 already baked: dc799 az270@10 + pilot
  az0/90/180@10), reusing the pilot mesh via `--mesh-source` → **~5 h**, ~30 GB disk
  (1.5 GB/case; 109 GB free on the cases fs — no cleanup needed).
- **P2.5 supersede:** ~45 min/case @ 1500 iters (≈3× the 500-iter solve) → ~12–13 h for
  the 23 cases under 1500 (dc799 stays at 3000). Unattended, resume-safe.

## 8. Risks

| Risk | Mitigation |
|---|---|
| Mesh reuse invalid (wake box direction-specific) | P2.0 fixes it first; pilot verifies Cd on a non-270 az |
| Batch runs long / RAM at 16 procs on 22 GB | Mesh guard 2.5 M cells; drop to 12 procs if RAM-bound (measure in P2.2) |
| `--mesh-from` copies a stale/partial mesh | run_case.sh promotes newest mesh-only time dir + sweeps empties (already handled) |
| forceCoeffs stale-file trap on restarts | `pick_coeff_file` in postprocess_forces.py (already handled) |
| 24-case flat picker unwieldy | P2.4 grouped selector |

## 9. Verification (per standing rule)

1. Per stage: `cd app && npx tsc --noEmit` + `npx vitest run`; Python: `.venv/bin/python
   -m pytest tests/python -q`.
2. P2.0: `wake_box` invariance unit test.
3. P2.2/P2.3/P2.5: `npm run test:all` green; `stage_public.py` → `manifest.json` lists
   all 24 keys; spot-check Cd ∈ [0.9, 1.5] and a correct Lawson badge per case.
4. P2.4: `npm run dev` → :5174 → grouped selector swaps among the 24 cases; each loads
   streamlines + metrics correctly.
5. `npm run build` still compiles; total site < 300 MB.

## 10. Deferred (Phase 5 / later)

lowrise + block + facades (→ 216/648 runs), el ±45° (3D direction), float showcase
cases, live-upload server (Phase 3), cloud deploy + launch post (Phase 4).

## 11. Progress log

- **P2.0 ✅ `5c89f7e`** — `make_case.py::wake_box` made direction-independent (symmetric
  building box + WAKE_MARGIN, clamped to domain); unit-test asserts invariance across all
  24 (θ,φ). Generated snappyHexMeshDict WAKE tokens byte-identical for az 0 vs 90.
- **P2.1 ✅ `2ccc537`** — `scripts/prebake.py` batch driver (24-case matrix, skip-by-key
  resume, inline-seed + `--mesh-source` mesh reuse, `data/prebake_state.json`, 9 headless
  tests; 74 py total).
- **P2.2 ✅ (pilot, 2026-10-31)** — 3 cases (az 0/90/180 @ 10 m/s, 500 iters) on one
  shared **1,303,064-cell** mesh (P2.0 fix confirmed end-to-end; "Finished meshing
  without any errors", snappy 92.5 s). Results:

  | az | key | Cd | Aref | Fd | cd_drift |
  |----|-----|-----|------|-----|----------|
  | 0   | `44473258ba170b25` | 1.397 | 1000 (narrow) | 85.6 kN | 0.43 |
  | 90  | `266884ad2e4345e7` | 1.577 | 1500 (wide)   | 144.9 kN | 0.70 |
  | 180 | `eceaea2992ffed92` | 1.400 | 1000 (narrow) | 85.8 kN | 0.43 |

  Direction parameterization **validated**: az 0 vs 180 (opposite dirs, same narrow face)
  agree to 0.2%; az 90's higher Cd is the wider face (Fd ∝ Cd·Aref matches to <1%). Force
  frames + Aref correct per azimuth. **Note:** az 90 Cd 1.577 sits marginally above the
  0.9–1.5 sanity gate — expected (wide face + only 500 unconverged iters, cd_drift 0.70);
  the **P2.5 1500-iter supersede is the authoritative gate check**. Timings: seed ~20 min,
  reuse ~15 min, 3-case total ~50 min; peak RAM 7 GB free. Disk: 1.5 GB/case → 20 new
  cases ≈ 30 GB (109 GB free) → **no case-dir cleanup needed**.
  - **Known minor inconsistency:** dc799 (az270@10) stays on its original
    direction-specific mesh (1.51 M cells, 3000 iters); the other 23 use the new
    symmetric mesh (1.30 M). The per-case cells readout reflects each sidecar, so az270
    will show 1.51 M. Fine for the demo; re-bake az270 on the symmetric mesh in a later
    pass if uniformity is wanted.
