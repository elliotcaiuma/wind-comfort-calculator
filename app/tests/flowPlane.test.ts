import { describe, expect, it } from "vitest";
import type { BBox } from "../src/viewer/geometry";
import {
  planeLayer,
  planeToAxis,
  regionBox,
  resolvePlane,
  type GridBox,
} from "../src/ui/flowPlane";

describe("planeToAxis", () => {
  it("maps yz->0 (const x), xz->1 (const y), xy->2 (const z), 3d->null", () => {
    expect(planeToAxis("yz")).toBe(0);
    expect(planeToAxis("xz")).toBe(1);
    expect(planeToAxis("xy")).toBe(2);
    expect(planeToAxis("3d")).toBeNull();
  });
});

describe("resolvePlane", () => {
  it("returns null for 3D (position ignored)", () => {
    expect(resolvePlane("3d", 99)).toBeNull();
  });
  it("resolves a plane kind to its held axis + position", () => {
    expect(resolvePlane("xy", 25)).toEqual({ axis: 2, pos: 25 });
    expect(resolvePlane("yz", 3)).toEqual({ axis: 0, pos: 3 });
    expect(resolvePlane("xz", 7)).toEqual({ axis: 1, pos: 7 });
  });
});

describe("planeLayer: snap to the nearest voxel layer (the B2 fix)", () => {
  // the real tower cache: z origin 1.17, spacing 2.344, 64 layers (z 1.2..148.8)
  const tower: GridBox = {
    origin: [0, 0, 1.17],
    spacing: [2.396, 2.292, 2.344],
    dims: [96, 96, 64],
  };

  it("snaps a target between layers to the nearest layer", () => {
    // z=25 sits between the k=10 (24.61) and k=11 (26.95) layers -> k=10
    const l = planeLayer({ axis: 2, pos: 25 }, tower);
    expect(l.index).toBe(10);
    expect(l.pos).toBeCloseTo(1.17 + 10 * 2.344, 6);
  });

  it("clamps a target below the domain to the first layer", () => {
    const l = planeLayer({ axis: 2, pos: -100 }, tower);
    expect(l.index).toBe(0);
    expect(l.pos).toBeCloseTo(1.17, 6);
  });

  it("clamps a target above the domain to the last layer", () => {
    const l = planeLayer({ axis: 2, pos: 1000 }, tower);
    expect(l.index).toBe(63);
    expect(l.pos).toBeCloseTo(1.17 + 63 * 2.344, 6);
  });

  it("snaps on the x axis too (yz plane)", () => {
    const grid: GridBox = { origin: [10, 0, 0], spacing: [2, 2, 2], dims: [20, 20, 20] };
    // x=16 is exactly the i=3 layer (10 + 3*2)
    expect(planeLayer({ axis: 0, pos: 16 }, grid)).toEqual({ index: 3, pos: 16 });
  });
});

describe("regionBox: building bbox grown x1.5 + 10 m, clipped to the domain", () => {
  const bbox: BBox = { min: [-15, -10, 0], max: [15, 10, 50] }; // 30x20x50, z 0..50
  // a domain far larger than the growth on x/y but whose floor is at z=0
  const grid: GridBox = {
    origin: [-100, -100, 0],
    spacing: [1, 1, 1],
    dims: [200, 200, 200],
  };

  it("grows each axis by extent*1.5 + 10, centred on the bbox", () => {
    const r = regionBox(bbox, grid);
    // x: 30*1.5+10=55 -> half 27.5 -> [-27.5, 27.5]
    expect(r.min[0]).toBeCloseTo(-27.5, 6);
    expect(r.max[0]).toBeCloseTo(27.5, 6);
    // y: 20*1.5+10=40 -> half 20 -> [-20, 20]
    expect(r.min[1]).toBeCloseTo(-20, 6);
    expect(r.max[1]).toBeCloseTo(20, 6);
    // z: 50*1.5+10=85 -> half 42.5, centred 25 -> [-17.5, 67.5], clipped to z>=0
    expect(r.min[2]).toBeCloseTo(0, 6);
    expect(r.max[2]).toBeCloseTo(67.5, 6);
  });

  it("honours the factor/margin overrides", () => {
    const r = regionBox(bbox, grid, 1.0, 0); // no growth: just the bbox, clipped to z>=0
    expect(r.min[0]).toBeCloseTo(-15, 6);
    expect(r.max[0]).toBeCloseTo(15, 6);
    expect(r.min[2]).toBeCloseTo(0, 6);
    expect(r.max[2]).toBeCloseTo(50, 6);
  });
});
