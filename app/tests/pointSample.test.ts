// Phase 1.8: the point-inspection coordinate math + field sampling.
import { describe, expect, it } from "vitest";
import {
  cartesianToSpherical,
  samplePoint,
  sphericalToCartesian,
} from "../src/viewer/pointSample";
import type { UniformField } from "../src/viewer/geometry";

const vecNear = (got: number[], want: number[], p = 9): void => {
  for (let i = 0; i < 3; i++) expect(got[i]!).toBeCloseTo(want[i]!, p);
};

describe("sphericalToCartesian", () => {
  it("maps the basis directions (pole = +z up)", () => {
    vecNear(sphericalToCartesian({ r: 1, thetaDeg: 0, phiDeg: 0 }), [0, 0, 1]);
    vecNear(sphericalToCartesian({ r: 1, thetaDeg: 90, phiDeg: 0 }), [1, 0, 0]);
    vecNear(sphericalToCartesian({ r: 1, thetaDeg: 90, phiDeg: 90 }), [0, 1, 0]);
    vecNear(sphericalToCartesian({ r: 1, thetaDeg: 180, phiDeg: 0 }), [0, 0, -1]);
  });
  it("scales with r and honours φ across quadrants", () => {
    vecNear(sphericalToCartesian({ r: 2, thetaDeg: 90, phiDeg: 180 }), [-2, 0, 0]);
    const c = Math.cos(Math.PI / 4); // = sin(π/4) to within 1 ulp
    vecNear(sphericalToCartesian({ r: 1, thetaDeg: 90, phiDeg: 45 }), [c, c, 0]);
  });
});

describe("cartesianToSpherical", () => {
  it("inverts the basis directions", () => {
    const up = cartesianToSpherical(0, 0, 1);
    expect(up.r).toBeCloseTo(1, 12);
    expect(up.thetaDeg).toBeCloseTo(0, 12);
    expect(up.phiDeg).toBeCloseTo(0, 12);
    expect(cartesianToSpherical(1, 0, 0).thetaDeg).toBeCloseTo(90, 12);
    expect(cartesianToSpherical(0, 1, 0).phiDeg).toBeCloseTo(90, 12);
    const nx = cartesianToSpherical(-2, 0, 0);
    expect(nx.r).toBeCloseTo(2, 12);
    expect(nx.phiDeg).toBeCloseTo(180, 12);
  });
  it("maps the origin to zeros", () => {
    expect(cartesianToSpherical(0, 0, 0)).toEqual({ r: 0, thetaDeg: 0, phiDeg: 0 });
  });
  it("round-trips a general point", () => {
    const p = sphericalToCartesian({ r: 7, thetaDeg: 58, phiDeg: 180 });
    vecNear(sphericalToCartesian(cartesianToSpherical(p[0], p[1], p[2])), p);
  });
});

describe("samplePoint", () => {
  // constant field: velocity (2,0,1), pressure 5, on a 4×4×4 grid at the origin
  function makeField(): { vel: UniformField; pres: UniformField } {
    const [nx, ny, nz] = [4, 4, 4];
    const n = nx * ny * nz;
    const vel = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) {
      vel[i * 3] = 2;
      vel[i * 3 + 1] = 0;
      vel[i * 3 + 2] = 1;
    }
    const pres = new Float32Array(n).fill(5);
    const base = { origin: [0, 0, 0] as [number, number, number], spacing: [1, 1, 1] as [number, number, number], dims: [nx, ny, nz] as [number, number, number] };
    return {
      vel: { ...base, values: vel, channels: 3 },
      pres: { ...base, values: pres, channels: 1 },
    };
  }

  it("reads a constant in-domain point (incl. Cp = (p − pRef)/q)", () => {
    const { vel, pres } = makeField();
    const r = samplePoint(vel, pres, [1.5, 2.5, 3.5], 0, 1);
    expect(r).not.toBeNull();
    expect(r!.ux).toBeCloseTo(2, 6);
    expect(r!.uy).toBeCloseTo(0, 6);
    expect(r!.uz).toBeCloseTo(1, 6);
    expect(r!.speed).toBeCloseTo(Math.hypot(2, 0, 1), 6);
    expect(r!.p).toBeCloseTo(5, 6);
    expect(r!.cp).toBeCloseTo(5, 6);
  });

  it("applies pRef and q to Cp", () => {
    const { vel, pres } = makeField();
    const r = samplePoint(vel, pres, [1, 1, 1], 3, 2);
    expect(r!.cp).toBeCloseTo((5 - 3) / 2, 6); // = 1
  });

  it("returns null outside the sampleable box but keeps the half-voxel band", () => {
    const { vel, pres } = makeField();
    expect(samplePoint(vel, pres, [10, 10, 10], 0, 1)).toBeNull();
    expect(samplePoint(vel, pres, [-1, 0, 0], 0, 1)).toBeNull(); // u = -1 < -0.5
    expect(samplePoint(vel, pres, [-0.25, 0, 0], 0, 1)).not.toBeNull();
  });
});
