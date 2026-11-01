import { describe, expect, it } from "vitest";
import type { GridInfo, Vec3 } from "../src/data/cases";
import {
  catmullRomPoint,
  flowDirection,
  integrateStreamline,
  makeSeedPlane,
  sampleField,
  seedPlaneForBuilding,
  type BBox,
  type UniformField,
} from "../src/viewer/geometry";

const eq = (a: number[], b: number[]) =>
  a.forEach((v, i) => expect(v).toBeCloseTo(b[i]!, 12)); // toBeCloseTo: -0 == 0

/** Build a UniformField by evaluating `fn` at every voxel center
 *  (origin + i*spacing; origin is the first center), x-fastest flat layout. */
function makeField(
  dims: [number, number, number],
  spacing: Vec3,
  fn: (x: number, y: number, z: number) => number[],
  channels: number
): UniformField {
  const [nx, ny, nz] = dims;
  const values = new Float32Array(nx * ny * nz * channels);
  for (let k = 0; k < nz; k++)
    for (let j = 0; j < ny; j++)
      for (let i = 0; i < nx; i++) {
        const v = fn(
          i * spacing[0]!,
          j * spacing[1]!,
          k * spacing[2]!
        );
        values.set(v, ((k * ny + j) * nx + i) * channels);
      }
  return { origin: [0, 0, 0], spacing, dims, values, channels };
}

describe("flowDirection: d = (cosφ·cosθ, cosφ·sinθ, sinφ) in FOAM coords", () => {
  it("az=270 el=0 -> (0,-1,0)", () => eq(flowDirection(270, 0), [0, -1, 0]));
  it("az=0 el=0 -> (1,0,0)", () => eq(flowDirection(0, 0), [1, 0, 0]));
  it("el=90 -> (0,0,1)", () => eq(flowDirection(90, 90), [0, 0, 1]));
  it("az=90 el=45 -> (0, .7071, .7071)", () =>
    eq(flowDirection(90, 45), [0, Math.SQRT1_2, Math.SQRT1_2]));
});

describe("sampleField (trilinear on uniform grid, x-fastest)", () => {
  const lin = makeField(
    [2, 2, 2],
    [1, 1, 1],
    (x, y, z) => [100 * x + 10 * y + z],
    1
  );

  it("returns the exact value at a voxel center", () => {
    eq(sampleField(lin, [1.0, 1.0, 1.0])!, [111]); // i=j=k=1 center
  });

  it("is exact for a linear field at the 8-voxel midpoint", () => {
    eq(sampleField(lin, [0.5, 0.5, 0.5])!, [55.5]); // midpoint of [0,1]^3
  });

  it("returns null outside the sampleable region (center box)", () => {
    expect(sampleField(lin, [-0.51, 0.5, 0.5])).toBeNull();
    expect(sampleField(lin, [2.01, 0.5, 0.5])).toBeNull();
    expect(sampleField(lin, [0.5, 0.5, -0.51])).toBeNull();
  });

  it("interpolates a vector field (channels=3)", () => {
    const rot = makeField([2, 2, 2], [1, 1, 1], (x, y) => [y, -x, 0], 3);
    const v = sampleField(rot, [0.5, 0.5, 0.5])!;
    expect(v).toHaveLength(3);
    eq(v, [0.5, -0.5, 0]);
  });

  // asymmetric dims + per-axis variation: catches x/y/z stride mix-ups
  // (symmetric nx==ny grids and z-constant fields hide them). Point is
  // strictly inside the center region (u in [0, n-1] per axis) so no
  // edge-band clamping interferes.
  it("trilinear is exact for the identity field on asymmetric dims", () => {
    const id = makeField([3, 2, 4], [1, 1, 1], (x, y, z) => [x, y, z], 3);
    const p: Vec3 = [1.25, 0.75, 2.25];
    eq(sampleField(id, p)!, p);
  });

  it("clamps to the nearest center in the half-voxel edge band", () => {
    const id = makeField([3, 2, 4], [1, 1, 1], (x, y, z) => [x, y, z], 3);
    // x in the lower band (u=-0.25 < 0), y in the upper band (u=1.25 > ny-1=1)
    eq(sampleField(id, [-0.25, 1.25, 2.5])!, [0, 1, 2.5]);
  });
});

describe("makeSeedPlane: seed grid on the plane ⊥ d at a target spacing", () => {
  const d: Vec3 = [0, -1, 0]; // az=270
  const pts = makeSeedPlane(d, [0, 0, 0], [40, 50], 10);

  it("has na×nb points (from the spacing), all on the plane through the center", () => {
    expect(pts.length).toBe(5 * 6); // 40 m / 10 m -> 5, 50 m / 10 m -> 6
    for (const p of pts) expect(p[0]! * d[0]! + p[1]! * d[1]! + p[2]! * d[2]!).toBeCloseTo(0, 12);
  });

  it("corners span center ± half-range along the orthonormal basis", () => {
    // d=(0,-1,0): basis u=(1,0,0), v=(0,0,1)
    eq(pts[0]!, [-20, 0, -25]);
    eq(pts[4]!, [20, 0, -25]);
    eq(pts[29]!, [20, 0, 25]);
    eq(pts[25]!, [-20, 0, 25]);
  });

  it("a sub-spacing range keeps the single center seed (no NaN from i/(n-1))", () => {
    const one = makeSeedPlane(d, [2, 3, 4], [4, 4], 10);
    expect(one).toHaveLength(1);
    eq(one[0]!, [2, 3, 4]);
  });
});

describe("integrateStreamline (RK2 midpoint, arc-length steps)", () => {
  const U = makeField([20, 20, 20], [1, 1, 1], () => [0, -2, 0], 3);

  it("traces a straight line in a uniform field, out of domain to stop", () => {
    const sl = integrateStreamline(U, [10, 10, 10], { step: 0.5 });
    expect(sl.points.length).toBeGreaterThan(1);
    sl.points.forEach((p, i) => {
      expect(p[0]!).toBeCloseTo(10, 12);
      expect(p[2]!).toBeCloseTo(10, 12);
      expect(p[1]!).toBeCloseTo(10 - 0.5 * i, 12);
    });
    for (const s of sl.speeds) expect(s).toBeCloseTo(2, 12);
  });

  it("records a unit direction at each point (dirs parallel to points)", () => {
    const sl = integrateStreamline(U, [10, 10, 10], { step: 0.5 });
    expect(sl.dirs.length).toBe(sl.points.length);
    for (const d of sl.dirs) {
      // uniform (0,-2,0) field → every unit direction is (0,-1,0)
      eq(d, [0, -1, 0]);
    }
  });

  it("marks an out-of-domain seed with a zero direction (points, speeds, dirs stay parallel)", () => {
    const sl = integrateStreamline(U, [1000, 1000, 1000]); // far outside the box
    expect(sl.points).toHaveLength(1);
    expect(sl.dirs).toHaveLength(1);
    eq(sl.dirs[0]!, [0, 0, 0]);
  });

  it("stops immediately when the seed is below minSpeed", () => {
    const slow = makeField([4, 4, 4], [1, 1, 1], () => [0.05, 0, 0], 3);
    const sl = integrateStreamline(slow, [2, 2, 2]);
    expect(sl.points).toHaveLength(1);
    expect(sl.speeds[0]!).toBeCloseTo(0.05, 7); // f32 field storage
  });

  it("honors maxSteps", () => {
    const f = makeField([40, 40, 40], [1, 1, 1], () => [1, 0, 0], 3);
    const sl = integrateStreamline(f, [5, 20, 20], { maxSteps: 7 });
    expect(sl.points).toHaveLength(8); // seed + 7 steps
  });

  it("stops without appending a point that would enter solid (building bbox)", () => {
    // uniform -y flow; the path from (10, 15, 10) in steps of 0.5 hits the
    // y=6 face of the box exactly at step 18
    const box: BBox = { min: [9, 2, 9], max: [11, 6, 11] };
    const sl = integrateStreamline(U, [10, 15, 10], { step: 0.5, solid: box });
    const last = sl.points[sl.points.length - 1]!;
    expect(last[1]!).toBeCloseTo(6.0, 12); // ends AT the face, not past it
    expect(sl.points.length).toBe(19); // seed + 18 steps
    const inside = (p: Vec3) =>
      p[0]! > box.min[0]! && p[0]! < box.max[0]! &&
      p[1]! > box.min[1]! && p[1]! < box.max[1]! &&
      p[2]! > box.min[2]! && p[2]! < box.max[2]!;
    expect(sl.points.some(inside)).toBe(false);
    // without solid the same path keeps going through the box
    const free = integrateStreamline(U, [10, 15, 10], { step: 0.5 });
    expect(free.points.length).toBeGreaterThan(19);
    expect(free.points.some(inside)).toBe(true);
  });

  it("stops when the path would leave the region (the ROI edge, D2)", () => {
    // uniform -y flow; the region's y starts at 5, so the path from (10,15,10)
    // in 0.5 m steps ends exactly at the y=5 box face (step 20), not past it.
    const region: BBox = { min: [0, 5, 0], max: [20, 20, 20] };
    const sl = integrateStreamline(U, [10, 15, 10], { step: 0.5, region });
    const last = sl.points[sl.points.length - 1]!;
    expect(last[1]!).toBeCloseTo(5.0, 12); // ends AT the region face
    expect(sl.points.length).toBe(21); // seed + 20 steps
    expect(sl.points.every((p) => p[1]! >= 5)).toBe(true);
    // without the region the same path keeps flowing past the box edge
    const free = integrateStreamline(U, [10, 15, 10], { step: 0.5 });
    expect(free.points.length).toBeGreaterThan(21);
    expect(free.points.some((p) => p[1]! < 5)).toBe(true);
  });

  it("is second-order accurate on a turning field (RK2, not Euler)", () => {
    // U = (1, x, 0): direction turns with x. Arc-length ODE:
    //   x' = 1/√(1+x²), y' = x/√(1+x²)  =>  dy/dx = x  =>  y(x) = (x² − x₀²)/2
    const x0 = 0.5; // an interior sample point (centers are at x=0,1,…)
    const big = makeField([80, 80, 80], [1, 1, 1], (x) => [1, x, 0], 3);
    const exact = (x: number) => (x * x - x0 * x0) / 2;
    // same arc length (4 m): 8 steps of 0.5 vs 16 steps of 0.25 —
    // error ratio ≈ 4 for RK2, ≈ 2 for Euler
    const a = integrateStreamline(big, [x0, 0, 40], { step: 0.5, maxSteps: 8 });
    const b = integrateStreamline(big, [x0, 0, 40], { step: 0.25, maxSteps: 16 });
    const pa = a.points[a.points.length - 1]!;
    const pb = b.points[b.points.length - 1]!;
    const eA = Math.abs(pa[1]! - exact(pa[0]!));
    const eB = Math.abs(pb[1]! - exact(pb[0]!));
    const ratio = eA / eB;
    expect(ratio).toBeGreaterThan(2.5);
    expect(ratio).toBeLessThan(5.5);
  });
});

describe("seedPlaneForBuilding", () => {
  const tower: BBox = { min: [-15, -10, 0], max: [15, 10, 50] };
  const grid: GridInfo = {
    origin: [-115, -110, 0],
    spacing: [2, 2, 2],
    dims: [115, 110, 75],
  };

  it("seeds the plane 30 m upstream at the target spacing, clipped to the domain", () => {
    const seeds = seedPlaneForBuilding([0, -1, 0], tower, grid, 10);
    expect(seeds.length).toBe(7 * 8); // 55 m / 10 m -> 7, 67.5 m / 10 m -> 8
    for (const p of seeds) expect(p[1]!).toBeCloseTo(30, 10); // y = center+30
    const xs = seeds.map((p) => p[0]!);
    const zs = seeds.map((p) => p[2]!);
    expect(Math.min(...xs)).toBeLessThan(-15); // wider than the building
    expect(Math.max(...xs)).toBeGreaterThan(15);
    expect(Math.min(...zs)).toBeGreaterThanOrEqual(0); // ground clip
    expect(Math.max(...zs)).toBeGreaterThan(50); // above the roof
  });
});

describe("catmullRomPoint (uniform Catmull-Rom, t between p1 and p2)", () => {
  it("t=0 → p1, t=1 → p2", () => {
    const p0: Vec3 = [0, 0, 0],
      p1: Vec3 = [1, 0, 0],
      p2: Vec3 = [2, 0, 0],
      p3: Vec3 = [3, 0, 0];
    eq(catmullRomPoint(p0, p1, p2, p3, 0), [1, 0, 0]);
    eq(catmullRomPoint(p0, p1, p2, p3, 1), [2, 0, 0]);
  });

  it("is the straight segment for four collinear, equally-spaced points", () => {
    const p0: Vec3 = [0, 0, 0],
      p1: Vec3 = [1, 1, 0],
      p2: Vec3 = [2, 2, 0],
      p3: Vec3 = [3, 3, 0];
    eq(catmullRomPoint(p0, p1, p2, p3, 0.5), [1.5, 1.5, 0]); // midpoint
  });
});
