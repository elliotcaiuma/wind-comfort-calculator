import { describe, expect, it } from "vitest";
import {
  cameraPolar,
  cameraSpherical,
  formatCartesianReadout,
  formatPolarReadout,
  formatReadout,
} from "../src/viewer/cameraSpherical";

const near = (a: number, b: number) => expect(a).toBeCloseTo(b, 10);

// Inputs are THREE.JS camera coords (x right, y up, z toward viewer); the
// module converts to the PHYSICS z-up frame internally, so the expected angles
// below are physics-frame (up = +z, azimuth from +x toward +y).
describe("cameraSpherical (input three.js coords, output physics z-up frame)", () => {
  it("straight above the target -> elevation 90, azimuth 0", () => {
    // three [0,10,0] = physics +z (up)
    const s = cameraSpherical([0, 10, 0], [0, 0, 0]);
    near(s.r, 10);
    near(s.elevationDeg, 90);
    near(s.azimuthDeg, 0);
  });

  it("along +x -> elevation 0, azimuth 0", () => {
    // three +x = physics +x
    const s = cameraSpherical([10, 0, 0], [0, 0, 0]);
    near(s.elevationDeg, 0);
    near(s.azimuthDeg, 0);
  });

  it("along three +z (toward viewer) -> physics -y, azimuth -90", () => {
    // three [0,0,10] = physics [0,-10,0] -> -y
    near(cameraSpherical([0, 0, 10], [0, 0, 0]).azimuthDeg, -90);
  });

  it("along -x -> azimuth 180; along three -z (physics +y) -> azimuth 90", () => {
    near(cameraSpherical([-10, 0, 0], [0, 0, 0]).azimuthDeg, 180);
    // three [0,0,-10] = physics [0,10,0] -> +y
    near(cameraSpherical([0, 0, -10], [0, 0, 0]).azimuthDeg, 90);
  });

  it("45° up over the +x axis -> elevation 45, azimuth 0, r = 10√2", () => {
    // three [10,10,0] = physics [10,0,10]
    const s = cameraSpherical([10, 10, 0], [0, 0, 0]);
    near(s.elevationDeg, 45);
    near(s.azimuthDeg, 0);
    near(s.r, 10 * Math.SQRT2);
  });

  it("is relative to the target, not the world origin", () => {
    // three [0,0,10] = physics [0,-10,0]; target three [-10,0,0] = physics [-10,0,0]
    const s = cameraSpherical([0, 0, 10], [-10, 0, 0]);
    near(s.azimuthDeg, -45);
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

describe("cameraPolar (θ from up, φ azimuth, r radius)", () => {
  it("θ = 90° − elevation and φ = azimuth", () => {
    const p = cameraPolar([10, 10, 0], [0, 0, 0]); // 45° up over +x
    near(p.r, 10 * Math.SQRT2);
    near(p.thetaDeg, 45); // 90 - 45
    near(p.phiDeg, 0); // along +x
  });

  it("straight above -> θ 0, horizontal -> θ 90", () => {
    near(cameraPolar([0, 10, 0], [0, 0, 0]).thetaDeg, 0);
    near(cameraPolar([10, 0, 0], [0, 0, 0]).thetaDeg, 90);
  });

  it("returns zeros when pos === target", () => {
    expect(cameraPolar([3, 3, 3], [3, 3, 3])).toEqual({
      r: 0,
      thetaDeg: 90,
      phiDeg: 0,
    });
  });
});

describe("formatPolarReadout / formatCartesianReadout / formatReadout", () => {
  it("formats polar as whole degrees and r in metres", () => {
    expect(
      formatPolarReadout({ r: 210, thetaDeg: 45.4, phiDeg: -90.4 })
    ).toBe("θ 45°  φ -90°  r 210 m");
  });

  it("formats cartesian as the camera's world position in metres (physics z-up)", () => {
    // three [150,65,150] = physics [150,-150,65]
    expect(formatCartesianReadout([150, 65, 150])).toBe(
      "x 150 m  y -150 m  z 65 m"
    );
  });

  it("formatReadout dispatches on the mode (world-anchored)", () => {
    const pos: [number, number, number] = [10, 10, 0]; // three = physics [10,0,10]
    expect(formatReadout("cartesian", pos)).toBe("x 10 m  y 0 m  z 10 m");
    expect(formatReadout("spherical", pos)).toBe("θ 45°  φ 0°  r 14 m");
  });

  it("tracks the camera as it PANS (world-anchored, not target-relative)", () => {
    // A pan moves the camera through the world; the readout must follow.
    expect(formatReadout("cartesian", [100, 40, 60])).toBe(
      "x 100 m  y -60 m  z 40 m"
    );
    expect(formatReadout("cartesian", [112, 40, 60])).toBe(
      "x 112 m  y -60 m  z 40 m"
    );
    // Spherical is anchored to the scene origin, so a lateral pan shifts it too.
    expect(formatReadout("spherical", [100, 0, 0])).toContain("φ 0°");
    // three [0,0,100] = physics [0,-100,0] -> azimuth -90
    expect(formatReadout("spherical", [0, 0, 100])).toContain("φ -90°");
  });
});
