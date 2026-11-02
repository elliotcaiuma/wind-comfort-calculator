import { describe, expect, it } from "vitest";
import {
  customPlane,
  defaultFlow,
  planeEquation,
  planeToAxis,
  quiverStep,
  seedSpacing,
} from "../src/ui/flowConfig";
import { planeToAxis as flowPlaneAxis, resolveFlowPlane } from "../src/ui/flowPlane";

describe("seedSpacing: density 0..1 -> metres between seeds", () => {
  it("spans 16..4 m and is monotonic non-increasing (denser = tighter)", () => {
    expect(seedSpacing(0)).toBe(16);
    expect(seedSpacing(1)).toBe(4);
    expect(seedSpacing(0.5)).toBe(10);
    let prev = Infinity;
    for (let d = 0; d <= 1.0001; d += 0.1) {
      const s = seedSpacing(d);
      expect(s).toBeLessThanOrEqual(prev);
      prev = s;
    }
  });
  it("always returns a positive spacing", () => {
    expect(seedSpacing(0)).toBeGreaterThan(0);
    expect(seedSpacing(1)).toBeGreaterThan(0);
  });
});

describe("quiverStep: density 0..1 -> subsample step", () => {
  it("spans 10..2 (more dense = smaller step)", () => {
    expect(quiverStep(0)).toBe(10);
    expect(quiverStep(1)).toBe(2);
    expect(quiverStep(0.5)).toBe(6);
  });
  it("clamps to a minimum step of 2 for density ≥ 1", () => {
    expect(quiverStep(1.5)).toBe(2);
    expect(quiverStep(2)).toBe(2);
  });
});

describe("planeToAxis re-export", () => {
  it("re-exports the flowPlane mapping (wiring check; the mapping is tested in flowPlane.test.ts)", () => {
    expect(planeToAxis).toBe(flowPlaneAxis);
  });
});

describe("defaultFlow", () => {
  it("opens on full 3D at density 0.4, unit vector scale, placeholder position, pinned", () => {
    expect(defaultFlow()).toEqual({
      plane: "3d",
      density: 0.4,
      vectorScale: 1.0,
      position: 0,
      pinToPlane: true,
      ...customPlane(), // the inert self-defined plane defaults ride along
    });
  });
});

describe("customPlane: the self-defined plane default", () => {
  it("is a vertical YZ plane (normal +x) through the building centre", () => {
    expect(customPlane()).toEqual({ normal: [1, 0, 0], offset: 0 });
  });
});

describe("planeEquation: the self-defined plane's Hessian-normal equation", () => {
  it("turns a unit normal + offset into a·x + b·y + c·z = d", () => {
    // normal +z (horizontal plane), offset 15 from a centre at z=10 → z = 25.
    const eq = planeEquation([0, 0, 1], 15, [40, 20, 10]);
    expect(eq.a).toBeCloseTo(0, 12);
    expect(eq.b).toBeCloseTo(0, 12);
    expect(eq.c).toBeCloseTo(1, 12);
    expect(eq.d).toBeCloseTo(25, 9);
  });

  it("round-trips a slanted normal", () => {
    const n = 1 / Math.sqrt(2);
    const eq = planeEquation([n, 0, n], 0, [0, 0, 0]);
    // plane through the origin: x/√2 + z/√2 = 0 → d = 0.
    expect(eq.d).toBeCloseTo(0, 12);
    expect(eq.a).toBeCloseTo(n, 12);
    expect(eq.c).toBeCloseTo(n, 12);
  });
});

describe("resolveFlowPlane: the canonical plane for every kind", () => {
  const center = [40, 20, 10] as [number, number, number];

  it("3d → null (no plane)", () => {
    expect(resolveFlowPlane("3d", 0, [1, 0, 0], 0, center)).toBeNull();
  });

  it("an axis-aligned kind maps to normal = ±axis through the held coordinate", () => {
    // xy = constant z at 25 → normal +z, point z = 25 (anchor at centre + offset·n).
    const p = resolveFlowPlane("xy", 25, [1, 0, 0], 0, center)!;
    expect(p.normal).toEqual([0, 0, 1]);
    expect(p.point[2]!).toBeCloseTo(25, 9);
  });

  it("custom uses its normal + offset from the building centre", () => {
    const p = resolveFlowPlane("custom", 0, [0, 0, 1], 15, center)!;
    expect(p.normal).toEqual([0, 0, 1]);
    expect(p.point[2]!).toBeCloseTo(25, 9); // centre z 10 + 15
  });
});
