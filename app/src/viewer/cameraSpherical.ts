// Pure camera -> spherical readout for the axes/direction HUD (Phase 1.5 A.3).
// Works in three.js coordinates (x right, y up, z toward viewer). No three.js
// import, so it runs under vitest's node environment.

import type { Vec3 } from "./geometry";

export interface Spherical {
  /** distance from target to camera (m) */
  r: number;
  /** angle in the horizontal (x-z) plane, from +x toward +z; degrees, -180..180 */
  azimuthDeg: number;
  /** angle above the horizontal plane; degrees, +90 straight up / -90 down */
  elevationDeg: number;
}

/** Spherical position of `pos` around `target`. Returns zeros when the two
 *  coincide (avoids asin/atan2 NaN). */
export function cameraSpherical(pos: Vec3, target: Vec3): Spherical {
  const dx = pos[0]! - target[0]!;
  const dy = pos[1]! - target[1]!;
  const dz = pos[2]! - target[2]!;
  const r = Math.hypot(dx, dy, dz);
  if (r < 1e-9) return { r: 0, azimuthDeg: 0, elevationDeg: 0 };
  const elevationDeg = (Math.asin(dy / r) * 180) / Math.PI;
  const azimuthDeg = (Math.atan2(dz, dx) * 180) / Math.PI;
  return { r, azimuthDeg, elevationDeg };
}

/** Physics polar convention for the same camera position: θ = polar angle from
 *  the up axis (+y in three.js), φ = azimuth in the horizontal (x-z) plane,
 *  r = radius. This is the spherical readout the HUD shows (replaces az/el). */
export interface Polar {
  /** distance from target to camera (m) */
  r: number;
  /** polar angle from the up axis: 0 = straight above, 90 = horizontal, degrees */
  thetaDeg: number;
  /** azimuth in the horizontal plane; degrees, -180..180 */
  phiDeg: number;
}

/** Polar (θ/φ/r) position of `pos` around `target`, reusing `cameraSpherical`:
 *  θ = 90° − elevation, φ = azimuth. */
export function cameraPolar(pos: Vec3, target: Vec3): Polar {
  const s = cameraSpherical(pos, target);
  return { r: s.r, thetaDeg: 90 - s.elevationDeg, phiDeg: s.azimuthDeg };
}

/** Readout text for a polar camera position: "θ 45°  φ 135°  r 210 m". */
export function formatPolarReadout(p: Polar): string {
  return `θ ${Math.round(p.thetaDeg)}°  φ ${Math.round(p.phiDeg)}°  r ${p.r.toFixed(0)} m`;
}

/** Readout text for the camera's world position as Cartesian (x/y/z, metres).
 *  Absolute world coordinates — this is what makes the readout move when you
 *  pan (a target-relative offset would not, since a pan shifts the camera and
 *  the target together). */
export function formatCartesianReadout(pos: Vec3): string {
  return `x ${pos[0]!.toFixed(0)} m  y ${pos[1]!.toFixed(0)} m  z ${pos[2]!.toFixed(0)} m`;
}

export type CoordMode = "cartesian" | "spherical";

/** Fixed world anchor for the position readout: the scene origin. Anchoring to
 *  a fixed point (not the orbit target) makes the readout track the camera as
 *  it PANS — a pan moves camera and target by the same delta, so a target-
 *  relative quantity is invariant under a pan and would never update. */
const ORIGIN: Vec3 = [0, 0, 0];

/** Dispatch the camera *world-position* readout for the selected coordinate
 *  mode (spherical is anchored to the scene origin). */
export function formatReadout(mode: CoordMode, pos: Vec3): string {
  return mode === "cartesian"
    ? formatCartesianReadout(pos)
    : formatPolarReadout(cameraPolar(pos, ORIGIN));
}
