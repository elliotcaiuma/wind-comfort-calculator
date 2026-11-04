# Phase 3B Design — upload geometry → preview → solve → serve

**Status:** core solve pipeline **implemented** (2026-11-02, `c188c9d`→`4a2eff7`);
frontend hand-off **deferred** · **Date:** 2026-11-02
Companion to `.claude/PHASE-3.md` §7. This is the full-detail reference; the phase
doc holds the same plan in compact form. Frontend-first: P3.1–P3.5 (PHASE-3.md §5)
ship upload + wind preview with a stubbed Simulate; this design makes Simulate real.

**What shipped** (per the `PHASE-3B-SOLVE-PROGRESS.md` "next increment"): the 2412
Docker image, the general PLY reader + FOAM transform port, the uploaded-geometry
`make_case.py` mode, and the `server/` Node job server that runs a real `simpleFoam`
and streams residuals/Cd over the SSE contract. **Deviations from this doc:** the
server is **plain-Node `http`, not Express** (no framework → no `npm install` in the
image); the `solve_iter` event here is the richer `iter` event (per-equation
residuals `{U,p,k,ω}` + `cd` every 50 iters) from `PHASE-3B-SOLVE-PROGRESS.md` §4.
**What's still open:** the frontend hand-off (Vite proxy → `foam:3000`, full
`BakeConfig` POST, honest blocking of free-air / asymmetric-domain / k-ε /
boundary-layer-off), loading the solved field back into the Viewer, and the §6b
cache-key gaps (scale/ground/domain/flip/mesh/solver are still not in the key).

---

## 1. Goal

Turn "browse what I baked" into "bring your own building": the user uploads a PLY,
**previews** the wind, the CFD domain, and the mesh, triggers a real OpenFOAM solve,
and views the result in the same three.js viewer — streamlines, forces, Lawson comfort,
all client-side from a freshly generated cache entry.

## 2. Runtime architecture (Docker-on-Windows)

```
browser ──:5174──► viewer container (node:24 + Vite)
                      │  fetches staged .npz/.json only (never OpenFOAM)
                      │
                     HTTPS/SSE (Phase 3B)
                      │
server (Express) ──► foam container (OpenFOAM 2412 + Node, co-located)
                      │  spawns make_case.py / run_case.sh directly
                      ▼
                   data/cases/<job>/  (named volume — not the NTFS bind mount)
```

Everything OpenFOAM runs **inside** the `foam` container. The `server/` stub becomes
Express **in the same container** so it can `spawn` the solver — no docker-in-docker,
no cross-service exec. See `.claude/DOCKER-COMPOSE-LAUNCH.md` and
`.claude/DOCKER-WINDOWS-MIGRATION.md`.

## 3. The four preview layers

Ordered by when each becomes available; P1+P2+P4 are instant and free (client-side).

### P1 — Wind direction (instant, reuse)
`buildWindIndicator(az, el, center)` from `viewer/windIndicator.ts` (already wired in
P3.3). Freestream arrow + ground compass, reorients live as az changes.

### P2 — Domain + refinement regions (instant, client-side)
Port two pure functions from `scripts/make_case.py` into `viewer/domain.ts`:

```python
# make_case.py:64 — domain_box
m = factor * Lz                                   # margin in ALL directions
x: [-(Lx/2 + m),  Lx/2 + m]
y: [-(Ly/2 + m),  Ly/2 + m]
z: [0,            Lz + m]                          # ground stays at z=0

# make_case.py:166 — wake_box (direction-INDEPENDENT, P2.0)
lo = max(dom.lo, building_bbox - WAKE_MARGIN)      # WAKE_MARGIN = 15 m
hi = min(dom.hi, building_bbox + WAKE_MARGIN)      # clamped to domain
```

Render as three scene objects:
- **domain box** — wireframe (`THREE.Box3Helper` or `LineSegments` from 12 edges).
- **wake box** — translucent `BoxGeometry` (the `refinementRegions` box).
- **building bbox** — the uploaded mesh's own `Box3` (from `parseBuildingPly`).

Because the formulas are pure and `factor`/`base_cell`/`build_level` are the only
knobs, the user drags the domain-factor slider and *watches the domain + wake box
grow* before submitting. This is the "preview the domain" ask, done with zero server
round-trips.

### P3 — Meshing (server-side, streamed back after snappy)
The real volume mesh is ~1 M cells and never ships to the browser. The meaningful
preview is two parts:

1. **Snapped surface** — new `scripts/extract_surface.py` reads
   `constant/polyMesh/{points,faces,owner,neighbour,boundary}`, takes the `bldg` wall
   patch, and emits a PLY of just those faces + points. Pure numpy, mirroring how
   `sample_grid.py` already reads polyMesh directly (v2412 has no `cells` file; no
   OpenFOAM needed at extract time). At `build_level 3` this shows ≈0.25 m surface
   faces — the user *sees* the mesh resolution.
2. **Stats** — `check_mesh.py` already writes `mesh_quality.json` (cells, max
   non-orthogonality, skewness, …). Stream it alongside the surface PLY.

**Deferred:** a true volume-mesh cut-plane preview (colored by refinement level).
A stretch goal — it means shipping sliceable cell geometry to the browser.

### P4 — Projected cell count (instant, heuristic)
`viewer/cellEstimate.ts`, deterministic from the same knobs:

```
background ≈ domain_volume / base_cell³          # blockMesh cells
wake       ≈ wake_box_volume / (base_cell/2)³    # level-1 refinement region
surface    ≈ bldg_surface_area / (base_cell / 2^build_level)²
estimate   = background + wake + surface          # order-of-magnitude only
```

Sets expectations before the real `checkMesh` count arrives. Not authoritative; the
`mesh_done` event replaces it with the true number.

## 4. End-to-end flow

```
browser (Upload mode)                        server (Express, foam container)
──────────────────────────────────────────   ─────────────────────────────────────
pick PLY, set az/speed/domain-factor ─────►  P1+P2+P4 render instantly (client-side)
click Simulate ─────────── POST /api/jobs ─► validate → normalize → job "queued"
                                               make_case.py --geometry <ply> (prepare)
                                               run_case.sh: blockMesh → snappyHexMesh
                                                 → checkMesh (+ check_mesh.py)
◄───────────── SSE mesh_done (surface PLY + stats) ─┘  → P3 meshing preview
solve progress ◄────── SSE solve_iter (iter + residual + Cd)
◄───────────── SSE done (cache key) ─────── convert_building_cfd.py → <key>.npz/json
                                               register in session manifest
viewer load(key) — streamlines / forces / comfort, unchanged
```

## 5. Job model & state machine

```
uploaded → validating → meshing → solving → converting → done
                              │          │            └─ (or) failed(error)
                              └──────────┴────────────────
```

**Job record** — `data/jobs/<id>/job.json`:

```json
{
  "id": "8f3a…", "geometryHash": "a1b2c3d4e5f6",
  "params": { "speed": 10, "az": 270, "el": 0, "domainFactor": 2,
              "baseCell": 2, "buildLevel": 3, "iters": 500 },
  "state": "solving", "cacheKey": null, "error": null
}
```

**SSE events** (each state transition emits one):

| event | payload |
|---|---|
| `queued` | `{ jobId }` |
| `validating` | `{ jobId }` |
| `mesh_start` | `{ jobId }` |
| `mesh_done` | `{ jobId, surfacePlyUrl, stats }` |
| `solve_start` | `{ jobId, procs }` |
| `solve_iter` | `{ jobId, iter, endTime, residual, Cd }` |
| `solve_done` | `{ jobId }` |
| `convert_done` | `{ jobId }` |
| `done` | `{ jobId, cacheKey, manifestEntry }` |
| `failed` | `{ jobId, stage, error }` |

**Concurrency = 1** for the local demo (one `simpleFoam` at a time; extra jobs queue).
`run_case.sh` already emits `=== step ===` markers — those become the event source;
`solve_iter` is parsed from `log.simpleFoam` / `forceCoeffs` `coefficient.dat`.

## 6. Geometry intake, validation, normalization

Every downstream size is relative to the building height `Lz` (`domain_factor`,
`base_cell`, `wake_box`, `locationInMesh` all key off it). So arbitrary uploads must
be normalized before `make_case.py` runs:

1. **Rescale** — uniform-scale the PLY so bbox height `Lz` lands in the tower/lowrise/
   block band (target ~30 m). Prevents mm- or km-scale models from producing a
   degenerate or exploding mesh.
2. **Reposition** — translate to origin-centred x/y, base at `z=0` (the `domain_box`
   / ground-plane convention). Reuse `parseBuildingPly` (P3.1) client-side; mirror it
   server-side.
3. **Validate** — vertex/face caps (protects `MAX_CELLS = 2.5 M`), reject empty or
   degenerate input, flag (don't hard-block) non-watertight geometry.

### Robust "fluid point" (risk)
`make_case.py:199 location_in_mesh()` assumes a convex box: it displaces a point
`0.7×margin` upstream of the domain centre. For arbitrary concave geometry that point
can land *inside* the solid. Replace with a guaranteed-fluid point: the inlet face at
mid-height, a fixed distance inside the domain (outside the bbox because the domain
extends `factor×Lz` beyond it). Keep it simple and shape-agnostic.

## 6b. Display ↔ solve contract (BakeConfig → make_case.py)

The Setup page (Phase 3C) lets the visitor tune the full `BakeConfig`
(`app/src/data/bakeConfig.ts`). The solve (`make_case.py`) and the cache key
(`convert_building_cfd.py`) **must consume the same config** so the domain/mesh
the viewer shows is exactly the one OpenFOAM solves — the user's explicit
"same displayed and solved" requirement. This table is the contract; the ❌ rows
are gaps to close in Phase 3B before a real solve.

| `BakeConfig` field | solve mapping today | status |
|---|---|---|
| `windSpeed` | `--speed` | ✅ already mapped |
| `windAzimuth` / `windElevation` | `--az` / `--el` | ✅ already mapped |
| `floatHeight` (when `ground`) | `--float` | ✅ already mapped |
| `iterations` | `--iters` | ✅ already mapped |
| `flip` (which face is down) | — no arg; `make_case.py` assumes upright, base at z=0, `ply_to_stl` only does a `z_offset` | ❌ **gap** |
| `scale` (user-chosen mm→m) | — §6 says "normalize to ~30 m"; the Setup page now stores the visitor's own `scale`, which must win | ❌ **gap** |
| `ground: false` (free air) | — `domain_box` hardcodes `z = (0, Lz + m)`; there is no free-air (all-faces-open) mode | ❌ **gap** |
| `domain` (six offsets) | — `--domain-factor` is one symmetric margin `factor × Lz` on all faces | ❌ **gap** (asymmetric + per-face offsets unsupported) |
| `meshRefinement` coarse/medium/fine | `--build-level` + `--base-cell` (no coarse/medium/fine mapping yet) | ⚠️ partial |
| `boundaryLayer` on/off | snappy layer config is fixed in the template | ⚠️ partial |
| `turbulenceModel` k-ε | — template is k-ω SST only | ❌ **gap** |

**Cache-key hazard** (extends §7): `app_state_for` (`convert_building_cfd.py:93`)
keys on `windDirection`/`windSpeed`/`terrainType`/`buildingConfig`/`floatHeight`
only. `scale`, `ground`, the six `domain` offsets, `flip`, `meshRefinement`,
`boundaryLayer` and `turbulenceModel` are **not** in the key, so two configs that
differ only in these would collide on one cache entry. When Phase 3B consumes the
full `BakeConfig`, fold every key-affecting field into the key (or, per §7's open
decision (b), treat each job as an ephemeral session-manifest entry and never
persist solve output as a shared cache row).

## 7. Cache-key extension (no algorithm change)

The key is SHA256 over `"/World/Inference"` + **sorted** app-state attrs
(`windDirection`, `windSpeed`, `terrainType`, `buildingConfig`, optional `floatHeight`,
fixed `spoiler`/`rims`/`mirrors`/`velocity`) + sorted outputs, hex-truncated to 16
(contract in `.claude/CLAUDE.md`). User geometry rides the **existing `buildingConfig`
attr**:

```
buildingConfig = "custom_" + sha256(ply_bytes)[:12]     # e.g. custom_a1b2c3d4e5f6
```

`make_case.py` gains a `--geometry <ply>` path:
- derive `Lx/Ly/Lz` from the PLY bbox (instead of `buildings.json`),
- `Aref = projected_area(d, Lx, Ly, Lz)` (unchanged formula),
- `CofR = (0, 0, Lz/2)`, `lRef = Lz` (unchanged),
- write `constant/triSurface/bldg.stl` from the uploaded PLY (via `ply2stl`),
- set `buildingConfig = custom_<hash>`.

`app_state_for(...)` / `cache_key(...)` are untouched.

**Open decision:** `domainFactor`/`baseCell`/`buildLevel` are case-*generation* params,
not in the key, so two solves of the same geometry at different `domainFactor` would
collide. Either (a) fold them into the key, or (b) treat each job as an ephemeral
result dir registered in a **session manifest** separate from the pre-baked gallery.
Defer to implementation; (b) is simpler and matches "local single-job demo".

## 8. Server API

| Route | Request | Response |
|---|---|---|
| `POST /api/jobs` | multipart: `ply` file + `{ speed, az, el, domainFactor, baseCell, buildLevel, iters }` | `{ jobId }` (202) |
| `GET /api/jobs/:id/events` | — | SSE stream (§5) |
| `GET /api/jobs/:id/mesh` | — | snapped-surface PLY + `mesh_quality.json` |
| `GET /api/jobs/:id/result` | — | `{ cacheKey, manifestEntry }` (when `done`) |

The server holds a small in-memory job table, `spawn`s `make_case.py` + `run_case.sh`
as one child process per job (serialized), and tails the solver log for `solve_iter`.

## 9. New / modified scripts & seams

| Artifact | Change | TDD |
|---|---|---|
| `make_case.py` | `--geometry <ply>` path (§7) | ★ bbox→dims/Aref/CofR unit tests |
| `extract_surface.py` (new) | polyMesh `bldg` patch → PLY | ★ fixture polyMesh |
| `viewer/domain.ts` (new) | `domain_box`/`wake_box` port + three.js wireframes | ★ bbox fixtures |
| `viewer/cellEstimate.ts` (new) | P4 heuristic | ★ deterministic inputs |
| `server/` | replace stub: Express job API + SSE + child-process runner | ★ job state machine |
| `convert_building_cfd.py` | no change (key contract intact) | — |

The seams are chosen so every *pure* piece (geometry math, key, surface extraction,
cell estimate, state machine) is node-testable behind a small interface — matching the
repo's deep-module convention. Only the OpenFOAM `spawn` itself is integration-tested
live.

## 10. Staging (one commit each)

1. **B7.1 ★** `viewer/domain.ts` — domain wireframe + wake box + bbox.
2. **B7.2 ★** `viewer/cellEstimate.ts` — projected cell count.
3. **B7.3** Upload-mode preview wiring (P2 + P4 live in scene).
4. **B7.4** `make_case.py --geometry <ply>` + hash path.
5. **B7.5 ★** `extract_surface.py`.
6. **B7.6** `server/` Express: job store + API + SSE + runner.
7. **B7.7** Mesh-preview round-trip (P3).
8. **B7.8** Solve progress + result + session manifest.
9. **B7.9** End-to-end fact-check on :5174.

## 11. Open questions / risks

- **Watertightness** — non-manifold uploads break snappy/`locationInMesh`; repair vs
  reject-with-message.
- **Cell blowup** — complex geometry × `build_level 3` can exceed `MAX_CELLS`; decide
  auto-degrade (raise `base_cell` / drop `build_level`) vs hard abort with explanation.
- **Cache-key scope** — generation params in key vs per-job session manifest (§7).
- **`locationInMesh`** — replace convex-box assumption with a guaranteed-fluid point
  (§6).
- **Scale/units** — normalize-to-target-height default + a UI hint ("rescaled to ~30 m").

## 12. Out of scope (unchanged)

Cloud hosting + multi-tenant solve (after first freelance income); true volume-mesh
cut-plane preview; GPU acceleration (CPU `simpleFoam` is fine for the demo).