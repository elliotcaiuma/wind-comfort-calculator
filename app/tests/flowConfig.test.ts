import { describe, expect, it } from "vitest";
import {
  defaultFlow,
  planeToAxis,
  quiverStep,
  seedSpacing,
} from "../src/ui/flowConfig";
import { planeToAxis as flowPlaneAxis } from "../src/ui/flowPlane";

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
    });
  });
});
