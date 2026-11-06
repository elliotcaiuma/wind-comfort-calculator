// The client-side reducer for a solve: turns a stream of contract events into
// the single UI state the progress bar, convergence graph, Cd readout, and
// status line all render from. Keeping this pure (no DOM, no EventSource) is
// what makes the whole solve-progress state machine node-testable — the DOM in
// ui/solveProgress.ts is a thin, re-rendering view over `SolveUiState`.
//
// Pure (node-testable).

import type { SolveEvent, SolvePoint } from "./contract";

export type SolvePhase = "idle" | "running" | "done" | "failed";

export interface SolveUiState {
  phase: SolvePhase;
  /** Total iterations (from the `start` event) — the progress denominator. */
  iters: number;
  /** Current iteration (last `iter` event) — the progress numerator. */
  iter: number;
  /** Current stage, for the status line (`meshing` → `solving`, or the stage a
   *  `failed` event names). Free text — the real runner's failed stage can be
   *  any pipeline step, not just the two the mock emits. */
  stage: string | null;
  /** Convergence points so far, in order (the graph's data). */
  points: SolvePoint[];
  /** Latest drag coefficient seen (a `cd` on an iter event), or null. */
  cd: number | null;
  /** The failure reason (present when phase === "failed"). */
  error: string | null;
  /** The 16-hex cache key of the solved result, set on `done` (absent when a
   *  solve finished without a conversion, e.g. --no-convert). */
  key?: string;
}

export function initialSolveState(): SolveUiState {
  return { phase: "idle", iters: 0, iter: 0, stage: null, points: [], cd: null, error: null };
}

/** A solve can't leave a terminal phase — done and failed are absorbing. */
export function isTerminalPhase(phase: SolvePhase): boolean {
  return phase === "done" || phase === "failed";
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
    case "done":
      return { ...state, phase: "done", ...(ev.payload.key !== undefined ? { key: ev.payload.key } : {}) };
    case "failed":
      return { ...state, phase: "failed", stage: ev.payload.stage, error: ev.payload.error };
  }
}
