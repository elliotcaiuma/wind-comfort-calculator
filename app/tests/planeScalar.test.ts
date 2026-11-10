import { describe, expect, it } from "vitest";
import { planeScalarGrid } from "../src/viewer/planeScalar";
import type { BBox, UniformField } from "../src/viewer/geometry";
import type { Plane } from "../src/viewer/plane";

// A small uniform velocity field: a constant velocity [2,0,0] over an 8×8×8
// grid (spacing 1 m, origin 0,0,0 → the sampleable box is x,y,z ∈ [0,7]). |U| = 2
// everywhere in-domain, so a trilinear sample at any in-domain vertex is exactly
// 2 — a predictable target for the |U| column.
function makeField(): UniformField {
  const n = 8;
  const values = new Float32Array(n * n * n * 3);
  for (let i = 0; i < values.length; i += 3) values[i] = 2; // ux = 2, uy = uz = 0
  return { origin: [0, 0, 0], spacing: [1, 1, 1], dims: [n, n, n], values, channels: 3 };
}

// the vertical plane x = 3 (normal +x) through the region's interior
const YZ_PLANE: Plane = { normal: [1, 0, 0], point: [3, 4, 4] };
const REGION: BBox = { min: [0, 0, 0], max: [6, 6, 6] };

describe("planeScalarGrid (pure: a |U| grid on an arbitrary flow plane)", () => {
  it("builds a nu×nv grid with a position per vertex", () => {
    const g = planeScalarGrid(makeField(), YZ_PLANE, REGION, { step: 1 });
    expect(g.nu).toBeGreaterThanOrEqual(2);
    expect(g.nv).toBeGreaterThanOrEqual(2);
    expect(g.pos.length).toBe(g.nu * g.nv * 3);
    expect(g.speeds.length).toBe(g.nu * g.nv);
    expect(g.valid.length).toBe(g.nu * g.nv);
  });

  it("every vertex lies ON the plane (normal·(pos − point) ≈ 0)", () => {
    const g = planeScalarGrid(makeField(), YZ_PLANE, REGION, { step: 1 });
    const n = YZ_PLANE.normal,
      p0 = YZ_PLANE.point;
    for (let k = 0; k < g.nu * g.nv; k++) {
      const p = [g.pos[k * 3]!, g.pos[k * 3 + 1]!, g.pos[k * 3 + 2]!];
      const d =
        n[0]! * (p[0]! - p0[0]!) +
        n[1]! * (p[1]! - p0[1]!) +
        n[2]! * (p[2]! - p0[2]!);
      expect(Math.abs(d)).toBeLessThan(1e-6);
    }
  });

  it("spans the region's in-plane extent (x=3 across y,z ∈ [0,6])", () => {
    const g = planeScalarGrid(makeField(), YZ_PLANE, REGION, { step: 1 });
    const ys: number[] = [],
      zs: number[] = [];
    for (let k = 0; k < g.nu * g.nv; k++) {
      ys.push(g.pos[k * 3 + 1]!);
      zs.push(g.pos[k * 3 + 2]!);
    }
    expect(Math.min(...ys)).toBeCloseTo(0, 3);
    expect(Math.max(...ys)).toBeCloseTo(6, 3);
    expect(Math.min(...zs)).toBeCloseTo(0, 3);
    expect(Math.max(...zs)).toBeCloseTo(6, 3);
  });

  it("reads |U| by trilinear sampling (uniform [2,0,0] → 2 in-domain)", () => {
    const g = planeScalarGrid(makeField(), YZ_PLANE, REGION, { step: 1 });
    let sawValid = false;
    for (let k = 0; k < g.nu * g.nv; k++) {
      if (g.valid[k]!) {
        sawValid = true;
        expect(g.speeds[k]!).toBeCloseTo(2, 6);
      }
    }
    expect(sawValid).toBe(true);
  });

  it("flags an off-domain plane invalid (speed 0, valid 0) — no NaN/leak", () => {
    // a plane at x=10 is entirely outside the sample box (x ∈ [0,7]) → every
    // vertex is off-domain: valid 0, speed 0 (never a NaN from the sampler).
    const g = planeScalarGrid(
      makeField(),
      { normal: [1, 0, 0], point: [10, 3, 3] },
      REGION,
      { step: 1 }
    );
    for (let k = 0; k < g.nu * g.nv; k++) {
      expect(g.valid[k]!).toBe(0);
      expect(g.speeds[k]!).toBe(0);
    }
  });

  it("a wide region stretches to exactly maxRes per axis (the contour covers the plane)", () => {
    // region 100 m across on a 1-m grid, maxRes 32 → the spacing stretches so
    // the grid still spans the whole extent with exactly 32 vertices/axis.
    const region: BBox = { min: [0, 0, 0], max: [3, 100, 100] };
    const g = planeScalarGrid(
      makeField(),
      { normal: [1, 0, 0], point: [3, 0, 0] },
      region,
      { step: 1, maxRes: 32 }
    );
    expect(g.nu).toBe(32);
    expect(g.nv).toBe(32);
  });

  it("a degenerate (zero-span) region yields a minimal grid, not a crash", () => {
    const g = planeScalarGrid(
      makeField(),
      YZ_PLANE,
      { min: [0, 0, 0], max: [6, 6, 6] }, // region fine, but…
      { step: 1 }
    );
    // …collapse the region to a point: the span is ~0, the grid is a 2×2 sliver.
    const tiny = planeScalarGrid(
      makeField(),
      YZ_PLANE,
      { min: [3, 3, 3], max: [3, 3, 3] },
      { step: 1 }
    );
    expect(tiny.nu).toBe(2);
    expect(tiny.nv).toBe(2);
    expect(g.nu).toBeGreaterThanOrEqual(tiny.nu);
  });
});
