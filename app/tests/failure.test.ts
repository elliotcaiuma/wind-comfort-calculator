// Golden-string tests for the failed-job classifier (src/solve/failure.ts) —
// SOLVING-REQUIREMENTS §8 (error handling). The inputs are the REAL text the
// `failed` SSE event carries: the last 12 lines of log.simpleFoam (server/
// server.js prefers that over stderr), or stderr for the bash guards, or the
// client's exact unsupportedSolveReason string for a blocked job.

import { describe, expect, it } from "vitest";
import { classifySolveFailure } from "../src/solve/failure";

// The 2026-11-06 demo-1 divergence (Scale left at 1.0 → 42 km tower):
// continuity 1e-9 → 3.8e9 over ~300 iters, then rank 2 hit simpleFoam's FPE
// trap and mpirun tore the job down. This tail is what server.js would send.
const FPE_TAIL = `
FOAM Warning : From function void Foam::fvMatrix<Field>::solve()
    I am aborting because solving FAILED ...
FOAM SIGFPE: Floating point exception (SIGFPE) occurred
#0  Foam::error::printStack(OStream&)
--------------------------------------------------------------------------
MPI_ABORT was invoked on rank 2 in communicator MPI_COMM_WORLD
  with errorcode 8.
NOTE: invoking MPI_ABORT causes OpenFOAM to abort.
===============================================================================
mpirun has exited due to process rank 2 with PID 0 on node foam
  exited on signal 8 (Floating point exception).
`;

describe("user-terminated jobs (Phase 7 S4, the golden string)", () => {
  it("reads 'terminated by user' whatever stage the kill landed in", () => {
    for (const stage of ["meshing", "reusing", "solving"]) {
      const f = classifySolveFailure(stage, "terminated by user");
      expect(f.kind).toBe("other");
      expect(f.summary).toBe("terminated by user");
      expect(f.hint).toMatch(/no data was saved/i);
      expect(f.hint).toMatch(/Re-run/);
    }
  });

  it("beats the stage-wide buckets (a kill mid-meshing is not a mesh failure)", () => {
    const f = classifySolveFailure("meshing", "terminated by user");
    expect(f.summary).not.toMatch(/mesh/i);
  });
});

describe("client-blocked configs (exact unsupportedSolveReason strings)", () => {
  it("k-ε → switch model to k-ω SST", () => {
    const f = classifySolveFailure(null, "k-ε not solved yet (k-ω SST only)");
    expect(f.kind).toBe("case");
    expect(f.hint).toMatch(/k-ω SST/);
  });
  // (The free-air + boundary-layer-off cases were removed 2026-11-12 — a
  //  ground-off object now SOLVES as a body in a uniform freestream and the
  //  boundary layer is always on, so there are no classifiers for them.)
});

describe("solver divergence (FPE)", () => {
  it("classifies the real mpirun tail as fpe with the scale hint", () => {
    const f = classifySolveFailure("solving", FPE_TAIL);
    expect(f.kind).toBe("fpe");
    expect(f.summary).toMatch(/diverged/i);
    expect(f.hint).toMatch(/SCALE/i);
    expect(f.hint).toMatch(/0\.001/); // the mm-PLY fix, named
  });

  it("catches a bare signal-8 line", () => {
    expect(classifySolveFailure("solving", "exited on signal 8 (Floating point exception)").kind).toBe("fpe");
  });

  it("catches the SIGFPE marker alone", () => {
    expect(classifySolveFailure("solving", "FOAM SIGFPE: Floating point exception (SIGFPE) occurred").kind).toBe("fpe");
  });
});

describe("mesh failures", () => {
  it("the cell-count guard → too large, with the domain/scale hint", () => {
    const f = classifySolveFailure(
      "meshing",
      "ABORT: mesh has 4123456 cells (> 2500000)"
    );
    expect(f.kind).toBe("mesh");
    expect(f.summary).toMatch(/too large/i);
    expect(f.hint).toMatch(/Domain|Scale/i);
  });

  it("the unparseable cell count → mesh bucket", () => {
    expect(classifySolveFailure("meshing", "ABORT: could not parse cell count from checkMesh").kind).toBe("mesh");
  });

  it("the client pre-solve cap block → too large, with the refinement hint", () => {
    const f = classifySolveFailure(
      "client",
      "estimated mesh ~670,513 cells exceeds the solver cap 2,500,000 — coarsen the Mesh refinement, shrink the Domain, or reduce the Scale in SETUP"
    );
    expect(f.kind).toBe("mesh");
    expect(f.summary).toMatch(/estimated too large/i);
    expect(f.hint).toMatch(/refinement/i);
  });

  it("a snappyHexMesh abort during meshing → mesh bucket", () => {
    const f = classifySolveFailure(
      "meshing",
      "snappyHexMesh 2412\n... addCollisions: 0 ... fatal error in main"
    );
    expect(f.kind).toBe("mesh");
    expect(f.summary).toMatch(/could not be built/i);
  });

  it("a blockMesh failure is mesh even if the stage marker was missed", () => {
    expect(classifySolveFailure(null, "blockMesh: fatal: bad block definition").kind).toBe("mesh");
  });
});

describe("a reused cached mesh (Phase 7 S4, stage 'reusing')", () => {
  it("dies with an unrecognised tail → mesh kind + the rebuild-the-cache hint", () => {
    // the hit path copies the cached polyMesh in (run_case.sh) — a stale /
    // emptied cache dir fails the cp, the stage is still 'reusing'
    const f = classifySolveFailure(
      "reusing",
      "cp: cannot stat '/work/data/cases/meshcache/abc123/constant/polyMesh': No such file or directory"
    );
    expect(f.kind).toBe("mesh");
    expect(f.summary).toMatch(/reused mesh/i);
    expect(f.hint).toMatch(/rebuild/i);
    expect(f.hint).toMatch(/Build Mesh/i);
  });

  it("a known signature still wins over the stage (checkMesh while reusing)", () => {
    const f = classifySolveFailure("reusing", "checkMesh: fatal error — the mesh is empty");
    expect(f.summary).toMatch(/could not be built/i);
  });
});

describe("the honest fallback", () => {
  it("unrecognised text → other, summary is the first non-empty line", () => {
    const f = classifySolveFailure("solving", "\n\nsome obscure openfoam abort happened here");
    expect(f.kind).toBe("other");
    expect(f.summary).toBe("some obscure openfoam abort happened here");
  });

  it("compresses whitespace and truncates long first lines to 120 chars", () => {
    const f = classifySolveFailure("solving", "a".repeat(200));
    expect(f.kind).toBe("other");
    expect(f.summary).toHaveLength(118); // 117 chars + the ellipsis
    expect(f.summary.endsWith("…")).toBe(true);
  });

  it("null error → other with the bare summary", () => {
    const f = classifySolveFailure("solving", null);
    expect(f.kind).toBe("other");
    expect(f.summary).toBe("the solve failed");
  });
});
