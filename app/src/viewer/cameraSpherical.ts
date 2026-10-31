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
