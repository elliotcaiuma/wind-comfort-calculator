import { describe, expect, it } from "vitest";
import * as THREE from "three";
import {
  buildAxisGizmo,
  formatSphericalReadout,
  gizmoLocalPosition,
} from "../src/viewer/axisGizmo";

describe("gizmoLocalPosition (camera-space corner placement)", () => {
  const cam = new THREE.PerspectiveCamera(45, 1, 0.1, 3000); // aspect 1
  const tanV = Math.tan((45 / 2) * (Math.PI / 180)); // tan(22.5°) ≈ 0.41421

  it("centres the gizmo at NDC (0,0) straight ahead at depth d", () => {
    const p = gizmoLocalPosition(cam, 0, 0, 10);
    expect(p.x).toBeCloseTo(0, 10);
    expect(p.y).toBeCloseTo(0, 10);
    expect(p.z).toBeCloseTo(-10, 10);
  });

  it("maps NDC (+1,0) to the right edge and (0,+1) to the top edge", () => {
    const right = gizmoLocalPosition(cam, 1, 0, 10);
    const top = gizmoLocalPosition(cam, 0, 1, 10);
    expect(right.x).toBeCloseTo(10 * tanV, 10);
    expect(right.y).toBeCloseTo(0, 10);
    expect(top.x).toBeCloseTo(0, 10);
    expect(top.y).toBeCloseTo(10 * tanV, 10);
  });

  it("scales the offset linearly with depth (same NDC corner at any d)", () => {
    const a = gizmoLocalPosition(cam, -0.78, -0.78, 20);
    const b = gizmoLocalPosition(cam, -0.78, -0.78, 10);
    expect(a.x).toBeCloseTo(2 * b.x, 10);
    expect(a.y).toBeCloseTo(2 * b.y, 10);
    expect(a.z).toBeCloseTo(2 * b.z, 10);
  });
});

describe("buildAxisGizmo (headless: 3 axis lines, labels skipped w/o DOM)", () => {
  it("has exactly 3 line children when no DOM is available", () => {
    expect(buildAxisGizmo().children).toHaveLength(3);
    expect(buildAxisGizmo(false).children).toHaveLength(3);
  });
});

describe("formatSphericalReadout", () => {
  it("formats az/el as whole degrees and r in metres", () => {
    expect(
      formatSphericalReadout({ r: 210, azimuthDeg: 45.4, elevationDeg: 20.6 })
    ).toBe("az 45°  el 21°  r 210 m");
    expect(
      formatSphericalReadout({ r: 12.4, azimuthDeg: -90, elevationDeg: 0 })
    ).toBe("az -90°  el 0°  r 12 m");
  });
});
