// C4 Lagrangian particle tracing — pure seam (viewer/particles.ts), node-tested.
// The physics: a constant field must integrate exactly (RK2 is exact on a
// constant), out-of-domain reads reseed, and the building solid is
// VELOCITY-AWARE (air through a hole advances, a true-solid interior point
// reseeds) — the same rule the streamline integrator's `solid` carries.
import { describe, it, expect } from "vitest";
import {
  advanceParticles,
  makeParticles,
  randOnPlane,
  stepParticle,
  type Particle,
} from "../src/viewer/particles";
import {
  particleLifeBand,
  type BBox,
  type UniformField,
  type Vec3,
} from "../src/viewer/geometry";
import type { Plane } from "../src/viewer/plane";

// A 10×10×10 grid, 1 m spacing, origin (0,0,0), constant velocity (ux,uy,uz).
// Sampleable box = [-0.5, 9.5] on every axis (the half-voxel band clamps).
function constField(ux = 10, uy = 0, uz = 0): UniformField {
  const n = 10;
  const values = new Float32Array(n * n * n * 3);
  for (let i = 0; i < n * n * n; i++) {
    values[i * 3] = ux;
    values[i * 3 + 1] = uy;
    values[i * 3 + 2] = uz;
  }
  return { origin: [0, 0, 0], spacing: [1, 1, 1], dims: [n, n, n], values, channels: 3 };
}

const REGION: BBox = { min: [0, 0, 0], max: [9, 9, 9] };
let seed = 42;
const rng = (): number => {
  seed = (seed * 1664525 + 1013904223) % 4294967296;
  return seed / 4294967296;
};
const mk = (pos: Vec3, maxAge = 4): Particle => ({ pos, age: 0, maxAge, speed: 0, dir: [0, 0, 0] });
const inRegion = (p: Particle): boolean =>
  p.pos[0]! >= 0 && p.pos[0]! <= 9 && p.pos[1]! >= 0 && p.pos[1]! <= 9 && p.pos[2]! >= 0 && p.pos[2]! <= 9;

describe("stepParticle (RK2 midpoint, time-parameterized)", () => {
  it("moves by U·dt exactly on a constant field, reporting speed + unit dir", () => {
    const s = stepParticle(constField(10, 0, 0), [5, 5, 5], 0.1)!;
    expect(s.pos[0]).toBeCloseTo(6, 9); // 5 + 10·0.1
    expect(s.pos[1]).toBeCloseTo(5, 9);
    expect(s.pos[2]).toBeCloseTo(5, 9);
    expect(s.speed).toBeCloseTo(10, 9);
    expect(s.dir[0]).toBeCloseTo(1, 9);
    expect(s.dir[1]).toBeCloseTo(0, 9);
    expect(s.dir[2]).toBeCloseTo(0, 9);
  });

  it("reads a zero-velocity field as speed 0 / dir [0,0,0] and stays put", () => {
    const s = stepParticle(constField(0, 0, 0), [5, 5, 5], 0.1)!;
    expect(s.pos[0]).toBeCloseTo(5, 9);
    expect(s.speed).toBeCloseTo(0, 9);
    expect(s.dir).toEqual([0, 0, 0]);
  });

  it("returns null when the START falls outside the sampleable box", () => {
    expect(stepParticle(constField(10, 0, 0), [9.9, 5, 5], 0.1)).toBeNull();
  });

  it("returns null when the MIDPOINT falls outside the sampleable box", () => {
    // start [9.48] is in-domain; +U·dt/2 = [9.53] is past 9.5 → the step can't
    // read its midpoint, so the particle is treated as out of the field.
    expect(stepParticle(constField(10, 0, 0), [9.48, 5, 5], 0.1)).toBeNull();
  });

  it("dt=0 is a warmup read: samples speed/dir in place without moving", () => {
    const s = stepParticle(constField(3, 4, 0), [5, 5, 5], 0)!;
    expect(s.pos).toEqual([5, 5, 5]);
    expect(s.speed).toBeCloseTo(5, 9); // |U| = sqrt(9+16)
    expect(s.dir[0]).toBeCloseTo(0.6, 9);
    expect(s.dir[1]).toBeCloseTo(0.8, 9);
  });
});

describe("makeParticles", () => {
  it("seeds n uniform points in the region, age 0, life within the bounds", () => {
    const parts = makeParticles(60, REGION, rng);
    expect(parts).toHaveLength(60);
    for (const p of parts) {
      expect(inRegion(p)).toBe(true);
      expect(p.age).toBe(0);
      expect(p.speed).toBe(0);
      expect(p.maxAge).toBeGreaterThanOrEqual(1.5);
      expect(p.maxAge).toBeLessThanOrEqual(4);
    }
  });
});

describe("advanceParticles", () => {
  it("advances a live interior particle and ages it up by dt", () => {
    const parts = [mk([5, 5, 5], 4)];
    advanceParticles(parts, constField(10, 0, 0), 0.1, REGION, rng);
    const p = parts[0]!;
    expect(p.pos[0]).toBeCloseTo(6, 9);
    expect(p.age).toBeCloseTo(0.1, 9);
    expect(p.speed).toBeCloseTo(10, 9);
  });

  it("reseeds a particle that overshoots the region back into it", () => {
    const parts = [mk([8, 5, 5], 4)]; // +10·0.2 = [10,5,5], out of region [0..9]
    advanceParticles(parts, constField(10, 0, 0), 0.2, REGION, rng);
    const p = parts[0]!;
    expect(inRegion(p)).toBe(true);
    expect(p.age).toBe(0); // reseeded
  });

  it("reseeds a particle whose step reads null (out of the sampleable box)", () => {
    const parts = [mk([9.48, 5, 5], 4)];
    advanceParticles(parts, constField(10, 0, 0), 0.1, REGION, rng);
    expect(inRegion(parts[0]!)).toBe(true);
    expect(parts[0]!.age).toBe(0);
  });

  it("reseeds a particle that exceeds its maxAge", () => {
    const parts = [mk([5, 5, 5], 0.05)]; // 0 + 0.1 >= 0.05 → aged out
    advanceParticles(parts, constField(10, 0, 0), 0.1, REGION, rng);
    const p = parts[0]!;
    expect(inRegion(p)).toBe(true);
    expect(p.age).toBe(0);
  });

  it("reseeds a particle sitting slow inside the solid building", () => {
    const solid: BBox = { min: [4, 4, 4], max: [6, 6, 6] };
    const parts = [mk([5, 5, 5], 4)];
    advanceParticles(parts, constField(0, 0, 0), 0.1, REGION, rng, { solid });
    const p = parts[0]!;
    expect(inRegion(p)).toBe(true);
    expect(p.age).toBe(0); // stuck in the true solid → reseeded
  });

  it("keeps a moving particle inside the solid (the velocity-aware hole rule)", () => {
    const solid: BBox = { min: [4, 4, 4], max: [6, 6, 6] };
    const parts = [mk([5, 5, 5], 4)]; // U=(1,0,0): speed 1 ≥ 0.1 → not "stuck"
    advanceParticles(parts, constField(1, 0, 0), 0.1, REGION, rng, { solid });
    const p = parts[0]!;
    expect(p.pos[0]).toBeCloseTo(5.1, 9); // advanced, NOT reseeded
    expect(p.age).toBeCloseTo(0.1, 9);
  });

  it("returns the same array, mutated in place (the render writes into it)", () => {
    const parts = [mk([5, 5, 5], 4)];
    const out = advanceParticles(parts, constField(10, 0, 0), 0.1, REGION, rng);
    expect(out).toBe(parts);
  });
});

// ── plane confinement (a specific flow plane confines the dust to THAT plane) ──
// The cut plane: z = 5 (the XY preset's shape — a unit axis normal). A particle
// on it must never leave it: the field's normal component is dropped at both
// the start and the midpoint, and reseeds land back ON the plane.
const PLANE: Plane = { normal: [0, 0, 1], point: [0, 0, 5] };
const onPlane = (p: Vec3): boolean => Math.abs(p[2]! - 5) < 1e-9;

describe("stepParticle with a plane normal", () => {
  it("integrates the in-plane component: an in-plane field advances unchanged", () => {
    const s = stepParticle(constField(10, 0, 0), [5, 5, 5], 0.1, [0, 0, 1])!;
    expect(s.pos[0]).toBeCloseTo(6, 9);
    expect(s.pos[2]).toBeCloseTo(5, 9); // stays on z = 5
  });

  it("drops the normal component: a normal-only field parks the particle but reports the TRUE speed/dir", () => {
    const s = stepParticle(constField(0, 0, 10), [5, 5, 5], 0.1, [0, 0, 1])!;
    expect(s.pos).toEqual([5, 5, 5]); // no in-plane motion → doesn't move
    expect(s.speed).toBeCloseTo(10, 9); // color stays on the true |U|
    expect(s.dir).toEqual([0, 0, 1]);
  });

  it("keeps the in-plane part of a diagonal field and reports its true magnitude", () => {
    const s = stepParticle(constField(10, 0, 10), [5, 5, 5], 0.1, [0, 0, 1])!;
    expect(s.pos[0]).toBeCloseTo(6, 9); // in-plane part advanced
    expect(s.pos[2]).toBeCloseTo(5, 9); // normal part dropped
    expect(s.speed).toBeCloseTo(Math.hypot(10, 10), 9); // |U|, not the projection
  });
});

describe("randOnPlane", () => {
  it("seeds ON the plane inside the region's in-plane footprint", () => {
    for (let i = 0; i < 50; i++) {
      const p = randOnPlane(PLANE, REGION, rng);
      expect(onPlane(p)).toBe(true);
      expect(p[0]!).toBeGreaterThanOrEqual(0);
      expect(p[0]!).toBeLessThanOrEqual(9);
      expect(p[1]!).toBeGreaterThanOrEqual(0);
      expect(p[1]!).toBeLessThanOrEqual(9);
    }
  });
});

describe("plane-confined makeParticles / advanceParticles", () => {
  it("seeds every particle on the plane within the ROI", () => {
    const parts = makeParticles(40, REGION, rng, { plane: PLANE });
    expect(parts).toHaveLength(40);
    for (const p of parts) {
      expect(onPlane(p.pos)).toBe(true);
      expect(inRegion(p)).toBe(true);
    }
  });

  it("keeps a live particle on the plane while it advances (a diagonal field)", () => {
    const parts = [mk([5, 5, 5], 4)];
    advanceParticles(parts, constField(10, 0, 10), 0.1, REGION, rng, { plane: PLANE });
    const p = parts[0]!;
    expect(onPlane(p.pos)).toBe(true);
    expect(p.pos[0]).toBeCloseTo(6, 9);
    expect(p.speed).toBeCloseTo(Math.hypot(10, 10), 9); // true |U| coloring
  });

  it("reseeds an out-of-region particle back ON the plane", () => {
    const parts = [mk([8, 5, 5], 4)]; // +10·0.2 in x overshoots the region
    advanceParticles(parts, constField(10, 0, 0), 0.2, REGION, rng, { plane: PLANE });
    const p = parts[0]!;
    expect(inRegion(p)).toBe(true);
    expect(onPlane(p.pos)).toBe(true);
    expect(p.age).toBe(0);
  });
});

// ── life = the domain traverse time (2026-11-15 fix) ──
// The 0.001 m/s @ 100× regression: on the old fixed 1.5–4 SIM-s band every
// particle was reseeded every ~20 ms of real time there, before any motion was
// visible. The band is now `particleLifeBand(region, dir, uInf)` — the time to
// cross the WHOLE domain once — so at any Speed multiplier each particle lives
// exactly long enough to make one full pass (real life = traverse / speed).
describe("life = the domain traverse time (the 0.001 m/s @ 100× regression)", () => {
  // the 0.001 m/s sphere's ROI: a 6×2×2 m box, wind +x. Traverse = 6 m /
  // 0.001 m/s = 6000 sim-s; band = [6000, 7500].
  const region: BBox = { min: [0, 1, 1], max: [6, 2, 2] };
  const band = particleLifeBand(region, [1, 0, 0], 0.001)!;

  it("makes the first age-reseed land exactly on a full traverse (worst case: life drawn at the band's low end)", () => {
    const parts = [mk([0.01, 1.5, 1.5], band[0]!)];
    // dt 20 sim-s = 0.02 m/step. Domain exit (x > 6) and the age boundary
    // (6000 sim-s) coincide at step 300: x = 0.01 + 0.02·300 = 6.01.
    let firstReseedAt = 0;
    for (let k = 1; k <= 320; k++) {
      advanceParticles(parts, constField(0.001, 0, 0), 20, region, rng, { life: band });
      if (parts[0]!.age === 0) {
        firstReseedAt = k * 20;
        break;
      }
    }
    expect(firstReseedAt).toBe(6000); // no particle age-reseeds before a full pass
  });

  it("documents the old behaviour: the fixed 4 sim-s band reseeded after ONE 20-s step", () => {
    const parts = [mk([0.01, 1.5, 1.5], 4)]; // the old DEFAULT_LIFE hi end
    advanceParticles(parts, constField(0.001, 0, 0), 20, region, rng);
    expect(parts[0]!.age).toBe(0); // 0 + 20 >= 4 → instant reseed (~20 ms real at 100×)
  });

  it("makeParticles seeds maxAge within the given band", () => {
    const parts = makeParticles(40, region, rng, { life: band });
    for (const p of parts) {
      expect(p.maxAge).toBeGreaterThanOrEqual(6000);
      expect(p.maxAge).toBeLessThanOrEqual(7500);
    }
  });
});
