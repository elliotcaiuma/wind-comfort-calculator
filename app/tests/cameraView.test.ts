import { describe, it, expect } from "vitest";
import {
  DEFAULT_VIEW_DIR,
  DEFAULT_VIEW_SPAN,
  REFRAME_REL_TOL,
  defaultView,
  shouldReframe,
} from "../src/viewer/cameraView";

// Tower (30×20×50 m, base at z=0, origin-centred x/y): the reference building.
const tower = { min: [-15, -10, 0] as [number, number, number], max: [15, 10, 50] as [number, number, number] };
// A 2 m grounded sphere (maxDim 2, centre (0,0,1)) — the slow-solve test object.
const sphere = { min: [-1, -1, 0] as [number, number, number], max: [1, 1, 2] as [number, number, number] };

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

describe("shouldReframe (re-frame the camera when the OBJECT changed, not on condition switches)", () => {
  it("first load of a session (no bbox framed yet) always frames", () => {
    expect(shouldReframe(null, tower)).toBe(true);
    expect(shouldReframe(null, sphere)).toBe(true);
  });
  it("the SAME object reloaded (speed/θ/φ switch — identical placed bbox) keeps the orbit", () => {
    expect(shouldReframe(tower, tower)).toBe(false);
    // a fresh parse of the same object yields an equal-valued bbox
    expect(shouldReframe(tower, { min: [...tower.min], max: [...tower.max] })).toBe(false);
  });
  it("sub-tolerance bbox drift (a facade variant of the same building) keeps the orbit", () => {
    // balconies sticking ~2 m off a 50 m-tall tower = 4 % of maxDim < 10 %
    const facaded = { min: [-15.5, -10.5, 0] as [number, number, number], max: [15.5, 10.5, 50] as [number, number, number] };
    expect(shouldReframe(tower, facaded)).toBe(false);
  });
  it("a different object (big → small) re-frames", () => {
    expect(shouldReframe(tower, sphere)).toBe(true);
  });
  it("a different object (small → big, the reported case) re-frames — tolerance is symmetric", () => {
    expect(shouldReframe(sphere, tower)).toBe(true);
  });
  it("a rescaled re-solve (same shape, 15 % bigger) re-frames", () => {
    const bigger = { min: [-17, -11.5, 0] as [number, number, number], max: [17, 11.5, 57.5] as [number, number, number] };
    // maxDim 50 → 57.5: |Δ| = 7.5 vs tolerance 0.1 × 57.5 = 5.75 → reframe
    expect(shouldReframe(tower, bigger)).toBe(true);
    // 5 % bigger (maxDim 50 → 52.5, |Δ| = 2.5 < 0.1 × 52.5 = 5.25) stays
    const slight = { min: [-16.5, -11, 0] as [number, number, number], max: [16.5, 11, 52.5] as [number, number, number] };
    expect(shouldReframe(tower, slight)).toBe(false);
  });
  it("the same object at a different float/ground position (centre moved) re-frames", () => {
    // the 2 m box lifted 8 m: centre z 1 → 9, Δ = 8 ≫ 0.1 × 2
    const lifted = { min: [0, 0, 8] as [number, number, number], max: [2, 2, 10] as [number, number, number] };
    const seated = { min: [0, 0, 0] as [number, number, number], max: [2, 2, 2] as [number, number, number] };
    expect(shouldReframe(seated, lifted)).toBe(true);
  });
  it("a sub-tolerance centre drift (1 % of maxDim) keeps the orbit", () => {
    const nudged = { min: [-15, -10, 0.5] as [number, number, number], max: [15, 10, 50.5] as [number, number, number] };
    // centre z 25 → 25.25, Δ = 0.25 < 0.1 × 50 (tolerance on the larger maxDim)
    expect(shouldReframe(tower, nudged)).toBe(false);
  });
  it("REFRAME_REL_TOL is a modest relative tolerance (5–25 %)", () => {
    expect(REFRAME_REL_TOL).toBeGreaterThan(0.05);
    expect(REFRAME_REL_TOL).toBeLessThan(0.25);
  });
});
