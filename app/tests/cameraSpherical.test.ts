import { describe, expect, it } from "vitest";
import { cameraSpherical } from "../src/viewer/cameraSpherical";

const near = (a: number, b: number) => expect(a).toBeCloseTo(b, 10);

describe("cameraSpherical (three.js coords: x right, y up, z toward viewer)", () => {
  it("straight above the target -> elevation 90, azimuth 0", () => {
    const s = cameraSpherical([0, 10, 0], [0, 0, 0]);
    near(s.r, 10);
    near(s.elevationDeg, 90);
    near(s.azimuthDeg, 0);
  });

  it("along +x -> elevation 0, azimuth 0", () => {
    const s = cameraSpherical([10, 0, 0], [0, 0, 0]);
    near(s.elevationDeg, 0);
    near(s.azimuthDeg, 0);
  });

  it("along +z -> azimuth 90", () => {
    near(cameraSpherical([0, 0, 10], [0, 0, 0]).azimuthDeg, 90);
  });

  it("along -x -> azimuth 180; along -z -> azimuth -90", () => {
    near(cameraSpherical([-10, 0, 0], [0, 0, 0]).azimuthDeg, 180);
    near(cameraSpherical([0, 0, -10], [0, 0, 0]).azimuthDeg, -90);
  });

  it("45° up over the +x axis -> elevation 45, azimuth 0, r = 10√2", () => {
    const s = cameraSpherical([10, 10, 0], [0, 0, 0]);
    near(s.elevationDeg, 45);
    near(s.azimuthDeg, 0);
    near(s.r, 10 * Math.SQRT2);
  });

  it("is relative to the target, not the world origin", () => {
    const s = cameraSpherical([0, 0, 10], [-10, 0, 0]);
    near(s.azimuthDeg, 45);
    near(s.elevationDeg, 0);
    near(s.r, 10 * Math.SQRT2);
  });

  it("returns zeros when pos === target (no NaN)", () => {
    expect(cameraSpherical([3, 3, 3], [3, 3, 3])).toEqual({
      r: 0,
      azimuthDeg: 0,
      elevationDeg: 0,
    });
  });
});
