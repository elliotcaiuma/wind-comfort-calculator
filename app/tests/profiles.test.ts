// C2 — probe-line |U|-vs-height profiles (data/profiles.ts). Node-environment
// vitest over the pure seam: build synthetic UniformFields with a known
// velocity law, assert the trilinear |U| sampling + the downwind station layout.

import { describe, it, expect } from "vitest";
import {
  type UniformField,
  sampleBounds,
} from "../src/viewer/geometry";
import {
  WAKE_OFFSETS_H,
  wakeProbeLayout,
  sampleProbeLines,
  probeProfiles,
  niceCeil,
  niceFloor,
  velocityAxisRange,
  wakeRecoveryTop,
  type ProbeLine,
} from "../src/data/profiles";

/** Build a synthetic 3-channel (vector) field on a uniform grid. `vel(x,y,z)`
 *  gives the velocity at each voxel center, so |U| = a known function of
 *  position that the trilinear sampler must reproduce (exact for plane fields). */
function makeField(opts: {
  dims: [number, number, number];
  origin?: [number, number, number];
  spacing?: [number, number, number];
  vel?: (x: number, y: number, z: number) => [number, number, number];
}): UniformField {
  const { dims } = opts;
  const origin = opts.origin ?? [0, 0, 0];
  const spacing = opts.spacing ?? [1, 1, 1];
  const [nx, ny, nz] = dims;
  const vel = opts.vel ?? (() => [0, 0, 0]);
  const values = new Float32Array(nx * ny * nz * 3);
  for (let k = 0; k < nz; k++)
    for (let j = 0; j < ny; j++)
      for (let i = 0; i < nx; i++) {
        const x = origin[0]! + i * spacing[0]!;
        const y = origin[1]! + j * spacing[1]!;
        const z = origin[2]! + k * spacing[2]!;
        const [ux, uy, uz] = vel(x, y, z);
        const base = (k * ny + j) * nx + i;
        values[base * 3 + 0] = ux;
        values[base * 3 + 1] = uy;
        values[base * 3 + 2] = uz;
      }
  return { origin, spacing, dims, values, channels: 3 };
}

describe("sampleProbeLines", () => {
  it("returns the freestream |U| along a column of a uniform field", () => {
    const field = makeField({
      dims: [10, 10, 10],
      vel: () => [8, 0, 0],
    });
    const out = sampleProbeLines(field, [
      { x: 5, y: 5, zs: [0, 2, 5, 9], label: "0H" },
    ]);
    expect(out).toHaveLength(1);
    const ln = out[0]!;
    expect(ln.x).toBe(5);
    expect(ln.y).toBe(5);
    expect(ln.label).toBe("0H");
    expect(ln.zs).toEqual([0, 2, 5, 9]);
    expect(ln.u).toEqual([8, 8, 8, 8]);
  });

  it("samples |U| at each sample's own height (a z-linear field is exact)", () => {
    // |U| = z (uz = z, the rest 0): the sampler must read each column's z.
    const field = makeField({
      dims: [5, 5, 11],
      vel: (_x, _y, z) => [0, 0, z],
    });
    const out = sampleProbeLines(field, [
      { x: 2, y: 2, zs: [0, 4, 9], label: "t" },
    ]);
    expect(out[0]!.u).toEqual([0, 4, 9]);
  });

  it("samples |U| at each station's own crosswind/x position (an x-linear field)", () => {
    // |U| = x (ux = x): a station at x=3.5 reads 3.5 at every height.
    const field = makeField({
      dims: [10, 5, 5],
      vel: (x) => [x, 0, 0],
    });
    const out = sampleProbeLines(field, [
      { x: 3.5, y: 2, zs: [1, 4], label: "t" },
    ]);
    expect(out[0]!.u).toEqual([3.5, 3.5]);
  });

  it("returns 0 for samples outside the field's sampleable box (honest no-flow)", () => {
    const field = makeField({
      dims: [10, 10, 10],
      vel: () => [5, 0, 0],
    });
    const out = sampleProbeLines(field, [
      { x: 5, y: 5, zs: [5, 50], label: "t" }, // z=50 is far above the box
      { x: 50, y: 5, zs: [5], label: "t2" },   // x=50 is far beyond the box
    ]);
    expect(out[0]!.u).toEqual([5, 0]);
    expect(out[1]!.u).toEqual([0]);
  });
});

describe("wakeProbeLayout", () => {
  it("exposes the default station offsets in building heights", () => {
    expect([...WAKE_OFFSETS_H]).toEqual([-1, 0, 1, 4]);
  });

  it("places stations downwind along the wind's horizontal projection", () => {
    const lines = wakeProbeLayout({
      center: [10, 10],
      height: 5,
      dir: [1, 0],
      zMin: 0,
      zMax: 20,
      nSamples: 5,
    });
    // default offsets [-1, 0, +1, +4] x H, along +x from the centre
    expect(lines.map((l) => l.x)).toEqual([5, 10, 15, 30]);
    expect(lines.every((l) => l.y === 10)).toBe(true);
    expect(lines.map((l) => l.label)).toEqual(["−1H", "0H", "+1H", "+4H"]);
    // 5 evenly-spaced heights from 0 to 20
    expect(lines[0]!.zs).toEqual([0, 5, 10, 15, 20]);
  });

  it("offsets along the given wind direction (here -y)", () => {
    const lines = wakeProbeLayout({
      center: [10, 10],
      height: 5,
      dir: [0, -1],
      zMin: 0,
      zMax: 10,
      nSamples: 3,
    });
    // upwind (h=-1) is upwind AGAINST -y, i.e. y = 10 + (-1)(5)(-1) = 15
    expect(lines.map((l) => l.y)).toEqual([15, 10, 5, -10]);
    expect(lines.every((l) => l.x === 10)).toBe(true);
  });

  it("honors a custom offset list and preserves order", () => {
    const lines = wakeProbeLayout({
      center: [0, 0],
      height: 2,
      dir: [1, 0],
      zMin: 0,
      zMax: 1,
      nSamples: 2,
      offsetsH: [0, 2],
    });
    expect(lines.map((l) => l.x)).toEqual([0, 4]);
    expect(lines.map((l) => l.label)).toEqual(["0H", "+2H"]);
  });
});

describe("probeProfiles", () => {
  it("clamps the z-window to the field box and keeps every station in a freestream field", () => {
    // box 0..18 per axis (spacing 2), so the +4H station (x=18) is inside
    const field = makeField({
      dims: [10, 10, 10],
      spacing: [2, 2, 2],
      vel: () => [6, 0, 0],
    });
    const { lines, zMin, zMax } = probeProfiles({
      field,
      center: [10, 10],
      height: 2,
      baseZ: 0,
      azDeg: 0, // wind toward +x
      elDeg: 0,
    });
    const b = sampleBounds(field.origin, field.spacing, field.dims);
    expect(zMin).toBe(0);
    // the profile window never leaves the sampleable box
    expect(zMin).toBeGreaterThanOrEqual(b.min[2]!);
    expect(zMax).toBeLessThanOrEqual(b.max[2]!);
    expect(zMax).toBe(8); // 0 + 4H = 8, below the box top (18) → unclamped
    // station x = 10 + h*2 for h in [-1,0,1,4] → all inside the box → |U|=6
    expect(lines.map((l) => l.x)).toEqual([8, 10, 12, 18]);
    for (const ln of lines) {
      expect(ln.zs[0]).toBeCloseTo(zMin);
      expect(ln.zs[ln.zs.length - 1]!).toBeCloseTo(zMax);
      expect(ln.u.every((u) => Math.abs(u - 6) < 1e-3)).toBe(true);
    }
  });

  it("clamps a tall building's profile top down to the box", () => {
    const field = makeField({
      dims: [10, 10, 6],
      spacing: [2, 2, 2], // z box 0..10
      vel: () => [6, 0, 0],
    });
    const { zMax } = probeProfiles({
      field,
      center: [10, 10],
      height: 10, // 4H = 40 >> box top 10 → clamped to 10
      baseZ: 0,
      azDeg: 0,
      elDeg: 0,
    });
    expect(zMax).toBe(10);
  });
});

describe("velocityAxisRange: adaptive velocity-axis scaling (C2)", () => {
  // a ProbeLine needs only u (the range ignores x/y/zs/label)
  const line = (u: number[]): ProbeLine => ({ x: 0, y: 0, zs: [], u, label: "t" });

  it("niceCeil does not over-round a value just past a power of ten", () => {
    // the old 1/2/5/10 ladder turned 11.2 (U∞=10 · 1.12) into 20 — a 2× axis.
    expect(niceCeil(11.2)).toBe(12);
    expect(niceCeil(10)).toBe(10);
    expect(niceCeil(100)).toBe(100);
    expect(niceCeil(105)).toBe(120); // 5% headroom on 100 → 105 → 120, not 200
    expect(niceCeil(1.05)).toBe(1.2);
  });

  it("niceFloor gives the largest nice number at or below v", () => {
    expect(niceFloor(8)).toBe(8);
    expect(niceFloor(9)).toBe(8);
    expect(niceFloor(0.5)).toBe(0.5);
    expect(niceFloor(0)).toBe(0);
  });

  it("an on-ground profile (reaches the floor) keeps the axis anchored at 0", () => {
    // deep wake drops to 0.5 m/s with U∞ = 10 — the no-slip floor is present
    const r = velocityAxisRange([line([0.5, 4, 7, 10, 10.2])], 10);
    expect(r.uMin).toBe(0);
    expect(r.uMax).toBe(12); // 10.2 · 1.05 = 10.71 → niceCeil 12 (tight, not 20)
  });

  it("a free-air profile (deficit never reaches 0) zooms to the data floor", () => {
    // U∞ = 10, the wake only drops to 7 m/s — no ground, so the axis should
    // start near 7 (niceFloor(7) = 6), not 0, so the 7..10 deficit fills the plot.
    const r = velocityAxisRange([line([7, 8, 9, 10.1])], 10);
    expect(r.uMin).toBe(6);
    expect(r.uMax).toBe(12);
  });

  it("the floor never rises above U∞ so the reference line stays on-axis", () => {
    // pathological: every sample above freestream (a tiny body accelerating flow)
    const r = velocityAxisRange([line([12, 12.5, 13])], 10);
    expect(r.uMin).toBeLessThanOrEqual(10);
    expect(r.uMax).toBeGreaterThanOrEqual(13);
  });

  it("handles empty input by falling back to U∞ with a 0 floor", () => {
    const r = velocityAxisRange([], 6);
    expect(r.uMin).toBe(0);
    expect(r.uMax).toBeGreaterThanOrEqual(6);
  });
});

describe("wakeRecoveryTop: adaptive height-axis top (C2)", () => {
  const line = (zs: number[], u: number[]): ProbeLine => ({ x: 0, y: 0, zs, u, label: "t" });

  it("caps at the height where the wake has recovered to freestream", () => {
    // uInf = 10, building top = 2. Both stations recover to within 0.5 m/s of
    // 10 by z = 3 and stay there, so the top should be the first recovered
    // height (3.0, the first of a ≥3-sample recovered run).
    const zs = [0, 1, 2, 3, 4, 5, 6, 7, 8];
    const upwind = [9.9, 10, 10, 10, 10, 10, 10, 10, 10]; // already freestream
    const wake = [0, 1, 4, 9.8, 10, 10, 10, 10, 10]; // recovers by z=3
    const top = wakeRecoveryTop([line(zs, upwind), line(zs, wake)], 2, 10);
    expect(top).toBe(3);
  });

  it("ignores recovery BELOW the building top (the approach is already freestream)", () => {
    // upwind is freestream from z=0, but the building top is 5 — the axis must
    // not cut at z=0..2 just because the upwind station is flat there.
    const zs = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9];
    const upwind = [10, 10, 10, 10, 10, 10, 10, 10, 10, 10];
    const wake = [0, 0, 1, 3, 5, 7, 9, 9.8, 10, 10];
    const top = wakeRecoveryTop([line(zs, upwind), line(zs, wake)], 5, 10);
    expect(top).toBeGreaterThanOrEqual(5);
    expect(top).toBe(7); // first ≥3-sample recovered run starts at z=7 (wake=9.8)
  });

  it("returns undefined when the wake never recovers (caller keeps the full top)", () => {
    const zs = [0, 1, 2, 3, 4, 5, 6, 7, 8];
    const deepWake = [0, 1, 2, 3, 4, 5, 6, 7, 8]; // still 20% short at the top
    const upwind = [10, 10, 10, 10, 10, 10, 10, 10, 10];
    expect(wakeRecoveryTop([line(zs, upwind), line(zs, deepWake)], 2, 10)).toBeUndefined();
  });

  it("returns undefined for a zero freestream (no wind to recover to)", () => {
    const zs = [0, 1, 2, 3];
    expect(wakeRecoveryTop([line(zs, [0, 0, 0, 0])], 1, 0)).toBeUndefined();
  });
});
