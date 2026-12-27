import { describe, expect, it } from "vitest";
import { initialSolveState, applySolveEvent, isTerminalPhase, jobToUiState, plotEmptyLabel, type SolveUiState } from "../src/solve/uiState";
import type { SolvedJob } from "../src/data/workbenchModel";

// The client reducer is the browser's "brain": it turns a stream of contract
// events into the UI state the progress bar, convergence graph, Cd readout, and
// status line all render. It's pure, so the whole state machine is testable
// without a DOM or a real EventSource — the DOM in solveProgress.ts is a thin
// view over this.
describe("uiState.applySolveEvent (client SSE reducer)", () => {
  it("starts idle with an empty solve", () => {
    const s = initialSolveState();
    expect(s.phase).toBe("idle");
    expect(s.iters).toBe(0);
    expect(s.points).toEqual([]);
    expect(s.cd).toBeNull();
    expect(s.error).toBeNull();
  });

  it("a start event records the total and goes running", () => {
    const s = applySolveEvent(initialSolveState(), {
      name: "start",
      payload: { jobId: "j", iters: 100 },
    });
    expect(s.phase).toBe("running");
    expect(s.iters).toBe(100);
  });

  it("a stage event records the current stage", () => {
    let s = applySolveEvent(initialSolveState(), { name: "start", payload: { jobId: "j", iters: 100 } });
    s = applySolveEvent(s, { name: "stage", payload: { jobId: "j", stage: "solving" } });
    expect(s.stage).toBe("solving");
    expect(s.phase).toBe("running");
  });

  it("each iter event appends a point and advances the counter (Cd carries forward when absent)", () => {
    let s = applySolveEvent(initialSolveState(), { name: "start", payload: { jobId: "j", iters: 100 } });
    s = applySolveEvent(s, { name: "iter", payload: { jobId: "j", iter: 1, residuals: { U: 0.1 } } });
    s = applySolveEvent(s, {
      name: "iter",
      payload: { jobId: "j", iter: 50, residuals: { U: 0.01 }, cd: 1.2 },
    });
    s = applySolveEvent(s, { name: "iter", payload: { jobId: "j", iter: 51, residuals: { U: 0.009 } } });
    expect(s.points).toHaveLength(3);
    expect(s.iter).toBe(51);
    expect(s.cd).toBe(1.2); // carried from iter 50 — iter 51 had no cd
    expect(s.points[1]).toEqual({ iter: 50, residuals: { U: 0.01 }, cd: 1.2 });
  });

  it("replayed iter events (iter ≤ current) re-append nothing — a reconnect replays the whole buffer", () => {
    let s = applySolveEvent(initialSolveState(), { name: "start", payload: { jobId: "j", iters: 100 } });
    s = applySolveEvent(s, { name: "iter", payload: { jobId: "j", iter: 1, residuals: { U: 0.1 } } });
    s = applySolveEvent(s, {
      name: "iter",
      payload: { jobId: "j", iter: 50, residuals: { U: 0.01 }, cd: 1.2 },
    });
    s = applySolveEvent(s, { name: "iter", payload: { jobId: "j", iter: 51, residuals: { U: 0.009 } } });
    // The server replays the job's FULL event buffer on (re)connect — every
    // already-received iter event arrives again and must not grow `points`.
    const replayed = applySolveEvent(s, { name: "iter", payload: { jobId: "j", iter: 51, residuals: { U: 0.009 } } });
    expect(replayed).toBe(s); // identical state — a replay is a no-op
    expect(s.points).toHaveLength(3);
    expect(s.cd).toBe(1.2);
    // A fresh event after the replay still appends.
    s = applySolveEvent(s, { name: "iter", payload: { jobId: "j", iter: 101, residuals: { U: 0.001 } } });
    expect(s.points).toHaveLength(4);
    expect(s.iter).toBe(101);
  });

  it("a done event goes to the done phase and is absorbing (a late iter is ignored)", () => {
    let s = applySolveEvent(initialSolveState(), { name: "start", payload: { jobId: "j", iters: 2 } });
    s = applySolveEvent(s, { name: "done", payload: { jobId: "j" } });
    expect(s.phase).toBe("done");
    const after = applySolveEvent(s, { name: "iter", payload: { jobId: "j", iter: 3, residuals: { U: 0.1 } } });
    expect(after.phase).toBe("done");
    expect(after.points).toHaveLength(0); // unchanged
  });

  it("a done event carries the cache key (and a keyless done leaves it unset)", () => {
    let s = applySolveEvent(initialSolveState(), { name: "start", payload: { jobId: "j", iters: 2 } });
    s = applySolveEvent(s, { name: "done", payload: { jobId: "j", key: "dc799526c5707992" } });
    expect(s.phase).toBe("done");
    expect(s.key).toBe("dc799526c5707992");

    const s2 = applySolveEvent(initialSolveState(), { name: "start", payload: { jobId: "k", iters: 2 } });
    const s3 = applySolveEvent(s2, { name: "done", payload: { jobId: "k" } });
    expect(s3.key).toBeUndefined();
  });

  it("a done event carries the mesh stats + surface path (and a mesh-less done leaves them unset)", () => {
    let s = applySolveEvent(initialSolveState(), { name: "start", payload: { jobId: "j", iters: 2 } });
    const mesh = { key: "m1", cells: 1234, base: 2.1, wake: 1.05, surface: 0.26, method: "snappyHexMesh (refined)" };
    s = applySolveEvent(s, {
      name: "done",
      payload: { jobId: "j", key: "dc799526c5707992", mesh, surface: "cache/mesh_m1.ply" },
    });
    expect(s.mesh).toEqual(mesh);
    expect(s.surface).toBe("cache/mesh_m1.ply");

    const s2 = applySolveEvent(initialSolveState(), { name: "start", payload: { jobId: "k", iters: 2 } });
    const s3 = applySolveEvent(s2, { name: "done", payload: { jobId: "k" } });
    expect(s3.mesh).toBeUndefined();
    expect(s3.surface).toBeUndefined();
  });

  it("a progress event sets the mesh sub-step (the determinate mesh bar's feed)", () => {
    let s = applySolveEvent(initialSolveState(), { name: "start", payload: { jobId: "j", iters: 100 } });
    expect(s.meshProgress).toBeNull();
    s = applySolveEvent(s, { name: "progress", payload: { jobId: "j", progress: 0.1, label: "snappyHexMesh" } });
    expect(s.meshProgress).toEqual({ label: "snappyHexMesh", progress: 0.1 });
    s = applySolveEvent(s, { name: "progress", payload: { jobId: "j", progress: 0.92, label: "surface" } });
    expect(s.meshProgress).toEqual({ label: "surface", progress: 0.92 });
  });

  it("a progress event is ignored after a terminal phase (the bar resets client-side)", () => {
    let s = applySolveEvent(initialSolveState(), { name: "start", payload: { jobId: "j", iters: 2 } });
    s = applySolveEvent(s, { name: "progress", payload: { jobId: "j", progress: 0.1, label: "snappyHexMesh" } });
    s = applySolveEvent(s, { name: "done", payload: { jobId: "j" } });
    const after = applySolveEvent(s, { name: "progress", payload: { jobId: "j", progress: 0.97, label: "built" } });
    expect(after.meshProgress).toEqual({ label: "snappyHexMesh", progress: 0.1 }); // unchanged
  });

  it("a failed event records the stage + error", () => {
    let s = applySolveEvent(initialSolveState(), { name: "start", payload: { jobId: "j", iters: 100 } });
    s = applySolveEvent(s, {
      name: "failed",
      payload: { jobId: "j", stage: "solving", error: "segfault at iter 40" },
    });
    expect(s.phase).toBe("failed");
    expect(s.error).toBe("segfault at iter 40");
    expect(s.stage).toBe("solving");
  });

  it("isTerminalPhase: only done and failed are terminal (idle/running are not)", () => {
    expect(isTerminalPhase("idle")).toBe(false);
    expect(isTerminalPhase("running")).toBe(false);
    expect(isTerminalPhase("done")).toBe(true);
    expect(isTerminalPhase("failed")).toBe(true);
  });
});

describe("plotEmptyLabel (the chart's no-data message, per phase)", () => {
  const st = (over: Partial<SolveUiState> = {}): SolveUiState => ({
    phase: "idle",
    iters: 0,
    iter: 0,
    stage: null,
    points: [],
    cd: null,
    error: null,
    meshProgress: null,
    ...over,
  });

  it("running with no points is still meshing", () => {
    expect(plotEmptyLabel(st({ phase: "running" }))).toBe("meshing…");
  });

  it("running with no points in the reusing stage says so (S4 cache hit)", () => {
    expect(plotEmptyLabel(st({ phase: "running", stage: "reusing" }))).toBe("reusing mesh…");
  });

  it("done with no points names the honest reason (a pre-series record)", () => {
    expect(plotEmptyLabel(st({ phase: "done" }))).toBe("no convergence data recorded for this result");
  });

  it("failed with no points says the job failed", () => {
    expect(plotEmptyLabel(st({ phase: "failed", error: "boom" }))).toBe("no convergence data (job failed)");
  });

  it("idle (nothing selected / not run) is the generic no-data label", () => {
    expect(plotEmptyLabel(st())).toBe("no data yet");
  });
});

describe("jobToUiState (a stored SolvedJob record → plot-ready state)", () => {
  const rec = (over: Partial<SolvedJob>): SolvedJob => ({
    objectId: "o1",
    speed: 10,
    thetaDeg: 90,
    phiDeg: 0,
    status: "done",
    cd: 1.2,
    resultKey: "44114ac26e30dddc",
    error: null,
    at: 1763280513000,
    ...over,
  });

  it("a done record with a series: the last point drives iters/iter, the key lands on the state", () => {
    const s = jobToUiState(
      rec({
        series: [
          { iter: 1, residuals: { U: 0.2 } },
          { iter: 50, residuals: { U: 0.01 }, cd: 1.18 },
        ],
      })
    );
    expect(s.phase).toBe("done");
    expect(s.iters).toBe(50); // the last stored iter
    expect(s.iter).toBe(50);
    expect(s.points).toHaveLength(2);
    expect(s.cd).toBe(1.2); // the record's final Cd, not a series point's
    expect(s.key).toBe("44114ac26e30dddc");
    expect(s.stage).toBeNull();
    expect(s.meshProgress).toBeNull();
    expect(s.error).toBeNull();
  });

  it("a record without a series: empty points, zero counters, and a null key stays undefined", () => {
    const s = jobToUiState(rec({ resultKey: null }));
    expect(s.phase).toBe("done");
    expect(s.iters).toBe(0);
    expect(s.points).toEqual([]);
    expect(s.key).toBeUndefined();
  });

  it("a failed record keeps its error text and phase", () => {
    const s = jobToUiState(
      rec({ status: "failed", error: "segfault at iter 40", stage: "solving", cd: null })
    );
    expect(s.phase).toBe("failed");
    expect(s.error).toBe("segfault at iter 40");
    expect(s.cd).toBeNull();
    expect(s.iters).toBe(0);
  });
});
