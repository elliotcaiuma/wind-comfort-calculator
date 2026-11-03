# Phase 5 Design — Workbench: batch objects + angle sweep

## 1. Goal

The app today has four tabs (Gallery / **Upload** / **Setup** / Viewer): Upload is a
single-file picker + name field, Setup configures **one** object at a time and fires
**one** Solve job. The server allows **one active job at a time**
(`server/lib/jobs.js` — POST returns 409 while any job is unfinished) and streams
progress per `jobId` over the SSE contract (`app/src/solve/contract.ts`).

Phase 5 replaces the two tabs with a single **Workbench** tab that runs **multiple
objects in one batch under the same shared conditions**, with a **sweep of wind
azimuths** — laid out as three big panels connected by arrows:

```
#topbar:  Gallery · Workbench · Viewer
┌────────────────────────────────────────────────────────────────────────┐
│ ┌── 1 · OBJECTS ──────┐   ┌── 2 · CONDITIONS ─────┐   ┌── 3 · SOLVE ───┐ │
│ │ [group name: tower]  │   │ wind   12 m/s         │   │ 3 × 4 = 12 jobs│ │
│ │ [⬇ drop PLY / browse]│ → │ θ 90°  φ 0°           │ → │ [ Run batch ]  │ │
│ │ ▸ tower-1   ✕  [⚙]   │   │ sweep  0–315° step 45°│   │ ▸ t1·0°   ✓ .98│ │
│ │ ▸ tower-2   ✕  [⚙]   │   │ domain L · fine · k-ω │   │ ▸ t1·45°  ▓▓ 72%│ │
│ │ ▸ tower-3   ✕  [⚙]   │   │ 800 iters             │   │ ▸ t2·0°   queued│ │
│ └──────────────────────┘   └───────────────────────┘   └────────────────┘ │
```

The batch is **`n objects × m angles = J jobs`**, queued on the client and executed
one at a time against the unchanged server (the next job is POSTed the moment the
active one reaches `done`/`failed`). The dev mock speaks the same per-`jobId` SSE,
so the whole flow works against the mock now and swaps to real `simpleFoam` later
without a frontend change.

## 2. Decisions (user-confirmed, 2026-11-02)

| Decision | Value |
|---|---|
| Layout | **A — horizontal pipeline**: three side-by-side panels + `→` connectors, all visible at once |
| Naming | **Group name field**: type a base name, drop N files → `tower-1 … tower-N` |
| Single file | **No suffix**: dropping exactly one file keeps the plain base name (`solo`, not `solo-1`) |
| Sweep | **Range + step**: Sweep toggle + start° / end° / step° sliders; job count updates live |
| Ground | **Ground ON by default** for every object when the Workbench is launched (and for every new upload) — `defaultBakeConfig` already is `ground: true, floatHeight: 0`; free-air is an explicit per-object choice in the ⚙ pop-over |

## 3. What is shared vs per-object (the core invariant)

**Panel 2 holds only shared conditions.** Every job in a batch uses the same speed,
θ, sweep, domain preset, mesh, boundary-layer, turbulence model and iteration count —
that *is* the "same condition" guarantee, enforced by construction (there is no
per-job wind field anywhere in the batch UI).

**Per-object settings live in each object row's ⚙ pop-over**: flip (which face is the
ground), scale, ground toggle + elevation. They come from the object's saved
`BakeConfig` (`data/bakeConfig.ts`, persisted per `objectId` by
`data/bakeConfigStore.ts`) — so an object configured once keeps its orientation
across batches. When a job is built, the shared conditions + the object's own
`BakeConfig` combine (see §8 `jobPayload`).

## 4. Panel 1 — Objects

- **Group name field** (`.gallery-rename-input`-skin text input, `MAX_NAME_LEN = 60`):
  prefilled from the first picked file via `defaultName` (`data/objectModel.ts`),
  editable. Kept between drops so a second drop extends the same group.
- **File picker** (`.upload-file` skin, `multiple`): one or more `.ply` per pick.
  Each file is validated by `parseBuildingPly` — a bad file is rejected inline
  (nothing stored), the good ones are stored via `objectStore.add`.
- **Naming on upload** = `groupNames(base, n)` (§6). A drop of 3 files named
  `tower` → `tower-1`, `tower-2`, `tower-3`; a drop of 1 named `solo` → `solo`.
- **Object row** (one per uploaded object, newest first):
  - thumbnail — `renderObjectThumb` (`viewer/thumb.ts`), reusing the gallery's
    offscreen renderer;
  - name — inline rename (gallery pattern: title swapped for a text box, commit on
    Enter/blur, revert on Escape/empty, routed through `cleanName`);
  - `✕` delete (confirm; cascades the object's `bakeConfigStore` record, same as
    the gallery today);
  - `⚙` per-object pop-over (a `metrics-section`-style flyout, not a modal):
    **Ground face (flip)** — Flip X/Y/Z + Reset action buttons (the setup.ts
    pattern), **Scale** slider row (0.001–1000 ×), **Ground** `.tgl` + **Height**
    slider row (ground-aware: ground off disables Height — `seatHeight`'s
    "no ground → no elevation" rule), size readout (`fmtM` pattern). Editing saves
    through `bakeConfigStore.save` (debounced "Saved." status line).
- **Empty state**: a one-line hint ("Drop building PLYs to start a batch") — no
  rows, no controls greyed out.

No 3D preview in Panel 1 (the gallery thumbnails are the preview; the Workbench is
a batch console, not a CAD window).

## 5. Panel 2 — Conditions (shared)

Built from UI-GUIDE primitives only. All values are **session state in
`workbench.ts`** (not persisted), seeded from the defaults below — they describe
"the run", not "the object":

| Row | Primitive | Range / values | Default |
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

- **Sweep rows** (Start/End/Step) are hidden (`display: none`) while Sweep is off
  — the `sync*()` show/hide pattern (UI-GUIDE §4).
- **θ/φ display, az/el data**: θ is the display frame; the stored/queued value is
  elevation = `thetaDeg(θ)` (`data/cases.ts`, UI-GUIDE §5). The sweep is over
  **φ (azimuth) only** — θ and speed stay fixed for the whole batch.
- **Domain is a preset, not the six offsets**: the preset is shared state; per-job
  domain clearances are derived at job-build time per object via
  `presetOffsets(objectScaledMaxDim, preset, ground)` (`data/bakeConfig.ts`), so
  each object's domain is sized off *its own* scaled max dim. The six custom
  offset sliders are out of scope for the batch (§13).
- **Live count readout** under the panel header: `n objects × m angles = J jobs`,
  where `m = anglesFor(sweep, basePhi).length` — recomputed on every relevant
  change (object add/remove, sweep controls, φ).

## 6. Naming rules (pure — `data/batchConfig.ts`)

```ts
groupNames(base: string, n: number): string[]
```

- `base` is always run through `cleanName` first (empty → the caller keeps the
  previous base / falls back to `defaultName`).
- **`n === 1` → `[base]`** — a single object keeps the plain name, no `-1`.
- `n > 1` → `[`${base}-1`, …, `${base}-${n}`]`, with `base` **truncated** so the
  longest entry fits `MAX_NAME_LEN` (60): `base.slice(0, 60 − len(`-${n}`))`.
- Numbering is per-drop, not global: a second drop of 2 files named `tower` after
  `tower-1/2/3` exist produces `tower-4`, `tower-5` (collision-safe: the group
  start index is the next unused `tower-k`). Renaming a row freely is allowed —
  names are labels, never identity (jobs carry `objectId`).

## 7. Sweep semantics (pure — `data/batchConfig.ts`)

```ts
sweepAngles(s: { startDeg: number; endDeg: number; stepDeg: number }): number[]
anglesFor(sweep: SweepConfig, basePhi: number): number[]   // off → [basePhi]
```

- **Inclusive range, stepped**: from `startDeg`, add `stepDeg` while `≤ endDeg`,
  each value normalized to `[0, 360)` (`mod 360`).
- **360 wraps to 0**: `End = 360` means "full circle back to 0°" — the value 360
  itself never appears; `0–360 step 45` → `[0,45,…,315]` (8 values, no duplicate 0).
- **De-duplicated + sorted ascending** after normalization, so a backwards or
  wrapped range (e.g. `315–45 step 45`) still yields a sane, unique angle list.
- `stepDeg < 1` is clamped to 1 by the controls; the pure function also guards
  (`step = Math.max(1, …)`) so it can't loop forever.
- Sweep **off** → `anglesFor` returns `[basePhi]` — the batch still runs, one
  angle per object.

## 8. Job model & client queue

```ts
// data/batchConfig.ts (pure)
interface JobSpec { objectId: string; objectName: string; phiDeg: number; }
batchJobs(objects: { id: string; name: string }[], angles: number[]): JobSpec[]
//  objects OUTER, angles INNER: tower-1 runs its whole sweep before tower-2.
jobPayload(spec, object, bakeConfig, conditions): object
//  the POST /api/jobs body for one job. Today: the mock's shape ({ iters, … });
//  later: the real multipart body's fields (PHASE-3B-DESIGN §8) — geometry
//  (ply + flip + scale), per-object domain (presetOffsets), shared wind
//  (speed, θ→el, φ from spec.phiDeg), mesh/solver. The frontend queue never
//  changes across that swap, same as the single-job Solve path.

// ui/workbenchQueue.ts (pure — the client queue reducer)
interface QueueState {
  pending: JobSpec[];                 // not yet POSTed
  activeJobId: string | null;         // the one job the server is running
  activeSpec: JobSpec | null;
  results: Map<string, SolveUiState>; // per jobId, via solve/uiState.ts
}
enqueue(state, specs): QueueState
bindJob(state, spec, jobId): QueueState        // after POST returns { jobId }
applyEvent(state, jobId, ev): QueueState       // per-job applySolveEvent
advance(state): QueueState                     // active job terminal → next pending
isActiveTerminal(state): boolean
batchSummary(state): { done: number; failed: number; running: boolean }
```

**Execution loop (scene, `workbench.ts`)**: Run → `enqueue(batchJobs(…))` →
`advance` → `POST /api/jobs` (`jobPayload`) → on `{ jobId }` `bindJob` + open
`GET /api/jobs/:id/events` → each SSE frame goes through `applyEvent`; on
`done`/`failed` the loop calls `advance` and POSTs the next pending job. A
**failed job does not stop the batch** — its row goes to the failed state and the
queue continues. Run is disabled while the queue is active; re-Run after
completion rebuilds the queue from the current panel state. The server-side
409 (one active job) is never hit because the client serializes.

## 9. Panel 3 — Solve

- **Count row** (same formula as Panel 2's readout, restated here next to Run).
- **`Run batch`** — `.reset-view` action button; disabled when `J = 0` or while
  the queue is active.
- **Job rows** — one per job in queue order: `objectName · φ X°` + a status
  chip (`queued` dim / `running` accent / `done` ✓ + Cd value / `failed` danger
  + one-line error) + a slim progress bar (iteration fraction, driven by the
  job's `SolveUiState.iter/iters`). The `failed` color is the shared `#e66767`,
  always paired with text (never color-alone — UI-GUIDE §6).
- **Row click** expands the row and mounts the full convergence block for that
  job — `mountSolveProgress` (`ui/solveProgress.ts`) pointed at the job's SSE
  (the exact same component the old Setup Solve button used, now per-row). One
  row expanded at a time.
- **Batch end status line**: "Batch complete — 12 done" / "Batch complete —
  11 done, 1 failed" (honest counts, no "success" wording).

## 10. Routing & top bar

- `ui/pages.ts`: `PAGES = ["gallery", "workbench", "viewer"]`;
  `simulate-object` → `"workbench"`, `after-upload` → `"workbench"` (a drop
  lands you back in Panel 1, not on a page bounce); `view-object` unchanged.
  `topbarVisibility` shape unchanged (the Viewer's case/object/metrics mapping is
  untouched).
- `ui/nav.ts`: the seg becomes **Gallery / Workbench / Viewer**.
- Viewer object-mode **Simulate** routes to the Workbench with that object
  pre-highlighted (Panel 1 row selected, ⚙ state visible) — the same
  `select(objectId)` contract the old Setup handle had.

## 11. Files

| File | Change |
|---|---|
| `app/src/data/batchConfig.ts` | **new** (P) — §6/§7/§8 pure seams |
| `app/src/ui/workbenchQueue.ts` | **new** (P) — §8 queue reducer |
| `app/src/ui/workbench.ts` | **new** (S) — the three panels + execution loop |
| `app/src/ui/pages.ts` | changed (P) — §10 |
| `app/src/ui/nav.ts` | changed (S) — labels |
| `app/src/main.ts` | changed (S) — 4→3 page routing; Simulate → Workbench pre-select |
| `app/index.html` | changed — `#page-workbench`; remove `#page-upload`/`#page-setup` + CSS; new `.wb-*` styles (tokens: panel `#1a2027`, border `#3d4f61`, accent `#2a9df4`, danger `#e66767`) |
| `app/tests/batchConfig.test.ts`, `workbenchQueue.test.ts` | **new** (node) |
| `app/tests/pages.test.ts` | changed |
| `app/src/ui/upload.ts`, `app/src/ui/setup.ts` | **removed** (W5, after the control builders are ported into `workbench.ts`) |
| `server/*` | **unchanged** — one-active-job store + SSE already fit the client-serialized queue |
| `.claude/CODEMAP.md`, `.claude/UI-GUIDE.md` | updated (W5) — new modules; register `.wb-panel` / `.wb-arrow` / job-row shapes |

## 12. UI conventions

New **containers** (not controls): `.wb-panel` (big rectangle — panel bg, 1px
`border-soft` border, small-caps numbered header `1 · OBJECTS`), `.wb-arrow`
(the `→` connector, dimmed accent). Everything *inside* the panels is an existing
UI-GUIDE §3 primitive — no new control shapes. All new blocks are registered in
`UI-GUIDE.md` §1/§3 when they land (W5). Wind is always shown in θ/φ (§5 of the
guide); the data layer keeps az/el.

## 13. Out of scope

- Six custom domain offsets per object in a batch (preset only; custom offsets
  remain a per-object `BakeConfig` field the batch doesn't expose).
- Parallel server-side jobs (server stays one-at-a-time; the queue is client-side).
- Sweeping θ or speed (φ only); batch history persistence; per-job result
  landing in the Gallery (that is the real pipeline's job — the mock has no result
  artifacts, and its Cd readout carries the same mock-stage semantics as today's
  single-job Solve).
- Server API changes (incl. the real multipart payload — tracked in
  `PHASE-3B-DESIGN.md` §8; `jobPayload` is the seam).

## 14. Stages (house loop each: tdd at the pure seam → tsc → eslint → :5174
fact-check → `/code-review` (Standards + Spec, spec source = this doc) → commit + push)

| Stage | Contents |
|---|---|
| **W0** | This design doc, committed alone |
| **W1** | `pages.ts`/`nav.ts` swap to Workbench; `#page-workbench` with three empty `.wb-panel` rectangles + arrows; old pages mounted but unroutable. Pure tests for the page set |
| **W2** | `batchConfig.ts` TDD (sweepAngles/anglesFor incl. wrap + de-dup, groupNames incl. single-no-suffix + truncation + collision-safe numbering, batchJobs ordering, jobPayload). Panel 1: multi-file picker, group name, rows (thumb/rename/delete/⚙ pop-over) |
| **W3** | Panel 2: port the shared control set from setup.ts + the Sweep block (tgl + 3 rows, show/hide) + live `n × m = J` readout |
| **W4** | `workbenchQueue.ts` TDD. Panel 3: sequential execution loop, compact rows, per-row expanded convergence block, failed-continues, batch-end status |
| **W5** | Cutover: delete `upload.ts`/`setup.ts` + their CSS; Viewer Simulate → Workbench pre-select; Gallery still lists objects; CODEMAP + UI-GUIDE + parent `bussiness/CLAUDE.md` Status Log |

## 15. Verification

- `app/`: `node ../node_modules/typescript/lib/tsc.js --noEmit`; vitest
  (existing suites + `batchConfig` / `workbenchQueue` / `pages`); eslint.
- **Headless :5174** (never 5173):
  - Drop 1 file, group `solo` → row reads `solo` (no `-1`); drop 3 as `tower` →
    `tower-1/2/3`; rename one; delete one → count drops; new upload is
    **grounded by default** (Ground tgl active in its ⚙, Height enabled, grid on).
  - Sweep off → `n × 1`; sweep 0–315 step 45 → `3 × 8 = 24`; sweep 315–45 →
    de-duplicated sane list.
  - **Run batch** → first job streams (bar + convergence on expand); the next
    row flips queued→running only after the previous reaches done; a failed row
    (induced via the mock) doesn't stop the rest; Run disabled while active;
    end status line has honest counts.
  - Viewer object-mode **Simulate** → Workbench, that object's row selected.
  - No console errors; Gallery lists all objects.
