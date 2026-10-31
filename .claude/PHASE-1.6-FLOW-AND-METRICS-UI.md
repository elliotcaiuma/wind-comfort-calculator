# Phase 1.6 — Flow plane/density/vector-size controls + categorized metrics panel

Status: **in progress** (2026-10-31).
Viewer-only work — no new physics, no new baked cases, no pipeline changes.
One commit per step; fact-check each step before the next (standing rule).
Viewer runs on **:5174** (never 5173 — RTWT).

## Why / scope

Two refinements on top of the Phase 1.5 viewer:

1. **Flow customization** — the user picks the *plane* the streamlines/vectors live
   on (XY / YZ / XZ / full 3D), the *density* of that flow, and the *size* of vector
   arrows. Today these are hardcoded in `main.ts` (streamlines seed on an upstream
   rake at `n=10`; vectors subsample the full grid at `step=6`; arrow `lenScale=1.0`).
2. **Categorized metrics** — the metrics panel is a flat `<dl>` mixing force, Cp,
   domain and mesh rows; group them into collapsible dropdown sections.

**Decisions (user, 2026-10-31):** plane = **seed planes** (XY/YZ/XZ choose the
axis-aligned launch grid; streamlines then integrate through 3D, vectors are drawn
only on that plane; "3D" = full-volume/upstream-rake behavior); metrics grouped into
**6 sections** — Forces, Flow conditions, Convergence, Pressure (Cp), Mesh quality,
Domain.

## Stage table

| Step | What | Status |
|---|---|---|
| F.0 | Plan doc (this file) | ✅ |
| F.1 | Pure core: `ui/flowConfig.ts` + `geometry.axisSeedPlane` + `vectors` plane filter + tests | ✅ tsc + 161 TS |
| F.2 | Controls + main wiring: Flow options sub-row (Plane/Density/Vector size), `flow()`/`onFlow`, `rebuildStreamlines`/`rebuildVectors` | ✅ tsc + build |
| F.3 | Metrics panel → 6 collapsible `<details>` sections + CSS + test update | ✅ 163 TS |
| F.4 | `test:all` + `build` + :5174 fact-check | ✅ 163 TS + 64 py + build (manual :5174 check pending) |

## Design notes

- **`ui/flowConfig.ts`** (pure, node-tested): `FlowPlane = "3d"|"xy"|"yz"|"xz"`;
  `FlowChange { plane, density (0..1), vectorScale }`; `defaultFlow()` →
  `{ "3d", 0.5, 1.0 }`; `seedCount(density)` = `4 + round(density*16)` (4..20);
  `quiverStep(density)` = `max(2, round(10 - density*8))` (10..2); `planeToAxis`:
  xy→2 (constant z), yz→0 (constant x), xz→1 (constant y), 3d→null. Default
  density 0.5 → 12 seeds / step 6 (≈ today's 10 / 6).
- **`geometry.axisSeedPlane(axis, bbox, grid, n)`** — n×n seeds on the axis-aligned
  plane through the bbox center, spanning the other two axes over the projected
  building extent (+margin, clipped to the domain), reusing the range math pattern of
  `seedPlaneForBuilding`. `3d` keeps `seedPlaneForBuilding` (upstream rake) unchanged.
- **`vectors.quiverSamples`** — optional `planeAxis`/`planePos`: keep voxels within
  `spacing[axis]/2` of `planePos` (one-voxel-thick arrow plane). `buildVectorQuiver`
  already takes `lenScale`; wire `vectorScale` into it.
- **`controls.ts`** — "Flow options" sub-row in the Display ▾ panel (Plane select,
  Density slider 0–1, Vector-size slider 0.5–3 shown only in vectors mode), exposed as
  `flow()`/`onFlow` (the existing `slice()`/`onSlice` pattern).
- **`metricsPanel.ts`** — `MetricSection { id, title, rows }`; `MetricsData.sections`;
  grouping: Forces (Fd/Fl/Fs/Ftotal/Cd/Cl/Cs), Flow conditions (q/Aref/U∞/Re/θ/φ),
  Convergence (iters/Cd drift/momentum), Pressure (Cp max/min/mean-abs/std/p95),
  Mesh quality (cells/max skew/max non-orth/max aspect/mesh), Domain. Each section
  omitted when its source block is absent (existing graceful-degradation contract).
  `renderMetricsPanel` emits `<details class="metrics-section">` per section; Forces +
  Pressure open by default, the rest collapsed.

## Acceptance

`tsc` + full suite green; on :5174 — Plane XY/YZ/XZ moves the streamline seeds and
the vector quiver to that plane, 3D restores the rake/full quiver; Density changes
seed count/step live; Vector size scales arrows; the metrics panel shows six
collapsible sections with unchanged (sidecar-exact) values.
