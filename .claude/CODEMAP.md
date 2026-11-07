# Code map — where things live

A fast orientation for `app/` (the three.js viewer) and `server/` (the Phase 3B
solve server). Read this before opening
source files; it tells you which module does what and **whether you can unit-test
it or must fact-check it in the browser**. The full pipeline, the cache-key
recipe, and the house loop live in `CLAUDE.md` / `README.md` — this file is the
module map + change guide; its "Contracts" section flags the invariants easiest
to break silently (one-line pointers, not a restatement of those recipes).

## The one convention that decides how you work

Every module is either **pure** (nothing that needs the browser — no `three.js`, no
DOM, no `indexedDB` — so it runs under vitest's node env; **TDD against it**) or
**scene** (needs the browser — `three.js`, the DOM, or another browser-only API like
`indexedDB` — **fact-check on :5174**). The split is deliberate and is the reason the viewer is testable at all:
complex math lives in pure modules, and the thin three.js/DOM layer only assembles
their output. A module marked `P` below is a seam you can develop and test in
isolation; a module marked `S` you verify by driving the browser. Where a module has
both, the pure half is named — test that, fact-check the rest.

If you need a function to run headlessly, **split the math out** of the three.js
code — that is exactly how `cameraView`, `flowPlane`, `vectors.quiverSamples`,
`forceArrows`, `pointSample`, and `metricsPanel.computeMetrics` are already shaped.

## The map

`data/` — model + math, all pure (node-testable) except two browser adapters:
`objectStore.ts` (uploads) and `bakeConfigStore.ts` (per-object pre-bake configs),
both IndexedDB, are **scene** (S) — browser APIs, fact-checked on :5174. No
three.js or DOM anywhere else here.

| module | role | kind |
|---|---|---|
| `cachekey.ts` | 16-hex-char case key — **must byte-match** `scripts/convert_building_cfd.py` | P |
| `cases.ts` | `CaseEntry` / `GridInfo` / `ForcesInfo` model + manifest & sidecar parsing | P |
| `metrics.ts` | Lawson comfort, facade Cp, percentile (port of RTWT `wind_metrics.py`) | P |
| `npz.ts` | `.npz` (float32) loader via `fflate` | P |
| `objectModel.ts` | uploaded-object model — `UploadedObject` record + `defaultName`/`cleanName` (pure; the P3.3 IndexedDB store persists it) | P |
| `objectStore.ts` | IndexedDB persistence for uploads — `add · list · get · rename · remove` (browser API, fact-checked) | S |
| `plyBase64.ts` | base64 of an object's PLY / a solved field's npz — `plyBytesToBase64(ArrayBuffer)` (chunked `btoa` over 0x8000-byte slices; a PLY can be MBs) + `base64ToBytes` (the inverse — a portable `.wcc`'s embedded payloads decode on open, `atob`-based so a corrupt payload THROWS, which `adoptOpen` turns into an honest "file is corrupt" status) | P |
| `bakeConfig.ts` | pre-bake (Phase 3C) per-object config — `BakeConfig`/`Flip`/`DomainOffsets`/`DomainMultipliers`/`QuantitySweep` model (the per-object wind bases + the three `sweep*` sweeps + `domainMult` **and `domainInc`** — the six fixed metre increments) + the 90°-flip / bbox / domain-size math (`applyFlip`/`placeFlipped`/`scaleBox`/`scaleVertices`/`domainBox`/`multiplierOffsets(placed, mult, inc, ground)` — the six per-object per-axis clearances, each **N × the object's own dimension along that axis + the axis's fixed metre increment** (`inc`, def 0 — a constant gap whatever the object size), off `DEFAULT_DOMAIN_MULT` (3× default) + `ZERO_DOMAIN_INC`; `ratioOffsets` — a uniform ratio off the max dim — now only seeds `BakeConfig.domain` in `defaultBakeConfig`) + the **ground-aware placement** — `placeFlipped`/`bakeTransform` take a `ground` flag (grounded → the base seats at `floatHeight`; **free-air → the object's z-midpoint is centred on the origin**, `floatHeight` ignored — "no ground → no elevation") + `bakeTransform`/`transformForBake`/`transformThreeVertices` (the closed form that keeps the Setup preview mesh aligned to the domain box) + the **S/M/L domain presets** as per-object quick-sets — `DomainPreset`/`DOMAIN_PRESET_FACTOR` (small 2× / medium 4× / large 8× the object's own dim on every face, the old preset trio rebased onto the multipliers) + `presetOf(mult)` (which preset the six current multipliers match, else `null` — the highlight is derived, never stored) + **the fluid phase** (2026-11-07) — `FluidPhase { density ρ kg/m³, viscosity μ Pa·s }` on `BakeConfig.fluid` (default standard air; recorded per object, rides the portable `.wcc`; **the live solver still solves the template's air — display/record only, the solve-pipeline wiring is the flagged follow-up**), `FLUID_PRESETS` (air ρ 1.225 · μ 1.8e-5 / water ρ 998 · μ 1.002e-3) + `fluidPresetOf(fluid)` (exact match on BOTH fields, else `"custom"` — the same rule as `presetOf`) + `kinematicViscosity(fluid)` (ν = μ/ρ, DERIVED — displayed, never stored; NaN on ρ ≤ 0) + **the fluid-identity display** (2026-11-07) — `fluidLabel(fluid?)` (the preset NAME for a preset — `"Air"`/`"Water"` — else `ρ … · μ …` for an off-preset fluid; undefined/null — pre-fluid records — reads as `"Air"`) + `FLUID_PRESET_LABEL` (the preset NAMES — the single source for the tag and the metrics row) + `fmtExp(v)` (the 2-sig-fig exponential format, MOVED here from `ui/metricsPanel.ts` so the metrics μ/ν rows and the custom tag share one formatter) + `parseFluid(v)` (the ONE lenient fluid predicate — both fields finite + > 0, else undefined — shared by `parseEmbeddedBakeConfig` and `workbenchModel.parseSolvedJob`) — together they are the tag the SOLVING job rows, the supersede-warning list, and the Gallery hover rows show + `unsupportedSolveReason` (the client mirror of `server/lib/makeArgs.js` — see Contracts) + `parseEmbeddedBakeConfig(raw, objectId)` (the portable `.wcc`'s embedded per-object config — FIELD-BY-FIELD lenient: a missing/malformed field falls back to the default, the composites (flip / the six-value groups / a sweep) are all-or-nothing, the result coalesces over `defaultBakeConfig(objectId, 0, updatedAt)`; non-object input → null; a bad config NEVER rejects the file — the receiver just places on defaults); wind reuses `flowDirection` | P |
| `bakeConfigStore.ts` | IndexedDB persistence for per-object pre-bake configs (Phase 3C) — `get · save · remove` keyed by `objectId` (browser API, fact-checked); a Workbench → OBJECTS delete cascades here via main.ts | S |
| `format.ts` | `formatBytes(n)` — the ONE human-size readout ("512 B", "51.2 KB", "1.4 MB") for every size printout (the Workbench save status — the duplicated copies deleted 2026-11-07) | P |
| `workbenchModel.ts` | the Workbench project model (Phase 5, v2 FLAT) — `WorkbenchProject { version, name, objectIds, setupDone, results: SolvedJob[] }` (**NO shared conditions** — the setup is per-object on each `BakeConfig`; a legacy file's `conditions` block is dropped leniently on load, no version bump; `results` is the finished-jobs list the SOLVING tab persists — a new field, so pre-results files load as `[]`, no version bump) + `SolvedJob { objectId, speed, θ, φ, fluid?, status, cd, resultKey, error, at, series?, stage? }` (one record per finished solve; **`fluid`** = the job's ρ/μ — PART OF THE COMBO IDENTITY (2026-11-07), persisted in the `.wcc`, parsed leniently (malformed → absent → keys as air); `resultKey` = the 16-hex cache key that pins the exact config solved; **`series`** = the job's convergence points (`SolvePoint[]` from `solve/contract` — the plot's data, stored so a restored row redraws the plot after a reload / workbench switch, SOLVING §3.9a — absent for a job that never iterated, parsed leniently); **`stage`** = the stage a FAILED job died in (`meshing`/`solving`/`client`) so a reloaded row re-classifies the same as the live one (`solve/failure.ts`'s stage-wide mesh bucket needs it)) + `newWorkbench`/`isDefaultProject` (the New-workbench guard — still the untouched default, name ignored)/`renameWorkbench`/`addObjects`/`removeObject`/`sanitizeProject`/`comboKey` (the SINGLE supersede-identity builder — `objectId|speed|θ|φ|ρ|μ`, the scene's live rows and the stored records key off the same one; a JobSpec has the same fields, so it keys identically; the fluid was added to the identity 2026-11-07 — a water solve of the same wind is a DIFFERENT combo, and a record with no fluid keys as standard air so pre-fluid `.wcc` files stay supersede-continuous for air re-solves)/`addResults` (supersede-or-append a finished job by `comboKey`; a FAILED re-solve of a stored DONE record **keeps the done** (SOLVING §7.4, "only success replaces" — a crash is not a value) while a failed record still replaces a stored failed one; `removeObject`/`sanitizeProject` prune the same object's records)/`validateProject`/`projectToJSON`/`projectFromJSON` + the walkthrough seam `markSetupDone` (SETUP was opened — idempotent) and `cardGates(nObjects, setupDone) → { objects, setup, solving: CardGate }` (the overview's red/green step badges + click-lock; removing the last object or sanitizing it away clears `setupDone`, resetting the walkthrough) + **the portable-file seam** (2026-11-07): `EmbeddedObject { name, ply: base64, config? }` (the `config` is the SENDER's own `BakeConfig` — the receiver seeds its `bakeConfigStore` with it on import, local wins, so View places the mesh the way the fields were solved) / `EmbeddedField { npz: base64, sidecar }` + `projectToFile(p, objects, fields) → { file, slim }` (the project's JSON body plus the optional `objects`/`fields` embeds — an EMPTY map is omitted, so a save with nothing to embed is byte-identical to the slim body; the SLIM body is returned alongside so the scene's `fileSnapshot`/IDB copy is computed in the SAME serialisation, not a second one) and `parseFileBody(text)` (the project parses exactly as `validateProject` + lenient embed maps — a missing/malformed map yields `{}`, a malformed entry is dropped, each entry's `config` parses leniently via `parseEmbeddedBakeConfig` (bad → absent); non-project → null) + `latestDoneKey(jobs)` (the newest done job's result key — the ONE "newest solved field" selection, used by the solved-mode object switcher AND the SOLVING tab's View result) (pure; named groups dropped — a workbench is one flat batch) | P |
| `meshEstimate.ts` | the pre-solve **cell-count estimate** (SOLVING §8) — a pure mirror of `make_case.py`'s cell budget: `base = placedMaxDim/20` background cells + the snappy refinement shell (Σ SA/c² over the level sizes) + the wake box (object bbox + 15 m, clamped to the domain); `estimateMeshCells({ dims, domain, surfaceArea, refinement }) → number`, `MAX_MESH_CELLS = 2_500_000` (the server's `run_case.sh` ABORT guard — the client blocks earlier, so a doomed job never leaves the browser), `scaleSanityWarning(placedMaxDim)` (≥1000 m → "likely a PLY in millimetres at Scale 1.0; try Scale 0.001" — the mm foot-gun behind the 2026-11-06 FPE), `triangleSurfaceArea(positions, indices)` (one mesh's total area, file units — the shell term's input, scaled by `cfg.scale²` by the caller). The dims MUST be the PLACED box (`placeFlipped(scaleBox(bbox, …))` — the raw PLY bbox is in file units, mm for a mm-scale file) or a 42 m tower estimates as 42 km | P |
| `batchConfig.ts` | the batch's pure math (Phase 5 W2, re-scoped per-object) — the per-`BakeConfig` quantity values `speedValues`/`thetaValues`/`phiValues` (each object's OWN sweep: a swept quantity → **base → end in N equal parts → N+1 values, base first** via `sweepValues` (speed/θ, linear) / `sweepAngles` (φ, circular — End 360 = full circle → exactly N directions, wrap de-dup), else the single base value) + `comboCount(cfg)` (ONE object's product: speed × θ × φ — the **batch count is the SUM over objects**) + `sweepOf`/`withSweep` (the `SweepKey` → `sweep*` field map — the single place that knows it) + `batchJobs` (objects OUTER × each object's OWN (speed × θ × φ) INNER; each `JobSpec` carries its own `(speed, thetaDeg, phiDeg)` **+ the object's own `fluid`** (2026-11-07 — part of the job's `comboKey` identity, so a water solve is a different job than the same wind in air)), `dropNames` (the `group-ply-name` drop naming — base + each file's own stem; single file keeps the plain base name; blank base → the stems themselves; `-2, -3…` on collision), `bakeConfigForJob(spec, cfg, rawBbox)` (folds **the job's own swept (speed, θ, φ)** over the object's OWN `BakeConfig` — re-deriving the per-axis `domain` from `domainMult` **+ `domainInc`** + the object's placed bbox) and the **Sync** seam — `SyncKey` (ten groups: scale/domain/refinement/boundary/sweepSpeed/sweepTheta/sweepPhi/model/**fluid**/iterations — no standalone wind key; the sweep keys carry their quantity's base value together with the sweep) + `applySyncFields(dst, src, keys)` (a copy of `dst` with exactly the ticked groups taken from `src` — deep for `domainMult`/`domainInc`/the sweeps/**`fluid`**; flip/ground/floatHeight never synced) | P |
| `workbenchStore.ts` | IndexedDB persistence for workbenches — `WorkbenchRecord { id, name, savedAt, source, fileHandle?, fileSnapshot?, projectJSON }` (`fileSnapshot` = the projectJSON at the last successful file Save — the header's saved/not-saved state) + `save · list · get · remove` + `projectOfRecord` (browser API, fact-checked) | S |

`solve/` — the Phase 3B solve-progress core, all pure (node-tested). The one seam
between "a solver running" (the dev mock now, real simpleFoam later) and "the
frontend showing it" is the SSE **contract**; the DOM (`ui/solveProgress.ts`,
stage 3) is a thin view over the pure state below. See
`.claude/archive/PHASE-3B-SOLVE-PROGRESS.md`.

| module | role | kind |
|---|---|---|
| `contract.ts` | the SSE event contract — event types (`start`/`stage`/`iter`/`done`/`failed`) + `frameEvent(ev)` (the wire form) + the shared `EQ_KEYS`/`EqKey`/`Residuals`/`SolvePoint` vocabulary. The single seam the mock and the real runner both sit behind. | P |
| `mockConvergence.ts` | the deterministic stand-in for a real simpleFoam run — `mockConvergence(iters, seed)` → per-iteration residuals (log-linear decay, seeded wobble) + a settling Cd. The mock adapter's physics. | P |
| `uiState.ts` | the client reducer — `applySolveEvent(state, ev) → SolveUiState` (`phase/iters/iter/points/stage/cd/error`); `isTerminalPhase` (done/failed are absorbing). Replay-safe: an `iter` at or before the last seen iteration is a no-op — a reconnect replays the server's whole buffer, and `points` must not double. `plotEmptyLabel(state)` — the honest label a POINTLESS plot shows ("no convergence data recorded for this result" / "(job failed)" — a row that finished without ever iterating, e.g. a pre-solve cap block). The browser's testable "brain" over the event stream. | P |
| `convergenceData.ts` | the log-y convergence-chart geometry — the fixed decade band (`convergenceDomain`/`maxResidual`), iter→x / log10(residual)→y mappings (a converged `residual = 0` is clamped to the band floor, never `-Infinity`/`NaN`), decade ticks, per-equation pixel polylines + end-of-line label anchors (`decollideEndLabels` pushes apart labels that would overlap). The canvas (stage 3) only strokes its output. | P |
| `failure.ts` | the failed-job **classifier** (SOLVING §8) — `classifySolveFailure(stage, errorTail) → { kind: "case" \| "fpe" \| "mesh" \| "other", summary, hint }`: maps the `failed` event's log tail (the server prefers the `log.simpleFoam` tail) + stage onto a one-line readable summary + an actionable SETUP hint. Order is significant: the exact client `unsupportedSolveReason` golden strings → **case**; `Floating point exception` / `exited on signal 8` / `FOAM_SIGFPE` → **fpe** (the 2026-11-06 demo-1 divergence signature — Scale is the usual cause); `ABORT: mesh has … cells` (the server's MAX_CELLS guard) + `estimated mesh … exceeds the solver cap` (the client's pre-solve block, `ui/workbench.ts`) → **mesh** too-large; `stage === "meshing"` or a blockMesh/snappyHexMesh/checkMesh signature → **mesh** could-not-be-built; else **other** (first non-empty line, whitespace-compressed, 120-char capped). The Workbench's failed rows render its `summary` + `hint` + the raw tail (collapsible) + Re-run / Fix in SETUP | P |
| `embeddedFields.ts` | the runtime in-memory map of a portable `.wcc`'s EMBEDDED solved fields (`EmbeddedFieldEntry { sidecar, npz }`) — populated by `adoptOpen` (workbench.ts) on file open, consulted by `casePicker.loadSolvedCase` BEFORE a fetch so another user's results resolve on a machine with no local cache. `setEmbeddedField`/`getEmbeddedField`/`clearEmbeddedFields` (a workbench switch clears the active map) + a per-workbench session **registry** — `rememberWorkbenchFields(wbId, entries)` / `restoreWorkbenchFields(wbId)` / `forgetWorkbenchFields(wbId)` — so a file workbench's fields re-serve after a switch + archive Load (the slim IDB copy carries no bytes; the registry is the session's memory of them; a record's Delete forgets it). NOT persisted — session state only | P |

`ui/` — the controls. DOM, but the state/logic is carved out as pure modules.

| module | role | kind |
|---|---|---|
| `casePicker.ts` | fetch manifest, list cases, load NPZ + mesh; `loadSolvedCase(key)` loads a live Phase 3B result by key alone (sidecar → `caseFromSidecar`, no manifest entry) — **embedded-first**: it consults `solve/embeddedFields` BEFORE the `cache/<key>.*` fetch, so a portable `.wcc`'s results open on a machine whose server never staged them | S |
| `controls.ts` | top bar: case picker (building → facade → placement → speed → φ → θ, wind shown in spherical θ/φ) + the Display ▾ menu (largest file, ~645 lines) | S |
| `displayConfig.ts` | which scene overlays are visible | P |
| `flowConfig.ts` | flow mode / density / vector size + plane-region mapping | P |
| `flowPlane.ts` | **single source of truth** for "which plane/region" — read by seeder *and* quiver | P |
| `editableValue.ts` | always-on typeable number box (`makeNumberBox`), shared by every slider | S |
| `row.ts` | the shared `.display-row` labelled-row builder (`makeLabelledRow`) + the **self-labelled toggle row** (`makeTglRow(text)` — a `.display-row` whose only child is the full-width `.tgl` button — no redundant left word, UI-GUIDE §3b — "Ground", "Grid", "Boundary layer", "Sweep speed/θ/φ") + the segmented-group builder (`makeSegGroup`) — §3d primitives, used by `controls.ts` + `workbench.ts` | S |
| `galleryCard.ts` | unified gallery card (workbench-centric since 2026-11-07) — `cardForBuildingGroup` (a baked building+facade is ONE card whose solved cases are its `variations`) + **`cardForWorkbench(WorkbenchCardInput, objects)`** (one card per archived workbench with **≥1 done result** — `kind: "workbench"`, title = the workbench name, stats = Objects (library-present count) / Solved (done count), the single **Open** action, `jobRows` = its done results, and `carousel` = the workbench's **library-present objects in `objectIds` order** — a referenced-but-deleted object is skipped, never a blank frame) + **`jobRowsOf(project, byId)`** (one `WorkbenchJobRow { objectId, objectName, speed, thetaDeg, phiDeg, fluid?, cd, resultKey, at }` per done result with a `resultKey` — all objects in `objectIds` order then `at` oldest→newest; a missing object's name falls back to a truncated id and sorts last) + **`workbenchCards`** (the ≥1-done gate + **most-recently-solved-first** order, ties by `savedAt`); `galleryCards(cases, workbenches, objects)` = the baked cards (group order) then the workbench cards; the per-object `cardForObject` (view/rename/delete) was REMOVED 2026-11-07; `groupKey`/`variationOf` + the panel cascade `speedsOf`/`azimuthsOf`/`elevationsOf`/`resolveVariation` are the tested seams; `solvedVariations(jobs)` is the workbench → top-bar bridge (a `SolvedJob[]` of done solves → the same `CaseVariation[]` the cascade consumes, via `elFromThetaDeg` — the θ-stored → data-el half) | P |
| `gallery.ts` | gallery page (workbench-centric since 2026-11-07 — spec `.claude/GALLERY-REQUIREMENTS.md`) — the baked cards (one per building+facade, hover slide-out panel with the speed/φ/θ cascade → View) + **one card per archived workbench with ≥1 done result** (its objects as a 2 s thumbnail **carousel** over pre-rendered data URLs — one render per object, cycled, never a blank frame; the carousel timers are cleared on every re-render AND a render token disqualifies a timer whose thumbnails resolved after a newer render took over — no cycle on a detached img) + a page header (**⤒ Upload workbench** + a status line for the import's honest result). Hover panels: the baked card's cascade, the workbench card's **job rows** (one per done result — click → `onViewJob(objectId, resultKey)`). The upload button fires `onUploadWorkbench` (main.ts: the shared `workbench.pickFile` + `importWorkbench` — NO active-workbench switch, the card appears iff the file has ≥1 done result). Thin DOM over `galleryCard` + the object + workbench stores; re-reads both on every `refresh()` so a solve finish / upload / object change recomputes the card set. Per-object cards (view/rename/delete) were REMOVED 2026-11-07 — object management lives in Workbench → OBJECTS. The slide-out panel stays reachable: the 0.5rem gap between card and panel is an invisible hover bridge (`.gallery-cardpanel::before`, CSS in `app/index.html`) + a `.gallery-cardpanel:hover` rule — without it the mouse crosses 8px that belong to neither and the card's `:hover` drops the panel | S |
| `workbench.ts` | the Workbench page (Phase 5 redesign) — a persistent header (back + the workbench name as display text with double-click inline rename + the red/green save state beside it … `＋ New` / `⤓ Save` / `⊞ archive`) over an internal view router (`overview`/`object`/`conditions`/`solve`) on `#page-workbench`. The overview is three big rectangles joined by arrows — `1 · OBJECTS → 2 · SETUP → 3 · SOLVING` — each a full-screen detail with `← Back`; the cards' red/green step badges + click-locks come from `cardGates` (the walkthrough); the job count is the **SUM of each object's own `comboCount`** (resolved async from each object's `BakeConfig` — "…" until filled) and card 2 = **`sweep: off` / `sweep: on`** (on = at least one object sweeps anything) with the **per-quantity object counts on the small sub line** (e.g. `speed: 1 object · θ: 0 objects · φ: 1 object` — the same small text as card 1's `upload · rename · delete`). The Object detail owns the object flows (multi-file drop, rename/delete); the Setup detail drives `preview.ts` + the per-object `BakeConfig` controls, in two collapsible sections — **Object setting** (flip X/Y/Z + **Reset**, which resets the flip AND the scale + Scale + a live size readout) and **Domain** (Ground + Elevation + the **Grid** on/off toggle — a session display setting, def on, `preview.setGrid` — + the **S/M/L Preset** quick-set of the six per-axis multipliers `domainMult` — committed to `bakeConfigStore`, live via `preview.setConfig`; ground off recentres the object on the origin) — selected via an **object `<select>` dropdown** (the Viewer's case/velocity picker, shared skin — the option set rebuilds as objects change, picking which object the per-object settings + preview target); **ALL five sections are per-object** (rebuilt for the selected object's own `BakeConfig` — committed to `bakeConfigStore`, live via `preview.setConfig`/`setConditions`, so the wind arrow follows the object's own base wind): Object setting, Domain (each of the six multipliers **+ a fixed metre increment row under it** — `domainMult` + `domainInc`, 0–200 m, def 0; the −z multiplier AND increment disabled while grounded), then **Mesh** (refinement + Boundary layer), then **Fluid phase** (2026-11-07, id `perobj-fluid` — the Air/Water preset seg (two buttons, like the domain S/M/L: dragging the sliders off a preset deactivates the group — there is no "Custom" button, it could never become active; the preset handler pushes its values into the slider rows via `slider.value` + `box.set`, the domain pattern) + the **Density ρ** (0.001–2000, 3 dp) / **Viscosity μ** (1e-6–0.01, 6 dp) labelled slider rows + the derived **ν = μ/ρ** readout + the honest one-line hint that the values are recorded per object + shown in the Viewer while the live solver still solves standard air) above **Solving** (the wind is folded in as the Speed/θ/φ base values + three independent per-quantity sweeps + model + iterations); under the per-object sections the shared **Sync** section (ten toggle **buttons** — the shared `.tgl` skin via `makeTglRow` (UI-GUIDE §3b; the user rejected checkboxes) — scale/domain/refinement/boundary/wind speed + sweep/θ + sweep/φ + sweep/model/**fluid**/iterations; the **"+ sweep"** keys copy the quantity's base value AND its sweep together — there is no standalone wind key — + a bottom-right Sync button, `.reset-view` skin; `applySyncFields` copies the ticked groups from the selected object to every other, `multiplierOffsets` re-derives each target's stored `domain` off its own placed bbox; disabled at ≤1 object); the toggle rows are **self-labelled full-width** buttons via `makeTglRow` (Ground / Grid / Boundary layer / Sweep speed / Sweep θ / Sweep φ — no left label, the `.tgl` 100% skin, UI-GUIDE §3b); everything is grouped into collapsible `metrics-section` `<details>` blocks (the Viewer-tab UI — a `collapsible(title,id,priorOpen?)` helper reusing the `.display-panel` body; the per-object groups' open/closed choice is carried across the object switcher via `priorOpen`); the section gaps are constant (`.wb-perobj` = `.wb-configpanel` = 0.4rem); the **Solving detail** (spec: `.claude/SOLVING-REQUIREMENTS.md`) runs the workbench's objects on the real solver one job at a time over the `workbenchQueue` reducer — **Solve individual** / **Solve all** (disabled mid-run, §4.13), a re-solve of a stored-DONE combo **warns first** (OK = replace, Cancel = skip those jobs; the combo identity is speed/θ/φ + fluid, §4.15 — `comboKey` from `workbenchModel` is the single supersede key; the row labels + warning list show the `fluidLabel` tag). Below the action row (object `<select>` that follows the running object + Solve individual / Solve all / View result / ⤓ PNG) sit a **240px big convergence plot** (`renderConvergence`, bound to the selected/running job — stored-only rows fall back to the running job; the **⤓ PNG** export sits in the action row, disabled until the plotted job has points, re-enabled live), **one row per job** (status chip + progress, indeterminate slide while meshing), and the batch summary line; finished jobs **persist into the `.wcc`** (`addResults`/`persistSolvedJob` — done AND failed, supersede by combo, the failed record carries its `stage` so a reload re-classifies identically) and restore on reload (a restored row's click redraws the plot from its stored `series`); a **View** on each done row routes `onViewResult` to the Viewer; **error handling (SOLVING §8)**: a FAILED row (live or restored) shows `classifySolveFailure`'s summary + actionable hint + the raw tail in a collapsible **raw log**, plus a **Re-run** button (re-runs that job with its CURRENT setup through the shared `runSpecsList` — the run tail Solve / Solve all also use, so the supersede warning applies) and a **Fix in SETUP** button (opens SETUP on that object, Mesh section open); the SETUP side of §8 lives in the per-object sections — a **live cell-count estimate** under the Mesh refinement picker (`data/meshEstimate.ts`, red + over-cap note past `MAX_MESH_CELLS`, updates on scale/flip/ground/elevation/domain/refinement edits) and a **scale sanity warning** under the size readout; `runOne` re-checks the SAME estimate before the POST and **blocks an over-cap job client-side** (`failLocal`, stage `client` — the server's MAX_CELLS ABORT guard stays the backstop); the header **run chip** (every view: progress bar + `Solving N of M · <object>`, indeterminate while meshing, click → back here) stays mounted via `syncRunChip`; the SSE stream rides out a ~10-minute stall (200-retry budget, reset on every successful (re)connect — the server replays the full event history, and the reducer ignores replayed `iter` events). Owns the archive slide-out (per-row Load/Save/Delete + `⤒ Open file…`) and the `.wcc` open/save flows (save stamps the record's `fileSnapshot` → the header's "saved"; a still-blank project name is written back from the file name; row-Save on the OPEN row runs `saveFlow` in place so the header state can't go stale; `＋ New` confirms when leaving an unsaved non-default workbench — `isDefaultProject`). **Portable `.wcc` (2026-11-07, SOLVING-REQUIREMENTS §10):** `saveFlow` gathers each object's PLY **+ its own `BakeConfig`** (`bakeConfigStore`) + each finished job's field (base64 — field bytes are tried in source order: **the file's own in-memory bytes first** (`getEmbeddedField`, so a re-save on a machine that opened the workbench from a file round-trips the fields with no local cache), then `FIELD_EMBED_CACHE` — cleared on a workbench switch so a long session doesn't leak ~15 MB per field — then the local cache) into `projectToFile`, so the FILE body embeds everything a fresh machine needs while the **IDB copy + `fileSnapshot` stay slim** (refs only; both computed once in the seam); the status shows the true FILE **byte** size (`Blob.size` — a string's `.length` under-reports CJK names) + names any field that couldn't be embedded. `adoptOpen` (`parseFileBody`) DECODES every embedded payload BEFORE any write (an atob failure fails the open with the honest "file is corrupt … not opened" status; an IDB write failure reports "could not import … not opened" — an archive problem is never misreported as a corrupt file), then imports embedded objects id-preservingly (a LOCAL object with the same id wins — the user's own PLY is authoritative) and **seeds each imported object with the sender's config** (only when the receiver has none yet — local wins), and registers the embedded fields in `solve/embeddedFields` (+ the per-workbench registry, so an archive Load of a file workbench re-serves them after a switch cleared the active map; the record's Delete forgets them). **Shared import core (2026-11-07, GALLERY-REQUIREMENTS §7):** `importWorkbenchFile(text, handle?)` is the core behind BOTH the Workbench tab's Open-file and the Gallery's Upload-workbench button — it decodes EVERY embedded object AND field payload before any store write (a corrupt field can't orphan already-imported objects), imports the objects id-preservingly (local wins) + seeds the sender's configs, registers the embedded fields (active map + the per-workbench registry), and writes the archive record directly (NOT via `persist()` — the import must not switch the active workbench); a still-blank project name takes the FILE'S STEM (the saveFlow rule — a blank-titled card is impossible), then the dated fallback; re-importing a matching file dedupes on the slim body. `solvedViewFor(objectId, key)` — the workbench that OWNS a solved result (scanned by resultKey) with its solved-object set + the object's finished jobs, AND it re-serves that owner's registered fields into the active map (a workbench switch cleared it) — the Viewer's solved-mode pickers come from the OWNER, not the active workbench. **Save state (2026-11-07):** the header's saved test is `!dirty && !configStale && fileSnapshot === projectToJSON` — `configStamps` (each object's `BakeConfig.updatedAt` at the last Save; SELF-SEEDED on load) are compared against the live config store on every render (the async `checkConfigStale` re-syncs the header when it settles), so a config commit to a SHARED object in ANOTHER workbench flips this workbench to "not saved" without a reload (the stamps are in-memory and SELF-SEED from the live store on load — staleness that predates a page reload reads "saved", the same honest limit as the `dirty` flag) | S |
| `workbenchQueue.ts` | the client-side batch queue reducer (Phase 5 W4) — `QueueState { pending, activeJobId, activeSpec, results, specs }` (`specs` = the JobSpec behind each bound jobId — a finished row's object · speed · θ · φ · fluid label survives after the job leaves the active slot) + `enqueue`/`advance`/`bindJob`/`applyEvent`/`isActiveTerminal`/`batchSummary`; the server allows ONE active job (409), so the client serializes n × (speed×θ×φ) jobs; a failed job is terminal and the batch advances past it | P |
| `preview.ts` | the Workbench Setup detail's 3D preview (extracted from the old Setup page) — `makePreview(container) → { load, clear, resume, pause, setConditions, setConfig, setGrid }` (`setConfig` re-renders the mesh for a per-object `BakeConfig` change — flip/scale/ground/elevation + the per-axis domain via `multiplierOffsets`; `setGrid` toggles the 3D ground grid — a session display setting, `sizeGround` preserves its visibility across grid recreations), rendering the object mesh + domain box + wind arrow + axis gizmo + Ctrl-pan; the freestream arrow is placed by geometry's **`windArrowSpec`** (the object-scaled placement shared with the Viewer's wind indicator — 2026-11-07); thin three.js over the pure `bakeConfig` + `viewer/geometry` seams | S |
| `solveProgress.ts` | the convergence canvas — `renderConvergence(canvas, state)` strokes one job's per-equation log-y chart (grid + polylines + end labels) over the pure `solve/convergenceData`, plus the exported `SERIES_COLOR`/`EQ_LABEL` palette; the Workbench's Solving detail calls it for the one big plot (bound to the selected/running job, 240px, `wb-bigplot`) | S |
| `solvedPickers.ts` | the Viewer's solved-mode top-bar pickers — `makeSolvedPickers(host, variations, currentKey, cbs)` builds the tower-viewer-style **Speed / φ / θ** `<select>` trio (shared skin) as a cascade over one object's finished solves (the `solvedVariations` bridge from `galleryCard.ts` — the same data the gallery hover panel uses, so the two can't drift); seeding from the field currently on screen, picking a combo fires `onPick(key)` (the field loads immediately — no separate View button). Exports the shared labelled-select primitives **`makeLabelledSelect(host, label)` + `fillSelect(s, entries, current)`** — the same shape main.ts's solved-mode **Object** `<select>` is built from (the two can't drift) | S |
| `metricsPanel.ts` | `computeMetrics(entry, ped, cp, fluid?)` (rows) / `renderMetricsPanel` (DOM assembly). The optional `fluid` arg adds a **Fluid phase** section directly under Flow conditions (preset + ρ + μ + derived ν = μ/ρ; the μ/ν format is `fmtExp` + the preset names `FLUID_PRESET_LABEL`, imported from `data/bakeConfig` — the same seams `fluidLabel`'s tag uses) — standard air for a baked case, the viewed object's OWN recorded `BakeConfig.fluid` for a solved upload; omitted when the caller has no fluid context (mirrors the mesh-quality / solver omission rule) | P / S |
| `nav.ts` | top-bar page nav — the `.seg` Gallery/Workbench/Viewer control (thin DOM over `pages.ts`) | S |
| `pages.ts` | page router's pure state — `Page` set + `targetPage(action)` | P |
| `pointInspector.ts` | "read U, p, Cp at a point" block | S |
| `roiControls.ts` | six Region-of-interest sliders → one `BBox` | S |

`viewer/` — rendering. three.js, with the geometry/color math kept pure.

| module | role | kind |
|---|---|---|
| `geometry.ts` | **the geometry seam**: `foamToThree`/`threeToFoam`, trilinear sample, RK2 streamline step with the **velocity-aware solid stop** — a step landing in a solid voxel halts the line UNLESS that voxel carries flow (the hole-through data: `scripts/sample_grid.py` no longer zero-fills the solid body, so air that passes the object's holes survives to the client and is drawn; a genuinely dead voxel still stops) + `upwindReach` (distance to the face the wind enters through) + **`windArrowSpec(placed, center, dir)`** (2026-11-07 — the object-scaled freestream-arrow placement built on it: length = reach + 0.6·maxDim, the head stops a 0.5·maxDim gap UPWIND of the upwind face — the ONE rule shared by the Setup preview + the Viewer's wind indicator) (~440 lines) | P |
| `color.ts` | speed + RdBu LUTs, scene bg | P |
| `colorScale.ts` | colorbar gradient + ticks | P |
| `flowEmphasis.ts` | per-point draw weight (fades freestream, stands out near the building) | P |
| `cameraSpherical.ts` | camera → physics-frame angle/coord readout | P |
| `cameraView.ts` | "back to default" framing math (target + distance) | P |
| `pointSample.ts` | user point (Cartesian or r,θ,φ) → FOAM → sample U/p | P |
| `slice.ts` | `SliceGrid` model + `sliceNodeCoord` | P |
| `forceArrows.ts` | `spec`/`length` pure / three.js arrow builder | P / S |
| `vectors.ts` | `quiverSamples` pure (field-only solid test — no `solid` bbox, `minSpeed` alone keeps hole flow) / three.js quiver | P / S |
| `legend.ts` | `scaleForMode` pure / DOM colorbar | P / S |
| `streamlines.ts` | streamline `LineSegments`, per-vertex color baked to bg | S |
| `slicePlane.ts` | slice mesh, speed or Cp LUT, bbox-transparent | S |
| `building.ts` | PLY (FOAM) → three mesh; `parseBuildingPly` is a node-tested buffer seam, `loadBuildingPly` the fetch wrapper | S |
| `thumb.ts` | shared offscreen renderer for the gallery's card thumbnails — one WebGL context renders each object mesh to a PNG data URL (`renderObjectThumb`) | S |
| `probe.ts` | click-to-probe raycast | S |
| `windIndicator.ts` | wind-direction arrow + compass ring (the freestream arrow's head proportions match the Setup preview's 0.25×/0.12×; its placement is sized by the caller through geometry's `windArrowSpec` — the object-scaled rule shared with the Setup preview, 2026-11-07) | S |
| `axisGizmo.ts` | XYZ triad parented to camera | S |
| `scene.ts` | renderer / camera / OrbitControls / ground | S |

`server/` — the Phase 3B live-solve backend (plain-Node `http`, no framework). Runs
inside the `foam` container, spawns `run_case.sh`, and streams the SSE contract to
the browser. Node tests under `server/test/` (`node --test`); the pure seams here
mirror the app's `solve/` modules, and the SSE framing **byte-matches** them.

| module | role |
|---|---|
| `server.js` | the http app — `POST /api/jobs` (write upload, one active job at a time/409, abandon after 30 s if no client connects) + `GET /api/jobs/:id/events` (SSE). Spawns `run_case.sh`, tails stdout `=== step ===` markers → `stage`, tails `log.simpleFoam` → `iter`, reads `coefficient.dat` → `cd`. |
| `lib/contract.js` | `frameEvent(ev)` + `EQ_KEYS` — **must byte-match** `app/src/solve/contract.ts` (golden string asserted in both test suites). |
| `lib/jobs.js` | in-memory job table + `emit`/`finish` (the state machine over the runner's signals). |
| `lib/makeArgs.js` | `BakeConfig` → the `make_case.py`/`run_case.sh` argv, plus `unsupportedReason(config)` — the server-side backstop that **must byte-match** `app/src/data/bakeConfig.ts` `unsupportedSolveReason`. |
| `lib/parseFoamLog.js` | one `log.simpleFoam` line (`Time = N` + `Solving for X, Initial residual = …`) → `{ iter, residuals }`, U = max(Ux,Uy,Uz). |
| `lib/parseCoeffs.js` | `coefficient.dat` → latest `{ time, cd }` (mirrors `postprocess_forces.py`'s `pick_coeff_file`). |
| `lib/result.js` | `parseDoneLine` (`done: cache key <key> in <dir>` → `{ key, dir }`) + `stageResult` (copy `<key>.{npz,json}` from the solved `data/building_cache` into the Vite-served `app/public/cache`) — Stage 6's backend half. |
| `lib/stage.js` | `=== step ===` marker → `meshing`/`solving` stage. |
| `lib/tail.js` | follow a growing file (the solver log) line-by-line. |

`main.ts` (~1000 lines) — **the composition root**. It wires data → ui → viewer and
applies control events to the scene, and owns the three-page routing (show/hide the
pages + the top-bar blocks via the pure `topbarVisibility`, load a case's field,
load an uploaded object's mesh). The Viewer's scene renders only while its page is
visible — `showPage` pauses it otherwise via `scene.ts`'s `pause`/`resume` (the
Workbench's own preview scene is paused/resumed by `workbench.ts` internally). The
Viewer's solved-view **Re-solve** routes to `workbench.select(id)` then shows the
Workbench. Stage 6 added the solved-field path: `renderCase(entry, npz, building,
frame)` is `load()`'s extracted render body, `transformUploadedMesh(mesh, bbox, cfg)`
is `loadObject`'s extracted solve-transform (shared so preview + solved view can't
drift), and `viewSolvedResult(objectId, key)` first resolves the result's OWNING
workbench via `workbench.solvedViewFor` (which re-serves that workbench's embedded
fields into the active map — a gallery job-row click on a NON-ACTIVE workbench
would otherwise 404 the local cache on a machine that never solved it) and then
loads the field via `loadSolvedCase`, rendering it around the transformed uploaded
mesh (viewerMode `solved`); the resolved `SolvedView` is committed only on a
successful load. `renderCase` takes an optional **`fluid`** (2026-11-07) — the
baked `load` passes standard air (what the pre-bake solved), `viewSolvedResult`
passes the **viewed object's own recorded** `BakeConfig.fluid` (via
`bakeConfigStore` + `coalesceBakeConfig`) — it feeds `computeMetrics`'s Fluid-phase
section; the Viewer's wind arrow is placed by geometry's **`windArrowSpec`**
(object-scaled, shared with the Setup preview) instead of the old fixed 30 m offset. The Workbench's `onViewResult` callback (the SOLVING tab's global
**View result** button + each done job row's **View** button) routes here. In
`solved` mode the top-bar block (`setObjectModeBlock`) swaps in the
**Speed / φ / θ pickers** from `ui/solvedPickers.ts` (a cascade over the object's
finished solves — the `solvedVariations` bridge), and picking a combo re-runs
`viewSolvedResult` for that exact field; beside them sits the **Object
`<select>`** (2026-11-07, built from `solvedPickers`' shared
`makeLabelledSelect`/`fillSelect` primitives — `.obj-picks`) — both pickers source
from the OWNER workbench's solved set (`solvedView`, resolved by `solvedViewFor`)
with the ACTIVE workbench's as the fallback (a result opened from another
workbench's gallery card must not offer the active workbench's configs). The
GALLERY wiring (2026-11-07) is here too: `makeGallery`'s callbacks —
`onViewJob(objectId, resultKey)` (a workbench card's job row → the solved view),
`onOpenWorkbench(card)` (the card's Open → `workbench.openById` + the Workbench
page) and `onUploadWorkbench` (`workbench.pickFile` + `workbench.importWorkbench`
— the shared import core, NO active switch; the gallery refreshes in place and the
honest status line — `imported "…" — N solved results — imported M object(s)` /
`no solved results in that workbench file` — comes back from the import). When
"which module actually applies my new setting" is unclear, the answer is almost
always here.

Tests mirror modules: `app/tests/<name>.test.ts`. `factcheck-*.test.ts` run a real
staged case and are skipped when `app/public/cache` isn't staged.

## Seams — jump straight to the logic

- **Physics numbers (Lawson, Cp, percentile)** → `data/metrics.ts`. What a case
  carries → `data/cases.ts`.
- **Why is this case named that / does the key match the pipeline?** →
  `data/cachekey.ts` (byte-match with `scripts/convert_building_cfd.py`; golden
  vectors in `tests/python/test_convert.py`).
- **FOAM ↔ three.js coordinates, field sampling, streamline stepping** →
  `viewer/geometry.ts`.
- **Which plane/region do streamlines and vectors both draw?** → `ui/flowPlane.ts`.
- **Which page does a nav / View / Re-solve action land on?** → `ui/pages.ts`.
- **Why is the freestream faded and the near-building flow emphasized?** →
  `viewer/flowEmphasis.ts`.
- **How is a slider's number formatted / edited?** → `ui/editableValue.ts`.
- **Why did a job fail / what do I change in SETUP?** → `solve/failure.ts`
  (the classifier — summary + actionable hint) with `data/meshEstimate.ts`
  (the pre-solve cell budget + the scale sanity warning).

## Contracts (silent-to-break, expensive to rediscover)

- **Cache key byte-match.** `data/cachekey.ts` and `scripts/convert_building_cfd.py`
  must emit the same 16-hex key. Golden vectors live in *both* test suites — change
  one, change both.
- **SSE contract byte-match.** `app/src/solve/contract.ts` and `server/lib/contract.js`
  must frame the identical wire form (`event: <name>\ndata: <json>\n\n`) and share
  `EQ_KEYS = ["U","p","k","omega"]`. A golden string is asserted in both suites.
- **Unsupported-config reason byte-match.** `app/src/data/bakeConfig.ts`
  `unsupportedSolveReason` and `server/lib/makeArgs.js` `unsupportedReason` must return
  the same three one-line reasons (free-air / k-ε / boundary-layer-off). The client
  blocks first (honest-claims, no round-trip); the server copy is the backstop. Golden
  strings pinned in both test suites.
- **The manifest is pipeline-owned.** `app/public/cache/manifest.json` is written only
  by `scripts/stage_public.py`; never hand-edit. Per-entry optional blocks (`forces`,
  `mesh_quality`, `solver`) mean the viewer **omits a section when the block is
  absent** — never render blanks (the honest-claims rule).
- **One coordinate truth.** FOAM (z-up) is the user-facing frame; three.js is y-up.
  Cross only via `foamToThree`/`threeToFoam` in `viewer/geometry.ts`. Don't add a third
  transform.
- **The UI is one family.** Every control comes from the primitives in
  `UI-GUIDE.md`; don't invent a new shape.
- **Pure modules stay three.js/DOM-free.** That is what lets them run headlessly.

## Change guide

- **New viewer overlay** → state in `ui/displayConfig.ts` (P, tested) · menu entry in
  `ui/controls.ts` · the object in `viewer/*.ts` · applied in `main.ts`.
- **New metric row or section** → compute in `data/metrics.ts` (P) · format in
  `ui/metricsPanel.ts` (P) · it appears once the manifest block exists.
- **New pipeline output block** → write it in `scripts/stage_public.py` (or a
  `postprocess_*.py`) · type it in `data/cases.ts` · render it in `ui/metricsPanel.ts`.
- **Change a cache field** → `data/cachekey.ts` **and** `scripts/convert_building_cfd.py`
  **and** both golden-vector test files.
- **Restyle any control** → read `UI-GUIDE.md` first.

## Verifying

The per-stage loop (implement → fact-check on **:5174**, never 5173 → code-review →
commit + push) is in `CLAUDE.md`. On this Windows host, type-check with
`node ../node_modules/typescript/lib/tsc.js --noEmit` from `app/` (bare `npx tsc`
hits EPERM on the workspace symlink).
