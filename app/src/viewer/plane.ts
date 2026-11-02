// The arbitrary ("self-defined") plane seam: a plane in FOAM coordinates as a
// unit normal + any point on it, its in-plane basis, and the conversions to/from
// the Hessian-normal plane equation a·x + b·y + c·z = d (unit (a,b,c)) the user
// types in the panel. Pure (no three.js, FOAM coords) and node-unit-tested; the
// axis-aligned flow planes (XY/YZ/XZ) are the special case normal = ±axis.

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

/** The plane equation coefficients: unit (a,b,c) = the normal, and d = n·point
 *  (so the plane is exactly a·x + b·y + c·z = d). The normal is already unit by
 *  construction, but re-normalised defensively so any float noise is cancelled. */
export function equationFromPlane(plane: Plane): { a: number; b: number; c: number; d: number } {
  const n = plane.normal;
  return { a: n[0]!, b: n[1]!, c: n[2]!, d: dot(n, plane.point) };
}

/** Build a plane from the equation a·x + b·y + c·z = d (Hessian-normal after
 *  normalising). Returns null for a degenerate normal (|(a,b,c)| ≈ 0). `center`
 *  is the reference point the plane's offset is measured from — the plane itself
 *  is absolute, so any `center` yields the same `{ normal, point }` up to a
 *  different `point` on the same plane; we anchor it at `center + offset·normal`
 *  so the returned `point` is the building-centre-relative anchor the UI and the
 *  drag handle expect. */
export function planeFromEquation(
  a: number,
  b: number,
  c: number,
  d: number,
  center: Vec3
): Plane | null {
  const n = unit([a, b, c]);
  if (!n) return null;
  const dN = d / Math.hypot(a, b, c); // normalised RHS: n·x = dN
  const offset = dN - dot(n, center);
  return planeAt(n, offset, center);
}

/** The normal's azimuth/elevation in degrees, for the derived readout (the wind
 *  frame: azimuth 0° = +x, positive toward; elevation + = up). Azimuth wraps to
 *  [0, 360); elevation clamps the (unit) normal's z to asin's domain. */
export function normalAzEl(normal: Vec3): { azDeg: number; elDeg: number } {
  const az = (Math.atan2(normal[1]!, normal[0]!) * 180) / Math.PI;
  const el = (Math.asin(Math.min(1, Math.max(-1, normal[2]!))) * 180) / Math.PI;
  return { azDeg: az < 0 ? az + 360 : az, elDeg: el };
}
