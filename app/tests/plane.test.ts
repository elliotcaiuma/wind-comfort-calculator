import { describe, expect, it } from "vitest";
import {
  equationFromPlane,
  normalAzEl,
  planeAt,
  planeBasis,
  planeFromEquation,
  planeOffset,
  type Plane,
} from "../src/viewer/plane";
import type { Vec3 } from "../src/viewer/geometry";

const dot = (a: Vec3, b: Vec3): number => a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]!;
const len = (a: Vec3): number => Math.hypot(a[0]!, a[1]!, a[2]!);

describe("planeBasis: two orthonormal in-plane axes", () => {
  const normals: Vec3[] = [
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
    [0, 0, -1],
    [1 / Math.sqrt(2), 1 / Math.sqrt(2), 0],
    [1 / Math.sqrt(3), 1 / Math.sqrt(3), 1 / Math.sqrt(3)],
    [0, 1 / Math.sqrt(2), 1 / Math.sqrt(2)],
  ];
  for (const n of normals) {
    it(`is orthonormal + right-handed for n = (${n.map((x) => x.toFixed(2)).join(", ")})`, () => {
      const { u, v } = planeBasis(n);
      expect(len(u)).toBeCloseTo(1, 12);
      expect(len(v)).toBeCloseTo(1, 12);
      expect(dot(u, v)).toBeCloseTo(0, 12);
      expect(dot(u, n)).toBeCloseTo(0, 12); // in-plane
      expect(dot(v, n)).toBeCloseTo(0, 12);
    });
  }
});

describe("equation ↔ plane round-trip", () => {
  const center: Vec3 = [40, 20, 10];
  const cases: [number, number, number, number][] = [
    [0, 0, 1, 25], // horizontal z = 25
    [1, 0, 0, 40], // yz-plane x = 40
    [0, 1, 0, 20], // xz-plane y = 20
    [1, 1, 0, 60], // 45° vertical: x + y = 60
    [1, 1, 1, 70], // slanted
  ];
  for (const [a, b, c, d] of cases) {
    it(`recovers ${a}x + ${b}y + ${c}z = ${d}`, () => {
      const p = planeFromEquation(a, b, c, d, center)!;
      expect(p).not.toBeNull();
      const eq = equationFromPlane(p);
      // the plane satisfies a·x + b·y + c·z = d at its anchor point
      expect(
        eq.a * p.point[0]! + eq.b * p.point[1]! + eq.c * p.point[2]!
      ).toBeCloseTo(eq.d, 9);
      // normalised: the equation is the SAME plane, scaled
      expect(eq.a).toBeCloseTo(a / Math.hypot(a, b, c), 12);
      expect(eq.d).toBeCloseTo(d / Math.hypot(a, b, c), 12);
    });
  }

  it("rejects a degenerate (zero) normal", () => {
    expect(planeFromEquation(0, 0, 0, 1, center)).toBeNull();
  });

  it("a non-unit normal is normalised to the same plane", () => {
    const a = planeFromEquation(0, 0, 2, 50, center)!;
    const b = planeFromEquation(0, 0, 1, 25, center)!;
    // 2z = 50 and z = 25 are the same plane: same offset from centre
    expect(planeOffset(a, center)).toBeCloseTo(planeOffset(b, center), 9);
    expect(a.normal[2]).toBeCloseTo(1, 12);
  });
});

describe("planeAt / planeOffset", () => {
  const center: Vec3 = [40, 20, 10];
  it("offset is the signed distance along the normal", () => {
    const p = planeAt([0, 0, 1], 7, center);
    expect(p.point[2]!).toBeCloseTo(17, 9); // center.z + 7
    expect(planeOffset(p, center)).toBeCloseTo(7, 9);
  });

  it("round-trips through offset", () => {
    const p0 = planeAt([1, 0, 0], -3, center);
    expect(planeOffset(p0, center)).toBeCloseTo(-3, 9);
    const p1 = planeAt(p0.normal, planeOffset(p0, center), center);
    expect(p1.point).toEqual(p0.point);
  });
});

describe("planeFromEquation: anchor sits at the building centre + offset", () => {
  const center: Vec3 = [40, 20, 10];
  it("places the point on the plane through the centre-relative offset", () => {
    // z = 25 with centre z = 10 -> offset +15 along +z
    const p = planeFromEquation(0, 0, 1, 25, center)!;
    expect(planeOffset(p, center)).toBeCloseTo(15, 9);
    expect(p.point[2]!).toBeCloseTo(25, 9);
  });
});

describe("normalAzEl: the derived readout's direction in degrees", () => {
  it("+x is azimuth 0°, elevation 0°", () => {
    expect(normalAzEl([1, 0, 0])).toEqual({ azDeg: 0, elDeg: 0 });
  });
  it("+y is azimuth 90°", () => {
    expect(normalAzEl([0, 1, 0])).toEqual({ azDeg: 90, elDeg: 0 });
  });
  it("−x wraps to azimuth 180°", () => {
    expect(normalAzEl([-1, 0, 0])).toEqual({ azDeg: 180, elDeg: 0 });
  });
  it("−y wraps to 270° (not −90)", () => {
    expect(normalAzEl([0, -1, 0])).toEqual({ azDeg: 270, elDeg: 0 });
  });
  it("+z is elevation +90° (azimuth of a vertical normal is its x/y projection)", () => {
    const { azDeg, elDeg } = normalAzEl([0, 0, 1]);
    expect(elDeg).toBeCloseTo(90, 9);
    expect(azDeg).toBe(0); // atan2(0, 0) = 0
  });
  it("a slanted normal reads the expected az/el", () => {
    const n = 1 / Math.sqrt(2);
    const { azDeg, elDeg } = normalAzEl([n, n, 0]);
    expect(azDeg).toBeCloseTo(45, 9);
    expect(elDeg).toBeCloseTo(0, 9);
  });
});
