# Phase 1.5 — Viewer UI enhancements

Status: **Phase 1.5 complete** (Stages A, B, C + M mesh quality — 2026-10-31).
One commit per step; fact-checked each step before the next (standing rule).
Viewer runs on **:5174** (never 5173 — RTWT).

## Progress log

Step-by-step record — tick + note the commit SHA when a step is green (tsc + tests +
manual on :5174). Newest work at the bottom.

| Step | What | Status |
|---|---|---|
| A.0 | Plan refined + doc under `.claude/` | ✅ 2026-10-31 |
| A.1 | Pure core: `displayConfig` / `cameraSpherical` / `colorScale` + vitest | ✅ 7e20555 |
| A.2 | `legend.ts` colorbar (gradient + min/max + units) + test | ✅ b449f0f |
| A.3 | `gizmoHud` (axis triad + spherical readout) + scene `onFrame` hook | ✅ 9f7194b |
| A.4 | `ui/controls.ts` (Display ▾ + slice row) extract; slim `main.ts` | ✅ f4e10d9 |
| B.1 | Vector quiver `viewer/vectors.ts` (subsampled arrows) + enable Vectors radio | ✅ c3f442d |
| B.2 | Click-to-probe `viewer/probe.ts` (raycast→view plane→field sample + tooltip/marker) | ✅ 121037a |
| B.3 | Re + flow-regime + domain-span rows in `ui/metricsPanel.ts` (`reynolds`/`flowRegime`/`gridExtent` + tests) | ✅ f42bd9b |
| C.1 | Float case design: `make_case.py --float <h>` (raise solid +z, CofR up, `ground` BC noSlip→slip via `@GROUND_*@` tokens, `ply2stl` z_offset, `float_height` in case_info) | ✅ 84f10c1 |
| C.2 | Float run + convert: `convert_building_cfd.py --float-height` (`floatHeight` app_state attr → distinct key) + `run_case.sh` threads it; run tower h=15 end-to-end | ✅ f64af86 |
| C.3 | Viewer: `floatHeight` through manifest/cases/building (mesh+bbox lift) + case labels + Ground/Float toggle | ✅ 2026-10-31 (tsc + 144 tests; :5174 fact-check: toggle swaps ground↔float, building renders elevated, Cd 1.463↔1.401) |
| M.1 | `scripts/check_mesh.py` — pure `parse_checkmesh(text)` + CLI (runs `checkMesh` or reads a log) → `mesh_quality.json`; `tests/python/test_check_mesh.py` fixture | ✅ 6dc5e4f |
| M.2 | Pipeline wiring: `run_case.sh` captures the checkMesh log (reused for the cell guard) + calls `check_mesh.py`; `convert_building_cfd.py --mesh-quality` (mirrors `--forces`); `stage_public.py` carries `mesh_quality` into the manifest | ✅ 15d66af |
| M.3 | Backfill the 2 existing cases (on-ground `dc79…` 1.51M cells + float `a259…` 0.51M cells): `checkMesh` → `mesh_quality.json` → patch sidecar (npz untouched) → re-stage | ✅ d0a4f08 |
| M.4 | Viewer: `MeshQuality` in `cases.ts` + `caseFromSidecar` decode; a Mesh block in `ui/metricsPanel.ts`; tests + :5174 fact-check | ✅ 2026-10-31 (tsc + 149 app + 64 py; :5174 shows the Mesh block — on-ground case renders cells 1,508,962 / max skew 0.468 / mesh OK, matching the checkMesh count) |

## Why / scope

The user wants a more capable, ParaView-style UI. The six asks split cleanly by
whether the data already exists in the cache:

| Feature | Viewer-only? |
|---|---|
| Vectors ↔ streamlines | ✅ (velocity grid is in the `.npz`) |
| Domain size readout | ✅ (grid origin/spacing/dims) |
| Reynolds number | ✅ (U∞, lRef in sidecar; ν = air 1.5e-5) |
| Click-to-probe velocity | ✅ (`sampleField` exists) |
| Axes / direction HUD | ✅ (pure view math) |
| Legend / colorbar | ✅ (LUTs in `color.ts`) |
| **Ground vs float** | ❌ physics change → new baked case |
| **Mesh quality** | ❌ not in cache → `checkMesh` → sidecar |

**Decisions (user, 2026-10-31):** ship **scaffolding first** (the chrome — control
panel + legend + axes gizmo — then layer features); ground/float is a **real baked
case** (not a cosmetic translate); "display flow velocity" = **click-to-probe**.

Sequencing note: **launch the float simulation early** so it cooks in the background
while the viewer stages (A, B) are built; wire the ground/float toggle (C) last.

---

## Stage A — viewer scaffolding (viewer-only) · FIRST

The structural win. Today `main.ts` builds the case picker, force toggle, and slice
controls as inline `document.createElement`. Six new features would make that pile
unmanageable, so extract a controls module and add the two HUD elements.

- `ui/controls.ts` — owns the top bar: case picker + one **Display ▾** dropdown that
  groups the visual overlays (Streamlines/Vectors · Slice · Force arrows · Wind
  indicator · Ground plane) with the slice sub-controls (axis/pos/mode/opacity) as a
  row. `main.ts` shrinks to: scene + case load + hand objects to the controls module.
- `viewer/legend.ts` — colorbar: render the active LUT (from `color.ts`) as a gradient
  bar with min/max + units (|U| 0–U∞ m/s, or Cp −1…+1). Refreshes on mode change.
- `viewer/axesGizmo.ts` — bottom-left screen-space HUD: a view-aligned x/y/z triad
  (small corner ortho scene or `AxesHelper`, re-oriented each frame from the camera)
  + a text readout of the camera's spherical coords around the building center
  (azimuth, elevation, distance). View-locked; complements the in-scene wind compass.

**Acceptance:** `tsc` clean + tests; on :5174 the triad rotates as the camera orbits,
the legend shows the current scale and swaps with the slice/color mode, and the
Display dropdown toggles the existing overlays. `main.ts` is measurably slimmer.
**Commit: `Phase 1.5 A: controls panel + legend + axes/direction gizmo`.**

## Stage B — viewer features (viewer-only)

Layer the data features onto the Stage A shell.

- `viewer/vectors.ts` — **vector mode**: a slice-locked quiver (2D arrow field drawn
  in the current slice, colored by |U|) as the primary; optional sparse 3D quiver
  (every ~4th node, `LineSegments`, length ∝ |U|, capped). Radio **Streamlines/Vectors**
  in the Display dropdown.
- `viewer/probe.ts` — **click-to-probe**: click a scene point → floating readout of
  (x, y, z), U=(Ux,Uy,Uz), |U|, local Re (= |U|·lRef/ν), Cp. Uses `sampleField`.
- `ui/metricsPanel.ts` — add rows: **Reynolds number** (Re = U∞·lRef/ν ≈ 3.3e7 for the
  tower, with a regime tag) and **Domain size** (extent from grid, "2× body").

Honest-physics note: at building scale Re ~ 1e7 → **always turbulent**; the tag is a
regime readout, not a meaningful laminar/turbulent switch.

**Acceptance:** on :5174 — switching to Vectors shows the quiver; clicking a point
reads a sane U/|U|/Re/Cp (cross-check a far point → |U| ≈ U∞); Re and domain rows are
correct. **Commit: `Phase 1.5 B: vector mode + click-to-probe + Re/domain readouts`.**

## Stage C — floating building (pipeline, launched early)

A **real** "in the air" case so ground/float is a physical comparison, not cosmetic.

- **Case design:** same tower, but the building base is elevated (default
  **z = 15 m**, confirm at build) and the bottom boundary is **`slip`** (free stream)
  instead of `noSlip` (ground), with fluid below the base — so the body is in free
  stream, no ground effect. Domain/forceCoeffs/sampling grid unchanged (still cover
  the raised building). New `app_state` attr (e.g. `groundEffect=Off` /
  `floatHeight=15`) so the cache **key is distinct** from the on-ground case.
  `make_case.py` gains a `--float <h>` (or `--ground-effect off`) flag.
- **Run** (background, resume-safe, ~tower runtime) → `postprocess_forces.py` →
  `convert_building_cfd.py` → `stage_public.py`.
- **Viewer:** ground/float switch that swaps between the paired keys for the same
  (building, speed, az, el); until then both cases simply appear in the picker.

**Acceptance:** float case shows the building in air with **no ground-bound wake**;
Cd/wake visibly differ from the on-ground case (expected — ground effect removed);
toggle switches ground ↔ float. **Commit: `Phase 1.5 C: floating building case + toggle`.**

## Stage M — mesh quality (the deferred item, picked up 2026-10-31)

The user originally asked for a mesh-quality readout. It's not viewer-only: the
stats come from OpenFOAM's `checkMesh`, not the `.npz`, so it needs the pipeline.
`run_case.sh` step 3 **already** runs `checkMesh` (for the cell-count guard) — so
we capture that one run's full output and feed it to a new parser instead of
running checkMesh a second time.

**`checkMesh` output format** (captured 2026-10-31 from the float case, v2412):
`Mesh stats` block gives `points/faces/internal faces/cells/faces per cell/boundary
patches`; the cell-type breakdown gives `hexahedra … polyhedra`; the geometry
block gives `Min/Max volume`, `Min/Max face area`, `Max cell openness`,
`Max aspect ratio`, `Mesh non-orthogonality Max/average`, `Max skewness`; the
verdict line is `Mesh OK.` (or `Mesh broken.`). y+ is NOT reported by checkMesh
(it's a boundary-layer metric needing a solved field) — so it's out of scope here.

**The `mesh_quality` sidecar block** (written by `check_mesh.py` → merged into the
sidecar by the converter, carried into the manifest by `stage_public.py`):
```json
{
  "points": 571878, "internal_faces": 1509353, "faces": 1583659,
  "cells": 506009, "boundary_patches": 7, "faces_per_cell": 6.11256,
  "hexahedra": 486116, "polyhedra": 19893,
  "min_face_area": 0.07771, "max_face_area": 9.18609,
  "min_volume": 0.04472, "max_volume": 27.4794, "total_volume": 7.56001e+06,
  "max_non_orthogonality": 35.3001, "avg_non_orthogonality": 5.70626,
  "max_aspect_ratio": 1.56244, "max_skewness": 0.705893,
  "max_cell_openness": 3.92825e-16, "mesh_ok": true
}
```

**Steps**
- **M.1** — `scripts/check_mesh.py`: pure `parse_checkmesh(text) -> dict` (regex
  per stat; last match wins, matching "newest time dir"); CLI runs
  `bash foam_env.sh checkMesh` in `--case` OR reads `--checkmesh-log`, writes
  `mesh_quality.json`. `tests/python/test_check_mesh.py` feeds the captured
  checkMesh text as a fixture (headless — no OpenFOAM needed for the test).
- **M.2** — `run_case.sh` step 3 redirects checkMesh to `$CASE/checkmesh.log`,
  greps cells from it, then runs `check_mesh.py --checkmesh-log`; `CONV_ARGS`
  gains `--mesh-quality $CASE/mesh_quality.json`. `convert_building_cfd.py` adds
  `--mesh-quality` (mirrors `--forces`: `sidecar["mesh_quality"] = …`).
  `stage_public.py` adds `if "mesh_quality" in s: entry["mesh_quality"] = s["mesh_quality"]`.
- **M.3** — backfill the two existing cases (on-ground + float): `checkMesh` →
  `mesh_quality.json` per case → add the block to each existing sidecar (npz
  untouched) → re-stage. One-time patch; the canonical path is M.2 for future runs.
- **M.4** — `cases.ts` `MeshQuality` interface + `CaseEntry.mesh_quality?`, decoded
  in `caseFromSidecar`; a compact **Mesh** block in the metrics panel (cells,
  max skewness, max non-orthogonality, max aspect ratio, OK/broken). Tests +
  :5174 fact-check.

**Acceptance:** `tsc` + full suite green; on :5174 the metrics panel shows a Mesh
block whose numbers match the sidecar; a `checkMesh` on a real case → block →
sidecar → manifest round-trips with no data loss.
**Commits:** one per step M.1–M.4.

---

## Deferred (not this round)
- Changing domain size (fixed in the cache at 2× body; only a readout here).
- Per-face y+ (needs a solved boundary layer; `checkMesh` doesn't report it).
