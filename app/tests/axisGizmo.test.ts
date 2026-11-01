import { describe, expect, it } from "vitest";
import * as THREE from "three";
import { buildAxisGizmo, gizmoLocalPosition } from "../src/viewer/axisGizmo";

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

  // The triad must show the PHYSICS (z-up) frame, not the raw three.js one.
  // Each line's second vertex is the axis endpoint (start is the origin, and the
  // unit basis vector × RADIUS(=1) is the direction itself). If the mapping ever
  // regressed to three's identity frame, the green (+y) and blue (+z) arrows
  // would swap into the wrong axes.
  const endpoint = (line: THREE.Line): [number, number, number] => {
    const a = (line.geometry.attributes.position as THREE.BufferAttribute)
      .array as Float32Array;
    return [a[3]!, a[4]!, a[5]!];
  };

  it("maps the physics basis vectors through foamToThree (z-up, +y -> three -z)", () => {
    const g = buildAxisGizmo(false);
    // X red, Y green, Z blue — added in that order (children 0, 1, 2).
    expect(endpoint(g.children[0] as THREE.Line)).toEqual([1, 0, 0]); // +x
    expect(endpoint(g.children[1] as THREE.Line)).toEqual([0, 0, -1]); // +y -> three -z
    expect(endpoint(g.children[2] as THREE.Line)).toEqual([0, 1, 0]); // +z -> three +y (up)
  });
});
