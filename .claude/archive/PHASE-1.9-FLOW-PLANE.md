# Phase 1.9 — Flow Plane: one seam, two renderers

Viewer-only refinements to the Display ▾ **Flow** controls. Fixes two bugs and
adds one feature (the "sweep"), all driven by a single new pure module so the
streamline and vector modes stop disagreeing about *where* they draw.

Scope locked with the user (2026-11-01):
- **Self-defined plane = axis cut + position** (pick X/Y/Z, slide its position).
  No oblique/tilted normal UI. (F2 folds into the sweep.)
- **3D vectors bound to the building neighbourhood** (not the whole ~224 m domain).

## Context — the four items

| # | Item | Kind |
|---|---|---|
| **B1** | "Streamlines" and "Vectors" sit on one wrapping row; the labels land at different heights. → **two separate rows.** | bug (layout) |
| **B2** | The vector quiver and the streamlines cover **different regions**; and on a plane (e.g. XY) **no vectors render at all.** | bug (design) |
| **F1** | After picking a plane (e.g. XY), **sweep its position** — adjust the z-coordinate of the XY plane. | feature |
| **F2** | A **self-defined plane** the user picks. → satisfied by F1 + the existing X/Y/Z select. | feature |

### Root cause (B2)

"the plane" is a **shallow** concept duplicated across two files with two
different representations — no locality, and one half is broken:

- **Streamlines** seed via `viewer/geometry.ts → axisSeedPlane`: an n×n grid
  *on the plane through the building centre*, clipped to a ~55×40 m patch
  around the tower. Always populated.
- **Vectors** filter via `viewer/vectors.ts → quiverSamples` with a
  *half-voxel slab* test (`|coord − planePos| ≤ spacing/2`) run over only every
  `step`-th voxel layer.

Confirmed on the real tower case (z-spacing **2.344 m**, `quiverStep(0.4)=7`):
sampled z-layers sit at 1.17 / 17.58 / 33.99 / 50.39 m…, but the XY-plane target
is `planePos = bbox-centre z = 25 m` with tolerance 1.17 m. Nearest layers are
7.4 m and 9.0 m away → **zero voxels survive → no vectors.** The filter must
*snap to the nearest layer*, not test a tolerance. And even where it does
render, the slab spans the whole cross-section while the streamlines cover only
the building patch — two different regions.

B1 is a CSS accident: the Mode radios share a `.radio-group` (`flex-wrap: wrap`),
so "Vectors" wraps under "Streamlines".

## The design — one **flow-plane** seam (deep module)

Pull the plane into **one pure module** — the single source of truth for "which
plane / region is the user viewing" — and give each renderer a thin **adapter**.

**New module `app/src/ui/flowPlane.ts`** (pure, no three.js, node-testable):

```ts
import type { BBox, Vec3 } from "../viewer/geometry";

export type PlaneKind = "3d" | "xy" | "yz" | "xz";          // held-FOAM-axis cut
export interface PlaneSpec { axis: 0|1|2; pos: number; }    // held axis + its value (m)
export interface GridBox { origin: Vec3; spacing: Vec3; dims: [number,number,number]; }

export function planeToAxis(kind: PlaneKind): 0|1|2|null;  // xy→2, yz→0, xz→1, 3d→null
export function resolvePlane(kind: PlaneKind, position: number): PlaneSpec | null; // null for "3d"

/** The region of interest: building bbox grown ×`factor` + `marginM`, clipped
 *  to the sampleable domain. The SAME box both renderers clip to → the domains
 *  match by construction. Shares `growAxis` with axisSeedPlane so they can't drift. */
export function regionBox(bbox: BBox, grid: GridBox, factor = 1.5, marginM = 10): BBox;

/** Snap a plane to the nearest voxel layer (the B2 fix): the index along
 *  `spec.axis` whose layer is closest to `spec.pos`, clamped to [0, dims-1].
 *  Guarantees a populated layer. */
export function planeLayer(spec: PlaneSpec, grid: GridBox): { index: number; pos: number };
```

`planeToAxis` **moves** here (re-exported from `flowConfig.ts` for existing
imports). `growAxis(bbox, grid, axis, factor, marginM) → [lo,hi]` is extracted
into `flowPlane.ts` and reused by both `regionBox` and `axisSeedPlane` (the
locality win: the "region" is defined once).

### Adapters (thin, in `main.ts`)

- **Streamlines** (`rebuildStreamlines`): `spec = resolvePlane(f.plane, f.position)`.
  3D → `seedPlaneForBuilding` (upstream rake, unchanged); plane →
  `axisSeedPlane(spec.axis, bbox, grid, n, { position: spec.pos })` — new
  `position` override (default = centre, preserving today's behaviour), in-plane
  range grown via the shared `growAxis` (= `regionBox`'s footprint).
- **Vectors** (`rebuildVectors`): `spec` + `region = regionBox(bbox, grid)` +
  `layer = spec ? planeLayer(spec, grid) : null`. Call
  `quiverSamples(vel, { solid, step, region, ...(layer ? { planeAxis: spec.axis, planeIndex: layer.index } : {}) })`.

`quiverSamples` contract change (still pure):
- replace `planeAxis`+`planePos` (world value + tolerance) with `planeAxis`+
  `planeIndex` (the snapped voxel index) — keep a voxel iff its index along
  `planeAxis` equals `planeIndex` (no tolerance → always populated);
- add `region?: BBox` — keep only voxels whose centre is inside it (bounds both
  the 3D volume **and** the in-plane extent to the neighbourhood).

`axisSeedPlane` gains an optional `{ position?: number }` (held coordinate;
default `center[axis]`).

### UI (`controls.ts` + `index.html` CSS)

- **B1 — Mode two rows:** drop the `.radio-group` span. Row 1 =
  `labelledRow("Mode")` + radio "Streamlines"; Row 2 = `labelledRow("")` (empty
  label reserves the 74 px column) + radio "Vectors". Radios stay
  `name="flow"` (mutually exclusive); track both in `flowRadios[]` for `sync()`.
  Remove the now-dead `.radio-group` CSS rule.
- **F1 — Position slider:** a `labelledRow("Position")` + range + live metres
  readout in the Flow section (after the Plane select). Shown **only** when a
  plane is active (`syncPlaneOptions()`, mirrors `syncFlowOptions()`).
  `FlowChange` gains `position: number` (`defaultFlow()` adds `position: 0`).
  A new `Controls.setPlaneDomain(min, max, step, value)` handle mirrors
  `setSliceDomain`; `main.ts` rescales it to the normal-axis domain (origin …
  origin+(n−1)·spacing) on case load **and** on plane change, defaulting to the
  building centre along that axis. `f.position` feeds `resolvePlane`.

## Files

- **new** `app/src/ui/flowPlane.ts` — the seam (+ `growAxis`).
- `app/src/ui/flowConfig.ts` — `FlowChange.position`, `defaultFlow`, re-export `planeToAxis`.
- `app/src/viewer/geometry.ts` — `axisSeedPlane` `{position}`; use shared `growAxis`.
- `app/src/viewer/vectors.ts` — `quiverSamples` (`planeIndex`, `region`).
- `app/src/main.ts` — both adapters wired to the seam; `setPlaneDomain` rescale.
- `app/src/ui/controls.ts` — Mode two rows; Position slider + handle.
- `app/index.html` — drop `.radio-group` rule.

## Tests

- **new** `app/tests/flowPlane.test.ts`: `resolvePlane` (3d→null, xy→axis 2, …);
  `planeLayer` snap + clamp (the tower 2.344 m case → index 10 @ z≈24.61);
  `regionBox` vs a hand-computed grown-and-clipped box; `planeToAxis` mapping.
- `app/tests/vectors.test.ts`: `planeAxis/planePos` → `planeAxis/planeIndex`;
  + a stepped-grid plane test proving the layer is **non-empty** (the B2 scenario);
  + a `region` test (quiver bounded to the box).
- `app/tests/flowConfig.test.ts`: `defaultFlow` now carries `position: 0`.
- `app/tests/geometry.test.ts`: `axisSeedPlane` honours `position` (held coord moves).

## Stages (one by one; fact-check on :5174 then commit each)

**STATUS: ALL 4 STAGES COMPLETE (2026-11-02).** 1 = `e1b0957` (+ `b93b2da`
harden seam). 2 = `dec5882`. 3 = `2de5c08` (+ `4bf517d` review fixes). 4 = this
doc + memory/CLAUDE.md. 209 app tests, tsc clean, fact-checked on :5174.

1. **Seam + wire (B2 + 3D domain).** `flowPlane.ts` + `quiverSamples`
   (`planeIndex`/`region`) + `axisSeedPlane` `position` + `main.ts` adapters.
   Pure functions TDD-first. Fact-check: switch XY/YZ/XZ → vectors now appear
   **and** cover the same patch as the streamlines; 3D vectors bound to the
   neighbourhood (not the whole domain). → commit.
2. **Mode two rows (B1).** `controls.ts` DOM + `sync()` + CSS. Fact-check: two
   aligned rows, switching modes works, no wrap, no dead `.radio-group`. → commit.
3. **Position sweep (F1/F2).** `FlowChange.position` + slider + `setPlaneDomain`
   + show/hide + `main.ts` rescale on load/plane-change + `f.position` into
   `resolvePlane`. Fact-check: pick XY, drag Position → **both** streamlines and
   vectors move to that z; readout in m; row hidden in 3D. → commit.
4. **Docs + memory.** This file committed; update `MEMORY.md` +
   `ui-improvement-roadmap` + parent `bussiness/CLAUDE.md` Status Log. → commit.

## Verification

- `npm run test:all` (or `cd app && npx vitest run`) — all green, tsc clean.
- `npm run dev` → **:5174** (never 5173), `browse` the tower case:
  - Mode shows two aligned rows; both render.
  - XY/YZ/XZ: vectors present, region == streamline region (the B2 fix).
  - 3D: vectors hug the building neighbourhood (not the 224 m domain).
  - Position sweep: XY → drag → lines + arrows track the z; metres readout.

## Out of scope (deferred)

Oblique/tilted plane (angle-UI + oblique-slice sampling) — the seam
(`resolvePlane`/`regionBox`) is built so it can grow into it, but per the 2026-11-01
decision it is not built now.
