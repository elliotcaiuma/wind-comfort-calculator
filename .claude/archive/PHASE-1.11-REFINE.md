# Phase 1.11 — Flow-display refinements

Status: **IN PROGRESS** — S1 done (2026-11-02); S2–S4 pending. (D1 resolved:
**physics frame, Z = up** — user-confirmed 2026-11-02.)

Four user-reported refinements to the flow display (streamlines + vectors). All
viewer-only (no CFD re-run). tower_smooth only. Each stage: implement → fact-check
on :5174 → `/code-review` (Standards + Spec) → commit.

## Issues (user reports, 2026-11-02)

1. **Density is not ROI-invariant.** The density control sets a fixed *number* of
   streamline seeds (`seedCount(density)`, 4→20). Narrowing the ROI packs the same
   seeds into less space, so the apparent density changes. Wanted: density =
   seeds-per-area, invariant under an ROI change. (The quiver is *not* affected —
   it voxel-subsamples the region, so its count already scales with the ROI.)

2. **3D coverage gaps.** In "3D" mode some parts of the domain have no streamlines.
   Root cause: the 3D branch seeds a single upstream rake sized to the *building
   footprint* (`seedPlaneForBuilding`, `geometry.ts:225`), not the region's
   cross-section — so the outer parts of the domain (the far y/z edges) get no seeds.

3. **Coordinate-frame inconsistency.** "When I tune z it moves y in the graph." The
   app shows coordinates in two frames: the **point inspector** is FOAM (z = up/
   height — `pointInspector.ts:167` feeds `[a,b,c]` straight into FOAM sampling) but
   the **3D view + gizmo/camera readout** are three.js (y = up/height —
   `cameraSpherical.ts:2`), and the **plane labels** (XY/YZ/XZ) follow the FOAM
   frame while the view is y-up. So "height" is Z in the inspector but Y in the view.

4. **Missing bottom layer.** Streamlines + vectors don't reach the ground: the flow's
   lowest layer sits ~1.2 m up (the grid's first voxel centre is at z ≈ 1.17 m, per
   the case sidecar), leaving a visible gap at the building base. The region is the
   voxel-**centre** hull (`sampleBounds`), not the full **cell** extent (which reaches
   z = 0, where `sampleField` is still defined via half-voxel clamping).

## Decisions

- **D1 (S3) — canonical user-facing frame — RESOLVED: the physics/FOAM frame (z = up).**
  The point inspector already uses it (no change). The fix brings the *view's*
  references into line: the gizmo triad + camera readout currently speak three.js
  (up-arrow = "Y", depth-arrow = "Z"), and the plane Position isn't labeled with the
  axis it sweeps. Convert those to the physics frame so the height axis is called "z"
  everywhere. The physics is untouched (only display/seam conversions change).

- **D2 (S4) — flow reaches the ground — recommended, low-risk.** Extend the flow
  region to the full **cell extent** (`sampleBounds` ± ½ voxel) instead of the
  voxel-centre hull, so the lowest layer sits at z = 0. Data-valid (the field is
  defined there via half-voxel clamping).

- **D3 (S1) — spacing model.** density 0→1 maps to a seed **spacing of 16 m → 4 m**
  (linear, tunable via the slider). The seed *count* is derived from the region's
  in-plane extent / spacing (capped to keep rebuilds responsive). `quiverStep` is
  unchanged.

## Stages

### S1 — Density as physical spacing (Issue 1)
- `ui/flowConfig.ts`: add `seedSpacing(density): number` (16→4 m); drop `seedCount`
  if unreferenced; keep `quiverStep`.
- `viewer/geometry.ts`: `axisSeedPlane` takes `spacing` (m) instead of `n`; per-axis
  count = `clamp(round(span/spacing) + 1, 1, cap)` → a rectangular grid at constant
  spacing, so a smaller ROI yields fewer seeds at the *same* spacing. Add the cap.
- `main.ts`: `rebuildStreamlines` passes `spacing = seedSpacing(v.f.density)`.
- Tests: `flowConfig` (spacing range + monotonic); `geometry` (same spacing ⇒
  per-area count invariant as the region shrinks; cap holds).
- Fact-check: pick a density, note the metres between lines; narrow the ROI (X− to
  half) — spacing (m) unchanged, count drops.
- Commit.

**Done (2026-11-02).** `seedSpacing` = 16→4 m; `gridCount(span, spacing)` + a
shared `gridPositions(lo, hi, spacing)` seam (extracted per code-review so the
index→position math lives in one tested place) drive `makeSeedPlane` /
`axisSeedPlane` / `seedPlaneForBuilding` at a rectangular constant-spacing grid;
`main.ts` passes `seedSpacing(v.f.density)`. 234 app tests (incl. an explicit
"ROI-invariant: same spacing ⇒ fewer seeds, same gap" test) + tsc clean, live
smoke on :5174 (density/plane/ROI, 0 errors). Code-review (Standards + Spec):
Spec fully met, no scope creep; 4 Standards items fixed (docstring/field-doc,
`gridPositions` dedupe, test rename).

### S2 — Full-region 3D coverage (Issue 2)
- `main.ts`: the 3D branch seeds the **region's flow-entry face** over the full
  cross-section via `axisSeedPlane` (entryAxis = argmax |d|, `position` = the region
  face the wind enters, `region` = the ROI) instead of `seedPlaneForBuilding`.
  Pre-baked data is φ = 0 so the entry face is unambiguous; document the φ ≠ 0
  single-face approximation.
- `geometry.ts`: remove `seedPlaneForBuilding` + its tests if now unused (else keep
  with a legacy note) — decide from remaining references during impl.
- Fact-check: 3D shows streamlines across the whole domain cross-section (no empty
  corners), matching the quiver extent.
- Commit.

### S3 — Coordinate-frame consistency (Issue 3) — **physics frame, z = up**
Three sub-pieces, all display-only (the physics / point inspector already use z = up):
- **S3a — gizmo camera readout → physics frame.** Convert the camera's three.js world
  position to FOAM before formatting (`[X,Y,Z]_three → [X, -Z, Y]_foam`), so the
  readout reports x (right), y (depth), **z (up/height)**. `cameraSpherical.ts`
  formatting + the call site in `main.ts` (the `gizmoReadout` update).
- **S3b — gizmo triad → physics frame.** `buildAxisGizmo` (axisGizmo.ts): up-arrow
  (three +y) = **Z** (blue, the height axis); depth-arrow = **Y** (green) pointing
  away from the viewer (three −z = +foam y); +x (red) unchanged. So the on-screen up
  arrow is labeled "Z", matching the point inspector + controls.
- **S3c — plane Position labeled by the swept axis.** The Position readout says which
  physics coordinate it sets: XY plane → "Height (z)"; XZ plane → "Depth (y)";
  YZ plane → "Across (x)". Removes the "I was tuning z but it moved y" ambiguity —
  the label states the swept coordinate. (Plane names XY/YZ/XZ stay — they're correct
  in the physics frame.)
- Fact-check: pick the XY plane, drag Position → the up-arrow (labeled Z) + the
  readout's z move together, and the building lifts; the point inspector's z matches.
- Commit.

### S4 — Flow reaches the ground (Issue 4)
- `ui/flowPlane.ts` / `viewer/geometry.ts`: make the region bounds (and the ROI
  z-extent) use the cell extent (`sampleBounds` ± ½ voxel) so the region reaches
  z = 0 on the ground side.
- Fact-check: on :5174 the lowest streamline/vector layer sits at z ≈ 0 (building
  base), no gap.
- Commit.

## Housekeeping (independent, ready to land)
- Stage-2 review fixes (4 low-severity Standards items): extract `setFull()` in
  `roiControls.ts`; extract `fmtMetres` into `editableValue.ts`; drop the dead
  `.roi-row { gap }` CSS; keep `liveValue` (documented as the Display-menu seam).
  Plus the Spec-axis findings once they land.

## Out of scope (deferred)
- Oblique/tilted cut planes; ROI persistence across reloads; re-sampling the CFD
  grid so the first voxel centre is at z = 0 (a *data* change, not viewer); other
  buildings (Phase 5).

## Verification
Per stage: `cd app && npx vitest run` + `npx tsc --noEmit`, fact-check on :5174
(the tower_smooth case), `/code-review` (Standards + Spec), commit.
