import { describe, expect, it } from "vitest";
import {
  customPlane,
  defaultFlow,
  particleCount,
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
  it("scales with the object (the displayScale factor): a 2 m object gets 1/21 the tower spacing", () => {
    // tower-tuned 16..4 m × scale — the default (scale 1) is the old value
    expect(seedSpacing(0.4)).toBeCloseTo(seedSpacing(0.4, 1), 12);
    expect(seedSpacing(0.4, 2 / 42)).toBeCloseTo(11.2 * (2 / 42), 12);
    expect(seedSpacing(0, 0.5)).toBeCloseTo(8, 12);
    expect(seedSpacing(1, 0.5)).toBeCloseTo(2, 12);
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

describe("particleCount: particle density 0..1 -> dust count", () => {
  it("spans 800..2200 and is monotonic non-decreasing (denser = more dust)", () => {
    expect(particleCount(0)).toBe(800);
    expect(particleCount(1)).toBe(2200);
    expect(particleCount(0.4)).toBe(1360); // the C4 default
    let prev = -Infinity;
    for (let d = 0; d <= 1.0001; d += 0.1) {
      const n = particleCount(d);
      expect(n).toBeGreaterThanOrEqual(prev);
      prev = n;
    }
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
      contour: false,
      particles: false,
      particleSize: 2,
      particleSpeed: 1,
      particleDensity: 0.4,
      ...customPlane(), // the inert self-defined plane defaults ride along
    });
  });
});

describe("customPlane: the self-defined plane default", () => {
  it("is a vertical YZ plane (normal +x) through the building centre", () => {
    expect(customPlane()).toEqual({ normal: [1, 0, 0], offset: 0 });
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
