import { describe, expect, it } from "vitest";
import {
  convergenceDomain,
  decollideEndLabels,
  decadeTicks,
  iterToX,
  maxResidual,
  plotConvergence,
  residualToY,
} from "../src/solve/convergenceData";

// The convergence graph's geometry, kept pure so the canvas in solveProgress.ts
// only strokes pixels. The band is fixed ONCE at the first iter event and held
// for the whole solve (so you watch the lines fall, not the axis jump). Tests
// assert the geometry from first principles (a log-scale's midpoint is the
// pixel midpoint, one gridline per decade), never by re-running the formula.
describe("convergenceData (log-y chart geometry)", () => {
  it("the decade band runs from a 1e-8 floor to one decade above the largest initial residual", () => {
    expect(convergenceDomain(0.1)).toEqual({ yMinLog: -8, yMaxLog: 0 }); // 1e-1 → 1e0
    expect(convergenceDomain(0.5)).toEqual({ yMinLog: -8, yMaxLog: 1 }); // 0.5 → ×10 = 5 → snap 1e1
    expect(convergenceDomain(0.05)).toEqual({ yMinLog: -8, yMaxLog: 0 }); // 0.05 → 0.5 → snap 1e0
  });

  it("x is linear in iteration across the plot width", () => {
    expect(iterToX(0, 100, 400)).toBe(0);
    expect(iterToX(100, 100, 400)).toBe(400);
    expect(iterToX(50, 100, 400)).toBe(200);
  });

  it("y maps log10(residual): band top is y=0, the floor is y=height, larger residuals sit higher", () => {
    const d = convergenceDomain(0.1); // [-8, 0]
    const h = 400;
    expect(residualToY(1, d, h)).toBe(0); // 1e0 = top of the band
    expect(residualToY(1e-8, d, h)).toBe(h); // 1e-8 = the floor
    expect(residualToY(1e-4, d, h)).toBe(h / 2); // 1e-4 is the log midpoint
    expect(residualToY(1e-2, d, h)).toBeLessThan(residualToY(1e-5, d, h)); // bigger → higher
  });

  it("clamps a converged (residual 0) or negative residual to the floor, not -Infinity/NaN", () => {
    const d = convergenceDomain(0.1); // [-8, 0]
    const h = 400;
    // a converged equation prints `Initial residual = 0`; log10(0) is -Infinity.
    expect(residualToY(0, d, h)).toBe(h); // 0 → clamped to 1e-8 → the floor
    expect(residualToY(-5, d, h)).toBe(h); // negative → floor, no NaN
    expect(residualToY(1e-12, d, h)).toBe(h); // below the 1e-8 floor → clamped to it
    expect(Number.isFinite(residualToY(1e-12, d, h))).toBe(true);
  });

  it("decadeTicks give one gridline per decade, labelled 1e0 … 1e-8, top to bottom", () => {
    const d = convergenceDomain(0.1); // [-8, 0] → 9 decades
    const ticks = decadeTicks(d, 400);
    expect(ticks).toHaveLength(9);
    expect(ticks[0]).toEqual({ y: 0, label: "1e0" });
    expect(ticks[8]).toEqual({ y: 400, label: "1e-8" });
  });

  it("plotConvergence builds per-equation pixel polylines + end-of-line anchors, only where the residual exists", () => {
    const d = convergenceDomain(0.1);
    const points = [
      { iter: 0, residuals: { U: 1, p: 1 } },
      { iter: 50, residuals: { U: 1e-4, p: 1e-4, k: 1e-4 } },
      { iter: 100, residuals: { U: 1e-8, p: 1e-8, k: 1e-8 } },
    ];
    const plot = plotConvergence(points, 100, d, 400, 400);
    // U present at all 3 iters; k only at 50 & 100 (absent at 0); omega never
    expect(plot.lines.U).toHaveLength(3);
    expect(plot.lines.k).toHaveLength(2);
    expect(plot.lines.U[0]).toEqual([0, 0]); // iter 0, U=1 (band top)
    expect(plot.lines.U[2]).toEqual([400, 400]); // iter 100, U=1e-8 (floor)
    expect(plot.lines.k[0]).toEqual([200, 200]); // iter 50, k=1e-4 (log midpoint)
    expect(plot.endLabels.U).toEqual({ x: 400, y: 400 });
    expect(plot.endLabels.omega).toBeNull();
  });

  it("maxResidual is the largest of a (possibly partial) set, 0 when none — the band's input", () => {
    expect(maxResidual({})).toBe(0); // a zero-equation subset → no band yet
    expect(maxResidual({ U: 1e-3 })).toBe(1e-3); // one reported equation
    expect(maxResidual({ U: 1e-4, p: 1e-2, k: 1e-6 })).toBe(1e-2); // the max, not the first
  });

  it("decollideEndLabels sorts top-to-bottom and pushes apart labels that would overlap", () => {
    const labels = {
      U: { x: 100, y: 50 },
      p: { x: 100, y: 55 }, // 5px below U (< default gap 11) → pushed to 50+11
      k: { x: 100, y: 5 },
      omega: null, // no line → dropped
    };
    const out = decollideEndLabels(labels);
    expect(out.map((l) => l.eq)).toEqual(["k", "U", "p"]); // top-to-bottom
    expect(out[0]?.y).toBe(5);
    expect(out[1]?.y).toBe(50);
    expect(out[2]?.y).toBe(61); // 50 + the 11px min gap
  });
});
