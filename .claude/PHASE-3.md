# Phase 3 — Upload/preview UI + pre-baked gallery (frontend-first)

Status: **planned (2026-11-01), not started.**
Follows the repo standing rules: one commit per step, fact-check each step, viewer on
:5174 (never 5173).

---

## 1. Context & goal

Phase 1–2 built the viewer (streamlines, vectors, slices, forces, wind indicator,
metrics panel, grouped case selector) and are pre-baking the 24-case tower matrix.
Phase 3 adds the two user-facing surfaces that turn the demo from "browse what I
baked" into "bring your own building":

1. **Upload & preview** — the user uploads a PLY geometry, picks a wind speed +
   direction, and sees the **geometry with a wind-direction arrow** in the 3D
   viewer *before* any simulation runs.
2. **Gallery** — a browsable grid of the pre-baked cases (text stat cards).

## 2. Locked decisions (user, 2026-11-01)

| Decision | Choice |
|---|---|
| Scope | **Frontend UI first** — "Simulate" is a *stub* (no real OpenFOAM run); the Express backend + live `simpleFoam` + SSE are a later sub-phase (3B) |
| Gallery | **Text stat cards** (no 3D thumbnails / offscreen-render infra) |
| Upload format | **PLY only** (matches the pipeline + three.js `PLYLoader`) |

Coordinate convention (unchanged): camera readout = polar **θ/φ/r**; wind direction =
**az/el** (sidecar `windDirection="az=…;el=…"`).

## 3. Reuse (already built — do not re-implement)

| Need | Existing |
|---|---|
| 3D scene / camera / orbit / grid | `viewer/scene.ts` `createScene` |
| Wind arrow + compass | `viewer/windIndicator.ts` `buildWindIndicator(az, el, center)` |
| PLY load (fetch) | `viewer/building.ts` `loadBuildingPly(url, zOffset)` |
| Gallery data primitives | `data/cases.ts` `filterCases` / `distinctValues` / `findCaseFor` / `caseMode` |
| Metrics math (Lawson) | `data/metrics.ts` `pedestrianZoneStats` — shown on load, not on cards |
| Case load into viewer | `main.ts` `load(key)` + `applyDisplay` |

## 4. Architecture

One page, **two modes** toggled in the top bar: **Gallery | Upload**. The 3D viewer
(`createScene`) is shared; the two modes differ only in the control panel and what's
in the scene.

- **Gallery mode** — a cards grid lists the pre-baked cases with sidecar-available
  stats; clicking a card loads it in the viewer (existing `load`). The grouped
  selector (Phase 2) stays as a compact filter.
- **Upload mode** — a form (PLY file input, wind speed, azimuth) renders the uploaded
  geometry + a live wind arrow in the viewer; a **Simulate** button (stubbed) shows a
  placeholder "queued" state.

## 5. Stages (one commit each; TDD seams ★ get tests first)

### P3.1 ★ — buffer-based building loader (`viewer/building.ts`)
Extract the parse/remap/bbox logic from `loadBuildingPly` into
`parseBuildingPly(arrayBuffer, zOffset): BuildingMesh` (FOAM→three remap +
`computeVertexNormals` + bbox). `loadBuildingPly(url)` becomes `fetch` →
`parseBuildingPly`. The upload path calls `parseBuildingPly(await file.arrayBuffer())`.
**Tests:** bbox + remap on a tiny fixture PLY (matches `loadBuildingPly` behavior).

### P3.2 ★ — gallery cards (`ui/gallery.ts`)
- Pure `galleryCard(entry): { title, subtitle, stats[] }` from a `CaseEntry` using only
  **sidecar/manifest fields** (no npz load): building/facade, speed m/s, az°, `Cd`
  (`entry.forces?.Cd`), cell count (`entry.mesh_quality?.cells`), ground/float
  (`caseMode`). **Lawson badge is NOT in the sidecar** (it needs the |U| field) — the
  card omits it; the badge shows in the metrics panel once a case loads.
- Thin `renderGallery(el, cases, onSelect)` → grid of `<button class="case-card">`.
- **Tests** for `galleryCard` (pure) against a real sidecar fixture.

### P3.3 — upload form + preview (`ui/upload.ts`)
- Form: `<input type=file accept=.ply>`, speed `<input type=number>`, az `<select>` or
  slider (continuous 0–359°, since a live run is not grid-locked), el fixed 0.
- On file + param change, render the preview: `parseBuildingPly` the file → add to the
  scene → `buildWindIndicator(az, 0, bboxCenter)` repositions the arrow live.
- **Simulate** button → stubbed: a "queued — live run coming (Phase 3B)" status, no
  OpenFOAM. No streamlines/forces/slice in the preview (no CFD data yet).

### P3.4 — mode switch + wiring (`main.ts`)
- Top-bar mode toggle (Gallery/Upload) before the existing controls; hide the grouped
  selector in Upload mode, show the upload form.
- Manage scene teardown when switching modes / re-uploading (dispose the previous
  uploaded mesh + arrow; clear CFD objects that don't apply).
- Wire the gallery `onSelect` → existing `load(key)`.

### P3.5 — build + fact-check
`tsc` + `vitest` + `npm run build`; on :5174 upload a PLY (use one of
`data/building_meshes/*.ply`) → geometry + arrow appear and the arrow rotates as az
changes; the gallery lists the baked cases and clicking loads them.

## 6. Verification (per standing rule)

1. Per stage: `cd app && npx tsc --noEmit` + `npx vitest run`.
2. `npm run dev` → :5174:
   - Gallery lists the pre-baked cases (name/speed/az/Cd) and clicking loads one.
   - Upload mode: pick a PLY → geometry renders; change az → the wind arrow + compass
     reorient live; speed/az reflected in the form; Simulate shows the stub state.
3. `npm run build` compiles.

## 7. Deferred — Phase 3B (full-stack live run, not this plan)

`server/` Express (`POST /upload`, validation caps) → custom-geometry `make_case.py`
(bbox/dims/Aref/CofR from the uploaded PLY instead of `buildings.json`) → `run_case.sh`
→ SSE log streaming → convert → register in manifest. Gated on the frontend UI shipping
first, and cloud hosting stays after first freelance income.
