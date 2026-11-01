// Point-inspection sampling (Phase 1.8): turn a user-entered point — Cartesian
// (x,y,z) or physics-polar spherical (r,θ,φ), all in world/FOAM coordinates —
// into a FOAM-space location and sample the velocity + pressure fields there.
// Pure (no three.js / no DOM), so the coordinate math and the sampling are
// node-unit-testable; the DOM readout lives in ui/pointInspector.ts.
//
// Spherical convention (anchored at the world origin, pole = +z = up):
//   r = radius from the origin (m), r >= 0
//   θ = polar angle from +z (up): 0 = straight up, 90 = the horizontal plane
//   φ = azimuth in the horizontal (x,y) plane, measured from +x toward +y
// so  x = r·sinθ·cosφ,  y = r·sinθ·sinφ,  z = r·cosθ.
//
// This is the physics-polar convention, but anchored in the FOAM (z-up) frame —
// it does NOT produce the same numbers as the camera HUD (viewer/
// cameraSpherical.ts), which works in the three.js (y-up) frame. r and θ match
// between the two, but the azimuth is sign-flipped: because foam +y maps to
// three −z, the same physical direction reads φ here = −(φ shown in the HUD).

import { sampleField, type UniformField, type Vec3 } from "./geometry";

const DEG = Math.PI / 180;

export interface Spherical {
  r: number;
  thetaDeg: number;
  phiDeg: number;
}

/** (r, θ, φ) → (x, y, z) in FOAM/world coordinates. */
export function sphericalToCartesian({ r, thetaDeg, phiDeg }: Spherical): Vec3 {
  const th = thetaDeg * DEG;
  const ph = phiDeg * DEG;
  const s = r * Math.sin(th);
  return [s * Math.cos(ph), s * Math.sin(ph), r * Math.cos(th)];
}

/** (x, y, z) → (r, θ, φ) in the same convention. The origin maps to zeros
 *  (avoids atan2/acos NaN). θ is in [0, 180], φ in (-180, 180]. */
export function cartesianToSpherical(x: number, y: number, z: number): Spherical {
  const r = Math.hypot(x, y, z);
  if (r < 1e-12) return { r: 0, thetaDeg: 0, phiDeg: 0 };
  const thetaDeg = Math.acos(Math.max(-1, Math.min(1, z / r))) / DEG;
  const phiDeg = Math.atan2(y, x) / DEG;
  return { r, thetaDeg, phiDeg };
}

export interface PointSample {
  ux: number;
  uy: number;
  uz: number;
  /** |U| (m/s) */
  speed: number;
  /** gauge pressure (Pa) */
  p: number;
  /** pressure coefficient Cp = (p − pRef)/q */
  cp: number;
}

/** Sample the velocity + pressure fields at FOAM point `p`. Returns null when
 *  the point is outside the sampleable domain (the half-voxel band is included,
 *  matching sampleField's box) so the UI can read "-". Otherwise the velocity
 *  vector, its magnitude, the gauge pressure, and Cp = (p − pRef)/q, where q is
 *  the freestream dynamic pressure 0.5·ρ·U∞². */
export function samplePoint(
  vel: UniformField,
  pres: UniformField,
  p: Vec3,
  pRef: number,
  q: number
): PointSample | null {
  const v = sampleField(vel, p);
  if (!v) return null;
  const pr = sampleField(pres, p);
  if (!pr) return null; // same bounds as vel, but stay explicit
  const ux = v[0]!;
  const uy = v[1]!;
  const uz = v[2]!;
  const p0 = pr[0]!;
  return {
    ux,
    uy,
    uz,
    speed: Math.hypot(ux, uy, uz),
    p: p0,
    cp: q !== 0 ? (p0 - pRef) / q : 0,
  };
}
