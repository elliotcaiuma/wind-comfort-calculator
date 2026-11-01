# Phase 1.10 — Region of interest + editable value readouts

Viewer-only. Two asks, one seam:

1. **"The plane of vectors is too small — keep it the same as the streamline."**
   Today the vector quiver is bounded by `regionBox` (building ×1.5 + 10 m) while
   the streamlines integrate out of that box all the way to the domain edge — so on
   a cut plane the arrows cover a small patch and the streamlines fill the plane.
   Fix: make **one region box** that both renderers honour, and default it to the
   **full CFD domain** so the arrows reach as far as the streamlines do.
2. **"A Region-of-interest dropdown at the right, above point inspection, with
   +x/−x/+y/−y/+z/−z sliders to set the domain I want to see."** A user box that
   *restricts* the region from the full domain downward. Both arrows and streamlines
   follow it.
3. **"Double-click a position number and type it instead of dragging — for all
   related UI."** A shared double-click-to-edit readout, applied to every value
   readout (Position, Slice, Density, Vector size, Opacity, and the six ROI sliders).

## Locked decisions (user, 2026-11-02)

| # | Decision | Value |
|---|---|---|
| D1 | Default region | **The full domain the CFD was solved on** (the sampleable voxel-centre box: `origin … origin+(dims−1)·spacing` per axis). At this default the arrows fill the whole domain = where the streamlines already flow → they match with no interaction. |
| D2 | Streamlines leaving the region | **Stop at the edge.** `integrateStreamline` gains a `region` stop condition. At the full-domain default this is the domain edge — identical to today's `sampleField→null` stop, so nothing regresses; narrowing the region clips the flow at the box edge. |

The region is a **single `BBox`** consumed by all four of: the vector quiver
(`region:` opt), the plane seed footprint (`axisSeedPlane`), the rake seed filter
(`rebuildStreamlines` drops seeds outside it), and the streamline integrator
(`integrateStreamline` `region` stop). One box, two renderers → they match by
construction. The box is **building-centre-relative**: six offsets (−/＋ extent per
axis from the building centre), each clamped to `[0, domainExtentOnThatSide]`.

## Root cause (ask 1)

The quiver region (`regionBox`) and the streamline seed footprint (`axisSeedPlane`)
use the **same** `growAxis` box — so the *seeds* and *arrows* already agree in
footprint. The mismatch is that **streamlines integrate out of it** (to the domain
edge) while **arrows don't extend**. So "vectors too small" = arrows only fill the
building patch, streamlines reach the domain edge. Defaulting the shared region to
the full domain fixes it: arrows fill the domain (= the streamlines' reach).

## The design

### Pure seam — extend `ui/flowPlane.ts` (the region seam)

`regionBox` (the auto box) stays for reference; the ROI is the user box. New, pure,
node-testable:

```ts
export interface RoiOffsets { xNeg: number; xPos: number; yNeg: number; yPos: number; zNeg: number; zPos: number }
// metres, each >= 0, measured from the building centre.

/** centre ± offsets, clamped to the sampleable voxel-centre box. */
export function roiBox(centre: Vec3, grid: GridBox, off: RoiOffsets): BBox;

/** Full-domain offsets: each side = the extent from centre to that domain edge
 *  (>= 0). roiBox(centre, grid, roiDefaults(...)) === the sampleable box. */
export function roiDefaults(centre: Vec3, grid: GridBox): RoiOffsets;

/** Per-axis slider geometry: how far the −/＋ sides can extend from centre, and
 *  the step. negMax = centre−domLo, posMax = domHi−centre, step = spacing. */
export function roiExtent(centre: Vec3, grid: GridBox, axis: 0|1|2): { negMax: number; posMax: number; step: number };
```

`roiDefaults` derives from `roiExtent` (one source of truth for the domain edges).
Clamp to `sampleBounds(grid)` (reuse from `viewer/geometry.ts`). Enforce a min span
like `growAxis` so a degenerate (near-zero) offset still draws something.

### Geometry — `viewer/geometry.ts`

- `axisSeedPlane(axis, bbox, grid, n, opts)` — add `opts.region?: BBox`. If
  provided, the two in-plane axes span `[clamp(region.min[a]), clamp(region.max[a])]`
  (clipped to the domain) **instead of** `growAxis`. Held-axis sweep (`position`)
  unchanged. No `region` → `growAxis` (backward compat).
- `integrateStreamline(f, seed, opts)` — add `opts.region?: BBox`. Stop when the
  next path point leaves the region (the `inSolid` pattern, for the box). At the
  full-domain region this coincides with the existing `sampleField→null` stop.
- (small) `inRegion(p: Vec3, box: BBox): boolean` — strict-inside test, for the
  seed filter.

### `main.ts` — wire the seam

- `flowView()`: `const centre = centreOf(bbox); const off = roiControls ? roiControls.read() : roiDefaults(centre, grid); const region = roiBox(centre, grid, off);` (replaces `regionBox(bbox, grid)`). Returns `region`.
- `rebuildStreamlines()`: seeds as today (plane → `axisSeedPlane(..., { position, region })`, 3D → `seedPlaneForBuilding`), then `seeds = seeds.filter((s) => inRegion(s, v.region))` (drops rake/plane seeds outside the box), then `integrateStreamline(v.vel, s, { solid: v.bbox, region: v.region })`.
- `rebuildVectors()`: `region: v.region` (call unchanged; the box is now the ROI).
- `let roiControls: RoiControls | null = null` — built at init (before the first
  `load`), so `flowView()` can read it. `load()`: call `roiControls.setDomain(...)`
  (rescale the 6 sliders to the case domain, values = full) **before**
  `rebuildStreamlines()/rebuildVectors()`, mirroring `syncPlaneDomain`. `onRoi`
  handler → `rebuildStreamlines(); rebuildVectors(); applyFlowVisibility(controls.state())`
  (flow renderers only — no slice/legend, same as `onFlow`).

### UI — new `ui/roiControls.ts` (mirror `pointInspector.ts`)

`buildRoiControls(container, onRoi: (off, changed: RoiKey) => void): RoiControls`,
`RoiControls = { el, setDomain(d), read(): RoiOffsets }`. A `<details
class="roi-block">` "Region of interest" (default open — it's the control that
fixes the reported bug) holding six labelled rows — `X−, X+, Y−, Y+, Z−, Z+` — each
a range slider (min 0, max = that side's domain extent, step = grid spacing) + an
**editable readout** in metres, plus a **Reset** button (back to full domain).
`setDomain` rescales all six from `roiExtent` and sets values to the full extent
(reset behaviour). `read()` returns the six slider values as `RoiOffsets`.
`onRoi` fires on each slider `input` / Reset. Appended to `#metrics` between the
coordinate control and the point inspector (the "just above point inspection" spot).

### Shared double-click-to-edit readout — new `ui/editableValue.ts`

`makeEditableReadout(slot, slider, fmt): HTMLElement` — a `.display-val` span that
(a) mirrors `slider.value` via `fmt` on `input`, and (b) on **dblclick** swaps its
content for a number `<input>` (pre-filled from `slider.value`, min/max/step read
from the slider), focus + select-all. **Enter/blur** → parse, clamp to
`[slider.min, slider.max]`, snap to step, write `slider.value`, dispatch `input`
(the existing listener refreshes the span + the handler re-renders the scene).
**Esc** → cancel, restore the span. min/max/step come from the slider's own
attributes, so `scaleSlider` rescales still work (the next edit clamps to the new
domain). The blank-until-rescaled readouts (Position, Slice) pre-fill the input from
`slider.value` (numeric), not the blank text — so editing before a rescale is safe.

- `controls.ts`: `liveValue` is re-implemented on top of `makeEditableReadout`
  (same signature `(slot, slider, fmt)`). `liveSliderRow` unchanged (it calls
  `liveValue`). Net effect: Position, Slice, Density, Vector size, Opacity readouts
  all become dblclick-editable with one change. The ROI module uses the same helper.

## Files

- **new** `app/src/ui/editableValue.ts` — the shared dblclick-to-edit readout.
- **new** `app/src/ui/roiControls.ts` — the Region-of-interest panel (DOM layer).
- `app/src/ui/flowPlane.ts` — `RoiOffsets`, `roiBox`, `roiDefaults`, `roiExtent`.
- `app/src/viewer/geometry.ts` — `axisSeedPlane` `region` opt; `integrateStreamline`
  `region` stop; `inRegion`.
- `app/src/main.ts` — `flowView` region = ROI; `rebuildStreamlines` seed filter +
  region; `roiControls` build + `setDomain` on load + `onRoi`.
- `app/src/ui/controls.ts` — `liveValue` → `makeEditableReadout`.
- `app/index.html` — `.roi-block` CSS (match the aside block / `.display-val` style).

## Tests (node, vitest)

- `flowPlane.test.ts`: `roiDefaults` → the sampleable box (tower: full domain);
  `roiBox` (full, asymmetric narrow, and the near-ground −z clamp where the domain
  floor limits one side); `roiExtent` (asymmetric tower z: negMax ≠ posMax);
  `roiBox(centre, grid, roiDefaults(...)) === sampleBounds(grid)`.
- `geometry.test.ts`: `axisSeedPlane` with `region` spans the region's in-plane
  extent (not `growAxis`); `integrateStreamline` with `region` stops when the path
  leaves the box (a seed whose flow would cross the boundary ends at the edge);
  `inRegion` (inside / on-edge / outside).
- `editableValue` pure logic (if any is separable): clamp + snap on commit. The
  DOM swap is fact-checked on :5174 (node has no DOM).

## Stages (one by one; fact-check on :5174 then commit each, then /code-review)

**STATUS: pending (planned 2026-11-02).** Decisions D1 (full-domain default) + D2
(stop-at-edge) locked with the user.

1. **Seam + full-domain default (asks 1 + 2's behaviour, no UI).** `flowPlane.ts`
   ROI fns + `geometry.ts` `region` opts + `main.ts` `flowView`/rebuilds using
   `roiDefaults` (full domain). Pure-first TDD. Fact-check: on a cut plane the
   arrows now fill the **whole plane** (the B-fix); streamlines unchanged at the
   domain edge; 3D arrows fill the domain. → commit.
2. **Region-of-interest panel + editable readouts (ask 2 UI + ask 3).**
   `editableValue.ts` + `roiControls.ts` + `main.ts` wiring (build, `setDomain`,
   `onRoi`) + `controls.ts` `liveValue` refactor + CSS. Fact-check: open the panel
   (it's above point inspection); drag `X−` → **both** arrows + streamlines narrow
   together; dblclick a readout → type → Enter → region narrows; works in 3D and on
   each plane; Reset → full domain; the top-bar Position/Slice/Density/Vector/Opacity
   readouts all dblclick-edit. → commit.
3. **Docs + memory.** This file (STATUS complete) + `MEMORY.md` +
   `ui-improvement-roadmap` + parent `bussiness/CLAUDE.md` Status Log. → commit.

## Verification

- `cd app && npx vitest run` — all green, `tsc` clean.
- `npm run dev` → **:5174**, tower case:
  - Default: arrows span the full domain (3D + on a plane); streamlines reach the
    domain edge (unchanged); no console errors.
  - Region of interest (above point inspection): drag `X−`/`Y+`/… → the arrow
    quiver **and** the streamlines narrow to the box together; a streamline that
    would leave the box stops at the edge (D2).
  - Editable readouts: dblclick Position / Slice / Density / Vector / Opacity / any
    ROI value → type a number → Enter → it takes effect and the readout updates;
    Esc cancels; out-of-range clamps.
  - Reset → full domain.

## Out of scope (deferred)

- ROI **persistence across case reloads** (resets to full domain on each load for
  now; the point inspector keeps its point — easy follow-up if wanted).
- Binding the **slice overlay** to the ROI (the slice has its own position slider).
- Per-axis min/max in **absolute** world metres (the design is building-centre
  relative; absolute is a trivial remap of the same `roiBox`).
