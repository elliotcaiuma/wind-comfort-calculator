import { describe, expect, it } from "vitest";
import {
  rayPlaneIntersect,
  rayPlaneSlide,
  trackballNormal,
  type Ray,
} from "../src/viewer/planeDrag";
import type { Plane } from "../src/viewer/plane";
import type { Vec3 } from "../src/viewer/geometry";

const dot = (a: Vec3, b: Vec3) => a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]!;
const len = (a: Vec3) => Math.hypot(a[0]!, a[1]!, a[2]!);

describe("rayPlaneIntersect", () => {
  const plane: Plane = { normal: [0, 0, 1], point: [0, 0, 0] }; // z = 0

  it("hits the plane at the expected point", () => {
    const ray: Ray = { origin: [2, 3, 5], dir: [0, 0, -1] };
    const p = rayPlaneIntersect(ray, plane)!;
    expect(p[0]!).toBeCloseTo(2, 9);
    expect(p[1]!).toBeCloseTo(3, 9);
    expect(p[2]!).toBeCloseTo(0, 9);
  });

  it("returns null for a ray parallel to the plane", () => {
    const ray: Ray = { origin: [0, 0, 5], dir: [1, 0, 0] };
    expect(rayPlaneIntersect(ray, plane)).toBeNull();
  });

  it("returns null when the plane is behind the ray (t < 0)", () => {
    const ray: Ray = { origin: [0, 0, -5], dir: [0, 0, -1] }; // pointing away
    expect(rayPlaneIntersect(ray, plane)).toBeNull();
  });
});

describe("rayPlaneSlide: slide along the normal only", () => {
  it("a ray straight down the normal can't distinguish parallel planes → null", () => {
    const plane: Plane = { normal: [0, 0, 1], point: [0, 0, 0] };
    const ray: Ray = { origin: [3, 0, 5], dir: [0, 0, -1] };
    expect(rayPlaneSlide(ray, plane)).toBeNull();
  });

  it("an oblique ray through the anchor line slides the plane to it", () => {
    // anchor line = z-axis; the ray [t, 0, 10−t] passes through (0,0,10) on the
    // line, so the slide is +10.
    const plane: Plane = { normal: [0, 0, 1], point: [0, 0, 0] };
    const ray: Ray = { origin: [0, 0, 10], dir: [1, 0, -1] };
    expect(rayPlaneSlide(ray, plane)).toBeCloseTo(10, 6);
  });

  it("slides only along the normal, never sideways", () => {
    // the plane's anchor moves purely along +z; a ray offset in x/y only shifts
    // the slide amount, never the in-plane position (which stays anchored).
    const plane: Plane = { normal: [0, 0, 1], point: [1, 2, 0] };
    const ray: Ray = { origin: [1, 2, 10], dir: [0, 0, -1] };
    expect(rayPlaneSlide(ray, plane)).toBeNull(); // vertical ray ∥ anchor line
    const oblique: Ray = { origin: [1, 2, 10], dir: [1, 0, -1] };
    expect(rayPlaneSlide(oblique, plane)).toBeCloseTo(10, 6);
  });
});

describe("trackballNormal: re-point the normal, keeping it unit", () => {
  it("preserves the normal when from ≈ to", () => {
    const n = trackballNormal([0, 0, 1], [1, 0, 0], [1, 0, 0]);
    expect(n[0]!).toBeCloseTo(0, 9);
    expect(n[1]!).toBeCloseTo(0, 9);
    expect(n[2]!).toBeCloseTo(1, 9);
  });

  it("a 90° rotation of +z about −y gives −x", () => {
    // rotating the sphere point +x → +z rotates the normal by the same 90° about
    // the same axis: +z → −x.
    const n = trackballNormal([0, 0, 1], [1, 0, 0], [0, 0, 1]);
    expect(n[0]!).toBeCloseTo(-1, 9);
    expect(n[1]!).toBeCloseTo(0, 9);
    expect(n[2]!).toBeCloseTo(0, 9);
  });

  it("keeps the result unit for arbitrary sweeps", () => {
    const from: Vec3 = [1, 0, 0];
    const tos: Vec3[] = [
      [0, 1, 0],
      [0, 0, 1],
      [1 / Math.sqrt(2), 1 / Math.sqrt(2), 0],
      [-1, 0, 0],
    ];
    for (const to of tos) {
      const n = trackballNormal([0, 0, 1], from, to);
      expect(len(n)).toBeCloseTo(1, 9);
    }
  });

  it("rotating about the normal itself leaves it unchanged", () => {
    // from→to sweeps in the plane ⊥ to +z, so the axis of rotation is +z.
    const n = trackballNormal([0, 0, 1], [1, 0, 0], [0, 1, 0]);
    expect(n[0]!).toBeCloseTo(0, 9);
    expect(n[1]!).toBeCloseTo(0, 9);
    expect(n[2]!).toBeCloseTo(1, 9);
  });
});
