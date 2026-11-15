// The SSE contract for a solve job — the ONE seam between "the thing that runs a
// solve" (the mock dev server now, the real simpleFoam runner later) and "the
// thing that shows it" (the browser's EventSource). Both sides depend on these
// event shapes and on frameEvent's wire form, so they can never drift: the mock
// is an adapter behind this contract, and the real runner will be a second
// adapter behind the same one (no frontend rewrite on the swap).
//
// Pure (node-testable): types + one framing function. No DOM, no HTTP, no
// three.js.

/** The six event names a solve job emits, in lifecycle order. */
export type SolveEventName = "start" | "stage" | "progress" | "iter" | "done" | "failed";

/** The exact `failed` error a USER-TERMINATED job carries (Phase 7 S4) — the
 *  mirror of TERMINATED_ERROR in server/server.js, which the client matches
 *  byte-for-byte to (a) show a clean "terminated" row instead of a misleading
 *  log tail, and (b) skip persisting any .wcc record — a terminated solve
 *  saves no data. */
export const TERMINATED_ERROR = "terminated by user";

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
/** The solve's phase: "meshing" = snappyHexMesh is building the mesh;
 *  "reusing" = the mesh is already cached for the job's mesh key and is being
 *  COPIED in (no snappyHexMesh — the honest phase label for a cache hit,
 *  Phase 7 S4); "solving" = decomposePar onward. */
export type Stage = "meshing" | "reusing" | "solving";
export interface StageEvent {
  jobId: string;
  stage: Stage;
}
/** A fine-grained mesh sub-step (blockMesh → snappyHexMesh → … → surface) — the
 *  determinate mesh-build bar's feed. `progress` is a STAGE fraction (the step's
 *  position in the build sequence), not wall-clock or a cell count: snappyHexMesh
 *  is the long step, so the bar sits at its fraction while it runs, then steps
 *  forward. Emitted during the mesh phase only; the solve phase's progress is the
 *  `iter`/`iters` fraction instead. */
export interface ProgressEvent {
  jobId: string;
  progress: number;
  label: string;
}
/** The job holding the server's single slot (the 409 `active` field, Phase 7
 *  S4 busy-report) — the identity of WHAT is running when a POST is refused,
 *  so the client can name it (if it's the client's own job) and offer to
 *  terminate it instead of a bare "a job is already running" dead end. */
export interface BusyJob {
  jobId: string;
  stage: Stage;
  mode: "solve" | "mesh";
  /** Server clock, ms epoch — when the busy job started. */
  created: number;
}
/** The 409 (slot-busy) response body — `active` names the holder when the
 *  server could still see it (null in the microsecond race where it finished
 *  between the refusal and the lookup); `error` is the bare message. */
export interface JobErrorBody {
  error?: string;
  active?: BusyJob | null;
}
export interface IterEvent {
  jobId: string;
  iter: number;
  residuals: Residuals;
  /** Drag coefficient — present every 50th iteration (forceCoeffs). */
  cd?: number;
}

/** The built mesh's result (Phase 7 S2) — the server's `mesh_<key>.json` stats
 *  sidecar, carried on `done` so a solve or mesh-only build hands the surface +
 *  numbers back in one payload. The SETUP mesh preview reads these. */
export interface MeshResult {
  /** The 16-hex mesh key (the mesh-relevant config hash). */
  key: string;
  /** Total snapped-mesh cells (from checkMesh). */
  cells: number;
  /** Background hex cell size (m) = the Background zone cell (the blockMesh base). */
  base: number;
  /** Wake-box cell size (m) = the Wake zone cell (refines relative to the background). */
  wake: number;
  /** Surface (refinementSurfaces) cell size (m) = the Surface zone cell. */
  surface: number;
  /** The meshing method ("snappyHexMesh (refined)"). */
  method: string;
  /** Max skewness, present when checkMesh reported it. */
  max_skewness?: number;
  /** Max non-orthogonality, present when checkMesh reported it. */
  max_non_orthogonality?: number;
  /** Whether checkMesh's verdict was "Mesh OK". */
  mesh_ok?: boolean;
}
export interface DoneEvent {
  jobId: string;
  /** The 16-hex cache key of the solved result (absent only if conversion never
   *  ran). The frontend fetches `cache/<key>.{json,npz}` with it. */
  key?: string;
  /** The built mesh's stats (Phase 7 S2) — absent when the job produced no
   *  surface (e.g. a solve that failed before meshing finished). */
  mesh?: MeshResult;
  /** The Vite cache path of the built surface PLY (`cache/mesh_<key>.ply`),
   *  present alongside `mesh`. */
  surface?: string;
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
  | { name: "progress"; payload: ProgressEvent }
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
