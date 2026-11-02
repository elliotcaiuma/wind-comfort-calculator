import { describe, expect, it } from "vitest";
import {
  normalSpherical,
  planeAt,
  planeBasis,
  planeOffset,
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

describe("normalSpherical: the derived readout's direction in degrees", () => {
  it("+x is θ 90° (from +z), φ 0°", () => {
    expect(normalSpherical([1, 0, 0])).toEqual({ thetaDeg: 90, phiDeg: 0 });
  });
  it("+y is θ 90°, φ 90°", () => {
    expect(normalSpherical([0, 1, 0])).toEqual({ thetaDeg: 90, phiDeg: 90 });
  });
  it("−x wraps to φ 180°", () => {
    expect(normalSpherical([-1, 0, 0])).toEqual({ thetaDeg: 90, phiDeg: 180 });
  });
  it("−y wraps to φ 270° (not −90)", () => {
    expect(normalSpherical([0, -1, 0])).toEqual({ thetaDeg: 90, phiDeg: 270 });
  });
  it("+z is θ 0° (φ of a vertical normal is its x/y projection, 0 here)", () => {
    const { thetaDeg, phiDeg } = normalSpherical([0, 0, 1]);
    expect(thetaDeg).toBeCloseTo(0, 9);
    expect(phiDeg).toBe(0); // atan2(0, 0) = 0
  });
  it("−z is θ 180° (straight down)", () => {
    expect(normalSpherical([0, 0, -1]).thetaDeg).toBeCloseTo(180, 9);
  });
  it("a slanted normal reads the expected θ/φ", () => {
    const n = 1 / Math.sqrt(2);
    const { thetaDeg, phiDeg } = normalSpherical([n, n, 0]);
    expect(thetaDeg).toBeCloseTo(90, 9); // in the horizontal plane
    expect(phiDeg).toBeCloseTo(45, 9);
  });
});
