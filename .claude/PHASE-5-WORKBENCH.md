# Phase 5 Design — Workbench: ANSYS-style project file of named groups

## 1. Goal

The app has a **Workbench** tab (replacing the old Upload + Setup tabs) that runs
**batches of objects** under one shared condition set, with a **sweep of wind
azimuths**. Re-scoped 2026-11-03 to copy the **ANSYS Workbench structure**:

- A **workbench** is a named, loadable project — saved as a single **`.wcc` JSON
  file** (the analogue of an ANSYS `.wbpj`), containing a list of **groups**.
- A **group** is a named block holding **many objects** at once (our deliberate
  deviation from ANSYS, where a group wraps one model's system chain) plus one
  shared condition set + angle sweep. The group **is** the batch.
- The user **browses between groups** in a schematic-style tree (Panel 1) and
  **browses between workbenches** in a **Workbench archive** list (load past
  workbenches / create a new one).
- The active group drives Panel 2 (Conditions) and Panel 3 (Solve):
  `n objects × m angles = J jobs`, queued client-side over the one-active-job
  server, streamed per `jobId` over the SSE contract (`app/src/solve/contract.ts`).

```
#topbar:  Gallery · Workbench · Viewer
┌────────────────────────────────────────────────────────────────────────────┐
│ ┌── 1 · WORKBENCH ──────────┐  ┌── 2 · CONDITIONS ─────┐  ┌── 3 · SOLVE ──┐ │
│ │ tower   [archive] [＋new]  │  │ wind 12 m/s  θ 90 φ 0 │  │ 3 × 4 = 12 jobs│ │
│ │ ┌─ Group: tower ────────┐  │ →│ sweep 0–315° step 45°│ →│ [ Run batch ]  │ │
│ │ │ ▸ tower-1   [⚙] ✕    │  │  │ domain L · fine · k-ω │  │ ▸ t1·0° ✓ 0.98│ │
│ │ │ ▸ tower-2   [⚙] ✕    │  │  │ 800 iters             │  │ ▸ t1·45° ▓ 72%│ │
│ │ │ [＋ add] name: tower  │  │  └───────────────────────┘  │ ▸ t2·0° queued│ │
│ │ └────────────────────────┘  │                           └────────────────┘ │
│ │ ＋ group                     │                                              │
│ └─────────────────────────────┘                                              │
```

**Research**: `.claude/RESEARCH-WORKBENCH-PROJECTS.md` (ANSYS model + File System
Access API facts, with verification status).

## 2. Decisions

| Decision | Value | Date |
|---|---|---|
| Layout | **A — horizontal pipeline**: three side-by-side panels + `→` connectors, all visible at once | 2026-11-02 |
| Naming on upload | **Group name field**: type a base name, drop N files → `tower-1 … tower-N` | 2026-11-02 |
| Single file | **No suffix**: dropping exactly one file keeps the plain base name (`solo`, not `solo-1`) | 2026-11-02 |
| Sweep | **Range + step**: Sweep toggle + start°/end°/step° sliders; job count updates live | 2026-11-02 |
| Ground | **Ground ON by default** for every object (`defaultBakeConfig` is `ground: true, floatHeight: 0`); free-air is an explicit per-object choice in the ⚙ block | 2026-11-02 |
| **Project model** | **ANSYS-style**: workbench = `.wcc` file of named **groups**; each group = multi-object batch + shared conditions + sweep | 2026-11-03 |
| **Workbench name** | **Follows the group name**: workbench name = the **first group's** name; renaming group 1 renames the workbench, other groups keep their own names | 2026-11-03 |
| **Archive** | **Workbench archive button** in Panel 1 lists all past workbenches (from an IndexedDB registry): Load / New / Save-to-file / Delete | 2026-11-03 |
| **Files** | File System Access API (Chromium) for native open/save; download/upload fallback everywhere; the app never blocks on the API | 2026-11-03 |

## 3. What is shared vs per-object (the core invariant)

**Per group** — one `BatchConditions` (wind speed, θ, φ, sweep, domain preset,
mesh, boundary-layer, turbulence, iterations). Every job in a group's batch uses
that group's conditions — the "same condition" guarantee, now per group, enforced
by construction (no per-job wind field anywhere in the UI).

**Per object** — flip / scale / ground / elevation, in the object row's ⚙ block,
coming from the object's saved `BakeConfig` (`data/bakeConfig.ts`, persisted per
`objectId` by `data/bakeConfigStore.ts`). Config is **global to the object**
(shared across workbenches and groups, like ANSYS shared components) — an object
in two groups renders/solves identically in both.

**Per workbench** — the group list + names. Objects themselves (PLY bytes) live
in the global IndexedDB object store and are **referenced by `objectId`**, never
copied into the workbench file.

## 4. Workbench files, archive & storage

### 4.1 The `.wcc` file (the `.wbpj` analogue)

```jsonc
{
  "version": 1,
  "name": "tower",                  // = first group's name (§2 rule)
  "groups": [
    {
      "id": "…",                    // crypto.randomUUID()
      "name": "tower",              // the group name (cleanName, MAX_NAME_LEN)
      "objectIds": ["…"],           // refs into the IndexedDB object store
      "conditions": { /* BatchConditions verbatim — §6 of data/batchConfig.ts */ }
    }
  ]
}
```

Plain JSON, everything serializable. Not in the file (stays IndexedDB): object PLY
bytes, per-object `BakeConfig`, the archive registry.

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

- **Workbench archive button** (Panel 1 header) → a slide-out panel (gallery
  hover-panel pattern) listing the `workbenches` records: name, `g groups ·
  o objects`, saved date, source chip. Row actions: **Load** (activate),
  **Save** (write the `.wcc` file), **Delete** (confirm; removes the registry
  record — the global objects are untouched).
- **New workbench** — `[＋]` in the header: `{ name: "", groups: [] }`; the first
  group added names it (§2 rule). If a workbench is already open with unsaved
  edits, the current one is auto-registered (it always is) and switching is
  lossless.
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
- **Naming rule (pure)**: `workbenchName(groups)` = the first group's name, or
  `""` when there are no groups (the header shows the editable name input; on
  save an empty name falls back to `Workbench-<date>`). Renaming group 1 updates
  the workbench name live; it never propagates *from* the workbench name into
  other groups.

## 5. Panel 1 — Workbench (group tree + object rows)

- **Header row**: the workbench name (`.gallery-rename-input` skin, `MAX_NAME_LEN`)
  + `[⊞ Workbench archive]` + `[＋ New]` action buttons (`.reset-view`).
- **Group block** (one per group, ANSYS schematic-style titled block):
  - **Title bar**: `Group: <name>` (inline-rename on double-click, same pattern as
    object rows) + object count + `✕` delete-group (confirm; removes the
    group — objects stay in the library). The **active** group's block gets the
    accent border (the "selected system" look); clicking the title activates it.
  - **Object rows** — the W2 rows, now inside the block:
    - thumbnail (`renderObjectThumb`, flip-only, gallery pattern);
    - name — inline rename (Enter/blur commit via `cleanName`, Escape revert);
    - `⚙` per-object config block (lazy-built on first open): **Ground face
      (flip)** — Flip X/Y/Z + Reset, **Scale** slider (0.001–1000×), **Ground**
      `.tgl` + **Height** slider (ground off → Height disabled, `seatHeight`
      "no ground → no elevation"), size readout (`fmtM`). Saves through
      `bakeConfigStore.save` ("Saved." status line).
    - `✕` delete (confirm; cascades the `bakeConfigStore` record **and** removes
      the id from every group that references it).
  - **Add objects**: a group-name field (prefilled with the group's base name) +
    multi-file `.ply` picker (`.upload-file` skin). Naming on upload =
    `groupNames(base, n, nextGroupStart(…))` (§7) — the single-no-suffix rule
    holds per drop. Each file is validated by `parseBuildingPly` (bad → rejected
    inline); stored via `objectStore.add`; appended to **this group's**
    `objectIds`.
- **`＋ group`** — adds an empty group (`Group N`), immediately active; dropping
  objects into it names it.
- **Empty states**: no workbench open → hint line + `[＋ New]` pulse; workbench
  with no groups → "Add a group to start".
- No 3D preview in Panel 1 (thumbnails are the preview; the Workbench is a batch
  console, not a CAD window).

## 6. Panel 2 — Conditions (the active group's)

The §2026-11-02 control table, unchanged in shape; the state now **belongs to the
active group's `conditions`** (persisted with the workbench), not the session:

| Row | Primitive | Range / values | Default (new group) |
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
  for the whole group run.
- **Domain is a preset**: per-job clearances are derived at job-build time per
  object via `presetOffsets(objectScaledMaxDim, preset, ground)` — each object's
  domain is sized off *its own* scaled max dim. (The six custom offset sliders
  are out of scope — §14.)
- **Live count readout** under the header: `n objects × m angles = J jobs` for
  the **active group**, `m = anglesFor(sweep, basePhi).length`.
- Switching the active group re-points the controls at that group's `conditions`
  (no cross-group bleed; unsaved edits commit to the group you were on).
- No active group → the panel shows a hint and the controls are inert.

## 7. Naming rules (pure — `data/batchConfig.ts`)

```ts
groupNames(base: string, n: number, start?: number): string[]
nextGroupStart(existing: string[], base: string): number  // 1 + highest existing `base-k`
baseOf(name: string): string                              // the `base` in `base-1…base-N` (add-objects prefill)
```

- The caller runs `base` through `cleanName` first (empty → falls back to
  `defaultName` / `Group N`); `groupNames` itself guards an empty base with a
  plain `"Object"` so it can never return an empty name.
- **`n === 1` → `[base]`** — single object keeps the plain name, no `-1`.
- `n > 1` → `[`${base}-1` … `${base}-${n}`]`, `base` truncated so the longest
  entry fits `MAX_NAME_LEN` (60).
- `start` (default 1) continues an existing group — a second drop of 2 named
  `tower` after `tower-1/2/3` → `tower-4/5`. Numbering is per base name across
  the whole object library (collision-safe); names are labels, never identity
  (jobs carry `objectId`).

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
- Sweep **off** → `[basePhi]` — the group still runs, one angle per object.

## 9. Workbench model (pure — `data/workbenchModel.ts`, new)

```ts
interface Group { id: string; name: string; objectIds: string[]; conditions: BatchConditions; }
interface WorkbenchProject { version: 1; name: string; groups: Group[]; }

defaultConditions(): BatchConditions                     // the §6 defaults
newGroup(name, id): Group / newWorkbench(): WorkbenchProject
workbenchName(groups: Group[]): string                   // first group's name | ""
renameGroup(p, groupId, name): WorkbenchProject          // + renames p.name when it's group 1
addGroup(p, group): WorkbenchProject / removeGroup(p, groupId): WorkbenchProject
addObjectsToGroup(p, groupId, ids): WorkbenchProject     // de-dups ids
removeObjectEverywhere(p, objectId): WorkbenchProject    // stale-id cleanup on object delete
sanitizeProject(p, existingIds): WorkbenchProject        // drop unknown objectIds
setConditions(p, groupId, conditions): WorkbenchProject  // W3's Panel-2 setter
validateProject(json: unknown): WorkbenchProject | null  // shape + version + §6 control ranges
projectToJSON(p): string / projectFromJSON(s): WorkbenchProject | null
```

All pure, node-tested. The scene layer (`workbench.ts`) treats the project as
immutable state replaced on every edit; the registry rewrite (§4.2 layer 2)
happens on each replacement.

## 10. Job model & client queue (pure — unchanged seams, group-scoped)

```ts
// data/batchConfig.ts
interface JobSpec { objectId: string; objectName: string; phiDeg: number; }
batchJobs(objects: { id; name }[], angles: number[]): JobSpec[]   // objects outer, angles inner
jobPayload(spec, bake, conditions): JobPayload                    // the POST /api/jobs body

// ui/workbenchQueue.ts (pure reducer)
interface QueueState { pending: JobSpec[]; activeJobId: string | null; activeSpec: JobSpec | null;
                       results: Map<string, SolveUiState>; }
enqueue(state, specs) · bindJob(state, spec, jobId) · applyEvent(state, jobId, ev)
advance(state) · isActiveTerminal(state)
batchSummary(state): { done; failed; running }
```

**Execution loop (scene, `workbench.ts`)** runs **the active group's** batch:
Run → `enqueue(batchJobs(activeGroupObjects, anglesFor(conditions)))` → POST
`jobPayload` one at a time → `bindJob` → `GET /api/jobs/:id/events` →
`applyEvent` per frame → on `done`/`failed`, `advance` + POST the next. A
**failed job does not stop the batch**. Run is disabled while the queue is
active or the group has 0 jobs. If the user switches active group while a run is
active, the run keeps streaming (it's tied to the group that launched it) but the
Solve panel shows the *launching* group's rows with a "running in Group X" note;
a new Run is blocked until it finishes. The server-side 409 is never hit because
the client serializes. The mock and the real runner are swapped behind the same
per-`jobId` SSE — the queue never changes.

## 11. Panel 3 — Solve (the active group's run)

- **Count row** next to Run (same formula as Panel 2).
- **`Run batch`** — `.reset-view` action button; disabled when `J = 0` or while
  a run is active.
- **Job rows** in queue order: `objectName · φ X°` + status chip (`queued` dim /
  `running` accent / `done` ✓ + Cd / `failed` `#e66767` + one-line error, always
  paired with text) + slim progress bar (iteration fraction from the job's
  `SolveUiState.iter/iters`).
- **Row click** expands that row's full convergence block — `mountSolveProgress`
  (`ui/solveProgress.ts`) pointed at the job's SSE; one row expanded at a time.
- **Batch end status line**: "Batch complete — 12 done" / "… 11 done, 1 failed"
  (honest counts).

## 12. Routing & top bar

- `ui/pages.ts`: `PAGES = ["gallery", "workbench", "viewer"]`;
  `simulate-object` → `"workbench"`, `after-upload` → `"workbench"`;
  `topbarVisibility` shape unchanged.
- `ui/nav.ts`: seg = **Gallery / Workbench / Viewer**.
- Viewer object-mode **Simulate** → Workbench, activating the group containing
  that object (first one if in several) with its row highlighted + ⚙ open —
  `select(objectId)` on the workbench handle. When the object lives in an
  ARCHIVED (non-active) workbench, that workbench is loaded first; when it is
  in no group, a status line says so (never a silent no-op).

## 13. Files

| File | Change |
|---|---|
| `app/src/data/batchConfig.ts` | **new** (P) — §7/§8/§10 seams (done) |
| `app/src/data/workbenchModel.ts` | **new** (P) — §9 project/group model |
| `app/src/data/workbenchStore.ts` | **new** (S, IndexedDB) — §4.2 archive registry |
| `app/src/ui/workbenchQueue.ts` | **new** (P) — §10 queue reducer |
| `app/src/ui/workbench.ts` | **new** (S) — panels + group tree + archive + execution loop |
| `app/src/ui/pages.ts` / `ui/nav.ts` | changed (P/S) — §12 (done) |
| `app/src/main.ts` | changed (S) — 3-page routing; Simulate → group pre-select |
| `app/index.html` | changed — `#page-workbench`; `.wb-*` container styles (tokens: bg `#101418`, panel `#1a2027`, border-soft `#22303c`, accent `#2a9df4`, danger `#e66767`); W5 removes `#page-upload`/`#page-setup` |
| `app/tests/batchConfig.test.ts` (done), `workbenchModel.test.ts`, `workbenchQueue.test.ts` | **new** (node) |
| `app/src/ui/upload.ts`, `app/src/ui/setup.ts` | **removed** (W5) |
| `app/vite.config.ts` (mock) | changed (W4) — job/event semantics now mirror the REAL server: the event buffer lives on the job (driver starts at POST, replay + multi-subscriber on GET /events), so the queue's stream and an expanded row's stream can share a job without killing it, and finished jobs stay replayable |
| `server/*` | **unchanged** |
| `.claude/CODEMAP.md`, `.claude/UI-GUIDE.md` | updated (W5) — new modules; register `.wb-*` shapes |

## 14. Out of scope

- Embedding object PLY bytes in the `.wcc` file (portability to other machines);
  v1 references the local object library.
- Folder-based archive (`showDirectoryPicker`) — the IndexedDB registry answers
  "list all past workbenches" without a folder grant.
- Editing two workbenches at once (one active in memory; the registry keeps the
  rest).
- Six custom domain offsets per object in a batch (preset only); parallel
  server-side jobs; sweeping θ or speed; per-job results landing in the Gallery
  (the real pipeline's job); server API changes (tracked in
  `PHASE-3B-DESIGN.md` §8; `jobPayload` is the seam).

## 15. Stages (house loop each: tdd at the pure seam → tsc → eslint → :5174
fact-check → `/code-review` (Standards + Spec, spec source = this doc) → commit + push)

| Stage | Contents |
|---|---|
| **W0** | This design doc (revised 2026-11-03), committed |
| **W1** | `pages.ts`/`nav.ts` swap to Workbench; `#page-workbench` + three `.wb-panel` rectangles + arrows; old pages mounted but unroutable (done, fact-checked) |
| **W2** | `workbenchModel.ts` TDD (schema, naming rule, stale-id cleanup, JSON round-trip) + `workbenchStore.ts`. Panel 1 rework: workbench header (name/archive/＋), group blocks (title/activate/rename/delete), object rows inside the active groups (thumb/rename/⚙/delete), add-objects per group, `＋ group`, archive slide-out (list/load/new/delete) |
| **W3** | Panel 2: the §6 control set bound to the active group's `conditions` + Sweep show/hide + live `n × m = J` readout; group switch re-points the controls |
| **W4** | `workbenchQueue.ts` TDD. Panel 3: execution loop for the active group, compact job rows, per-row expanded convergence, failed-continues, Run gating, batch-end status |
| **W5** | Cutover: delete `upload.ts`/`setup.ts` + CSS; Viewer Simulate → group pre-select; Gallery still lists objects; save/open file flows fact-checked (fallback download/upload on the headless Chromium counts as the API path); CODEMAP + UI-GUIDE + parent `bussiness/CLAUDE.md` Status Log |

## 16. Verification

- `app/`: `node ../node_modules/typescript/lib/tsc.js --noEmit`; vitest (existing
  suites + `workbenchModel` / `workbenchQueue` / `pages` / `batchConfig`); eslint.
- **Headless :5174** (never 5173):
  - New workbench → drop 1 file, base `solo` → group `solo`, row `solo` (no
    `-1`); drop 3 as `tower` → `tower-1/2/3`; workbench name follows the first
    group.
  - Rename one row; delete one → row gone + removed from every group; ⚙ shows
    **Ground ON by default** (tgl active, Height enabled).
  - `＋ group` → second group; switching groups shows each group's own
    conditions + object set (no bleed).
  - Archive: every created workbench is listed; Load restores it after a reload
    (registry persistence); Save produces a downloadable `.wcc` (valid JSON,
    `version: 1`); Open-file round-trips a saved workbench.
  - Sweep off → `n × 1`; sweep 0–315 step 45 → `3 × 8 = 24`.
  - **Run batch** → first job streams (bar + convergence on expand); next row
    flips queued→running only after the previous reaches done; a failed row
    doesn't stop the rest; Run disabled while active; honest end counts.
  - Viewer object-mode **Simulate** → Workbench, that object's group active +
    row selected.
  - No console errors; Gallery lists all objects.
