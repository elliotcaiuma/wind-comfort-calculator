import { describe, expect, it } from "vitest";
import {
  axisSeedPlane,
  bboxCenter,
  foamToThree,
  growAxis,
  inRegion,
  type BBox,
  type GridBox,
} from "../src/viewer/geometry";

const eq = (a: number[], b: number[]) =>
  a.forEach((v, i) => expect(v).toBeCloseTo(b[i]!, 12)); // toBeCloseTo: -0 == 0

describe("foamToThree: (x, y, z)_foam -> (x, z, -y)_three", () => {
  it("maps the basis", () => {
    eq(foamToThree([1, 0, 0]), [1, 0, 0]);
    eq(foamToThree([0, 1, 0]), [0, 0, -1]);
    eq(foamToThree([0, 0, 1]), [0, 1, 0]); // up stays up
  });

  it("is a proper rotation (det +1): preserves length, dot products, handedness", () => {
    const a: [number, number, number] = [3, -4, 12];
    const b: [number, number, number] = [0, 1, 0];
    const w = foamToThree(a);
    const u = foamToThree(b);
    expect(Math.hypot(w[0], w[1], w[2])).toBeCloseTo(
      Math.hypot(a[0], a[1], a[2]),
      10
    );
    const dot = (p: number[], q: number[]) => p[0]! * q[0]! + p[1]! * q[1]! + p[2]! * q[2]!;
    expect(dot(w, u)).toBeCloseTo(dot(a, b), 10);
    // det = +1: the image of e1 x e2 equals the image of e3
    const cross = (p: number[], q: number[]): number[] => [
      p[1]! * q[2]! - p[2]! * q[1]!,
      p[2]! * q[0]! - p[0]! * q[2]!,
      p[0]! * q[1]! - p[1]! * q[0]!,
    ];
    const e1 = foamToThree([1, 0, 0]);
    const e2 = foamToThree([0, 1, 0]);
    const e3 = foamToThree([0, 0, 1]);
    eq(cross(e1, e2), e3);
  });

  it("az=270 freestream (0,-1,0)_foam -> (0,0,1)_three", () => {
    eq(foamToThree([0, -1, 0]), [0, 0, 1]);
  });
});

describe("axisSeedPlane: seeds an axis-aligned plane through the bbox center", () => {
  // tower-like bbox (30×40×50, base z=0) centred at (0,0,25); domain 2 m spacing
  const bbox: BBox = { min: [-10, -20, 0], max: [10, 20, 50] };
  const grid = {
    origin: [-60, -60, 0] as [number, number, number],
    spacing: [2, 2, 2] as [number, number, number],
    dims: [60, 60, 30] as [number, number, number],
  };

  it("returns n² seeds on the constant-coordinate plane (axis 2 = XY)", () => {
    const seeds = axisSeedPlane(2, bbox, grid, 5);
    expect(seeds.length).toBe(25);
    for (const s of seeds) expect(s[2]).toBeCloseTo(25, 12); // z = bbox mid-height
  });

  it("spans the in-plane axes and is clipped to the domain (axis 2)", () => {
    const seeds = axisSeedPlane(2, bbox, grid, 3);
    // x extent 20 → half 20 → {-20,0,20}; y extent 40 → half 35 → {-35,0,35}
    const xs = seeds.map((s) => s[0]!).sort((a, b) => a - b);
    const ys = seeds.map((s) => s[1]!).sort((a, b) => a - b);
    expect([Math.min(...xs), Math.max(...xs)]).toEqual([-20, 20]);
    expect([Math.min(...ys), Math.max(...ys)]).toEqual([-35, 35]);
    for (const s of seeds) expect(s[2]).toBeCloseTo(25, 12);
  });

  it("axis 0 (YZ) holds x constant and spans y/z (z clipped to the domain)", () => {
    const seeds = axisSeedPlane(0, bbox, grid, 3);
    for (const s of seeds) expect(s[0]).toBeCloseTo(0, 12);
    const zs = seeds.map((s) => s[2]!);
    expect(Math.min(...zs)).toBeGreaterThanOrEqual(0); // clipped to the domain floor
    expect(Math.max(...zs)).toBeLessThanOrEqual(58);
  });

  it("n=1 degenerates to the single center seed; n=0 returns none", () => {
    expect(axisSeedPlane(2, bbox, grid, 1)).toEqual([[0, 0, 25]]);
    expect(axisSeedPlane(2, bbox, grid, 0)).toEqual([]);
  });

  it("n=1 honours the swept position (not just the centre), like the n>=2 path", () => {
    expect(axisSeedPlane(2, bbox, grid, 1, { position: 10 })).toEqual([[0, 0, 10]]);
  });

  it("opts.position overrides the held coordinate (the sweep); default centres", () => {
    const swept = axisSeedPlane(2, bbox, grid, 3, { position: 10 });
    for (const s of swept) expect(s[2]).toBeCloseTo(10, 12);
    const def = axisSeedPlane(2, bbox, grid, 3);
    for (const s of def) expect(s[2]).toBeCloseTo(25, 12);
  });

  it("opts.region spans the region's in-plane extent (not the grown footprint)", () => {
    // axis 2 (XY): in-plane axes are x (a=0) and y (b=1); held axis z = centre 25.
    // region x ∈ [-30,20], y ∈ [-10,15] -> the seeds span exactly that, unlike
    // the grown footprint (x ∈ [-20,20]) that no-region uses.
    const region: BBox = { min: [-30, -10, 5], max: [20, 15, 40] };
    const seeds = axisSeedPlane(2, bbox, grid, 5, { region });
    const xs = seeds.map((s) => s[0]!).sort((a, b) => a - b);
    const ys = seeds.map((s) => s[1]!).sort((a, b) => a - b);
    expect([Math.min(...xs), Math.max(...xs)]).toEqual([-30, 20]);
    expect([Math.min(...ys), Math.max(...ys)]).toEqual([-10, 15]);
    for (const s of seeds) expect(s[2]).toBeCloseTo(25, 12); // held axis still centred
  });

  it("opts.region is clipped to the domain when it would run past it", () => {
    // a region wider than the domain -> the span clamps to the domain bounds
    const region: BBox = { min: [-200, -200, 0], max: [200, 200, 100] };
    const seeds = axisSeedPlane(2, bbox, grid, 3, { region });
    const xs = seeds.map((s) => s[0]!).sort((a, b) => a - b);
    const ys = seeds.map((s) => s[1]!).sort((a, b) => a - b);
    expect([Math.min(...xs), Math.max(...xs)]).toEqual([-60, 58]);
    expect([Math.min(...ys), Math.max(...ys)]).toEqual([-60, 58]);
  });
});

describe("inRegion: inclusive box membership (the seed filter)", () => {
  const box: BBox = { min: [0, 0, 0], max: [10, 10, 10] };

  it("true strictly inside; true on a boundary face/corner", () => {
    expect(inRegion([5, 5, 5], box)).toBe(true);
    expect(inRegion([0, 5, 5], box)).toBe(true); // min face
    expect(inRegion([10, 10, 10], box)).toBe(true); // max corner
  });

  it("false just outside on any axis", () => {
    expect(inRegion([10.5, 5, 5], box)).toBe(false);
    expect(inRegion([-0.5, 5, 5], box)).toBe(false);
    expect(inRegion([5, 5, 11], box)).toBe(false);
  });
});

describe("bboxCenter: the midpoint of a box's min/max", () => {
  it("is the per-axis mid", () => {
    const bbox: BBox = { min: [-15, -10, 0], max: [15, 10, 50] };
    eq(bboxCenter(bbox), [0, 0, 25]);
  });

  it("handles a non-origin-centred, non-symmetric box", () => {
    const bbox: BBox = { min: [1, 2, 3], max: [9, 10, 11] };
    eq(bboxCenter(bbox), [5, 6, 7]);
  });
});

describe("growAxis", () => {
  it("degenerate clip (<2 m span) re-centres on the clipped mid and may overhang a bound", () => {
    const g: GridBox = { origin: [0, 0, 0], spacing: [1, 1, 1], dims: [5, 5, 5] }; // z 0..4
    const sliver: BBox = { min: [0, 0, 3], max: [0, 0, 4] }; // 1 m tall, at the z top
    const [lo, hi] = growAxis(sliver, g, 2, 1.0, 0);
    // clipped to [2.5, 4] (span 1.5 < 2) -> re-centred on mid 3.25 to [2.25, 4.25];
    // hi overhangs the domain top (4) by 0.25 — the documented degenerate behaviour
    // that the shared regionBox / axisSeedPlane seam relies on.
    expect(lo).toBeCloseTo(2.25, 6);
    expect(hi).toBeCloseTo(4.25, 6);
  });
});
