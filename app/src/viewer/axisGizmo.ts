// Axis / direction gizmo (Phase 1.5 A.3): a small view-aligned XYZ triad
// parented to the camera (so it always shows the world axes as seen from the
// current view), plus a DOM readout of the camera's spherical position. The
// spherical MATH (cameraSpherical) and the readout/offset helpers are pure and
// unit-tested; the three.js/DOM builders are thin and fact-checked on :5174.

import * as THREE from "three";
import type { Spherical } from "./cameraSpherical";

const RADIUS = 1.0;
const LABEL_OFFSET = 1.5;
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

/** A view-aligned XYZ triad (red +x, green +y, blue +z). Parent it to the
 *  camera and set its position via gizmoLocalPosition to pin it to a corner.
 *  depthTest is off so it always draws over the scene. */
export function buildAxisGizmo(showLabels = true): THREE.Group {
  const g = new THREE.Group();
  const axis = (dir: [number, number, number], color: number): THREE.Line => {
    const geo = new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(0, 0, 0),
      new THREE.Vector3(...dir).multiplyScalar(RADIUS),
    ]);
    return new THREE.Line(geo, new THREE.LineBasicMaterial({ color, depthTest: false }));
  };
  g.add(axis([1, 0, 0], COLORS.x));
  g.add(axis([0, 1, 0], COLORS.y));
  g.add(axis([0, 0, 1], COLORS.z));
  if (showLabels) {
    const add = (p: [number, number, number], letter: string, color: number) => {
      const s = makeAxisLabel(letter, color);
      if (s) {
        s.position.set(p[0], p[1], p[2]);
        g.add(s);
      }
    };
    add([LABEL_OFFSET, 0, 0], "X", COLORS.x);
    add([0, LABEL_OFFSET, 0], "Y", COLORS.y);
    add([0, 0, LABEL_OFFSET], "Z", COLORS.z);
  }
  return g;
}

/** Pure: the bottom-left readout text for a camera spherical position. */
export function formatSphericalReadout(s: Spherical): string {
  const a = Math.round(s.azimuthDeg);
  const e = Math.round(s.elevationDeg);
  return `az ${a}°  el ${e}°  r ${s.r.toFixed(0)} m`;
}
