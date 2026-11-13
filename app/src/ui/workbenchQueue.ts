// The client-side batch queue for the Workbench Solve panel (Phase 5, W4 — see
// .claude/PHASE-5-WORKBENCH.md §10). The server allows ONE active job at a
// time (409 otherwise), so the client serializes the active group's n×m jobs:
// Run enqueues every JobSpec, the scene advances one spec into the active slot
// at a time, POSTs it, binds the returned jobId, and folds that job's per-jobId
// SSE events into its SolveUiState (via solve/uiState.ts — the same reducer the
// single-job Setup flow used). A FAILED job is terminal like a done one — the
// batch advances past it. The mock and the real runner swap behind the same
// SSE contract; this queue never changes across that swap.
//
// Pure (node-testable): a plain reducer over `QueueState` — no DOM, no
// EventSource, no fetch. The scene (ui/workbench.ts) owns the network.
import type { JobSpec } from "../data/batchConfig";
import type { SolveEvent } from "../solve/contract";
import {
  applySolveEvent,
  initialSolveState,
  isTerminalPhase,
  type SolveUiState,
} from "../solve/uiState";

export interface QueueState {
  /** Queued, not yet POSTed — in batch order (objects outer, angles inner). */
  pending: JobSpec[];
  /** The jobId currently on the server (null when nothing is running). */
  activeJobId: string | null;
  /** The spec behind `activeJobId` (row label + the POST body's source) — set
   *  by `advance`, bound to a jobId by `bindJob`; null only at full idle. */
  activeSpec: JobSpec | null;
  /** Per-job solve state, keyed by jobId — the done/failed rows keep theirs
   *  for the expanded convergence view. */
  results: Map<string, SolveUiState>;
  /** The spec behind each bound jobId, keyed by jobId (recorded by `bindJob`)
   *  — once a job leaves the active slot, this is the only place its
   *  object · speed · θ · φ row label survives. */
  specs: Map<string, JobSpec>;
}

export function initialQueue(): QueueState {
  return { pending: [], activeJobId: null, activeSpec: null, results: new Map(), specs: new Map() };
}

/** Copy a results map with one entry set (the reducer never mutates). */
function withResult(
  results: Map<string, SolveUiState>,
  jobId: string,
  state: SolveUiState
): Map<string, SolveUiState> {
  const m = new Map(results);
  m.set(jobId, state);
  return m;
}

/** Queue a batch of specs (Run). Append-only — ordering is the caller's. */
export function enqueue(state: QueueState, specs: JobSpec[]): QueueState {
  return { ...state, pending: [...state.pending, ...specs] };
}

/** Take the next pending spec into the active slot (no jobId yet — the caller
 *  POSTs it, then `bindJob`). A RUNNING or unbound active job blocks the
 *  advance; a TERMINAL one vacates the slot — a failed job does not stop the
 *  batch. Drained queue → no-op (the terminal job keeps its slot so the end
 *  status and the expanded rows stay addressable). */
export function advance(state: QueueState): QueueState {
  if (state.activeSpec !== null && !isActiveTerminal(state)) return state;
  if (state.pending.length === 0) return state;
  const [next, ...rest] = state.pending;
  return { ...state, pending: rest, activeJobId: null, activeSpec: next! };
}

/** Attach the POSTed job's id to the active spec and seed its result at idle
 *  (the row flips to "running" on the first `start` event). */
export function bindJob(state: QueueState, jobId: string): QueueState {
  if (state.activeSpec === null) return state;
  const specs = new Map(state.specs);
  specs.set(jobId, state.activeSpec);
  return {
    ...state,
    activeJobId: jobId,
    results: withResult(state.results, jobId, initialSolveState()),
    specs,
  };
}

/** Fold one SSE event into the ACTIVE job's state. Events for any other jobId
 *  are a no-op — the scene streams one job at a time, and a late event from a
 *  finished job must not resurrect it (terminal phases are absorbing anyway). */
export function applyEvent(
  state: QueueState,
  jobId: string,
  ev: SolveEvent
): QueueState {
  if (jobId !== state.activeJobId) return state;
  const prev = state.results.get(jobId) ?? initialSolveState();
  return { ...state, results: withResult(state.results, jobId, applySolveEvent(prev, ev)) };
}

/** True when the active job reached done/failed — the scene then `advance`s
 *  and POSTs the next pending spec (a failed job does not stop the batch). */
export function isActiveTerminal(state: QueueState): boolean {
  if (state.activeJobId === null) return false;
  const r = state.results.get(state.activeJobId);
  return r !== undefined && isTerminalPhase(r.phase);
}

/** The objects that have work not yet finished — their ids appear in the
 *  pending queue, or they own the active job while it is still in flight.
 *  The active spec is EXCLUDED once terminal: the last job keeps its slot for
 *  the rows + end status, but it is done (or failed), so its object is free to
 *  edit again ("back to normal" — Phase 7 S4). The SETUP per-object lock is
 *  derived from exactly this set: a job resolves its object's config at START,
 *  so an edit to a pending object's setup would change what the queued job
 *  solves. Pure. */
export function lockedObjectIds(state: QueueState): Set<string> {
  const out = new Set<string>();
  for (const s of state.pending) out.add(s.objectId);
  if (state.activeSpec !== null && !isActiveTerminal(state)) out.add(state.activeSpec.objectId);
  return out;
}

/** The honest end counts across every bound job — the batch-end status line
 *  ("11 done, 1 failed"). A job bound but not yet terminal counts as running. */
export function batchSummary(
  state: QueueState
): { done: number; failed: number; running: number } {
  let done = 0;
  let failed = 0;
  let running = 0;
  for (const r of state.results.values()) {
    if (r.phase === "done") done++;
    else if (r.phase === "failed") failed++;
    else running++;
  }
  return { done, failed, running };
}
