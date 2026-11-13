import { describe, expect, it } from "vitest";
import type { BBox, UniformField } from "../src/viewer/geometry";
import {
  planeQuiverSamples,
  quiverArrowLength,
  quiverSamples,
} from "../src/viewer/vectors";

describe("quiverArrowLength: speed-proportional, capped at 1.5×U∞, object-scaled", () => {
  it("is min(|U|·lenScale, 1.5·U∞·lenScale) at the tower scale", () => {
    expect(quiverArrowLength(10, 10, 1)).toBeCloseTo(10, 12);
    expect(quiverArrowLength(5, 10, 1)).toBeCloseTo(5, 12);
    // over-speed caps at 1.5× the freestream
    expect(quiverArrowLength(20, 10, 1)).toBeCloseTo(15, 12);
    // the Vector slider (lenScale) multiplies both the length and the cap
    expect(quiverArrowLength(10, 10, 2)).toBeCloseTo(20, 12);
    expect(quiverArrowLength(20, 10, 2)).toBeCloseTo(30, 12);
  });
  it("scales with the object (displayScale): a 2 m sphere gets 1/21-sized arrows", () => {
    const k = 2 / 42;
    expect(quiverArrowLength(10, 10, 1, k)).toBeCloseTo(10 * k, 12);
    expect(quiverArrowLength(20, 10, 1, k)).toBeCloseTo(15 * k, 12);
    expect(quiverArrowLength(10, 10, 1, 2)).toBeCloseTo(20, 12);
  });
  it("never returns a negative length for a non-negative speed", () => {
    expect(quiverArrowLength(0, 10, 1, 0.5)).toBeCloseTo(0, 12);
  });
});

/** Build a UniformField whose voxel (i,j,k) has velocity fill(i,j,k). */
function field(
  dims: [number, number, number],
  fill: (i: number, j: number, k: number) => [number, number, number]
): UniformField {
  const [nx, ny, nz] = dims;
  const values = new Float32Array(nx * ny * nz * 3);
  for (let k = 0; k < nz; k++)
    for (let j = 0; j < ny; j++)
      for (let i = 0; i < nx; i++) {
        const [ux, uy, uz] = fill(i, j, k);
        const b = (k * ny + j) * nx + i;
        values[b * 3] = ux;
        values[b * 3 + 1] = uy;
        values[b * 3 + 2] = uz;
      }
  return { origin: [0, 0, 0], spacing: [1, 1, 1], dims, values, channels: 3 };
}

describe("quiverSamples", () => {
  it("subsamples a regular grid by `step` and reports pos/vel/speed", () => {
    const f = field([4, 3, 2], () => [5, 2, 1]);
    const out = quiverSamples(f, { step: 2 });
    // i in {0,2}, j in {0,2}, k in {0}
    expect(out.length).toBe(4);
    const xs = out
      .map((s) => s.pos)
      .sort((a, b) => a[0]! - b[0]! || a[1]! - b[1]!);
    expect(xs).toEqual([
      [0, 0, 0],
      [0, 2, 0],
      [2, 0, 0],
      [2, 2, 0],
    ]);
    for (const s of out) {
      expect(s.vel).toEqual([5, 2, 1]);
      expect(s.speed).toBeCloseTo(Math.hypot(5, 2, 1), 5);
    }
  });

  it("drops near-stagnant points below minSpeed", () => {
    const f = field([3, 1, 1], (i) => (i === 1 ? [0, 0, 0] : [3, 0, 0]));
    const out = quiverSamples(f, { step: 1, minSpeed: 0.5 });
    expect(out.map((s) => s.pos[0]!)).toEqual([0, 2]);
  });

  it("keeps hole flow — the field (not a bbox) decides what is solid", () => {
    // A voxel at the building's own location carrying |U| ≥ minSpeed is a HOLE
    // and stays; a dead voxel (0) is the solid and drops. There is no geometric
    // bbox drop (removed 2026-11-07 — it erased hole + free-space flow).
    const f = field([4, 1, 1], (i) => (i === 2 ? [0, 0, 0] : [5, 0, 0]));
    const out = quiverSamples(f, { step: 1 });
    expect(out.map((s) => s.pos[0]!)).toEqual([0, 1, 3]); // only the dead x=2 drops
  });

  it("restricts to the single snapped voxel layer at planeIndex along planeAxis", () => {
    const f = field([4, 4, 4], () => [5, 0, 0]);
    const out = quiverSamples(f, { step: 1, planeAxis: 2, planeIndex: 1 });
    // only the k=1 layer (z=1), 4×4 in-plane
    expect(out.length).toBe(16);
    for (const s of out) expect(s.pos[2]).toBeCloseTo(1, 5);
  });

  it("visits the snapped layer even when it is not on the step grid (B2)", () => {
    // 12 z-layers (spacing 1), step 2 -> the z subgrid visits even layers only.
    // The snapped plane layer k=3 is odd, so the old half-voxel tolerance test
    // found nothing; the plane iterator now pins k=3 directly.
    const f = field([4, 4, 12], () => [5, 0, 0]);
    const out = quiverSamples(f, { step: 2, planeAxis: 2, planeIndex: 3 });
    expect(out.length).toBe(4); // i,j in {0,2} × k=3
    for (const s of out) expect(s.pos[2]).toBeCloseTo(3, 5);
  });

  it("bounds the quiver to the region of interest", () => {
    const f = field([6, 1, 1], () => [5, 0, 0]);
    const region: BBox = { min: [1, -1, -1], max: [3, 1, 1] };
    const out = quiverSamples(f, { step: 1, region });
    expect(out.map((s) => s.pos[0]!).sort((a, b) => a - b)).toEqual([1, 2, 3]);
  });

  it("pins the nearest voxel when the region is narrower than the step grid", () => {
    const f = field([10, 1, 1], () => [5, 0, 0]); // x 0..9
    const region: BBox = { min: [1, -1, -1], max: [3, 1, 1] }; // x 1..3
    // step 4 -> the x subgrid is {0,4,8}, none inside [1,3]; the fallback pins the
    // voxel nearest the region centre (x=2) so the quiver is never empty in-region.
    const out = quiverSamples(f, { step: 4, region });
    expect(out.map((s) => s.pos[0]!)).toEqual([2]);
  });

  it("drops a non-finite speed (a NaN voxel) instead of baking NaN into three.js", () => {
    const f = field([3, 1, 1], (i) => (i === 1 ? [NaN, 0, 0] : [5, 0, 0]));
    const out = quiverSamples(f, { step: 1 });
    expect(out.map((s) => s.pos[0]!)).toEqual([0, 2]); // the NaN voxel (x=1) is dropped
    for (const s of out) expect(Number.isFinite(s.speed)).toBe(true);
  });

  it("without a plane keeps the full volume", () => {
    const f = field([4, 4, 4], () => [5, 0, 0]);
    const out = quiverSamples(f, { step: 2 });
    expect(out.length).toBe(8); // i,j,k in {0,2} → 2³
  });
});

describe("planeQuiverSamples: the custom-plane quiver", () => {
  const region: BBox = { min: [0, 0, 0], max: [2, 2, 2] };

  it("seeds a regular grid ON the plane and samples the field trilinearly", () => {
    const f = field([3, 3, 3], () => [5, 2, 1]);
    // horizontal plane z = 1 (normal +z), the full region footprint.
    const plane = { normal: [0, 0, 1] as [number, number, number], point: [0, 0, 1] as [number, number, number] };
    const out = planeQuiverSamples(f, plane, { step: 1, region });
    // 3×3 in-plane grid (spacing 1 over the 2 m region) at z = 1.
    expect(out.length).toBe(9);
    for (const s of out) {
      expect(s.pos[2]!).toBeCloseTo(1, 5);
      expect(s.vel).toEqual([5, 2, 1]);
      expect(s.speed).toBeCloseTo(Math.hypot(5, 2, 1), 5);
    }
  });

  it("returns [] without a region (no voxel layer to fall back on)", () => {
    const f = field([3, 3, 3], () => [5, 0, 0]);
    const plane = { normal: [0, 0, 1] as [number, number, number], point: [0, 0, 1] as [number, number, number] };
    expect(planeQuiverSamples(f, plane, { step: 1 })).toEqual([]);
  });

  it("keeps a flowing seed inside the building (a hole); drops only dead seeds", () => {
    // the central seed (x,y=1) reads 0 (solid), the rest read flow (5) — only the
    // dead one drops. There is no geometric bbox drop to erase a hole's flow.
    const f = field([3, 3, 3], (i, j) => (i === 1 && j === 1 ? [0, 0, 0] : [5, 0, 0]));
    const plane = { normal: [0, 0, 1] as [number, number, number], point: [0, 0, 1] as [number, number, number] };
    const out = planeQuiverSamples(f, plane, { step: 1, region });
    expect(out.length).toBe(8); // 9 minus the dead centre seed at (1,1,1)
    for (const s of out) expect(s.pos).not.toEqual([1, 1, 1]);
  });

  it("drops every seed when the region does not reach the plane's height", () => {
    const f = field([3, 3, 3], () => [5, 0, 0]);
    const plane = { normal: [0, 0, 1] as [number, number, number], point: [0, 0, 1] as [number, number, number] };
    // region sits at z 5..7 — the plane at z=1 is entirely outside it.
    const offRegion: BBox = { min: [0, 0, 5], max: [2, 2, 7] };
    expect(planeQuiverSamples(f, plane, { step: 1, region: offRegion })).toEqual([]);
  });

  it("samples off-voxel-centre points (trilinear, not voxel snaps)", () => {
    const f = field([3, 3, 3], () => [5, 0, 0]);
    // a plane at z = 0.5 (between the z=0 and z=1 centres) must still yield seeds.
    const plane = { normal: [0, 0, 1] as [number, number, number], point: [0, 0, 0.5] as [number, number, number] };
    const out = planeQuiverSamples(f, plane, { step: 1, region });
    expect(out.length).toBeGreaterThan(0);
    for (const s of out) expect(s.pos[2]!).toBeCloseTo(0.5, 5);
  });
});
