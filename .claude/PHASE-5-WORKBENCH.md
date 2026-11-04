# Phase 5 Design — Workbench: card overview + full-screen details (flat batch)

> **2026-11-03 note:** this doc describes the v2 card build (commit `d4a9f71`) as
> implemented. The **requirements source of truth for the current redesign is
> `.claude/WORKBENCH-REQUIREMENTS.md`** (ticked as features land): the overview is
> now three **big rectangles + arrows** (`OBJECTS → SETUP → SOLVING`), the
> Conditions detail is re-rolled as **SETUP** (restored Setup-page per-object
> controls + a shared **×N domain ratio** that replaced the S/M/L presets), and
> **SOLVING is a blank scaffold** — the run + per-object convergence are re-wired
> in the next step.

## 1. Goal

The app has a **Workbench** tab (replacing the old Upload + Setup tabs) that runs
**batches of objects** under one shared condition set, with a **sweep of wind
azimuths**. Re-scoped 2026-11-03 to a **card-based, click-to-expand** flow (the
ANSYS schematic feel, without the group hierarchy):

- A **workbench** is one **flat batch** — a named, loadable project saved as a
  single **`.wcc` JSON file** (the analogue of an ANSYS `.wbpj`): a set of
  `objectIds` (refs into the global IndexedDB object library, never bytes) + one
  shared `BatchConditions` (wind / sweep / mesh / solver) + an angle sweep.
- The workbench shows **brief-info cards** — `Object`, `Conditions`, `Solve` — and
  clicking a card opens a **full-screen detail** with a `← Back to workbench`
  button.
- The **workbench name + archive + New** live in a **top-left header** (always
  visible across views), so it reads "which workbench is loaded"; the name is
  directly editable.
- **Conditions detail** = the 3D preview (object mesh + domain box + wind arrow,
  extracted from the old Setup page into `ui/preview.ts`) + the config panel.
- **Solve detail** = `Run batch` + compact job rows + per-row convergence graph.
- The batch runs `n objects × m angles = J jobs`, queued client-side over the
  one-active-job server, streamed per `jobId` over the SSE contract
  (`app/src/solve/contract.ts`).

```
#topbar:  Gallery · Workbench · Viewer
#page-workbench
├─ header:  [ name input ]  [⊞ archive]  [＋ New]     (top-left, always visible)
│  overview:
│  ┌ 1 · OBJECT ─┐   ┌ 2 · CONDITIONS ──┐   ┌ 3 · SOLVE ─┐
│  │ 5 objects   │ → │ wind 12 m/s θ 90°│ → │ 5 × 8 = 40 │
│  │ [＋ upload]  │   │ sweep 0–315°      │   │  jobs      │
│  └─────────────┘   └──────────────────┘   └────────────┘
│  detail:  header[ ← Back to workbench | <detail title> ] + full-screen body
```

**Research**: `.claude/archive/RESEARCH-WORKBENCH-PROJECTS.md` (ANSYS model + File System
Access API facts, with verification status).

## 2. Decisions

| Decision | Value | Date |
|---|---|---|
| Layout | **Card overview + full-screen details** — three brief-info cards (Object / Conditions / Solve) that expand to full-screen views with a `← Back` button, under a persistent top-left header | 2026-11-03 |
| **Project model** | **Flat batch (no groups)** — workbench = `.wcc` file of `objectIds` + one `BatchConditions` + one sweep; the batch **is** the workbench | 2026-11-03 |
| Naming on upload | **Base name field**: type a base name, drop N files → `tower-1 … tower-N` | 2026-11-02 |
| Single file | **No suffix**: dropping exactly one file keeps the plain base name (`solo`, not `solo-1`) | 2026-11-02 |
| Sweep | **Range + step**: Sweep toggle + start°/end°/step° sliders; job count updates live | 2026-11-02 |
| Ground | **Ground ON by default** for every object (`defaultBakeConfig` is `ground: true, floatHeight: 0`); free-air is an explicit per-object choice in the ⚙ block | 2026-11-02 |
| **Workbench name** | **Directly editable** in the header (no "first group" rule); empty name on save falls back to `Workbench-<date>` | 2026-11-03 |
| **Archive** | **Workbench archive button** in the header lists all past workbenches (from an IndexedDB registry): Load / New / Save-to-file / Delete | 2026-11-03 |
| **Files** | File System Access API (Chromium) for native open/save; download/upload fallback everywhere; the app never blocks on the API | 2026-11-03 |

## 3. What is shared vs per-object (the core invariant)

**Per workbench** — one `BatchConditions` (wind speed, θ, φ, sweep, domain preset,
mesh, boundary-layer, turbulence, iterations). Every job in the batch uses that
condition set — the "same condition" guarantee, enforced by construction (no
per-job wind field anywhere in the UI).

**Per object** — flip / scale / ground / elevation, in the Object detail's ⚙
block, coming from the object's saved `BakeConfig` (`data/bakeConfig.ts`,
persisted per `objectId` by `data/bakeConfigStore.ts`). Config is **global to
the object** (shared across workbenches, like ANSYS shared components) — an object
in two workbenches renders/solves identically in both.

**Per workbench file** — the object id list + name + conditions. Objects
themselves (PLY bytes) live in the global IndexedDB object store and are
**referenced by `objectId`**, never copied into the workbench file.

## 4. Workbench files, archive & storage

### 4.1 The `.wcc` file (the `.wbpj` analogue)

```jsonc
{
  "version": 2,
  "name": "tower",                  // edited directly in the header
  "objectIds": ["…"],               // refs into the IndexedDB object store
  "conditions": { /* BatchConditions verbatim — §6 of data/batchConfig.ts */ }
}
```

Plain JSON, everything serializable. Not in the file (stays IndexedDB): object PLY
bytes, per-object `BakeConfig`, the archive registry. **v1 files (the now-removed
named-groups schema) are rejected** — no real users, the archive registry is local
IndexedDB, so no migration.

### 4.2 Three storage layers

1. **Global object library** (existing, unchanged): `objectStore` (PLY bytes +
   names) + `bakeConfigStore` (per-object config).
2. **`workbenches` store (new, IndexedDB)** — the archive registry + working
   copy: one record per known workbench
   `{ id, name, savedAt, source: "internal" | "file", fileHandle?, projectJSON }`.
   `fileHandle` is a `FileSystemFileHandle` (structured-cloneable; MDN-confirmed
   serializable into IndexedDB) — present only when the workbench was opened/saved
   via the File System Access API. **Every created/opened workbench is
   registered here**, so the archive lists "all past workbenches" with no folder
   grant. While open, IndexedDB is the source of truth; the file is the
   save/export/import mechanism (true file-as-truth is not possible
   cross-browser).
3. **Active workbench (in memory)** — `workbench.ts` holds the current project
   state; every edit rewrites the registry record (so a reload never loses the
   open workbench).

### 4.3 Archive + New/Load/Save flows

- **Workbench archive button** (header) → a slide-out panel (gallery hover-panel
  pattern) listing the `workbenches` records: name, `o objects`, saved date,
  source chip. Row actions: **Load** (activate), **Save** (write the `.wcc`
  file), **Delete** (confirm; removes the registry record — the global objects
  are untouched).
- **New workbench** — `[＋]` in the header: `{ name: "", objectIds: [],
  conditions: defaultConditions() }`. **Guard**: when the current workbench is
  NOT the untouched default (`isDefaultProject` — it has objects, changed
  conditions, or `setupDone`) AND has no saved `.wcc` file yet (the red header
  state), a confirm popup warns that its progress is not saved (it stays in the
  archive); Cancel keeps the current one. Default and already-saved workbenches
  switch silently. Every New is auto-registered in the archive at once (§4.3),
  so switching is lossless either way.
- **Load** (from registry) — swap the active workbench. **Open file** —
  `showOpenFilePicker({ types: [{ description: "Workbench", accept:
  { "application/json": [".wcc"] } }] })` → parse → `validateProject` (§9) →
  sanitize stale `objectIds` (objects deleted since) → register (source
  `"file"`, store the handle) → activate. Re-opening a file whose (sanitized)
  content already matches an existing file-sourced record refreshes THAT record
  (no duplicate archive row). Fallback (non-Chromium):
  `<input type="file" accept=".wcc,.json,application/json">`.
- **Save** — `showSaveFilePicker` first time (stores the returned handle on the
  record); afterwards reuse the handle: `queryPermission({ mode: "readwrite" })`
  → if `"prompt"`, `requestPermission()` **inside the button's click gesture**
  (MDN: the grant lapses on reload) → `createWritable()` → write → close.
  Fallback: JSON `Blob` + `<a download="name.wcc">`. File name = workbench name
  (the ANSYS rule: file name IS the project name).

## 5. The Workbench page — overview cards + details

`ui/workbench.ts` is an internal **view router** over `#page-workbench`:
`view ∈ "overview" | "object" | "conditions" | "solve"`. The header
(name input + `⊞ archive` + `＋ New`) stays mounted across views; the body swaps.

- **Overview** — three clickable cards (`1 · OBJECT`, `2 · CONDITIONS`,
  `3 · SOLVE`), each a brief summary: object count (+ `[＋ upload]`), a
  wind/sweep summary, and the `n × m = J` job count. Clicking a card sets the
  view.
- **Object detail** — full-screen object grid + multi-file `.ply` upload +
  inline rename/delete + the per-object ⚙ block (flip/scale/ground).
- **Conditions detail** — 3D preview (left, `ui/preview.ts`) + config (right):
  the shared conditions + per-object flip/scale/ground for the selected object.
- **Solve detail** — `Run batch` + compact job rows + per-row expanded
  convergence + honest batch-end status.
- **`← Back`** returns to `overview` from any detail.

### The Object detail's ⚙ block (per object)

- thumbnail (`renderObjectThumb`, flip-only, gallery pattern); name — inline
  rename (Enter/blur commit via `cleanName`, Escape revert).
- **Ground face (flip)** — Flip X/Y/Z + Reset, **Scale** slider (0.001–1000×),
  **Ground** `.tgl` + **Height** slider (ground off → Height disabled,
  `seatHeight` "no ground → no elevation"), size readout (`fmtM`). Saves through
  `bakeConfigStore.save` ("Saved." status line).
- `✕` delete (confirm; cascades the `bakeConfigStore` record **and** removes the
  id from the workbench).
- **Add objects**: a base-name field (`.wb-basefield`) + multi-file `.ply`
  picker (`.upload-file` skin). Naming on upload = `dropNames(base, stems,
  existing)` (§7) — the `group-ply-name` rule (each object takes its own file
  stem, prefixed by the shared base name); the single-no-suffix rule (one file
  → the plain base name) holds per drop. Each file is validated by
  `parseBuildingPly` (bad → rejected inline); stored via `objectStore.add`;
  appended to the batch's `objectIds`.
- **Empty states**: no workbench open → hint line + `[＋ New]` pulse; a
  workbench with no objects → "Add an object to start".

## 6. Conditions detail (the workbench's shared set)

The §2026-11-02 control table, unchanged in shape; the state now **belongs to the
workbench's `conditions`** (persisted with the workbench), not the session:

| Row | Primitive | Range / values | Default (new workbench) |
|---|---|---|---|
| `Speed` | slider + typeable box | 1–30 m/s, step 0.5 | 10 |
| `θ` (polar from up) | slider + box | 0–180°, step 1 | 90 (= horizontal) |
| `φ` (azimuth) | slider + box | 0–359°, step 1 | 0 |
| `Sweep` | `.tgl` | on/off | off |
| `Start` | slider + box | 0–359°, step 1 | 0 |
| `End` | slider + box | 1–360°, step 1 | 315 (360 ≡ 0) |
| `Step` | slider + box | 1–180°, step 1 | 45 |
| `Domain` | `.seg` Small/Medium/Large | `DomainPreset` | large |
| `Refinement` | `.seg` Coarse/Medium/Fine | `MeshRefinement` | medium |
| `Boundary layer` | `.tgl` | on/off | on |
| `Model` | `.seg` k-ω SST / k-ε | `TurbulenceModel` | k-ω SST |
| `Iterations` | slider + box | 100–3000, step 100 | 500 |

- **Sweep rows** hidden while Sweep is off (the `sync*()` show/hide pattern).
- **θ/φ display, az/el data**: θ is the display frame; the job carries
  elevation = `thetaDeg(θ)`. The sweep is over **φ only** — θ and speed are fixed
  for the whole run.
- **Domain is a preset**: per-job clearances are derived at job-build time per
  object via `presetOffsets(objectScaledMaxDim, preset, ground)` — each object's
  domain is sized off *its own* scaled max dim. (The six custom offset sliders
  are out of scope — §14.)
- **Live count readout**: `n objects × m angles = J jobs`,
  `m = anglesFor(sweep, basePhi).length`.

## 7. Naming rules (pure — `data/batchConfig.ts`)

```ts
dropNames(base: string, stems: string[], existing: string[]): string[]
```

- The **`group-ply-name` rule**: a drop of `n` files under base `base` names
  each object after its own file stem (extension already stripped by the
  caller, via `defaultName`), prefixed by the shared base name — `tower` +
  `bridge-a.PLY` → `tower-bridge-a`.
- **`n === 1` + a base → `[base]`** — a single file keeps the plain base name,
  no suffix (the stem is ignored).
- **No base typed (empty) → the stems themselves**: one file → its stem,
  several → each stem. This is the user-picks-files-without-typing flow — the
  name IS the PLY file name, never `Object` (that fallback survives only for an
  empty stem with no base).
- A stem equal to the base (or an empty one, with a base) is the plain base
  itself — never `tower-tower`.
- A collision — two dropped files with the same stem, or a name already in
  `existing` (the object library) — gets a `-2`, `-3`, … suffix.
- Every name fits `MAX_NAME_LEN` (60).
- Names are labels, never identity (jobs carry `objectId`).

## 8. Sweep semantics (pure — `data/batchConfig.ts`, unchanged)

```ts
sweepAngles(s: SweepConfig): number[]                        // `enabled` ignored — anglesFor is the entry point
anglesFor(sweep: SweepConfig, basePhi: number): number[]     // off → [basePhi]
```

- Inclusive range, stepped; each value normalized to `[0, 360)`.
- `End = 360` wraps to 0 (`0–360 step 45` → 8 values, no duplicate 0).
- De-duplicated + sorted ascending (a wrapped range `315–45 step 45` →
  `[0, 45, 315]`; a wrapped range always continues increasing past 360 —
  `45–315` is the full 8-step circle).
- `stepDeg < 1` clamped to 1 (control + pure-function guard); non-integer
  steps are rounded.
- Sweep **off** → `[basePhi]` — the batch still runs, one angle per object.

## 9. Workbench model (pure — `data/workbenchModel.ts`)

```ts
interface WorkbenchProject { version: 2; name: string; objectIds: string[]; conditions: BatchConditions; }

defaultConditions(): BatchConditions                     // the §6 defaults
newWorkbench(): WorkbenchProject                         // { version: 2, name: "", objectIds: [], conditions: defaultConditions() }
renameWorkbench(p, name): WorkbenchProject               // edits the header name directly (no "first group" rule)
addObjects(p, objectIds): WorkbenchProject               // append + de-dup (first position wins)
removeObject(p, objectId): WorkbenchProject              // drop one id
sanitizeProject(p, existingIds): WorkbenchProject        // drop unknown objectIds (load-time cleanup)
setConditions(p, conditions): WorkbenchProject           // the §6 setter
validateProject(json: unknown): WorkbenchProject | null  // version === 2 + shape + §6 control ranges (rejects v1)
projectToJSON(p): string / projectFromJSON(s): WorkbenchProject | null
```

All pure, node-tested. The scene layer (`workbench.ts`) treats the project as
immutable state replaced on every edit; the registry rewrite (§4.2 layer 2)
happens on each replacement.

## 10. Job model & client queue (pure — unchanged seams)

```ts
// data/batchConfig.ts
interface JobSpec { objectId: string; objectName: string; phiDeg: number; }
batchJobs(objects: { id; name }[], angles: number[]): JobSpec[]   // objects outer, angles inner
bakeConfigForJob(spec, bake, conditions, rawMaxDim): BakeConfig   // the full POST config
// (+ plyBytesToBase64 → the POST body is { ply, config })

// ui/workbenchQueue.ts (pure reducer)
interface QueueState { pending: JobSpec[]; activeJobId: string | null; activeSpec: JobSpec | null;
                       results: Map<string, SolveUiState>; }
enqueue(state, specs) · bindJob(state, spec, jobId) · applyEvent(state, jobId, ev)
advance(state) · isActiveTerminal(state)
batchSummary(state): { done; failed; running }
```

**Execution loop (scene, `workbench.ts`)** runs the workbench's batch: Run →
`enqueue(batchJobs(objects, anglesFor(conditions)))` → POST `{ ply, config }` one
at a time → `bindJob` → `GET /api/jobs/:id/events` → `applyEvent` per event → on
`done`/`failed`, `advance` + POST the next. A **failed job does not stop the
batch**. Run is disabled while the queue is active or the batch has 0 jobs. If
the user navigates away from the Solve detail while a run is active, the run
keeps streaming (it's tied to the workbench that launched it). The server-side
409 is never hit because the client serializes. The mock and the real runner are
swapped behind the same per-`jobId` SSE — the queue never changes.

## 11. Solve detail (the batch's run)

- **Count row** next to Run (`n × m = J`).
- **`Run batch`** — `.reset-view` action button; disabled when `J = 0` or while
  a run is active.
- **Job rows** in queue order: `objectName · φ X°` + status chip (`queued` dim /
  `running` accent / `done` ✓ + Cd / `failed` `#e66767` + one-line error, always
  paired with text) + slim progress bar (iteration fraction from the job's
  `SolveUiState.iter/iters`).
- **Row click** expands that row's full convergence graph — a per-row canvas
  stroked by `renderConvergence` (the same pure `solve/convergenceData` seams as
  the old single-job Solve block).
- **Batch end status line**: "Batch complete — 12 done" / "… 11 done, 1 failed"
  (honest counts).

## 12. Routing & top bar

- `ui/pages.ts`: `PAGES = ["gallery", "workbench", "viewer"]`;
  `simulate-object` → `"workbench"`; `topbarVisibility` shape unchanged.
- `ui/nav.ts`: seg = **Gallery / Workbench / Viewer**.
- Viewer object-mode **Simulate** → Workbench, activating the Object detail with
  that object's row selected — `select(objectId)` on the workbench handle. When
  the object lives in an ARCHIVED (non-active) workbench, that workbench is
  loaded first; when it is in no workbench, a status line says so (never a
  silent no-op).

## 13. Files

| File | Change |
|---|---|
| `app/src/data/batchConfig.ts` | **new** (P) — §7/§8/§10 seams (done) |
| `app/src/data/workbenchModel.ts` | **new** (P) — §9 flat project model (v2) |
| `app/src/data/workbenchStore.ts` | **new** (S, IndexedDB) — §4.2 archive registry |
| `app/src/ui/workbenchQueue.ts` | **new** (P) — §10 queue reducer |
| `app/src/ui/workbench.ts` | **rewritten** (S) — header + card overview + view router + archive + execution loop |
| `app/src/ui/preview.ts` | **new** (S) — the Conditions detail's 3D preview (extracted from the old `setup.ts`) |
| `app/src/ui/pages.ts` / `ui/nav.ts` | changed (P/S) — §12 (done) |
| `app/src/main.ts` | changed (S) — 3-page routing; Simulate → workbench.select |
| `app/index.html` | changed — `#page-workbench` + `.wb-*` styles; `#page-upload`/`#page-setup` removed |
| `app/tests/batchConfig.test.ts` (done), `workbenchModel.test.ts`, `workbenchQueue.test.ts` | **new** (node) |
| `app/src/ui/upload.ts`, `app/src/ui/setup.ts` | **removed** |
| `app/vite.config.ts` (mock) | changed — job/event semantics mirror the REAL server (event buffer lives on the job; replay + multi-subscriber on GET /events) |
| `server/*` | **unchanged** |
| `.claude/CODEMAP.md`, `.claude/UI-GUIDE.md` | updated — new modules; register `.wb-*` shapes |

## 14. Out of scope

- Embedding object PLY bytes in the `.wcc` file (portability to other machines);
  v2 references the local object library.
- Folder-based archive (`showDirectoryPicker`) — the IndexedDB registry answers
  "list all past workbenches" without a folder grant.
- Editing two workbenches at once (one active in memory; the registry keeps the
  rest).
- Six custom domain offsets per object in a batch (preset only); parallel
  server-side jobs; sweeping θ or speed; per-job results landing in the Gallery
  (the real pipeline's job); server API changes (tracked in
  `archive/PHASE-3B-DESIGN.md` §8; `bakeConfigForJob` + `plyBytesToBase64` are the seams).

## 15. Stages (house loop each: tdd at the pure seam → tsc → eslint → :5174
fact-check → `/code-review` (Standards + Spec, spec source = this doc) → commit + push)

| Stage | Contents |
|---|---|
| **W0** | This design doc (revised 2026-11-03), committed |
| **W1** | `pages.ts`/`nav.ts` swap to Workbench; `#page-workbench` + `.wb-panel` rectangles (done, fact-checked) |
| **W2** | `workbenchModel.ts` TDD (schema, naming rule, stale-id cleanup, JSON round-trip) + `workbenchStore.ts` + Panel 1 (done, fact-checked) |
| **W3** | Conditions panel: the §6 control set bound to the workbench's `conditions` + Sweep show/hide + live `n × m = J` readout (done, fact-checked) |
| **W4** | `workbenchQueue.ts` TDD + Panel 3 execution loop (done, fact-checked) |
| **S1** | Flatten the model — `workbenchModel.ts` → v2 flat batch (drop groups) + tests (done) |
| **S2** | Overview cards + top-left header + `← Back` view routing (done) |
| **S3** | Object detail — grid + multi-file upload + rename/delete + ⚙ block (done) |
| **S4** | Conditions detail — extract `ui/preview.ts` + config panel (done) |
| **S5** | Solve detail — `Run batch` + per-row convergence over the real solver (done) |
| **S6** | Cutover — remove `setup.ts`/`upload.ts` + CSS; Viewer Simulate → workbench.select; CODEMAP + UI-GUIDE + parent Status Log (done) |

## 16. Verification

- `app/`: `node ../node_modules/typescript/lib/tsc.js --noEmit`; vitest (existing
  suites + `workbenchModel` / `workbenchQueue` / `pages` / `batchConfig`); eslint.
- **Headless :5174** (never 5173):
  - New workbench → header shows editable name; drop 1 file, base `solo` → row
    `solo` (no `-1`); drop 3 as `tower` → `tower-1/2/3`; Object card reads
    `3 objects`.
  - Rename one row; delete one → row gone; ⚙ shows **Ground ON by default** (tgl
    active, Height enabled).
  - Conditions card click → 3D preview (object + domain box + wind arrow) +
    config; flip/scale/ground live; `← Back` returns to the overview.
  - Archive: every created workbench is listed; Load restores it after a reload
    (registry persistence); Save produces a downloadable `.wcc` (valid JSON,
    `version: 2`); Open-file round-trips a saved workbench.
  - Sweep off → `n × 1`; sweep 0–315 step 45 → `3 × 8 = 24`.
  - **Run batch** → first job streams (bar + convergence on expand); next row
    flips queued→running only after the previous reaches done; a failed row
    doesn't stop the rest; Run disabled while active; honest end counts.
  - Viewer object-mode **Simulate** → Workbench, that object's row selected in
    the Object detail.
  - No console errors; Gallery lists all objects.
