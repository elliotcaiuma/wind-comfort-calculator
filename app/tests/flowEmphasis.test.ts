import { describe, expect, it } from "vitest";
import { flowEmphasis } from "../src/viewer/flowEmphasis";

const U = 5; // m/s

describe("flowEmphasis: faint in the freestream, full where the building disturbs the flow", () => {
  it("is the faint floor in the undisturbed freestream (speed=U∞, aligned)", () => {
    expect(flowEmphasis(U, U, 1)).toBeCloseTo(0.1, 12);
  });

  it("ramps to full when the speed collapses (wake slowdown)", () => {
    // |1 - 0.2| = 0.8 ≥ hi(0.45) → weight 1
    expect(flowEmphasis(0.2 * U, U, 1)).toBeCloseTo(1, 12);
  });

  it("ramps to full when the direction departs from the wind (deflection)", () => {
    // 1 - align: align 0 → dev 0.6 ≥ hi → weight 1
    expect(flowEmphasis(U, U, 0)).toBeCloseTo(1, 12);
  });

  it("acceleration (speed > U∞) is a disturbance too", () => {
    expect(flowEmphasis(1.4 * U, U, 1)).toBeGreaterThan(flowEmphasis(U, U, 1));
  });

  it("is non-decreasing as alignment drops (more deflection → heavier)", () => {
    const ws = [1, 0.85, 0.5, 0].map((a) => flowEmphasis(U, U, a));
    for (let i = 1; i < ws.length; i++) expect(ws[i]!).toBeGreaterThanOrEqual(ws[i - 1]!);
    expect(ws[0]!).toBeCloseTo(0.1, 12);
    expect(ws[ws.length - 1]!).toBe(1);
  });

  it("always stays within [min, 1]", () => {
    for (const s of [0, 1, U, 20])
      for (const a of [-1, 0, 0.5, 1]) {
        const w = flowEmphasis(s, U, a);
        expect(w).toBeGreaterThanOrEqual(0.1);
        expect(w).toBeLessThanOrEqual(1);
      }
  });

  it("does not throw on a degenerate uInf = 0", () => {
    const w = flowEmphasis(3, 0, 0.5);
    expect(w).toBeGreaterThanOrEqual(0.1);
    expect(w).toBeLessThanOrEqual(1);
  });
});
