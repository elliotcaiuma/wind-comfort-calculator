// Pure camera -> position readout for the axes/direction HUD (Phase 1.5 A.3).
// The caller passes the camera in THREE.JS coordinates (x right, y up, z toward
// viewer); this module converts to the PHYSICS (FOAM, z-up) frame — the single
// user-facing frame, shared with the point inspector and the gizmo — via the
// tested `threeToFoam`, then reports angles/coords in that frame. No three.js
// import, so it runs under vitest's node environment.

import { threeToFoam, type Vec3 } from "./geometry";

export interface Spherical {
  /** distance from target to camera (m) */
  r: number;
  /** azimuth in the physics horizontal (x-y) plane, from +x toward +y; degrees, -180..180 */
  azimuthDeg: number;
  /** angle above the horizontal plane (physics z-up); degrees, +90 straight up / -90 down */
  elevationDeg: number;
}

/** Spherical position of `pos` (three.js camera coords) around `target`,
 *  reported in the physics z-up frame (threeToFoam). Returns zeros when the
 *  two coincide (avoids asin/atan2 NaN). */
export function cameraSpherical(pos: Vec3, target: Vec3): Spherical {
  const pf = threeToFoam(pos);
  const tf = threeToFoam(target);
  const dx = pf[0]! - tf[0]!;
  const dy = pf[1]! - tf[1]!;
  const dz = pf[2]! - tf[2]!;
  const r = Math.hypot(dx, dy, dz);
  if (r < 1e-9) return { r: 0, azimuthDeg: 0, elevationDeg: 0 };
  const elevationDeg = (Math.asin(dz / r) * 180) / Math.PI;
  const azimuthDeg = (Math.atan2(dy, dx) * 180) / Math.PI;
  return { r, azimuthDeg, elevationDeg };
}

/** Physics polar convention for the same camera position: θ = polar angle from
 *  the up axis (+z, physics), φ = azimuth in the horizontal (x-y) plane,
 *  r = radius. This is the spherical readout the HUD shows (replaces az/el). */
export interface Polar {
  /** distance from target to camera (m) */
  r: number;
  /** polar angle from the up axis (+z): 0 = straight above, 90 = horizontal, degrees */
  thetaDeg: number;
  /** azimuth in the horizontal plane, from +x toward +y; degrees, -180..180 */
  phiDeg: number;
}

/** Polar (θ/φ/r) position of `pos` (three.js camera coords) around `target`,
 *  reusing `cameraSpherical`: θ = 90° − elevation, φ = azimuth — both in the
 *  physics z-up frame. */
export function cameraPolar(pos: Vec3, target: Vec3): Polar {
  const s = cameraSpherical(pos, target);
  return { r: s.r, thetaDeg: 90 - s.elevationDeg, phiDeg: s.azimuthDeg };
}

/** Readout text for a polar camera position: "θ 45°  φ 135°  r 210 m". */
export function formatPolarReadout(p: Polar): string {
  return `θ ${Math.round(p.thetaDeg)}°  φ ${Math.round(p.phiDeg)}°  r ${p.r.toFixed(0)} m`;
}

/** Readout text for the camera's world position as Cartesian (x/y/z, metres),
 *  in the physics z-up frame (threeToFoam). Absolute world coordinates — this
 *  is what makes the readout move when you pan (a target-relative offset would
 *  not, since a pan shifts the camera and the target together). */
export function formatCartesianReadout(pos: Vec3): string {
  const [fx, fy, fz] = threeToFoam(pos);
  return `x ${fx!.toFixed(0)} m  y ${fy!.toFixed(0)} m  z ${fz!.toFixed(0)} m`;
}

export type CoordMode = "cartesian" | "spherical";

/** Fixed world anchor for the position readout: the scene origin. Anchoring to
 *  a fixed point (not the orbit target) makes the readout track the camera as
 *  it PANS — a pan moves camera and target by the same delta, so a target-
 *  relative quantity is invariant under a pan and would never update. */
const ORIGIN: Vec3 = [0, 0, 0];

/** Dispatch the camera *world-position* readout for the selected coordinate
 *  mode (spherical is anchored to the scene origin); physics z-up frame. */
export function formatReadout(mode: CoordMode, pos: Vec3): string {
  return mode === "cartesian"
    ? formatCartesianReadout(pos)
    : formatPolarReadout(cameraPolar(pos, ORIGIN));
}
