import { describe, expect, it } from "vitest";
import { foamToThree } from "../src/viewer/geometry";

const eq = (a: number[], b: number[]) =>
  a.forEach((v, i) => expect(v).toBeCloseTo(b[i]!, 12)); // toBeCloseTo: -0 == 0

describe("foamToThree: (x, y, z)_foam -> (x, z, -y)_three", () => {
  it("maps the basis", () => {
    eq(foamToThree([1, 0, 0]), [1, 0, 0]);
    eq(foamToThree([0, 1, 0]), [0, 0, -1]);
    eq(foamToThree([0, 0, 1]), [0, 1, 0]); // up stays up
  });

  it("is a proper rotation (det +1): preserves length, dot products, handedness", () => {
    const a: [number, number, number] = [3, -4, 12];
    const b: [number, number, number] = [0, 1, 0];
    const w = foamToThree(a);
    const u = foamToThree(b);
    expect(Math.hypot(w[0], w[1], w[2])).toBeCloseTo(
      Math.hypot(a[0], a[1], a[2]),
      10
    );
    const dot = (p: number[], q: number[]) => p[0]! * q[0]! + p[1]! * q[1]! + p[2]! * q[2]!;
    expect(dot(w, u)).toBeCloseTo(dot(a, b), 10);
    // det = +1: the image of e1 x e2 equals the image of e3
    const cross = (p: number[], q: number[]): number[] => [
      p[1]! * q[2]! - p[2]! * q[1]!,
      p[2]! * q[0]! - p[0]! * q[2]!,
      p[0]! * q[1]! - p[1]! * q[0]!,
    ];
    const e1 = foamToThree([1, 0, 0]);
    const e2 = foamToThree([0, 1, 0]);
    const e3 = foamToThree([0, 0, 1]);
    eq(cross(e1, e2), e3);
  });

  it("az=270 freestream (0,-1,0)_foam -> (0,0,1)_three", () => {
    eq(foamToThree([0, -1, 0]), [0, 0, 1]);
  });
});
