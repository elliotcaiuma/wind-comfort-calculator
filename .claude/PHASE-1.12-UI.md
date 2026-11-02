# Phase 1.12 — UI consistency pass

Viewer-only. One user ask ("unify all the UI type") unpacked into five concrete
changes, plus a companion ask that the default camera should follow the geometry,
plus a mid-pass add (S7) for a streamline path toggle:

1. **Display menu → the same UI as FORCES, just above it.** The Display `<details>`
   is now a `metrics-section` collapsible (small-caps header + default ▸ marker),
   relocated into the right `#metrics` aside *between the comfort badge and the
   FORCES section* (not a floating toolbar button, not above the badge).
2. **Unify the control idioms.** The Display panel mixes radios (Streamlines/
   Vectors) and checkboxes (Slice / Force arrows / Wind indicator / Ground plane),
   and its dropdowns (Plane / Axis / Colour) were unthemed (native) while the
   top-bar case selector is themed. → **Streamlines/Vectors = a segmented button
   group; the four overlays = individual ON/OFF toggle buttons; every dropdown
   shares one themed skin.**
3. **Unify the coordinate terminology.** The camera + point readouts use θ (from
   up) / φ (azimuth); the wind direction used the `az`/`el` abbreviations. →
   **two frames, full words**: camera/point keep θ/φ (polar); the wind keeps
   azimuth/elevation but spelled out in full words (drop `az`/`el`). No values change.
4. **"Back to default" button under the Display menu** — resets the camera to the
   default framing.
5. **Default camera dependent on the geometry size** — the default position/target
   are derived from the building bbox (target = building centre, distance ∝ the
   building's largest dimension, fixed 3/4 viewing direction) instead of being
   hardcoded for the tower. The reset button returns to this same adaptive default.

Plus a **UI guide** (`.claude/UI-GUIDE.md`) for future UI work + a CLAUDE.md update
pointing at it.

## Locked decisions (user, 2026-11-02)

| # | Decision | Value |
|---|---|---|
| D1 | Display menu position | Just **above FORCES** (below the comfort badge), in the right `#metrics` aside. |
| D2 | Display menu UI | **Same collapsible as FORCES** — the `.metrics-section` class (small-caps header, default ▸ marker), not a custom button. |
| D3 | Control unification | **Segmented button group** for the mutually-exclusive mode (Streamlines/Vectors); **individual ON/OFF toggle buttons** for the independent overlays; the **Plane (3D/XY/YZ/XZ) stays a themed dropdown**. Every `<select>` in the app shares one themed skin. |
| D4 | Coordinate frames | **Two frames, full words.** Camera/point = polar θ/φ (unchanged). Wind = azimuth/elevation in full words (drop `az`/`el` abbreviations). **No values change.** The data-layer `az`/`el` fields + `cachekey` `dirAttr` are **untouched** (hash + sidecar contract). |
| D5 | Default camera | **Geometry-driven.** Target = building centre; distance = `4.5 × max-dim` (~225 m for the 50 m tower — matches the old fixed view, so the tower case is unchanged); fixed 3/4 viewing direction. |
| D6 | Reset button | "Back to default" under the Display menu → applies the D5 adaptive default. |

## The design

### S1 — Display menu reposition (`.metrics-section` UI) — DONE

- `ui/metricsPanel.ts` — `renderMetricsPanel` now keeps the comfort badge in a
  **persistent `.metrics-badge` slot at the top of the aside** (updated in place
  each load, *out* of `.metrics-body`), and rebuilds only the metric sections in
  `.metrics-body` (created once, right after the badge). The Display `<details>` —
  a persistent sibling `main.ts` inserts between the badge and `.metrics-body` —
  therefore reads as the section just above FORCES.
- `ui/controls.ts` — the Display `<details>` carries the
  `metrics-section` class (`"metrics-section display-menu"`), so the summary
  inherits the same small-caps header + default ▸ marker as FORCES.
- `index.html` — the old custom button CSS (`.display-menu > summary` flex card,
  `::after` ▾, marker-hide) is **removed**; `.display-panel` is in-flow content
  (indented `margin-left:0.5rem`).
- Aside order after load: `.metrics-badge` → `.display-menu` → `.metrics-body`
  (FORCES, FLOW CONDITIONS, …) → `.coord-control` → `.roi-block` → `.point-inspector`.

### S2 — Unified controls (segmented + toggle buttons)

`ui/controls.ts` + `index.html`. Two new small DOM helpers, both thin wrappers
over a shared button recipe so the whole panel is one family:

- **Segmented group** (`segGroup`): a row of adjacent `<button>`s, one `.active`
  (filled) at a time; used for **Streamlines / Vectors**. Replaces the two radios
  (the `name="flow"` exclusivity is now `active`-class bookkeeping). `syncFlowOptions`
  (vector-row show/hide) is unchanged in meaning.
- **Toggle button** (`toggleBtn`): a single `<button>` with an ON (filled) / OFF
  (dim) state; used for **Slice / Force arrows / Wind indicator / Ground plane**.
  Replaces the checkboxes. `setForcesAvailable` (disable the Force-arrows control
  when a case has no forces block) still applies — now to the button.
- **Themed dropdown**: a single `#metrics select` skin (already added in S1) so
  the Plane / Axis / Colour selects match the top-bar `#controls select`.

State flow is unchanged: the handlers still call `setFlow` / `toggleOverlay` on
`displayConfig` (whose unit tests are untouched); only the DOM control that
captures the click changes. The `Controls` interface is unchanged (no new public
members — the reset button, S3, is exposed via a new `resetView()` handle).

### S3 — Geometry-driven default view + "back to default"

New **`viewer/cameraView.ts`** — the pure math is node-testable, the apply is a
thin three.js wrapper (fact-checked):

```ts
export const DEFAULT_VIEW_DIR: Vec3;   // fixed 3/4 view, three frame (y-up): az 45°, el ≈ 17°
export const DEFAULT_VIEW_SPAN = 4.5;  // distance = 4.5 × building max-dim
export interface DefaultView { target: Vec3; distance: number; }
/** target = foamToThree(building centre); distance = 4.5 × max(dim). Pure. */
export function defaultView(bbox: BBox): DefaultView;
/** apply to camera + controls (three.js; not node-testable). */
export function applyDefaultView(camera, controls, bbox): void;
```

- `ui/controls.ts` — a **"Back to default" button** at the bottom of the Display
  panel (below Overlays), `Controls.resetView()` exposes the handler. `main.ts`
  wires it: `resetView` → `applyDefaultView(handles.camera, handles.controls, slBBox)`.
- `main.ts` — on first `load()` (and on the reset button) call
  `applyDefaultView(...)` so the case opens framed on the building. The
  hardcoded `camera.position.set(150,90,150)` / `controls.target.set(0,25,0)` in
  `scene.ts` stays as the *pre-first-load* placeholder (there's no geometry yet);
  the first `load` overrides it with the adaptive default.
- Tower case is unchanged: `foamToThree((0,0,25)) = (0,25,0)` (old target) and
  `4.5 × 50 = 225` (≈ old 222 distance), same 3/4 direction.

### S4 — Coordinate unification (wind → full words)

Display-only. **No** change to `data/cases.ts` (`az`/`el` fields = sidecar
contract) or `data/cachekey.ts` (`dirAttr` = hash input).

- `ui/casePicker.ts` — status-bar label `"az ${c.az}° el ${c.el}°"` →
  `"azimuth ${c.az}° · elevation ${c.el}°"`.
- `ui/controls.ts` — the wind selector tooltip `"azimuth (wind blows toward)"`
  stays a full word (already is); the label is `azimuth`.
- `viewer/windIndicator.ts` — fix the header comment that mislabels the wind
  frame as "azimuth θ / elevation φ" (a third, conflicting convention); it is
  **azimuth / elevation** (no θ/φ — those are the camera/point polar symbols).
- `viewer/cameraSpherical.ts` + `ui/pointInspector.ts` — unchanged (already θ/φ
  polar).

### S7 — Streamline Pinned / Free path toggle (mid-pass add)

User: on a cut plane (XY/YZ/XZ), let the streamlines either **stay on the plane**
(a clean 2D slice) or be **continuous in 3D** (only the seed on the plane, the
path may cross out of it) — a switch, shown only for the streamline mode.

- **`ui/flowConfig.ts`** — `FlowChange` gains `pinToPlane: boolean` (default
  **`true`** = pinned = the prior behaviour, so no regression on load).
- **`ui/controls.ts`** — a **Path** segmented group (`Pinned` / `Free`, the §3a
  primitive) under OVERLAYS; shown only when Mode = Streamlines **and** a cut
  plane is active (`syncPathOptions()` — hoisted, called on build + mode/plane
  handlers + `sync()`). Mirrored by `let flowPin`, read in `readFlow()`.
- **`main.ts`** — `rebuildStreamlines` passes `planeAxis` to
  `integrateStreamline` only when pinned (free = full 3D velocity); a `"pin"`
  flow change **skips** the vector rebuild (vectors are always on the plane
  layer, so a pin change can't affect them).
- Vectors and the full-3D view are unaffected (no held axis / always on-layer).

### S5 — UI guide + CLAUDE.md

- **`.claude/UI-GUIDE.md`** — the canonical UI system: the four control
  primitives (segmented group, toggle button, themed dropdown, labelled slider
  row with editable readout), the layout rules (the `#metrics` aside order, the
  `metrics-section` collapsible, the top-bar `#controls`), the two coordinate
  frames (polar θ/φ for positions, azimuth/elevation in full words for the wind),
  and the palette/typography tokens. Every future UI feature should use the
  primitives, not invent new ones.
- `CLAUDE.md` — a short "UI conventions" pointer to the guide.

## Files

- `app/src/ui/metricsPanel.ts` — S1 badge slot.
- `app/src/ui/controls.ts` — S1 class; S2 segmented + toggle buttons; S3
  `resetView` + Back-to-default button; S4 wind selector label.
- `app/src/ui/casePicker.ts` — S4 status-bar label.
- `app/src/viewer/cameraView.ts` — **new** (S3 default-view math + apply).
- `app/src/viewer/scene.ts` — S3 (placeholder default, unchanged behaviour).
- `app/src/viewer/windIndicator.ts` — S4 comment fix.
- `app/src/main.ts` — S3 apply-on-load + reset wiring; S7 pin-aware
  `rebuildStreamlines` + skip-vector-rebuild on `"pin"`.
- `app/src/ui/flowConfig.ts` — S7 `pinToPlane` field.
- `app/index.html` — S1 panel CSS; S2 button + select skins.
- `app/tests/cameraView.test.ts` — **new** (S3 `defaultView` pure math).
- `.claude/UI-GUIDE.md` — **new** (S5).
- `CLAUDE.md` — S5 pointer.

## Tests (node, vitest)

- `cameraView.test.ts` (new): `defaultView` on the tower bbox → target
  `foamToThree((0,0,25)) = (0,25,0)`, distance `4.5 × 50 = 225`; on a scaled bbox
  (e.g. a 100 m tower) → distance `4.5 × 100 = 450` (scales with size); on an
  off-centre bbox (float) → target at the float centre. `DEFAULT_VIEW_DIR` is a
  unit vector.
- `displayConfig` / `flowConfig` tests — unchanged (the state transitions are
  untouched; only the DOM control changed).

## Stages (one by one; fact-check on :5174 then commit each; push each commit to
## GitHub; /code-review at the end)

**STATUS: S1–S5 done + fact-checked (2026-11-02). S7 (Pinned/Free) done. S6
(final /code-review) pending.**

1. **S1 — Display reposition + metrics-section UI.** (done) → commit.
2. **S2 — Unified controls** (segmented + toggle buttons + themed selects).
   Fact-check: Streamlines/Vectors toggle as a segmented group; the four overlays
   are ON/OFF buttons (Force arrows disabled when no forces block); Plane/Axis/
   Colour dropdowns match the top-bar selects; state still drives the scene. → commit.
3. **S3 — Geometry-driven default view + Back-to-default button.** Fact-check: a
   case opens framed on the building (tower ≈ the old view); "Back to default"
   returns there after the user orbits; a scaled bbox frames proportionally. → commit.
4. **S4 — Coordinate unification** (wind full words). Fact-check: status bar reads
   "azimuth 0° · elevation 0°"; no `az`/`el` abbreviations remain in the UI. → commit.
5. **S5 — UI guide + CLAUDE.md.** → commit.
6. **S7 — Streamline Pinned/Free path toggle.** Fact-check: Path row hidden on
   3D, shown on a cut plane (Pinned default), Free toggles the 3D paths, hidden
   for Vectors, no errors. → commit.
7. **S6 — Final `/code-review`** on the working tree (Standards + Spec vs this doc).

## Verification

- `cd app && npx vitest run` — all green, `tsc` clean.
- `npm run dev` → **:5174**, tower case:
  - Aside order: badge → DISPLAY (small-caps, ▸) → FORCES → …; opening DISPLAY
    pushes FORCES down (in-flow).
  - Streamlines/Vectors = segmented buttons; overlays = ON/OFF buttons; all
    dropdowns themed identically; force arrows button disabled when no forces.
  - "Back to default" (under the Display menu) recentres on the building.
  - Status bar: "… azimuth 0° · elevation 0° …" (no `az`/`el`).
  - No console errors.

## Out of scope (deferred)

- Making the wind direction a **single polar frame** (D4 chose two frames; a
  polar-everywhere variant is a later option if wanted).
- Persisting the camera view across case reloads (each load re-applies the
  adaptive default; the user's orbit is intentionally reset).
- Custom per-building default angles (one shared 3/4 direction for all cases).
