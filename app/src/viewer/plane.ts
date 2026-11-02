// The arbitrary ("self-defined") plane seam: a plane in FOAM coordinates as a
// unit normal + any point on it, plus its in-plane basis, offset, and the
// normal's spherical direction. The panel drives it as (xyz direction, offset
// distance) — the direction is the unit normal, the offset is the signed distance
// from the building centre along it. Pure (no three.js, FOAM coords) and
// node-unit-tested; the axis-aligned flow planes (XY/YZ/XZ) are the special case
// normal = ±axis.

import type { Vec3 } from "./geometry";

/** A plane: a unit `normal` and any `point` on it (n·(x − point) = 0). */
export interface Plane {
  normal: Vec3;
  point: Vec3;
}

/** Two orthonormal in-plane axes (u, v, normal right-handed: u × v = normal). */
export interface PlaneBasis {
  u: Vec3;
  v: Vec3;
}

const dot = (a: Vec3, b: Vec3): number => a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]!;

const cross = (a: Vec3, b: Vec3): Vec3 => [
  a[1]! * b[2]! - a[2]! * b[1]!,
  a[2]! * b[0]! - a[0]! * b[2]!,
  a[0]! * b[1]! - a[1]! * b[0]!,
];

function unit(v: Vec3): Vec3 | null {
  const m = Math.hypot(v[0]!, v[1]!, v[2]!);
  if (m < 1e-12) return null;
  return [v[0]! / m, v[1]! / m, v[2]! / m];
}

/** Two orthonormal in-plane axes for a unit normal. Picks the reference axis
 *  least parallel to `normal` (the smallest |component|), then u =
 *  normalize(cross(ref, n)) and v = cross(n, u), so u×v = normal. */
export function planeBasis(normal: Vec3): PlaneBasis {
  const n = normal;
  const ref: Vec3 =
    Math.abs(n[0]!) <= Math.abs(n[1]!) && Math.abs(n[0]!) <= Math.abs(n[2]!)
      ? [1, 0, 0]
      : Math.abs(n[1]!) <= Math.abs(n[2]!)
        ? [0, 1, 0]
        : [0, 0, 1];
  const u = unit(cross(ref, n))!;
  const v = cross(n, u);
  return { u, v };
}

/** Signed distance from `center` along `plane.normal` to the plane: the point
 *  sits at `center + offset·normal`. The quantity the drag handle slides. */
export function planeOffset(plane: Plane, center: Vec3): number {
  return dot(plane.normal, plane.point) - dot(plane.normal, center);
}

/** Build a plane at `offset` metres from `center` along a unit `normal`. */
export function planeAt(normal: Vec3, offset: number, center: Vec3): Plane {
  return {
    normal: [normal[0]!, normal[1]!, normal[2]!],
    point: [
      center[0]! + offset * normal[0]!,
      center[1]! + offset * normal[1]!,
      center[2]! + offset * normal[2]!,
    ],
  };
}

/** The normal's direction in spherical coordinates (degrees), for the derived
 *  readout: θ = polar angle from +z (0..180, +z up), φ = azimuth from +x
 *  (wrapped to [0, 360)). Replaces the old azimuth/elevation readout — the panel
 *  now speaks xyz (the a/b/c sliders) + spherical (this), not az/el. */
export function normalSpherical(normal: Vec3): { thetaDeg: number; phiDeg: number } {
  const nz = Math.min(1, Math.max(-1, normal[2]!));
  const theta = (Math.acos(nz) * 180) / Math.PI;
  const phi = (Math.atan2(normal[1]!, normal[0]!) * 180) / Math.PI;
  return { thetaDeg: theta, phiDeg: phi < 0 ? phi + 360 : phi };
}
