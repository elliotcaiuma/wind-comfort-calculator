// Axis / direction gizmo (Phase 1.5 A.3): a small XYZ triad parented to the
// camera. `main.ts` counter-rotates it each frame (gizmo.quaternion =
// camera.quaternion⁻¹) so its axes track the WORLD axes as the view orbits —
// not the screen. It shows the PHYSICS (z-up) frame, not the three.js one: each
// arrow is a physics basis vector mapped through foamToThree, so up is Z and the
// +y axis points to three -z. The camera-position readout math/formatting lives
// in cameraSpherical.ts (same frame); the gizmoLocalPosition helper is pure and
// unit-tested, the three.js/DOM builders thin and fact-checked on :5174.

import * as THREE from "three";
import { foamToThree, type Vec3 } from "./geometry";

const RADIUS = 1.0;
const LABEL_OFFSET = 1.5;
// the standard physics colour convention: X red, Y green, Z (up) blue.
const COLORS = { x: 0xef4444, y: 0x22c55e, z: 0x3b82f6 } as const;

/** Place a camera-parented object so its centre sits at NDC (nx, ny) — e.g.
 *  (-0.78, -0.78) = bottom-left — at depth `d` in front of the camera. Pure
 *  camera math (works headless on a PerspectiveCamera). */
export function gizmoLocalPosition(
  cam: THREE.PerspectiveCamera,
  nx: number,
  ny: number,
  d: number
): THREE.Vector3 {
  const tanV = Math.tan(THREE.MathUtils.degToRad(cam.fov) / 2);
  const tanH = tanV * cam.aspect;
  return new THREE.Vector3(nx * d * tanH, ny * d * tanV, -d);
}

/** A single canvas-backed letter sprite; null when no DOM/canvas is available
 *  (headless node) so the triad still constructs for the unit tests. */
function makeAxisLabel(letter: string, color: number): THREE.Sprite | null {
  if (typeof document === "undefined") return null;
  const ss = 2; // 2× for crisp text
  const canvas = document.createElement("canvas");
  canvas.width = 48 * ss;
  canvas.height = 48 * ss;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  ctx.scale(ss, ss);
  ctx.font = "700 30px system-ui, sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillStyle = `#${color.toString(16).padStart(6, "0")}`;
  ctx.fillText(letter, 24, 25);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  const spr = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthTest: false }));
  spr.scale.set(0.7, 0.7, 1);
  return spr;
}

/** A view-aligned triad showing the PHYSICS (z-up) frame: red +x, green +y,
 *  blue +z (up). Parent it to the camera and set its position via
 *  gizmoLocalPosition to pin it to a corner. depthTest is off so it always
 *  draws over the scene. */
export function buildAxisGizmo(showLabels = true): THREE.Group {
  const g = new THREE.Group();
  const axis = (dir: Vec3, color: number): THREE.Line => {
    const geo = new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(0, 0, 0),
      new THREE.Vector3(...dir).multiplyScalar(RADIUS),
    ]);
    return new THREE.Line(geo, new THREE.LineBasicMaterial({ color, depthTest: false }));
  };
  // physics basis vectors expressed in three.js space via foamToThree (physics
  // (x,y,z) -> three (x, z, -y)): up (+z) -> three +y, the +y axis -> three -z.
  const X = foamToThree([1, 0, 0]);
  const Y = foamToThree([0, 1, 0]);
  const Z = foamToThree([0, 0, 1]);
  g.add(axis(X, COLORS.x));
  g.add(axis(Y, COLORS.y));
  g.add(axis(Z, COLORS.z));
  if (showLabels) {
    const add = (dir: Vec3, letter: string, color: number) => {
      const s = makeAxisLabel(letter, color);
      if (s) {
        s.position.set(
          dir[0]! * LABEL_OFFSET,
          dir[1]! * LABEL_OFFSET,
          dir[2]! * LABEL_OFFSET
        );
        g.add(s);
      }
    };
    add(X, "X", COLORS.x);
    add(Y, "Y", COLORS.y);
    add(Z, "Z", COLORS.z);
  }
  return g;
}
