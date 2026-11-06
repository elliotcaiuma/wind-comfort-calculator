// Classify a FAILED solve job into a readable one-line summary + a hint that
// points at the SETUP fix (SOLVING-REQUIREMENTS §8, added 2026-11-06). The
// `failed` SSE event carries the runner log tail (server/server.js prefers
// the last 12 lines of log.simpleFoam, else stderr): mpirun backtraces,
// OpenFOAM aborts, the bash `ABORT:` guards, or — for a client-blocked job
// (data/bakeConfig.ts unsupportedSolveReason) — one of the exact
// "not solved yet" golden strings. This pure seam maps the KNOWN failure
// modes onto honest summaries + actionable hints so a row like "exited on
// signal 8 (Floating point exception)" becomes something the user can act on
// without reading OpenFOAM output. The raw tail stays available (the row's
// collapsible log); the summary + hint replace it as the default text.
//
// Pure (no DOM, no SSE) — node-tested; the golden strings are pinned in
// app/tests/failure.test.ts.

export type SolveFailureKind =
  /** the config can't be solved yet (client-side failLocal reason) */
  | "case"
  /** the solver diverged mid-run (simpleFoam's FPE trap) */
  | "fpe"
  /** meshing failed, or the mesh is too big for the solver */
  | "mesh"
  /** anything else — the raw tail is the summary */
  | "other";

export interface SolveFailure {
  kind: SolveFailureKind;
  /** one-line, human-readable — the row's default status text */
  summary: string;
  /** what to change in SETUP before the Re-run */
  hint: string;
}

/** Collapse the tail to a single line for the `other` summary: the first
 *  non-empty line, whitespace-run compressed, truncated to 120 chars. */
function firstLine(e: string): string {
  const line = e.split("\n").map((l) => l.trim()).find((l) => l.length > 0) ?? "";
  const flat = line.replace(/\s+/g, " ");
  return flat.length > 120 ? flat.slice(0, 117) + "…" : flat;
}

/** Map a failed job's (stage, log tail) onto its classified failure.
 *  `stage` is the contract's "meshing" | "solving" (the failed event's
 *  `job.lastStage`); `error` is the tail text (or null). Order is
 *  significant: the exact client reasons first (they are the only text a
 *  blocked job has), then the specific solver/mesh signatures, then the
 *  stage-wide meshing bucket, then the honest `other` fallback. */
export function classifySolveFailure(
  stage: string | null,
  error: string | null
): SolveFailure {
  const e = error ?? "";

  // Client-blocked: the exact unsupportedSolveReason golden strings, each
  // with its own SETUP fix (bakeConfig.ts:260-265).
  if (e.includes("free-air (ground off)")) {
    return {
      kind: "case",
      summary: "free-air (ground off) not solved yet",
      hint: "turn Ground on in SETUP → Domain, then Re-run.",
    };
  }
  if (e.includes("k-ε not solved yet")) {
    return {
      kind: "case",
      summary: "k-ε not solved yet (k-ω SST only)",
      hint: "set the turbulence model to k-ω SST in SETUP → Solving, then Re-run.",
    };
  }
  if (e.includes("boundary-layer-off")) {
    return {
      kind: "case",
      summary: "boundary-layer-off not solved yet",
      hint: "turn Boundary layer on in SETUP → Mesh, then Re-run.",
    };
  }

  // The solver diverged: simpleFoam's FPE trap (signal 8) kills the rank
  // mid-run. Observed 2026-11-06 on demo-1 left at Scale 1.0 (a 42 km tower):
  // the continuity error ran 1e-9 → 3.8e9 over ~300 iters, then rank 2 FPE'd.
  // Scale is the usual cause (the SETUP size readout exposes it); a mesh too
  // coarse for the shape is the other.
  if (/Floating point exception|exited on signal 8|FOAM_SIGFPE/i.test(e)) {
    return {
      kind: "fpe",
      summary: "the solver diverged (floating-point exception)",
      hint: "check the object's SCALE in SETUP → Object setting — a PLY in mm reads as kilometres (the size readout shows it; Scale 0.001 for mm) — or coarsen the Mesh refinement, then Re-run.",
    };
  }

  // The server's mesh guard (scripts/run_case.sh): the snapped mesh exceeds
  // MAX_CELLS, or its cell count couldn't be parsed.
  if (/ABORT: mesh has .* cells|ABORT: could not parse cell count/i.test(e)) {
    return {
      kind: "mesh",
      summary: "the mesh is too large for the solver",
      hint: "reduce the Domain × multipliers or the object's Scale in SETUP (a coarser Mesh refinement also helps), then Re-run.",
    };
  }

  // The client's pre-solve cap block (workbench.ts runOne, stage "client"):
  // the SETUP estimate (meshEstimate.ts) exceeds the server's MAX_CELLS, so
  // the job never left the browser. Same fix as the server's ABORT guard,
  // reached earlier.
  if (/estimated mesh .*exceeds the solver cap/i.test(e)) {
    return {
      kind: "mesh",
      summary: "the mesh is estimated too large for the solver",
      hint: "coarsen the Mesh refinement, shrink the Domain multipliers, or reduce the object's Scale in SETUP, then Re-run.",
    };
  }

  // Anything else that died while meshing (blockMesh / snappyHexMesh /
  // checkMesh aborts and their stderr tails).
  if (stage === "meshing" || /blockMesh|snappyHexMesh|checkMesh/i.test(e)) {
    return {
      kind: "mesh",
      summary: "the mesh could not be built",
      hint: "adjust the object's Scale / Domain in SETUP (or the Mesh refinement), then Re-run — the raw log below has the detail.",
    };
  }

  // Honest fallback: show the tail's first line, point at the raw log.
  return {
    kind: "other",
    summary: firstLine(e) || "the solve failed",
    hint: "check the raw log below, adjust the SETUP, then Re-run.",
  };
}
