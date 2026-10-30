import { describe, expect, it } from "vitest";
import type { GridInfo } from "../src/data/cases";
import {
  facadeCpStats,
  gridCoordArrays,
  lawsonCategory,
  pedestrianZoneStats,
} from "../src/data/metrics";
import { rdbuLut, speedLut } from "../src/viewer/color";

// ------------------------------------------------------------------- Lawson

describe("lawsonCategory (most restrictive threshold NOT exceeded)", () => {
  it("p10 at a threshold counts as that category", () => {
    expect(lawsonCategory(2.5)).toBe("sitting");
    expect(lawsonCategory(4.0)).toBe("standing");
    expect(lawsonCategory(6.0)).toBe("strolling");
    expect(lawsonCategory(8.0)).toBe("fast-walking");
  });
  it("between thresholds: the next-up category", () => {
    expect(lawsonCategory(2.51)).toBe("standing");
    expect(lawsonCategory(3.9)).toBe("standing");
    expect(lawsonCategory(7.2)).toBe("fast-walking");
  });
  it("above the top threshold: uncomfortable", () => {
    expect(lawsonCategory(10.1)).toBe("uncomfortable");
  });
});

// ------------------------------------------------------- pedestrian zone

// Grid: 8x8x8, spacing 1, origin (0,0,0) → coords 0.5..7.5. The "building"
// bbox is (3.5..4.5)^3 (a single interior voxel, zero-filled); every other
// voxel is fluid with |U| = 5.0.
const GRID: GridInfo = {
  origin: [0, 0, 0],
  spacing: [1, 1, 1],
  dims: [8, 8, 8],
};

function magArray(): Float32Array {
  const m = new Float32Array(8 * 8 * 8).fill(5.0);
  m[(3 * 8 + 3) * 8 + 3] = 0.0; // building-interior voxel (4,4,4)
  return m;
}
function coords(): [Float32Array, Float32Array, Float32Array] {
  const x = new Float32Array(512);
  const y = new Float32Array(512);
  const z = new Float32Array(512);
  for (let k = 0; k < 8; k++)
    for (let j = 0; j < 8; j++)
      for (let i = 0; i < 8; i++) {
        const n = (k * 8 + j) * 8 + i;
        x[n] = i + 0.5;
        y[n] = j + 0.5;
        z[n] = k + 0.5;
      }
  return [x, y, z];
}

describe("pedestrianZoneStats", () => {
  it("restricts to 0 <= z <= 2.5, |x|,|y| <= 60 and skips zero-filled voxels", () => {
    const [x, y, z] = coords();
    const r = pedestrianZoneStats(magArray(), x, y, z, GRID);
    // z-slices 0.5, 1.5, 2.5 (zone is 0 <= z <= 2.5, inclusive) → 3 * 64
    // = 192 fluid voxels (none zero-filled)
    expect(r.n).toBe(192);
    expect(r.p10).toBeCloseTo(5.0, 6);
    expect(r.p95).toBeCloseTo(5.0, 6);
    expect(r.category).toBe("strolling"); // 5.0 > 4.0, <= 6.0 → strolling
  });

  it("a zero-filled interior voxel does not drag p10 to 0", () => {
    const [x, y, z] = coords();
    const m = magArray();
    // interior voxel is at (4,4,4): z=4.5 is OUTSIDE the zone anyway; put a
    // zero at (4,4,0) → z=0.5, inside the zone
    m[(0 * 8 + 3) * 8 + 3] = 0.0;
    m[(3 * 8 + 3) * 8 + 3] = 5.0;
    const r = pedestrianZoneStats(m, x, y, z, GRID);
    expect(r.n).toBe(191);
    expect(r.p10).toBeCloseTo(5.0, 6);
  });

  it("p10 is the 10th percentile (linear interpolation)", () => {
    const [x, y, z] = coords();
    const m = new Float32Array(512);
    // fill the zone (128 voxels) with 1..128
    let v = 1;
    for (let k = 0; k < 2; k++)
      for (let j = 0; j < 8; j++)
        for (let i = 0; i < 8; i++) m[(k * 8 + j) * 8 + i] = v++;
    const r = pedestrianZoneStats(m, x, y, z, GRID);
    // 10th percentile of 1..128 (linear): idx = 0.10*(128-1) = 12.7
    // → 13 + 0.7*(14-13) = 13.7
    expect(r.p10).toBeCloseTo(13.7, 6);
  });
});

// --------------------------------------------------------- facade Cp stats

// Grid 6x6x6, spacing 1, origin (-3,-3,0) → coords x,y in -2.5..3.5,
// z in 0.5..5.5. Building bbox (0,0,0)..(2,2,2) → interior voxels
// i,j in {3,4}, k in {0,1}. p = 100 Pa everywhere, windward shell
// (x = -0.5 face) 150 Pa, leeward shell (x = 2.5 face) 40 Pa. No voxel
// satisfies the freestream-region test (|x|>40 or |y|>40 or z>40), so
// p_ref falls back to the mean of all non-interior p (≈ 99.81).
describe("facadeCpStats", () => {
  const g: GridInfo = { origin: [-3, -3, 0], spacing: [1, 1, 1], dims: [6, 6, 6] };

  function makeGrid(): { p: Float32Array; x: Float32Array; y: Float32Array; z: Float32Array } {
    const n = 216;
    const p = new Float32Array(n).fill(100);
    const x = new Float32Array(n), y = new Float32Array(n), z = new Float32Array(n);
    for (let k = 0; k < 6; k++)
      for (let j = 0; j < 6; j++)
        for (let i = 0; i < 6; i++) {
          const idx = (k * 6 + j) * 6 + i;
          x[idx] = i - 2.5;
          y[idx] = j - 2.5;
          z[idx] = k + 0.5;
        }
    const idx = (i: number, j: number, k: number) => (k * 6 + j) * 6 + i;
    // bbox (0,0,0)..(2,2,2): coords of voxel (i,j,k) are (i-2.5, j-2.5,
    // k+0.5) → interior voxels i,j in {3,4} (x,y = 0.5,1.5), k in {0,1}
    // (z = 0.5,1.5).
    for (let k = 0; k <= 1; k++)
      for (let j = 3; j <= 4; j++) {
        for (let i = 3; i <= 4; i++) p[idx(i, j, k)] = 0; // interior: zero-fill
        // windward shell: x face just below 0 → i = 2 (coord -0.5)
        p[idx(2, j, k)] = 150;
        // leeward shell: x face just above 2 → i = 5 (coord 2.5)
        p[idx(5, j, k)] = 40;
      }
    return { p, x, y, z };
  }

  const bbox: [[number, number], [number, number], [number, number]] = [
    [0, 2],
    [0, 2],
    [0, 2],
  ];

  it("reports max/min/mean-abs/std/p95 over the 1-voxel outer shell", () => {
    const { p, x, y, z } = makeGrid();
    const s = facadeCpStats(p, x, y, z, g, bbox, 10);
    expect(s.n).toBeGreaterThan(0);
    // p_ref: freestream-region p — every shell voxel here is p=100, 150 or 40
    // but |x|>40/|y|>40/z>40 region is EMPTY on this 6^3 grid → p_ref falls
    // back to the mean of all non-interior voxels. Don't hard-assert the
    // exact p_ref; assert the shape of the stats.
    expect(s.max).toBeGreaterThan(s.min);
    expect(s.meanAbs).toBeGreaterThan(0);
    expect(s.std).toBeGreaterThanOrEqual(0);
    expect(s.p95).toBeGreaterThan(0);
    // windward Cp positive, leeward negative:
    // Cp_w = (150 - p_ref)/61.25, Cp_l = (40 - p_ref)/61.25
    // with p_ref ≈ 100: Cp_w ≈ 0.816, Cp_l ≈ -0.98
    expect(s.max).toBeGreaterThan(0.5);
    expect(s.min).toBeLessThan(-0.5);
  });
});

// ------------------------------------------- gridCoordArrays convention

// Pins the FIRST-CENTER convention (voxel i at origin + i*spacing): the
// sidecar `origin` is the first voxel center, exactly as sample_grid.py's
// grid_points and postprocess_forces.py write it. A silent half-cell drift
// here would shift the pedestrian zone, freestream pRef and facade-shell Cp
// off the true voxel positions (the bug this test guards against).
describe("gridCoordArrays (first-center: the pipeline convention)", () => {
  it("voxel i sits at origin + i*spacing (origin is the FIRST center)", () => {
    const g: GridInfo = { origin: [10, -5, 0], spacing: [2, 3, 4], dims: [3, 2, 2] };
    const { x, y, z } = gridCoordArrays(g);
    // flat x-fastest: n = (k*ny + j)*nx + ix
    expect(x[0]!).toBeCloseTo(10, 12); // (ix=0) -> origin x
    expect(x[2]!).toBeCloseTo(14, 12); // (ix=2) -> origin x + 2*spacing
    expect(y[3]!).toBeCloseTo(-2, 12); // j=1 -> origin y + 1*3
    expect(z[6]!).toBeCloseTo(4, 12); // k=1 -> origin z + 1*4
  });

  it("spans origin .. origin+(n-1)*spacing per axis (no half-cell offset)", () => {
    const g: GridInfo = { origin: [-115, -110, 0], spacing: [2, 2, 2], dims: [96, 96, 64] };
    const { x, z } = gridCoordArrays(g);
    expect(x[0]!).toBeCloseTo(-115, 12); // first center
    expect(x[95]!).toBeCloseTo(-115 + 95 * 2, 12); // last x center (ix=95)
    expect(z[x.length - 1]!).toBeCloseTo(63 * 2, 12); // last z center (k=63)
  });
});

// --------------------------------------------------------------------- LUTs

describe("speedLut", () => {
  it("endpoints", () => {
    expect(speedLut(0, 10)).toEqual([0x31, 0x36, 0x95]);
    expect(speedLut(10, 10)).toEqual([0xd7, 0x30, 0x27]);
    expect(speedLut(20, 10)).toEqual([0xd7, 0x30, 0x27]); // clamped
  });
  it("segment midpoint is the RGB average of the segment endpoints", () => {
    const a = speedLut(2.5, 10); // midpoint of segment 0 (0..2.5)
    const lo = speedLut(0, 10);
    const hi = speedLut(5, 10);
    for (let c = 0; c < 3; c++) {
      expect(a[c]).toBeCloseTo((lo[c]! + hi[c]!) / 2, 5);
    }
  });
  it("is continuous at segment joints", () => {
    const j1 = speedLut(5 - 1e-9, 10);
    const j2 = speedLut(5 + 1e-9, 10);
    const j3 = speedLut(5, 10);
    for (let c = 0; c < 3; c++) {
      expect(j1[c]!).toBeCloseTo(j3[c]!, 4);
      expect(j2[c]!).toBeCloseTo(j3[c]!, 4);
    }
  });
});

describe("rdbuLut (Cp diverging, clamped ±1)", () => {
  const near = (h: string): number[] => [
    parseInt(h.slice(1, 3), 16),
    parseInt(h.slice(3, 5), 16),
    parseInt(h.slice(5, 7), 16),
  ];
  it("stops at -1 / -0.5 / 0 / +0.5 / +1", () => {
    expect(rdbuLut(-1)).toEqual(near("#053061"));
    expect(rdbuLut(-0.5)).toEqual(near("#4393c3"));
    expect(rdbuLut(0)).toEqual(near("#f7f7f7"));
    expect(rdbuLut(0.5)).toEqual(near("#d6604d"));
    expect(rdbuLut(1)).toEqual(near("#67001f"));
  });
  it("clamps outside ±1", () => {
    expect(rdbuLut(-5)).toEqual(rdbuLut(-1));
    expect(rdbuLut(5)).toEqual(rdbuLut(1));
  });
  it("midpoint between stops is the RGB average", () => {
    const mid = rdbuLut(0.25);
    const a = rdbuLut(0);
    const b = rdbuLut(0.5);
    for (let c = 0; c < 3; c++) {
      expect(mid[c]).toBeCloseTo((a[c]! + b[c]!) / 2, 5);
    }
  });
});
