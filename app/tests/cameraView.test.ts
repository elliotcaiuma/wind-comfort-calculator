import { describe, it, expect } from "vitest";
import {
  DEFAULT_VIEW_DIR,
  DEFAULT_VIEW_SPAN,
  defaultView,
} from "../src/viewer/cameraView";

// Tower (30×20×50 m, base at z=0, origin-centred x/y): the reference building.
const tower = { min: [-15, -10, 0] as [number, number, number], max: [15, 10, 50] as [number, number, number] };

describe("defaultView (geometry-driven default camera framing, Phase 1.12 S3)", () => {
  it("frames the tower: target = foamToThree(centre (0,0,25)) = (0,25,0)", () => {
    const t = defaultView(tower).target;
    // component-wise: foamToThree's -v[1] yields -0 for the tower, which toEqual
    // treats as distinct from 0.
    expect(t[0]!).toBeCloseTo(0, 5);
    expect(t[1]!).toBeCloseTo(25, 5);
    expect(t[2]!).toBeCloseTo(0, 5);
  });
  it("tower distance = 4.5 × 50 m (the tower's largest dim) = 225", () => {
    expect(defaultView(tower).distance).toBe(DEFAULT_VIEW_SPAN * 50);
    expect(defaultView(tower).distance).toBe(225);
  });
  it("distance scales with the building's LARGEST dimension (a 100 m tower)", () => {
    const tall = { min: [-30, -20, 0] as [number, number, number], max: [30, 20, 100] as [number, number, number] };
    expect(defaultView(tall).distance).toBe(DEFAULT_VIEW_SPAN * 100);
  });
  it("frames a floating (off-centre, in-air) building at ITS centre", () => {
    const float = { min: [10, 20, 40] as [number, number, number], max: [40, 30, 90] as [number, number, number] };
    const v = defaultView(float);
    // centre (25,25,65) -> foamToThree = [25, 65, -25]
    expect(v.target).toEqual([25, 65, -25]);
    // largest dim is z (90-40=50)
    expect(v.distance).toBe(DEFAULT_VIEW_SPAN * 50);
  });
  it("uses the largest of the three dims, not just height (a wide, low slab)", () => {
    const wide = { min: [0, 0, 0] as [number, number, number], max: [80, 10, 20] as [number, number, number] };
    expect(defaultView(wide).distance).toBe(DEFAULT_VIEW_SPAN * 80);
  });
  it("DEFAULT_VIEW_DIR is a unit vector", () => {
    const n = Math.hypot(DEFAULT_VIEW_DIR[0]!, DEFAULT_VIEW_DIR[1]!, DEFAULT_VIEW_DIR[2]!);
    expect(n).toBeCloseTo(1, 5);
  });
  it("DEFAULT_VIEW_DIR is a 3/4 view (positive x, y and z — above and in front)", () => {
    expect(DEFAULT_VIEW_DIR[0]!).toBeGreaterThan(0);
    expect(DEFAULT_VIEW_DIR[1]!).toBeGreaterThan(0);
    expect(DEFAULT_VIEW_DIR[2]!).toBeGreaterThan(0);
  });
});
