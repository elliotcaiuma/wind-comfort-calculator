import { describe, expect, it } from "vitest";
import {
  defaultFlow,
  planeToAxis,
  quiverStep,
  seedCount,
} from "../src/ui/flowConfig";
import { planeToAxis as flowPlaneAxis } from "../src/ui/flowPlane";

describe("seedCount: density 0..1 -> streamline seeds", () => {
  it("spans 4..20 and is monotonic non-decreasing", () => {
    expect(seedCount(0)).toBe(4);
    expect(seedCount(1)).toBe(20);
    expect(seedCount(0.5)).toBe(12);
    let prev = -1;
    for (let d = 0; d <= 1.0001; d += 0.1) {
      const n = seedCount(d);
      expect(n).toBeGreaterThanOrEqual(prev);
      prev = n;
    }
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
  it("opens on full 3D at density 0.4, unit vector scale, and a placeholder position", () => {
    expect(defaultFlow()).toEqual({
      plane: "3d",
      density: 0.4,
      vectorScale: 1.0,
      position: 0,
    });
  });
});
