# Phase 3B — Solve progress + convergence graph (mock-first)

**Status:** mock-first **complete** (`e31298e`/`fafc3a3`/`3b34b9c`/`d96e49e`);
the "next increment" (real solver) is **partly built** — see §8. · **Date:** 2026-11-02

First increment of Phase 3B ("wire the OpenFOAM solver"; the full vision is
`PHASE-3B-DESIGN.md`). This makes the Setup tab's **Solve** button start a (mock) solve and
stream a **progress bar** + a **per-equation convergence graph** live, ending in a done/failed
state. It does **not** yet load the solved field into the viewer, and it runs against a
**deterministic mock solver** — the real `simpleFoam` isn't runnable on this host yet (no
`wcc-foam` image built, the Dockerfile is **v14** vs the pipeline's **v2412**, and `server/` is
an empty stub).

## 1. Context / why

The Setup tab's `Solve (Phase 3B)` button and the Viewer's `Simulate` button are stubs
(`setup.ts:445`, `main.ts:754`). This increment makes Solve do something real on the frontend:
click it → a progress bar + a convergence-over-iterations graph stream in live.

**The decoupling that makes mock-first safe:** the frontend only consumes an SSE stream of
`{iter, residuals, Cd}` events. That contract is identical whether the events come from a real
`simpleFoam` or the mock. So the UI + contract are built and fact-checked now (fast), and the
real solver is swapped in later as **one adapter** — no UI rewrite.

## 2. Decisions locked (grilled one-by-one)

1. **Mock-first, then real** — build + fact-check against a mock; the real 2412 solve is a
   later adapter behind the same SSE contract.
2. **Graph** — per-equation final residuals **U, p, k, ω** on a log-y scale vs iteration, plus a
   live **Cd** readout (a *number*, not a 5th line — keeps the chart single-axis).
3. **Entry point** — Setup tab **Solve**; the bar + graph live in a "Solve" block in the Setup
   panel. The Viewer object-mode **Simulate** routes to Setup with that object pre-selected.
4. **Scope** — progress bar + convergence graph + done/failed state only. Viewer-loading of the
   solved field is the next increment.

## 3. Architecture

```
Setup "Solve" ──POST /api/jobs {config}──► mock job server (Vite dev middleware, same :5174 origin)
   ▲                                              │  paced, deterministic (mockConvergence)
   │  EventSource("/api/jobs/:id/events")  SSE ◄──┤  start → stage → iter×N → done | failed
   └─ "Solve" block: progress bar + convergence canvas + Cd readout
```

- **One seam = the SSE contract.** The mock is an *adapter* behind it; the real runner (later) is
  a second adapter. Frontend + contract are unchanged across the swap.
- **The mock is a Vite dev middleware** (in-process, same origin, streams SSE with no proxy /
  CORS / new compose service) — the least-friction host for a mock. It's dev-only
  (`configureServer`). The **real** server (`server/` Express in the `foam` container) is a later
  increment and reuses the same contract.
- **All solve *logic* is pure** and lives in `app/src/solve/` (node-tested by the existing app
  vitest); the HTTP glue + the canvas are thin scene layers.

## 4. The SSE contract (`app/src/solve/contract.ts`)

Wire form: `event: <name>\ndata: <json>\n\n`. Refined from the design's single-`residual`
`solve_iter` to carry per-equation residuals + Cd.

| event | payload | when |
|---|---|---|
| `start` | `{ jobId, iters }` | job accepted; `iters` = the total (progress denominator + graph x-domain) |
| `stage` | `{ jobId, stage: "meshing" \| "solving" }` | stage transition (maps from `run_case.sh` `=== step ===` in the real runner) |
| `iter` | `{ jobId, iter, residuals: { U?, p?, k?, ω? }, cd? }` | every iteration (residuals); `cd` present every 50 iters (forceCoeffs) |
| `done` | `{ jobId }` | terminal success |
| `failed` | `{ jobId, stage, error }` | terminal failure |

`contract.ts` also owns `frameEvent(ev: SolveEvent)` (→ the wire string) — the Node mock server
uses it to write SSE. The browser's native `EventSource` parses the other end, so no client-side
text parser is needed in this increment.

## 5. Pure seams (TDD — node-tested, no three.js / DOM / HTTP)

All in `app/src/solve/`, tested in `app/tests/solve.*.test.ts`:

- **`contract.ts`** — the SSE event types + `frameEvent`.
- **`mockConvergence.ts`** — `mockConvergence(iters, seed?): { iter, residuals, cd? }[]`.
  Deterministic + realistic: each equation starts at a plausible k-ω SST magnitude (U~1e-1,
  p~1e-1, k~1e-2, ω~1e-3) and decays log-linearly (straight on the log plot) toward ~1e-6…1e-8
  with a small deterministic wobble; `cd` starts ~1.1 and settles ~1.4, emitted every 50 iters.
  Same `iters` + `seed` → same sequence (reproducible for fact-checks).
- **`uiState.ts`** — client-side: `applySolveEvent(state, ev) → SolveUiState`
  (`{ phase, iters, iter, stage?, points[], cd?, error? }`). Drives the bar + graph + Cd readout +
  status line + terminal state.
- **`convergenceData.ts`** — given `points[]` + the fixed log-y domain + canvas w/h →
  per-equation pixel polylines, the log-y mapping (iter→x, log10(residual)→y), decade ticks, and
  end-of-line direct-label anchors.

Two pure seams are **real-stage only** (no consumer until the real runner exists, so not built in
this increment): `jobState.ts` (runner signal → job state + SSE events, driven by `run_case.sh`
`=== step ===` markers) and `parseFoamLog.ts` (one `log.simpleFoam` line → `{ iter, residuals }`).
The mock emits contract events directly — a linear script, not a state machine.

## 6. Scene layers (fact-check on :5174)

- **Mock server** — a dev-only Vite plugin (`app/vite.config.ts`, `configureServer`) mounting
  `POST /api/jobs` + `GET /api/jobs/:id/events` (SSE), driven by the pure core, pacing
  `mockConvergence` over ~5 s (configurable), one active job at a time. Thin glue; the logic is
  the pure seams. (The empty `server/` stub is left for the real stage.)
- **`app/src/ui/solveProgress.ts`** — the "Solve" block: a `metrics-section` (UI-GUIDE §2)
  holding the progress bar, the convergence canvas, the Cd readout, and a status line.
  `mount(el, { onDone, onFailed }) → { start(jobId), dispose() }`. Thin DOM over `uiState` +
  `convergenceData`.
- **Wiring** —
  - `setup.ts`: the Solve button → `POST /api/jobs` + `EventSource` + mount the block; disabled
    while a job runs; terminal done/failed state + a "Solve again" reset. Gains a small
    `select(objectId)` handle so the Viewer route can pre-select an object.
  - `main.ts`: the Viewer `Simulate` button → navigate to Setup with that object pre-selected
    (reuses the `targetPage` seam in `ui/pages.ts` + the Setup object picker); the "stubbed"
    status line is removed.
  - `app/index.html`: block CSS from the palette tokens (bg/panel/border/accent/text).

## 7. Convergence graph spec (per the `dataviz` skill)

- **Form** — multi-series line; the job is change-over-time (residuals falling over iterations).
  A genuine chart, not a tile. **Single y-axis** (log residual); **Cd is a separate stat-tile
  readout**, never a second axis or a 5th series (the #1 chart mistake is a dual axis).
- **Color** — U/p/k/ω are categorical identity → 4 distinct hues in a fixed order (series 1 ties
  to the accent `#2a9df4`), **validated with
  `dataviz/…/scripts/validate_palette.js --mode dark`** against the panel surface (`#1a2027`) —
  CVD ΔE ≥ 8, normal-vision floor ≥ 15; fix until pass. Do not eyeball it. Exact hexes are
  chosen + validated at stage 3.
- **Axes** — x = iteration, fixed 0→`iters` (the line grows left-to-right, no rescale). y =
  log10(residual); the decade band is fixed **once**, at the first `iter` event, from 1e-8 up to
  one decade above the largest initial residual (snapped to decade bounds), then **held** for the
  whole solve so you watch the lines fall rather than the axis jump. Recessive decade gridlines +
  labels (1e-8…1e0) in muted ink.
- **Marks** — 2px lines, no per-point markers (sub-pixel dense at 3000 iters), rounded end caps.
  A **crosshair + tooltip** on hover (the dataviz default for line charts) → the 4 residuals + Cd
  at that iteration.
- **Identity** — a compact **legend** (≥2 series → always present) + **direct end-of-line labels**
  (≤4 → direct-labeled), so identity is never color-alone. Text wears text tokens; the colored
  mark beside carries identity.
- **Live smoothness** — buffer incoming `iter` points and **redraw on `requestAnimationFrame`**
  (max ~60 fps), not per SSE event — smooth even if events burst. A canvas polyline over
  `points` (no decimation needed at this scale).

## 8. Staging (one commit each — house loop: implement → :5174 → /code-review → commit + push)

1. **★ Pure solve core** — `app/src/solve/{contract,mockConvergence,uiState,convergenceData}.ts`
   + `app/tests/solve.*.test.ts`. Node-tested (tsc + vitest); no :5174 needed.
2. **Mock dev server** — Vite middleware (`app/vite.config.ts`): `POST /api/jobs` +
   `GET /api/jobs/:id/events` (SSE), one active job. Fact-check: `curl -N` the stream (correct
   events, JSON, pacing, terminal event).
3. **★ Solve block DOM** — `app/src/ui/solveProgress.ts` + `app/index.html` CSS: progress bar +
   convergence canvas (dataviz) + Cd readout + status. Fact-check: screenshot mid-solve (lines
   dropping on log-y) + the done state.
4. **Wire Solve + route Simulate** — `setup.ts` (Solve → POST/SSE/block) + `main.ts` (Simulate →
   Setup, object pre-selected). Fact-check: click Solve end-to-end; Viewer Simulate lands on Setup.

**Next increment (real solver) — now built, server-side.** The Dockerfile fix
(v14→**2412**), the general PLY reader + FOAM transform port, the uploaded-geometry
`make_case.py` mode, and the `server/` runner (plain-Node `http`, not Express) are done
(`c188c9d`→`4a2eff7`): `server.js` spawns `run_case.sh`, tails `=== step ===` + the
`parseFoamLog`/`parseCoeffs` seams, and emits the same contract. **Remaining** is the
frontend hand-off — Vite proxy `/api` → `foam:3000`, drop the mock, full `BakeConfig`
POST + honest blocking, `residualToY` clamp — plus loading the solved field back into
the Viewer. See the detailed plan in `.claude/PHASE-3B-LIVE-SOLVE.md`.

## 9. Verification

- **Local gate (every stage):** `tsc` (app) · `vitest` (app — the new `solve.*` seams) · `eslint`.
- **:5174 fact-check** (headless CDP `$B`; never 5173): stage 2 the raw SSE stream; stages 3–4
  click Solve (bar + live log-y graph → done) and Viewer Simulate (→ Setup, object selected).
  Screenshot evidence for the code-review.
- **`/code-review` per stage** — Standards + Spec (Spec source = this doc).

## 10. Files

**New:** `app/src/solve/{contract,mockConvergence,uiState,convergenceData}.ts` ·
`app/tests/solve.{contract,mockConvergence,uiState,convergenceData}.test.ts` ·
`app/src/ui/solveProgress.ts`

**Modified:** `app/vite.config.ts` (dev mock middleware) · `app/src/ui/setup.ts` (Solve button) ·
`app/src/main.ts` (Simulate → Setup) · `app/index.html` (block CSS)

**Untouched this increment:** `server/` (real-stage stub) · the `data/` bake-config model (the
Solve button reads the existing `BakeConfig`) · `PHASE-3B-DESIGN.md` (this doc is its
first-increment companion).
