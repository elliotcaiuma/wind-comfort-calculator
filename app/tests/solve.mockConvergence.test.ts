import { describe, expect, it } from "vitest";
import { EQ_KEYS } from "../src/solve/contract";
import { mockConvergence } from "../src/solve/mockConvergence";

// The mock is the stand-in for a real simpleFoam run. Its job is to be a
// believable convergence curve so the UI + SSE contract can be built and
// fact-checked before the solver exists. The tests assert the PHYSICAL shape
// (residuals fall to a converged band, deterministic, Cd settles) from the
// spec — never the exact formula, which would make them tautological.
describe("mockConvergence", () => {
  it("returns one point per iteration (1-based)", () => {
    const seq = mockConvergence(50);
    expect(seq.length).toBe(50);
    expect(seq[0]!.iter).toBe(1);
    expect(seq[49]!.iter).toBe(50);
  });

  it("is deterministic for a given (iters, seed) so a fact-check can reproduce it", () => {
    expect(mockConvergence(200, 7)).toEqual(mockConvergence(200, 7));
  });

  it("differs across seeds (the wobble is seed-dependent, not noise)", () => {
    expect(mockConvergence(200, 0)).not.toEqual(mockConvergence(200, 1));
  });

  it("converges: every equation falls from a plausible k-ω SST start to a ~1e-6…1e-8 end", () => {
    const seq = mockConvergence(300);
    const first = seq[0]!.residuals;
    const last = seq[seq.length - 1]!.residuals;
    // start magnitudes (loose bands around the spec'd U,p~1e-1 / k~1e-2 / ω~1e-3)
    expect(first.U).toBeGreaterThan(0.03);
    expect(first.U).toBeLessThan(0.3);
    expect(first.k).toBeGreaterThan(0.003);
    expect(first.k).toBeLessThan(0.03);
    expect(first.omega).toBeGreaterThan(3e-4);
    expect(first.omega).toBeLessThan(3e-3);
    // end: converged — in the ~1e-9…1e-5 band, and smaller than it started
    for (const eq of EQ_KEYS) {
      expect(last[eq]).toBeLessThan(1e-5);
      expect(last[eq]).toBeGreaterThan(1e-9);
      expect(last[eq]).toBeLessThan(first[eq]!);
    }
  });

  it("falls on average across the solve (coarse monotonicity, robust to the small wobble)", () => {
    const seq = mockConvergence(500);
    const q = Math.floor(seq.length / 4);
    const mean = (s: number[]) => s.reduce((a, b) => a + b, 0) / s.length;
    const firstQuarter = mean(seq.slice(0, q).map((pt) => pt.residuals.U!));
    const lastQuarter = mean(seq.slice(-q).map((pt) => pt.residuals.U!));
    expect(lastQuarter).toBeLessThan(firstQuarter);
  });

  it("emits Cd every 50th iteration and only then, settling upward from ~1.1 toward ~1.4", () => {
    const seq = mockConvergence(150);
    const withCd = seq.filter((pt) => pt.cd !== undefined);
    expect(withCd.map((pt) => pt.iter)).toEqual([50, 100, 150]);
    const cds = withCd.map((pt) => pt.cd as number);
    expect(cds[0]).toBeGreaterThan(1.0);
    expect(cds[cds.length - 1]).toBeGreaterThan(cds[0]!); // settling up
    expect(cds[cds.length - 1]).toBeLessThan(1.5); // ...but not runaway
  });
});
