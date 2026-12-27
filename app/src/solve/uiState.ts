// The client-side reducer for a solve: turns a stream of contract events into
// the single UI state the progress bar, convergence graph, Cd readout, and
// status line all render from. Keeping this pure (no DOM, no EventSource) is
// what makes the whole solve-progress state machine node-testable — the DOM in
// ui/solveProgress.ts is a thin, re-rendering view over `SolveUiState`.
//
// Pure (node-testable).

import type { SolvedJob } from "../data/workbenchModel";
import type { MeshResult, SolveEvent, SolvePoint } from "./contract";

export type SolvePhase = "idle" | "running" | "done" | "failed";

export interface SolveUiState {
  phase: SolvePhase;
  /** Total iterations (from the `start` event) — the progress denominator. */
  iters: number;
  /** Current iteration (last `iter` event) — the progress numerator. */
  iter: number;
  /** Current stage, for the status line (`meshing` → `solving`, a cache hit's
   *  `reusing` instead of `meshing`, or the stage a `failed` event names).
   *  Free text — the real runner's failed stage can be any pipeline step, not
   *  just the ones the contract's stage events emit. */
  stage: string | null;
  /** Convergence points so far, in order (the graph's data). */
  points: SolvePoint[];
  /** Latest drag coefficient seen (a `cd` on an iter event), or null. */
  cd: number | null;
  /** The latest mesh sub-step (a `progress` event) — the determinate mesh-build
   *  bar's feed: `{ label, progress }` for the current step, null until the first
   *  one arrives. Solve UI ignores it; the SETUP mesh build renders it. */
  meshProgress: { label: string; progress: number } | null;
  /** The failure reason (present when phase === "failed"). */
  error: string | null;
  /** The 16-hex cache key of the solved result, set on `done` (absent when a
   *  solve finished without a conversion, e.g. --no-convert). */
  key?: string;
  /** The built mesh's stats, set on `done` (Phase 7 S2). */
  mesh?: MeshResult;
  /** The built surface PLY's cache path, set on `done` alongside `mesh`. */
  surface?: string;
}

export function initialSolveState(): SolveUiState {
  return { phase: "idle", iters: 0, iter: 0, stage: null, points: [], cd: null, error: null, meshProgress: null };
}

/** The chart's centred label when a job has NO drawable points (the stroker's
 *  empty state). Distinguishes the honest cases so a user isn't left guessing:
 *  a RUNNING job with no points is still meshing — or REUSING a cached mesh
 *  (the S4 cache hit: the copy-in phase, no snappyHexMesh); a DONE job with no
 *  points was finished before the client recorded a `series` (or the stream
 *  was missed) — the data genuinely isn't there, not a broken plot; FAILED
 *  likewise. */
export function plotEmptyLabel(state: SolveUiState): string {
  if (state.phase === "running")
    return state.stage === "reusing" ? "reusing mesh…" : "meshing…";
  if (state.phase === "done") return "no convergence data recorded for this result";
  if (state.phase === "failed") return "no convergence data (job failed)";
  return "no data yet";
}

/** A solve can't leave a terminal phase — done and failed are absorbing. */
export function isTerminalPhase(phase: SolvePhase): boolean {
  return phase === "done" || phase === "failed";
}

/** A stored SolvedJob record as a plot-ready state (SOLVING-REQUIREMENTS
 *  §3.9a): after a reload / workbench switch the in-memory points are gone, so
 *  a plot draws the record's persisted `series` instead. `iters` = the last
 *  stored iter — only the plot + PNG read this state (they plot points, they
 *  do not draw a progress bar from it). The SOLVING tab's stored-record path
 *  and the Viewer's ⤓ Report chart both go through this one conversion, so a
 *  reloaded row and the report's chart can't drift. */
export function jobToUiState(rec: SolvedJob): SolveUiState {
  const last = rec.series?.[rec.series.length - 1];
  return {
    phase: rec.status,
    iters: last?.iter ?? 0,
    iter: last?.iter ?? 0,
    stage: null,
    points: rec.series ?? [],
    cd: rec.cd,
    error: rec.error,
    key: rec.resultKey ?? undefined,
    meshProgress: null, // a stored record has no live mesh sub-step
  };
}

/** Fold one contract event into the current state, returning a new state.
 *  Two no-op rules keep it replay-safe: terminal states (done/failed) are
 *  absorbing — a late event can't resurrect a finished solve — and an `iter`
 *  at or before the last seen iteration is a reconnect replay (the server
 *  re-sends the job's whole buffer), not a new point. */
export function applySolveEvent(state: SolveUiState, ev: SolveEvent): SolveUiState {
  if (isTerminalPhase(state.phase)) return state;
  switch (ev.name) {
    case "start":
      return { ...state, phase: "running", iters: ev.payload.iters };
    case "stage":
      return { ...state, stage: ev.payload.stage };
    case "progress":
      return {
        ...state,
        meshProgress: { label: ev.payload.label, progress: ev.payload.progress },
      };
    case "iter": {
      const { iter, residuals, cd } = ev.payload;
      // The server replays the job's FULL event buffer on (re)connect, so an
      // event at or before the last seen iteration is a replay — a no-op, or
      // `points` would double on every reconnect (unbounded growth).
      if (iter <= state.iter) return state;
      const point: SolvePoint = { iter, residuals, ...(cd !== undefined ? { cd } : {}) };
      return {
        ...state,
        phase: "running",
        iter,
        points: [...state.points, point],
        cd: cd !== undefined ? cd : state.cd,
      };
    }
    case "done": {
      const next: SolveUiState = { ...state, phase: "done" };
      if (ev.payload.key !== undefined) next.key = ev.payload.key;
      if (ev.payload.mesh !== undefined) next.mesh = ev.payload.mesh;
      if (ev.payload.surface !== undefined) next.surface = ev.payload.surface;
      return next;
    }
    case "failed":
      return { ...state, phase: "failed", stage: ev.payload.stage, error: ev.payload.error };
  }
}
