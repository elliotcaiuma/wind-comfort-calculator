// Axis / direction gizmo (Phase 1.5 A.3): a small XYZ triad parented to the
// camera. `main.ts` counter-rotates it each frame (gizmo.quaternion =
// camera.quaternion⁻¹) so its axes track the WORLD axes as the view orbits —
// not the screen. It shows the PHYSICS (z-up) frame, not the three.js one: each
// arrow is a physics basis vector mapped through foamToThree, so up is Z and the
// +y axis points to three -z. `buildPhysicsAxes` is the ONE place that frame is
// drawn — the corner gizmo (buildAxisGizmo) and the scene's on-origin axes
// (scene.ts sizeGround, the Viewer + Setup preview) both build from it, so they
// can't disagree. The camera-position readout math/formatting lives in
// cameraSpherical.ts (same frame); the gizmoLocalPosition helper is pure and
// unit-tested, the three.js/DOM builders thin and fact-checked on :5174.

import * as THREE from "three";
import { foamToThree, type Vec3 } from "./geometry";

const RADIUS = 1.0;
// a labelled letter sits this far PAST the arrow tip (the gizmo's letters are
// 0.5 units beyond the unit-length tip, i.e. at 1.5).
const LABEL_GAP = 0.5;
// the standard physics colour convention: X red, Y green, Z (up) blue.
const COLORS = { x: 0xef4444, y: 0x22c55e, z: 0x3b82f6 } as const;

/** A physics-frame triad (buildPhysicsAxes) that the caller can free: a
 *  THREE.Group has no built-in dispose (AxesHelper does), so the lines' geometry
 *  + materials — and any label sprites' texture + material, but NEVER the shared
 *  Sprite geometry — are freed explicitly. */
export interface PhysicsAxes extends THREE.Group {
  dispose(): void;
}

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

/** A triad showing the PHYSICS (z-up) frame — red +x, green +y, blue +z (up) —
 *  at `length`. Each arrow is a physics basis vector mapped through foamToThree
 *  (physics (x,y,z) -> three (x, z, -y)), so up is +z and +y points to three -z.
 *  `depthTest: false` for the camera HUD (always draws over the scene); the
 *  scene's origin axes use the default (true, so a building occludes them).
 *  `showLabels` adds X/Y/Z letter sprites (the corner gizmo). This is the single
 *  source of truth for "which way is up" on screen. */
export function buildPhysicsAxes(
  length: number,
  opts: { depthTest?: boolean; showLabels?: boolean } = {}
): PhysicsAxes {
  const { depthTest = true, showLabels = false } = opts;
  const g = new THREE.Group() as PhysicsAxes;
  const axis = (dir: Vec3, color: number): THREE.Line => {
    const geo = new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(0, 0, 0),
      new THREE.Vector3(...dir).multiplyScalar(length),
    ]);
    return new THREE.Line(geo, new THREE.LineBasicMaterial({ color, depthTest }));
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
          dir[0]! * (length + LABEL_GAP),
          dir[1]! * (length + LABEL_GAP),
          dir[2]! * (length + LABEL_GAP)
        );
        g.add(s);
      }
    };
    add(X, "X", COLORS.x);
    add(Y, "Y", COLORS.y);
    add(Z, "Z", COLORS.z);
  }
  g.dispose = () => {
    for (const c of g.children) {
      if (c instanceof THREE.Sprite) {
        // Sprite.geometry is a module-level singleton shared by EVERY Sprite —
        // disposing it would break all sprites. Free only the label texture + mat.
        const mat = c.material as THREE.SpriteMaterial;
        mat.map?.dispose();
        mat.dispose();
      } else if (c instanceof THREE.Line) {
        c.geometry.dispose();
        (c.material as THREE.Material).dispose();
      }
    }
  };
  return g;
}

/** A view-aligned triad for the camera HUD: the physics frame (buildPhysicsAxes)
 *  at unit radius, depthTest off so it draws over the scene. Parent it to the
 *  camera and set its position via gizmoLocalPosition to pin it to a corner.
 *  `showLabels` defaults on (the HUD) but the tests build a label-less triad to
 *  assert the bare line endpoints. */
export function buildAxisGizmo(showLabels = true): PhysicsAxes {
  return buildPhysicsAxes(RADIUS, { depthTest: false, showLabels });
}
