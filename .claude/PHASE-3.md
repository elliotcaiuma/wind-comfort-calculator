# Phase 3 — Upload/preview UI + pre-baked gallery (frontend-first)

Status: **P3.1 done (2026-11-02, `7077196`); P3.2–P3.8 planned.**
The 2026-11-01 "two modes" sketch is **superseded** (2026-11-02) by the three-page +
browser-only object store below; §7 (the Phase 3B backend) is unchanged.
Follows the repo standing rules: one commit per step, fact-check each step, viewer on
:5174 (never 5173).

---

## 1. Context & goal

Phase 1–2 built the viewer (streamlines, vectors, the self-defined plane, forces,
wind indicator, metrics panel, grouped case selector) and pre-baked the tower
matrix. Phase 3 turns the demo from "browse what I baked" into "bring your own
building" across **three pages** with a top-bar nav to move between them:

1. **Gallery** — one card grid of *every* object: the pre-baked cases (view only)
   **and** the user's uploads (view / rename / delete). Clicking a card opens it in
   the Viewer.
2. **Upload** — a form (PLY file + name) that stores the object in the browser and
   drops it into the gallery.
3. **Viewer (3D)** — the existing viewer. A baked case renders the full CFD; an
   uploaded object renders **geometry + a wind-direction arrow** with **Simulate
   stubbed** (no streamlines/Cp yet — that is Phase 3B).

## 2. Locked decisions

| Decision | Choice |
|---|---|
| Scope | **Frontend UI first** — "Simulate" is a *stub* (no real OpenFOAM run); the Express backend + live `simpleFoam` + SSE are a later sub-phase (3B) |
| Object persistence | **Browser-only, IndexedDB** (user, 2026-11-02) — uploads live in the visitor's browser; survive reload, are not server-synced. Fits the no-backend static demo. |
| Gallery scope | **Baked + uploaded together** (user, 2026-11-02) — one card grid; baked cards are view-only, uploaded cards add rename + delete. Supersedes the case selector as the browse surface. |
| Gallery cards | **Text stat cards** (no 3D thumbnails / offscreen-render infra) |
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

**Three pages + a segmented top-bar nav** (`gallery | upload | viewer`, the `.seg`
primitive). The 3D scene (`createScene`) is built once and always present; switching
pages shows/hides the DOM panels, and the scene is visible on the Viewer page. New
seams follow the repo convention (pure node-testable half, thin DOM/browser over it):

- **`data/objectModel.ts`** (pure ★) — the `UploadedObject` record
  (`{ id, name, ply: ArrayBuffer, createdAt }`) + `defaultName(fileName)` +
  `cleanName(raw)` (trim, cap, reject empty).
- **`data/objectStore.ts`** (browser adapter) — a small `add · list · rename ·
  remove · get` interface over **IndexedDB**; uses `objectModel`. Fact-checked on
  :5174 (a browser API, like the other scene modules).
- **`ui/pages.ts`** (pure ★) — the `Page` state + which page a given action targets.
- **`ui/galleryCard.ts`** (pure ★) — the unified card model for a baked `CaseEntry`
  *or* an `UploadedObject`: `{ title, kind, stats[], actions[] }` (actions differ by
  kind — baked: view; uploaded: view/rename/delete).
- **`ui/nav.ts` / `ui/gallery.ts` / `ui/upload.ts`** (thin DOM) — the nav control,
  the card grid (View / Rename / Delete), and the upload form (file + name →
  `parseBuildingPly` → `store.add`).

The Viewer's **object mode** lives in `main.ts`: given an `UploadedObject`, render
its mesh + a `buildWindIndicator` arrow, clear the CFD overlays (no field), and stub
Simulate. The baked-case path (`load(key)` + the case selector) is unchanged.

## 5. Stages (one commit each; TDD seams ★ get tests first)

### P3.1 ★ — buffer-based building loader (`viewer/building.ts`) — ✅ done `7077196`
`parseBuildingPly(arrayBuffer, zOffset)` + a thin `loadBuildingPly` fetch wrapper; the
upload path calls `parseBuildingPly(await file.arrayBuffer())`.

### P3.2 ★ — object model (`data/objectModel.ts`)
The `UploadedObject` record + `defaultName(fileName)` (basename, extension dropped,
trimmed, "Object" fallback) + `cleanName(raw)` (trim, cap at `MAX_NAME_LEN`, `null` on
empty). **Tests** on realistic file names + rename inputs.

### P3.3 — object store (`data/objectStore.ts`)
An IndexedDB-backed `add · list · rename · remove · get` (keyed by `id`); a thin
browser adapter using `objectModel`. **Fact-check** on :5174 (add → list → rename →
delete → re-open survives reload).

### P3.4 ★ — page router + nav (`ui/pages.ts` + `ui/nav.ts`)
Pure `Page` state + the `.seg` nav control. **Tests** for the page-target logic.

### P3.5 ★ — unified gallery card (`ui/galleryCard.ts`)
`galleryCard(entry)` for a baked case + `galleryCard(obj)` for an upload → one
`{ title, kind, stats[], actions[] }` shape (actions differ by kind). **Tests**
against a real sidecar fixture + an `UploadedObject`.

### P3.6 — gallery page (`ui/gallery.ts`)
A card grid of baked + uploaded objects; wire View (→ Viewer), Rename (inline), Delete
(confirm). Thin DOM over the store. **Fact-check** on :5174.

### P3.7 — upload page (`ui/upload.ts`)
A file picker + name field; `parseBuildingPly(await file.arrayBuffer())` → `store.add`
→ back to the gallery. **Fact-check** on :5174.

### P3.8 — Viewer object mode + wiring (`main.ts`)
The nav drives page show/hide; "View" on an uploaded card loads it into the Viewer
(mesh + `buildWindIndicator` arrow, CFD overlays cleared, Simulate stubbed).
End-to-end :5174 fact-check: upload → gallery → rename → view → delete; baked cases
still load.

## 6. Verification (per standing rule)

1. Per stage: `cd app && npx tsc --noEmit` + `npx vitest run`.
2. `npm run dev` → :5174:
   - Nav switches Gallery / Upload / Viewer.
   - Gallery lists the baked cases (view-only) **and** the uploads (view/rename/delete).
   - Upload a PLY → it appears in the gallery; rename + delete work; **View** opens it
     in the Viewer (geometry + wind arrow, no streamlines).
   - Reload the page → the uploaded objects persist (IndexedDB).
3. `npm run build` compiles.

## 7. Phase 3B — the full upload → preview → solve → serve pipeline

> **Runtime note (Docker-on-Windows, 2026-11-01).** Dev moved from native Ubuntu to
> Windows; OpenFOAM now runs in a Linux container, never on the Windows host. See
> `.claude/DOCKER-COMPOSE-LAUNCH.md` (viewer on :5174) and
> `.claude/DOCKER-WINDOWS-MIGRATION.md` (foam image + gotchas). Phase 3B's solve path
> runs through the **`foam` container** — this is *why* the backend is Dockerized, not
> just a convenience.

This is the detailed design for turning the "browse what I baked" demo into
"bring your own building": the user uploads a geometry and the system *previews*
it (wind, domain, mesh) before and during a real OpenFOAM solve, then serves the
result in the same viewer. **Frontend-first** — P3.1–P3.5 ship the upload + wind
preview with a stubbed Simulate; this section is the backend + preview pipeline
that makes Simulate real.

### 7.1 The four preview layers (the user's core ask)

The user must be able to *see what they're submitting* before paying for a solve.
Four previews, ordered by how late in the pipeline they become available:

| # | Preview | When it appears | Source |
|---|---|---|---|
| P1 | **Wind direction** — freestream arrow + ground compass | instantly, on param change | reuse `viewer/windIndicator.ts` `buildWindIndicator(az, el, center)` (P3.3 already does this) |
| P2 | **Domain + refinement regions** — CFD domain box, wake-refinement box, building bbox | instantly, on upload | port `domain_box()` / `wake_box()` from `make_case.py` to a pure `viewer/domain.ts` (client-side, no server round-trip) |
| P3 | **Meshing** — the *snapped* building surface + real mesh stats | after `snappyHexMesh` + `checkMesh` | `extract_surface.py` (new) pulls the `bldg` wall patch from `constant/polyMesh` → PLY; `check_mesh.py` → `mesh_quality.json` |
| P4 | **Projected cell count** — a coarse pre-solve estimate | instantly | client heuristic from `base-cell`, `build-level`, wake box, surface area |

P1 + P2 + P4 are **instant and free** (no server work) — the user tunes az/speed/
domain-factor and *sees* the arrow, the domain box, and the wake box move before
submitting. P3 is the real "meshing preview": after snappy, the browser shows the
actual snapped surface triangulation (≈0.25 m faces at level 3) + the real cell
count / non-orthogonality / skewness readout — so the user sees the resolution
*without* shipping the ~1 M-cell volume mesh to the browser (that is deferred).

### 7.2 End-to-end flow

```
browser (Upload mode)                       server (Express, in the foam container)
─────────────────────────────────────────   ─────────────────────────────────────────
1. pick PLY, set az / speed / domain-factor ──► P1+P2+P4 render instantly (client-side)
2. click Simulate ───────── POST /api/jobs ─► validate PLY → normalize → job "queued"
                                                │  make_case.py --geometry <ply>  (prepare)
                                                │  run_case.sh: blockMesh → snappyHexMesh
                                                │    → checkMesh (+ check_mesh.py)
3. ◄────────── SSE: mesh_done (surface PLY + stats) ──┘   → P3 meshing preview renders
4. solve progress ◄── SSE: solve_iter (iters + residual + Cd)
5. ◄────────── SSE: done (cache key) ── convert_building_cfd.py → <key>.npz/.json
                                                └── register in session manifest
6. viewer `load(key)` — streamlines/forces/comfort as usual
```

### 7.3 Job model & state machine

A job is the unit of work; its state drives the SSE stream.

```
uploaded → validating → meshing → solving → converting → done
                              │           │           └─ (or) failed(error)
                              └───────────┴───────────────
```

- **Job record** = `{ id, geometryHash, params {speed, az, el, domainFactor, baseCell,
  buildLevel, iters}, state, cacheKey?, error? }`. Persisted to
  `data/jobs/<id>/job.json` next to the case.
- **Concurrency = 1** for the local demo (one `simpleFoam` at a time; a second job
  queues). No multi-tenant scheduling until cloud hosting (still gated on first
  freelance income).
- Each state transition emits a typed SSE event: `queued`, `validating`,
  `mesh_start`/`mesh_done`, `solve_start`/`solve_iter`/`solve_done`, `convert_done`,
  `done`, `failed`.

### 7.4 Geometry intake, validation, normalization (the hard part)

Arbitrary uploaded PLY is not a clean `buildings.json` box. Three things must happen
before `make_case.py` can run, because **every downstream size is relative to the
building height** (`domain_factor`, `base_cell`, `build_level`, `wake_box`,
`locationInMesh` all key off `Lz`):

1. **Normalize scale** — rescale the PLY so its bounding-box height `Lz` lands on a
   target (e.g. 20–50 m, the same band as the tower/lowrise/block). Prevents a
   mm-scale or km-scale model from producing a degenerate/exploding mesh.
2. **Reposition** — translate so the bbox is origin-centred in x/y and the base sits
   at `z = 0` (the `domain_box` / ground-plane convention). Reuse the existing
   `parseBuildingPly` remap + bbox (P3.1) for the client preview; mirror it server-side.
3. **Validate** — vertex/face caps (protects `MAX_CELLS`), reject empty/degenerate
   input, flag non-watertight geometry (snappy may still succeed; surface a warning).

**Risk to design for:** `location_in_mesh()` in `make_case.py` assumes a convex box
(a point `0.7×margin` upstream of the domain centre). For arbitrary concave geometry
that point can land *inside* the solid. Phase 3B needs a robust "fluid point" finder —
simplest is a point far upstream on the inlet face at mid-height (guaranteed outside
the bbox, since the domain extends `factor×Lz` beyond it), not derived from the shape.

### 7.5 Cache-key extension for custom geometry (no plumbing change)

The key algorithm (SHA256 over sorted app-state attrs, hex-truncated to 16) stays
untouched. User geometry rides the **existing `buildingConfig` attr**:

```
buildingConfig = "custom_" + sha256(ply_bytes)[:12]     # e.g. custom_a1b2c3d4e5f6
```

So `make_case.py` gains a `--geometry <ply>` path that (a) derives Lx/Ly/Lz/Aref/CofR
from the PLY bbox instead of `buildings.json`, (b) writes `bldg.stl` from the uploaded
PLY, (c) sets `buildingConfig = custom_<hash>`. `app_state_for(building_config=…)` and
`cache_key(…)` are unchanged. **Note:** `domainFactor`/`baseCell`/`buildLevel` are
case-*generation* params, not in the key — two solves of the same geometry at different
`domainFactor` would collide. For the demo, either (a) add them to the key, or (b) treat
each job as its own ephemeral result dir and register it in a **session manifest**
separate from the pre-baked gallery. **Decision deferred to implementation.**

### 7.6 Server architecture (in the `foam` container)

Co-locate Express + OpenFOAM in one container so the backend `spawn`s OpenFOAM
directly (no docker-in-docker, no cross-service exec). The image becomes
`foam` + Node (see §7.8 prereqs).

| Route | Purpose |
|---|---|
| `POST /api/jobs` | multipart PLY + params → validate/normalize → create job → spawn `make_case.py` + `run_case.sh` as a child process → return `{ jobId }` |
| `GET /api/jobs/:id/events` | SSE stream of the state machine (§7.3) |
| `GET /api/jobs/:id/mesh` | the snapped surface PLY + `mesh_quality.json` (P3 preview) |
| `GET /api/jobs/:id/result` | `{ cacheKey, manifestEntry }` once `done` |

The server tails `log.simpleFoam` / `forceCoeffs` `coefficient.dat` (via the same
`postprocess_forces.py` window) to emit `solve_iter` events. `run_case.sh` already
logs every step with `=== … ===` markers — those markers become the event source.

### 7.7 New / modified scripts & seams (TDD the pure parts)

| Artifact | Change |
|---|---|
| `make_case.py` | add `--geometry <ply>`: derive dims/bbox/Aref/CofR from PLY, write `bldg.stl`, `buildingConfig = custom_<hash>`. Pure math (`projected_area`, `domain_box`, `wake_box`) already exists — reuse. |
| `extract_surface.py` (new) | read `constant/polyMesh/{points,faces,owner,neighbour,boundary}`, pull the `bldg` patch faces + points → PLY. Pure numpy, mirrors `sample_grid.py`'s direct polyMesh read (no OpenFOAM needed). **TDD seam.** |
| `viewer/domain.ts` (new) | port `domain_box`/`wake_box` to TS + a `domainBoxLines()`/`wakeBoxMesh()` for three.js. **TDD seam** (fixture bboxes). |
| `viewer/cellEstimate.ts` (new) | P4 heuristic: `≈ (domainVol / baseCell³) · (1 + refinement factors)`. **TDD seam** (deterministic inputs). |
| `server/` | replace the stub with the Express job API + SSE + OpenFOAM child-process runner. |
| cache key | `buildingConfig = custom_<hash>` (§7.5) — no algorithm change. |

### 7.8 Required before Phase 3B can start

- [ ] Correct the `Dockerfile` from OpenFOAM **v14** (`openfoam14` → `/opt/openfoam14`)
      to **v2412** (`/usr/lib/openfoam/openfoam2412`) — the pipeline (`sample_grid.py`,
      `foam_env.sh`) is written for 2412 and will not run on the v14 image.
- [ ] Add Node to the `foam` image (or a `server` stage) so Express + OpenFOAM share
      one container.
- [ ] `make_case.py` custom-geometry path (§7.5) — the only *new* solver-side logic;
      the rest of the solve is already built and pre-baked in Phase 2.

### 7.9 Staging (one commit each, frontend-first; TDD the ★ seams)

1. **B7.1 ★** `viewer/domain.ts` — port `domain_box`/`wake_box`, render domain
   wireframe + wake box + building bbox in the scene. Tests on bbox fixtures.
2. **B7.2 ★** `viewer/cellEstimate.ts` — projected cell-count readout. Tests.
3. **B7.3** Upload mode preview wiring — P2 + P4 live in the scene on upload/param
   change (P1 already lands in P3.3). Fact-check on :5174.
4. **B7.4** `make_case.py --geometry <ply>` + a `--geometry-hash` path; unit-test the
   bbox→dims/Aref/CofR derivation.
5. **B7.5 ★** `extract_surface.py` — snapped `bldg` patch → PLY. Test on a small
   fixture polyMesh.
6. **B7.6** `server/` Express: job store + `POST /api/jobs` + SSE + child-process
   `run_case.sh` runner. Replaces the stub.
7. **B7.7** Mesh-preview round-trip — `mesh_done` event → browser renders the snapped
   surface + stats (P3).
8. **B7.8** Solve progress + result — `solve_iter`/`done` events → progress bar → load
   result; session-manifest registration.
9. **B7.9** End-to-end fact-check: upload a real PLY, watch preview → mesh → solve →
   result in the viewer on :5174.

### 7.10 Open questions / risks

- **Watertightness** — non-manifold uploads make snappy/`locationInMesh` unreliable;
  decide repair vs reject-with-message.
- **Cell-count blowup** — complex geometry × `build-level 3` can exceed
  `MAX_CELLS = 2.5 M`; decide auto-degrade (raise `base_cell`, lower `build_level`)
  vs hard abort (run_case.sh already aborts, but the demo should explain why).
- **Cache-key scope** — fold generation params into the key, or per-job ephemeral
  results + session manifest (§7.5).
- **`locationInMesh`** — replace the convex-box assumption with a guaranteed-fluid
  point (§7.4).
- **Scale/units** — the normalize-to-target-height step needs a sane default (target
  Lz) and a UI hint ("your model was rescaled to ~30 m").

Still deferred: cloud hosting + multi-tenant solve (after first freelance income);
true volume-mesh cut-plane preview (shipping a million-cell mesh to the browser).
