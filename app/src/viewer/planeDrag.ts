// Pure drag-handle math (no three.js, FOAM coords): sliding a plane along its
// normal, and re-pointing the normal with a trackball. The scene layer
// (planeHandle.ts) raycasts the cursor and feeds these the ray / sphere points;
// everything here is node-unit-tested so the interaction math is provable.

import type { Vec3 } from "./geometry";
import type { Plane } from "./plane";

/** A cursor ray: an origin + a (not necessarily unit) direction. */
export interface Ray {
  origin: Vec3;
  dir: Vec3;
}

const dot = (a: Vec3, b: Vec3): number => a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]!;
const cross = (a: Vec3, b: Vec3): Vec3 => [
  a[1]! * b[2]! - a[2]! * b[1]!,
  a[2]! * b[0]! - a[0]! * b[2]!,
  a[0]! * b[1]! - a[1]! * b[0]!,
];
const sub = (a: Vec3, b: Vec3): Vec3 => [a[0]! - b[0]!, a[1]! - b[1]!, a[2]! - b[2]!];

/** Intersect a ray with a plane (n·(x − point) = 0). Returns null when the ray
 *  is parallel to the plane, or when the plane lies entirely behind the origin
 *  (t < 0 — the cursor points away). */
export function rayPlaneIntersect(ray: Ray, plane: Plane): Vec3 | null {
  const denom = dot(plane.normal, ray.dir);
  if (Math.abs(denom) < 1e-12) return null;
  const t = (dot(plane.normal, plane.point) - dot(plane.normal, ray.origin)) / denom;
  if (t < 0) return null;
  return [
    ray.origin[0]! + t * ray.dir[0]!,
    ray.origin[1]! + t * ray.dir[1]!,
    ray.origin[2]! + t * ray.dir[2]!,
  ];
}

/** Signed slide of a plane along its normal that brings it through the ray's
 *  closest approach to the plane's ANCHOR LINE (the line through `plane.point`
 *  along `plane.normal`). The classic skew-line nearest-point parameter s:
 *  the point `plane.point + s·normal` is the anchor line's closest point to the
 *  ray, so s is how far the plane should slide. Returns null when the ray is
 *  (near) parallel to the anchor line — a ray straight down the normal can't
 *  distinguish parallel planes. */
export function rayPlaneSlide(ray: Ray, plane: Plane): number | null {
  const n = plane.normal; // unit
  const d = ray.dir;
  const w0 = sub(ray.origin, plane.point);
  const a = dot(n, n); // 1
  const b = dot(n, d);
  const c = dot(d, d);
  const denom = a * c - b * b;
  if (denom < 1e-12) return null; // ray ∥ anchor line
  const f = dot(n, w0);
  const e = dot(d, w0);
  return (c * f - b * e) / denom;
}

/** Rotate a vector about a UNIT axis `k` by `angle` radians (Rodrigues). */
function rotateRodrigues(v: Vec3, k: Vec3, angle: number): Vec3 {
  const cosA = Math.cos(angle);
  const sinA = Math.sin(angle);
  const kdv = dot(k, v);
  const kcv = cross(k, v);
  return [
    v[0]! * cosA + kcv[0]! * sinA + k[0]! * kdv * (1 - cosA),
    v[1]! * cosA + kcv[1]! * sinA + k[1]! * kdv * (1 - cosA),
    v[2]! * cosA + kcv[2]! * sinA + k[2]! * kdv * (1 - cosA),
  ];
}

/** Trackball re-point of the normal: rotate `prevNormal` by the shortest-arc
 *  rotation that maps unit `from` → unit `to` (both points on the sphere around
 *  the handle the scene layer projects the cursor onto). When `from` ≈ `to` the
 *  normal is returned unchanged (no rotation); otherwise the returned vector is
 *  unit and moves smoothly as `to` sweeps away from `from`. */
export function trackballNormal(prevNormal: Vec3, from: Vec3, to: Vec3): Vec3 {
  const axis = cross(from, to);
  const axisLen = Math.hypot(axis[0]!, axis[1]!, axis[2]!);
  const c = Math.min(1, Math.max(-1, dot(from, to)));
  if (axisLen < 1e-12) return [prevNormal[0]!, prevNormal[1]!, prevNormal[2]!];
  const angle = Math.acos(c);
  const k: Vec3 = [axis[0]! / axisLen, axis[1]! / axisLen, axis[2]! / axisLen];
  return rotateRodrigues(prevNormal, k, angle);
}
