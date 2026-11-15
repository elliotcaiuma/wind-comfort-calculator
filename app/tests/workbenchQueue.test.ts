// The client-side batch queue reducer (Phase 5, W4 — see
// .claude/PHASE-5-WORKBENCH.md §10). The queue serializes the active group's
// jobs over the one-active-job server: Run enqueues all of the group's
// JobSpecs, the scene advances one spec at a time, POSTs it, binds the jobId,
// and folds that job's SSE events into its SolveUiState; a failed job does not
// stop the batch. Pure — no DOM, no EventSource, no fetch.
import { describe, expect, it } from "vitest";
import {
  applyEvent,
  batchSummary,
  bindJob,
  enqueue,
  initialQueue,
  isActiveTerminal,
  lockedObjectIds,
  advance,
  type QueueState,
} from "../src/ui/workbenchQueue";
import type { JobSpec } from "../src/data/batchConfig";
import type { SolveEvent } from "../src/solve/contract";

const spec = (objectId: string, phiDeg: number): JobSpec => ({
  objectId,
  objectName: `obj-${objectId}`,
  speed: 10,
  thetaDeg: 90,
  phiDeg,
});
const S1 = spec("a", 0);
const S2 = spec("b", 45);
const S3 = spec("c", 90);

const start = (jobId: string, iters: number): SolveEvent => ({
  name: "start",
  payload: { jobId, iters },
});
const iter = (jobId: string, n: number, cd?: number): SolveEvent => ({
  name: "iter",
  payload: { jobId, iter: n, residuals: { U: 0.1, p: 0.01, k: 0.01, omega: 0.01 }, ...(cd !== undefined ? { cd } : {}) },
});
const done = (jobId: string): SolveEvent => ({ name: "done", payload: { jobId } });
const failed = (jobId: string): SolveEvent => ({
  name: "failed",
  payload: { jobId, stage: "solving", error: "diverged" },
});

describe("initialQueue", () => {
  it("starts idle with no pending, no active, no results", () => {
    const q = initialQueue();
    expect(q.pending).toEqual([]);
    expect(q.activeJobId).toBeNull();
    expect(q.activeSpec).toBeNull();
    expect(q.results.size).toBe(0);
    expect(q.specs.size).toBe(0);
    expect(batchSummary(q)).toEqual({ done: 0, failed: 0, running: 0 });
    expect(isActiveTerminal(q)).toBe(false);
  });
});

describe("enqueue", () => {
  it("appends specs, preserving order across repeated enqueues", () => {
    let q = enqueue(initialQueue(), [S1, S2]);
    q = enqueue(q, [S3]);
    expect(q.pending).toEqual([S1, S2, S3]);
    // enqueue does not touch the active slot
    expect(q.activeJobId).toBeNull();
    expect(q.activeSpec).toBeNull();
  });
});

describe("advance", () => {
  it("is a no-op with nothing pending", () => {
    const q = initialQueue();
    expect(advance(q)).toBe(q);
  });

  it("is a no-op while a job is active (no double-advance)", () => {
    const q = bindJob(advance(enqueue(initialQueue(), [S1])), "job-1");
    expect(advance(q)).toBe(q);
  });

  it("takes pending[0] into the active slot and keeps the rest queued", () => {
    const q = advance(enqueue(initialQueue(), [S1, S2, S3]));
    expect(q.activeSpec).toBe(S1);
    expect(q.activeJobId).toBeNull(); // unbound — the caller POSTs, then bindJob
    expect(q.pending).toEqual([S2, S3]);
  });

  it("does not steal a spec that is already in the unbound active slot", () => {
    const once = advance(enqueue(initialQueue(), [S1, S2]));
    const twice = advance(once);
    expect(twice.activeSpec).toBe(S1);
    expect(twice.pending).toEqual([S2]);
  });
});

describe("bindJob", () => {
  it("attaches the POSTed job id and seeds its result at idle", () => {
    const q = bindJob(advance(enqueue(initialQueue(), [S1])), "job-1");
    expect(q.activeJobId).toBe("job-1");
    expect(q.activeSpec).toBe(S1);
    const r = q.results.get("job-1");
    expect(r).toBeDefined();
    expect(r!.phase).toBe("idle");
  });

  it("is a no-op with no active spec to bind", () => {
    const q = initialQueue();
    expect(bindJob(q, "job-?")).toBe(q);
  });

  it("records the spec in `specs` under the jobId — the row label source for terminal jobs", () => {
    let q = bindJob(advance(enqueue(initialQueue(), [S1])), "job-1");
    expect(q.specs.get("job-1")).toBe(S1);
    // the spec is still there once the job is terminal (the active slot is then
    // gone, but the done/failed row must still know its object · speed · θ · φ)
    q = applyEvent(q, "job-1", start("job-1", 10));
    q = applyEvent(q, "job-1", done("job-1"));
    expect(q.specs.get("job-1")).toBe(S1);
  });

  it("keeps `specs` across enqueue + advance (a later run's rows stay labelled)", () => {
    let q = bindJob(advance(enqueue(initialQueue(), [S1])), "job-1");
    q = applyEvent(q, "job-1", start("job-1", 10));
    q = applyEvent(q, "job-1", done("job-1")); // terminal — the slot can vacate
    q = enqueue(q, [S2]);
    q = advance(q); // vacates the terminal job-1 slot, S2 becomes active
    expect(q.specs.get("job-1")).toBe(S1);
    q = bindJob(q, "job-2");
    expect(q.specs.get("job-2")).toBe(S2);
  });
});

describe("applyEvent", () => {
  it("folds events into the ACTIVE job's SolveUiState", () => {
    let q = bindJob(advance(enqueue(initialQueue(), [S1])), "job-1");
    q = applyEvent(q, "job-1", start("job-1", 100));
    q = applyEvent(q, "job-1", iter("job-1", 50, 1.5));
    const r = q.results.get("job-1")!;
    expect(r.phase).toBe("running");
    expect(r.iters).toBe(100);
    expect(r.iter).toBe(50);
    expect(r.cd).toBe(1.5);
    expect(r.points).toHaveLength(1);
  });

  it("ignores events for a jobId that is not the active one", () => {
    const q = bindJob(advance(enqueue(initialQueue(), [S1])), "job-1");
    const other = applyEvent(q, "job-OLD", done("job-OLD"));
    expect(other).toBe(q);
  });

  it("terminal states are absorbing (a late iter after done is a no-op)", () => {
    let q = bindJob(advance(enqueue(initialQueue(), [S1])), "job-1");
    q = applyEvent(q, "job-1", start("job-1", 10));
    q = applyEvent(q, "job-1", done("job-1"));
    const after = applyEvent(q, "job-1", iter("job-1", 11));
    expect(after.results.get("job-1")).toBe(q.results.get("job-1"));
  });
});

describe("isActiveTerminal", () => {
  it("is false while the active job runs, true on done or failed", () => {
    let q = bindJob(advance(enqueue(initialQueue(), [S1])), "job-1");
    expect(isActiveTerminal(q)).toBe(false);
    q = applyEvent(q, "job-1", start("job-1", 10));
    expect(isActiveTerminal(q)).toBe(false);
    q = applyEvent(q, "job-1", done("job-1"));
    expect(isActiveTerminal(q)).toBe(true);

    let f = bindJob(advance(enqueue(initialQueue(), [S1])), "job-1");
    f = applyEvent(f, "job-1", start("job-1", 10));
    f = applyEvent(f, "job-1", failed("job-1"));
    expect(isActiveTerminal(f)).toBe(true);
  });
});

describe("lockedObjectIds (the S4 per-object SETUP lock)", () => {
  const sorted = (q: QueueState): string[] => [...lockedObjectIds(q)].sort();

  it("is empty when nothing is queued or running", () => {
    expect(sorted(initialQueue())).toEqual([]);
  });

  it("includes every object with a pending (queued) job", () => {
    const q = enqueue(initialQueue(), [S1, S2, S3]);
    expect(sorted(q)).toEqual(["a", "b", "c"]);
  });

  it("includes the active object while its job is still in flight", () => {
    let q = bindJob(advance(enqueue(initialQueue(), [S1, S2])), "job-1");
    q = applyEvent(q, "job-1", start("job-1", 10));
    expect(sorted(q)).toEqual(["a", "b"]);
  });

  it("releases the active object the moment its job is terminal — 'back to normal'", () => {
    let q = bindJob(advance(enqueue(initialQueue(), [S1, S2])), "job-1");
    q = applyEvent(q, "job-1", start("job-1", 10));
    q = applyEvent(q, "job-1", done("job-1"));
    // a is done → free; b is still pending → locked
    expect(sorted(q)).toEqual(["b"]);

    let f = bindJob(advance(enqueue(initialQueue(), [S1])), "job-1");
    f = applyEvent(f, "job-1", start("job-1", 10));
    f = applyEvent(f, "job-1", failed("job-1"));
    // a FAILED job is terminal too — the object is free to edit (and Re-run)
    expect(sorted(f)).toEqual([]);
  });

  it("keeps a terminal active job out even when more jobs are still pending behind it", () => {
    let q = bindJob(advance(enqueue(initialQueue(), [S1, S2, S3])), "job-1");
    q = applyEvent(q, "job-1", start("job-1", 10));
    q = applyEvent(q, "job-1", done("job-1")); // a: terminal → not locked
    expect(sorted(q)).toEqual(["b", "c"]);
  });

  it("dedupes an object that has both pending jobs and a running one", () => {
    let q = enqueue(initialQueue(), [S1, S1, S2]);
    q = bindJob(advance(q), "job-1"); // S1 active, S1 + S2 pending
    q = applyEvent(q, "job-1", start("job-1", 10));
    expect(sorted(q)).toEqual(["a", "b"]);
  });
});

describe("batchSummary", () => {
  it("counts done / failed / running across all bound results", () => {
    const base = initialQueue();
    const q: QueueState = {
      ...base,
      results: new Map([
        ["j1", { phase: "done", iters: 10, iter: 10, stage: null, points: [], cd: 1, error: null, meshProgress: null }],
        ["j2", { phase: "failed", iters: 10, iter: 4, stage: "solving", points: [], cd: null, error: "x", meshProgress: null }],
        ["j3", { phase: "running", iters: 10, iter: 5, stage: "solving", points: [], cd: null, error: null, meshProgress: null }],
      ]),
    };
    expect(batchSummary(q)).toEqual({ done: 1, failed: 1, running: 1 });
  });
});

describe("a full batch (the execution loop, minus the network)", () => {
  /** advance → bind → stream the given events; returns the state after. */
  function runOne(q: QueueState, jobId: string, events: SolveEvent[]): QueueState {
    let out = bindJob(advance(q), jobId);
    for (const ev of events) out = applyEvent(out, jobId, ev);
    return out;
  }

  it("drains the queue in order; each spec is active only after the previous is terminal", () => {
    let q = enqueue(initialQueue(), [S1, S2, S3]);
    q = runOne(q, "j1", [start("j1", 10), iter("j1", 10), done("j1")]);
    // the TERMINAL job keeps its slot until the next advance vacates it —
    // j2 is still queued, not active
    expect(isActiveTerminal(q)).toBe(true);
    expect(q.activeJobId).toBe("j1");
    expect(q.pending).toEqual([S2, S3]);
    q = runOne(q, "j2", [start("j2", 10), iter("j2", 10), done("j2")]);
    expect(q.activeJobId).toBe("j2");
    expect(q.pending).toEqual([S3]);
    q = runOne(q, "j3", [start("j3", 10), iter("j3", 10), done("j3")]);
    expect(q.pending).toEqual([]);
    expect(q.activeJobId).toBe("j3");
    expect(isActiveTerminal(q)).toBe(true);
    // one advance past the end is a no-op (nothing left to take)
    expect(advance(q)).toBe(q);
    expect(batchSummary(q)).toEqual({ done: 3, failed: 0, running: 0 });
  });

  it("a failed job does not stop the batch", () => {
    let q = enqueue(initialQueue(), [S1, S2]);
    q = runOne(q, "j1", [start("j1", 10), failed("j1")]);
    expect(isActiveTerminal(q)).toBe(true);
    q = runOne(q, "j2", [start("j2", 10), done("j2")]);
    expect(q.pending).toEqual([]);
    expect(batchSummary(q)).toEqual({ done: 1, failed: 1, running: 0 });
    const r1 = q.results.get("j1")!;
    expect(r1.phase).toBe("failed");
    expect(r1.error).toBe("diverged");
  });

  it("keeps per-job results independent across the batch", () => {
    let q = enqueue(initialQueue(), [S1, S2]);
    q = runOne(q, "j1", [start("j1", 100), iter("j1", 70, 3.5), done("j1")]);
    q = runOne(q, "j2", [start("j2", 50), iter("j2", 10)]);
    expect(q.results.get("j1")!.iter).toBe(70);
    expect(q.results.get("j1")!.cd).toBe(3.5);
    expect(q.results.get("j2")!.iter).toBe(10);
    expect(q.results.get("j2")!.cd).toBeNull();
  });
});
