// The SSE contract for a solve job — the ONE seam between "the thing that runs a
// solve" (the mock dev server now, the real simpleFoam runner later) and "the
// thing that shows it" (the browser's EventSource). Both sides depend on these
// event shapes and on frameEvent's wire form, so they can never drift: the mock
// is an adapter behind this contract, and the real runner will be a second
// adapter behind the same one (no frontend rewrite on the swap).
//
// Pure (node-testable): types + one framing function. No DOM, no HTTP, no
// three.js.

/** The five event names a solve job emits, in lifecycle order. */
export type SolveEventName = "start" | "stage" | "iter" | "done" | "failed";

/** The plotted equations — the single source of the equation set. `EqKey` and
 *  `Residuals` derive from this, so a fifth equation (e.g. k-ε's ε) is a
 *  one-line edit here, not coordinated edits across the mock, the plot, and the
 *  tests. `omega` is the code-side name for ω (the UI labels it "ω"). */
export const EQ_KEYS = ["U", "p", "k", "omega"] as const;
export type EqKey = (typeof EQ_KEYS)[number];

/** Per-equation final residual at one iteration. All optional because a given
 *  iteration's log line may report a subset; the mock always fills all four. */
export type Residuals = Partial<Record<EqKey, number>>;

export interface StartEvent {
  jobId: string;
  /** Total iterations — the progress denominator and the graph's x-domain. */
  iters: number;
}
export interface StageEvent {
  jobId: string;
  stage: "meshing" | "solving";
}
export interface IterEvent {
  jobId: string;
  iter: number;
  residuals: Residuals;
  /** Drag coefficient — present every 50th iteration (forceCoeffs). */
  cd?: number;
}
export interface DoneEvent {
  jobId: string;
  /** The 16-hex cache key of the solved result (absent only if conversion never
   *  ran). The frontend fetches `cache/<key>.{json,npz}` with it. */
  key?: string;
}
export interface FailedEvent {
  jobId: string;
  stage: string;
  error: string;
}

/** A discriminated union of the events; the name + payload pairing is what the
 *  wire carries, and the union keeps the pairing type-safe at the frame site. */
export type SolveEvent =
  | { name: "start"; payload: StartEvent }
  | { name: "stage"; payload: StageEvent }
  | { name: "iter"; payload: IterEvent }
  | { name: "done"; payload: DoneEvent }
  | { name: "failed"; payload: FailedEvent };

/** One convergence point — the `iter` event's payload minus `jobId`. The graph's
 *  data unit and the mock's output unit; `residuals` stays the weak (subset
 *  allowed) `Residuals` even though the mock always fills all four. */
export interface SolvePoint {
  iter: number;
  residuals: Residuals;
  cd?: number;
}

/** Frame one event as its SSE wire string:
 *  `event: <name>\ndata: <single-line json>\n\n`. The trailing blank line
 *  terminates the event (the SSE spec). The browser's EventSource parses this;
 *  the mock server is the only thing that writes it in this increment. */
export function frameEvent(ev: SolveEvent): string {
  return `event: ${ev.name}\ndata: ${JSON.stringify(ev.payload)}\n\n`;
}
