// Vector quiver (Phase 1.5 B.1): the velocity grid rendered as a field of
// arrows instead of streamlines — the "Vectors" mode of the Display ▾ menu.
//
// `quiverSamples` is pure (no three.js): it walks a regular subgrid of the
// uniform cache field and returns one {pos, vel, speed} per kept voxel, so the
// subsampling / building-interior / stagnation logic is node-unit-testable.
// `buildVectorQuiver` is the thin three.js layer: line-segment shafts (colored
// by the speed LUT, matching the streamlines) + one InstancedMesh of cones for
// the heads.

import * as THREE from "three";
import { SCENE_BG, speedLut } from "./color";
import { flowEmphasis } from "./flowEmphasis";
import {
  foamToThree,
  inRegion,
  planeSeedGrid,
  sampleField,
  type BBox,
  type UniformField,
  type Vec3,
} from "./geometry";
import { planeBasis, type Plane } from "./plane";

export interface QuiverSample {
  /** voxel center, FOAM coordinates */
  pos: Vec3;
  /** velocity at `pos`, FOAM coordinates */
  vel: Vec3;
  /** |vel| (m/s) */
  speed: number;
}

export interface QuiverOpts {
  /** keep every `step`-th voxel along each axis (default 6) */
  step?: number;
  /** drop vectors with |U| below this (m/s; default 0.15). This is the ONLY
   *  solid test: a voxel inside the building reads 0 in the field (sample_grid
   *  zeroes a voxel with no CFD cell), so it drops below minSpeed, while a
   *  voxel carrying flow through a HOLE reads |U| ≥ minSpeed and is kept. The
   *  old geometric `solid` bbox drop is gone (2026-11-07) — it erased hole +
   *  free-space flow the field already distinguishes. Whole-flow callers pass
   *  geometry.ts `flowMinSpeed(uInf)` (1% of U∞) — an absolute floor silently
   *  drops every vector in a result solved slower than ~10 m/s. */
  minSpeed?: number;
  /** region of interest (FOAM): keep only voxels whose centre is inside it
   *  (inclusive). Bounds both the 3D volume and the in-plane extent to the ROI
   *  (the full domain by default — flowPlane.roiBox) so the quiver covers the
   *  same area as the streamlines. */
  region?: BBox;
  /** restrict to the single voxel layer at `planeIndex` along `planeAxis`. The
   *  index comes from flowPlane.planeLayer (the snapped layer, always
   *  populated). Both must be set to activate (else the full volume is sampled). */
  planeAxis?: number;
  planeIndex?: number;
}

/** Subsample the velocity grid into quiver samples: a regular `step`-spaced
 *  subgrid, dropping near-stagnant (dead) and off-region/off-plane points. Reads
 *  the flat x-fastest layout directly (no trilinear — voxels are at exact
 *  centers), so the solid interior reads exactly 0 and the minSpeed check is the
 *  whole solid test (see QuiverOpts.minSpeed). */
export function quiverSamples(f: UniformField, opts: QuiverOpts = {}): QuiverSample[] {
  const step = Math.max(1, Math.trunc(opts.step ?? 6));
  const minSpeed = opts.minSpeed ?? 0.15;
  const region = opts.region;
  const planeAxis = opts.planeAxis;
  const planeIndex = opts.planeIndex;
  const [nx, ny, nz] = f.dims;
  const [ox, oy, oz] = f.origin;
  const [sx, sy, sz] = f.spacing;
  // the plane is active only for a valid held axis (0..2) AND a finite index —
  // an out-of-range axis or a NaN index must not silently fall through to the
  // full-volume path (both would mis-render a "single layer" request).
  const hasPlane =
    planeIndex != null &&
    Number.isFinite(planeIndex) &&
    (planeAxis === 0 || planeAxis === 1 || planeAxis === 2);
  const oOf = [ox, oy, oz];
  const sOf = [sx, sy, sz];
  // clamp an index into [0, n-1]; a non-finite index (NaN/±∞) clamps to 0 so a
  // stale or slider-sourced value can never read the flat buffer out of bounds.
  const clampIdx = (t: number, n: number): number =>
    Number.isFinite(t) ? Math.max(0, Math.min(n - 1, Math.trunc(t))) : 0;
  // index iterator per axis: when a plane is active, the plane axis is pinned to
  // the single snapped layer (not step-subsampled) so it is ALWAYS visited; the
  // other two axes stay on the usual `step` subgrid. This is what makes a plane
  // quiver reliably populated — the target layer is sampled directly rather than
  // relying on a step-spaced layer coinciding with it (the old B2 bug). The other
  // axes are additionally region-aware: if the region is narrower than one step
  // (low density + a small building) the subgrid can miss it entirely, so pin the
  // single voxel nearest the region centre instead of drawing nothing.
  const idxFor = (axis: 0 | 1 | 2): number[] => {
    const n = axis === 0 ? nx : axis === 1 ? ny : nz;
    if (hasPlane && planeAxis === axis) return [clampIdx(planeIndex!, n)];
    const o = oOf[axis]!;
    const s = sOf[axis]!;
    const r: number[] = [];
    for (let t = 0; t < n; t += step) r.push(t);
    if (region) {
      const lo = region.min[axis]!;
      const hi = region.max[axis]!;
      const hits = r.some((t) => {
        const w = o + t * s;
        return w >= lo && w <= hi;
      });
      if (!hits) {
        const mid = (lo + hi) / 2;
        r.length = 0;
        r.push(clampIdx(Math.round((mid - o) / s), n));
      }
    }
    return r;
  };
  // precompute the per-axis index lists once — idxFor allocates an array each
  // call, so re-invoking it in the innermost loop would re-allocate per pair.
  const ixs = idxFor(0);
  const iys = idxFor(1);
  const izs = idxFor(2);
  const out: QuiverSample[] = [];
  for (const k of izs) {
    const z = oz + k * sz;
    for (const j of iys) {
      const y = oy + j * sy;
      for (const i of ixs) {
        const x = ox + i * sx;
        // region of interest: bound the quiver to the building neighbourhood.
        if (
          region &&
          (x < region.min[0]! || x > region.max[0]! ||
            y < region.min[1]! || y > region.max[1]! ||
            z < region.min[2]! || z > region.max[2]!)
        )
          continue;
        const base = (k * ny + j) * nx + i;
        const ux = f.values[base * 3]!;
        const uy = f.values[base * 3 + 1]!;
        const uz = f.values[base * 3 + 2]!;
        const speed = Math.hypot(ux, uy, uz);
        // `!(speed >= minSpeed)` (not `speed < minSpeed`) also drops a NaN speed,
        // which `< minSpeed` would pass straight into three.js.
        if (!(speed >= minSpeed)) continue;
        out.push({ pos: [x, y, z], vel: [ux, uy, uz], speed });
      }
    }
  }
  return out;
}

export interface PlaneQuiverOpts {
  /** target seed spacing = `step` · min-voxel-spacing (default 6) */
  step?: number;
  /** drop vectors with |U| below this (m/s; default 0.15). Same field-decides
   *  semantics as QuiverOpts.minSpeed: a dead seed (solid) drops, a flowing one
   *  (a hole) is kept — no geometric bbox drop. Whole-flow callers pass
   *  geometry.ts `flowMinSpeed(uInf)` (1% of U∞) — see QuiverOpts.minSpeed. */
  minSpeed?: number;
  /** region of interest (FOAM): bounds the in-plane footprint (via planeSeedGrid)
   *  AND filters each seed to stay inside it. Required — the custom-plane quiver
   *  has no voxel layer to read, so it must seed on the plane within this box. */
  region?: BBox;
}

/** Quiver samples ON an arbitrary plane: the custom-plane counterpart of
 *  `quiverSamples`. Instead of reading voxel centres, it seeds a constant-spacing
 *  grid on the plane (`planeSeedGrid` at `step`·voxel-spacing, so density matches
 *  the axis-aligned quiver), trilinearly samples the field at each seed, and drops
 *  near-stagnant / off-region points. Requires `region` (there is no voxel layer
 *  to fall back on); returns [] without it. */
export function planeQuiverSamples(
  f: UniformField,
  plane: Plane,
  opts: PlaneQuiverOpts = {}
): QuiverSample[] {
  const step = Math.max(1, Math.trunc(opts.step ?? 6));
  const minSpeed = opts.minSpeed ?? 0.15;
  const region = opts.region;
  if (!region) return [];
  const vs = Math.min(f.spacing[0]!, f.spacing[1]!, f.spacing[2]!);
  const spacing = step * vs;
  const { u, v } = planeBasis(plane.normal);
  const seeds = planeSeedGrid(plane.point, u, v, spacing, region);
  const out: QuiverSample[] = [];
  for (const s of seeds) {
    if (!inRegion(s, region)) continue;
    const val = sampleField(f, s);
    if (!val) continue;
    const ux = val[0]!, uy = val[1]!, uz = val[2]!;
    const speed = Math.hypot(ux, uy, uz);
    if (!(speed >= minSpeed)) continue;
    out.push({ pos: s, vel: [ux, uy, uz], speed });
  }
  return out;
}

/** One quiver arrow's length (m): min(|U|·lenScale, 1.5·U∞·lenScale) — the
 *  speed-proportional length capped at 1.5× the freestream — all multiplied by
 *  `scale` (the object-relative display scale from geometry.ts
 *  `displayScale`, 1.0 at the 42 m tower) so the arrows track the OBJECT, not
 *  a fixed metres-per-m/s (a 10 m/s freestream was a 10 m arrow next to a 2 m
 *  sphere; at scale k it is 10·k m — 0.48 m for the sphere, 10 m for the
 *  tower, unchanged). The ONE place the length is derived, so the builder and
 *  any future readout can't disagree. */
export function quiverArrowLength(
  speed: number,
  uInf: number,
  lenScale: number,
  scale = 1
): number {
  return Math.min(speed * lenScale * scale, 1.5 * uInf * lenScale * scale);
}

/** Build a quiver Group (shaft LineSegments + head InstancedMesh) from samples.
 *  Arrow length = {@link quiverArrowLength}(|U|, U∞, lenScale, scale); color =
 *  the speed LUT baked against the scene background by the flowEmphasis weight,
 *  so — like the streamlines — the freestream washes out and the
 *  building-disturbed flow reads at full strength. `dInf` (unit freestream
 *  direction, FOAM coords) drives the weight; pass null to disable the fade
 *  (pure LUT colour). `scale` (default 1) is the object-relative display scale. */
export function buildVectorQuiver(
  samples: QuiverSample[],
  uInf: number,
  lenScale = 1.0,
  dInf: Vec3 | null = null,
  bg: [number, number, number] = SCENE_BG,
  scale = 1
): THREE.Group {
  const group = new THREE.Group();
  const n = samples.length;
  if (n === 0) return group;

  // unit cone, base at the origin, apex at +y (scaled/oriented per instance)
  const coneGeo = new THREE.ConeGeometry(1, 1, 8);
  coneGeo.translate(0, 0.5, 0);
  const headMat = new THREE.MeshBasicMaterial();
  const heads = new THREE.InstancedMesh(coneGeo, headMat, n);

  const positions: number[] = [];
  const colors: number[] = [];
  const up = new THREE.Vector3(0, 1, 0);
  const dir = new THREE.Vector3();
  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const scl = new THREE.Vector3();
  const pos = new THREE.Vector3();
  const col = new THREE.Color();

  // bake a 0-255 LUT colour by the emphasis weight w against the bg (the same
  // fake-alpha as the streamlines): w=1 keeps it, w->0 washes it to the bg.
  const bake = (c: [number, number, number], w: number): [number, number, number] => [
    bg[0]! + w * (c[0]! - bg[0]!),
    bg[1]! + w * (c[1]! - bg[1]!),
    bg[2]! + w * (c[2]! - bg[2]!),
  ];

  for (let idx = 0; idx < n; idx++) {
    const { pos: sp, vel, speed } = samples[idx]!;
    const L = quiverArrowLength(speed, uInf, lenScale, scale);
    const t0 = foamToThree(sp);
    const d = foamToThree(vel);
    const dLen = Math.hypot(d[0]!, d[1]!, d[2]!) || 1;
    dir.set(d[0]! / dLen, d[1]! / dLen, d[2]! / dLen);
    const tip: Vec3 = [t0[0]! + dir.x * L, t0[1]! + dir.y * L, t0[2]! + dir.z * L];

    // freestream (right speed, along the wind) -> faint; disturbed -> full.
    const align =
      dInf != null
        ? (vel[0]! * dInf[0]! + vel[1]! * dInf[1]! + vel[2]! * dInf[2]!) / speed
        : 1;
    const w = dInf != null ? flowEmphasis(speed, uInf, align) : 1;
    const c = bake(speedLut(speed, uInf), w);
    const r = c[0] / 255, g = c[1] / 255, b = c[2] / 255;
    positions.push(t0[0]!, t0[1]!, t0[2]!, tip[0]!, tip[1]!, tip[2]!);
    colors.push(r, g, b, r, g, b);

    // slim needle-like head: ≤ 40% of the shaft, up to 1.5·scale m (the
    // tower-tuned cap, object-relative), thin radius.
    const headLen = Math.min(1.5 * scale, 0.4 * L);
    const headRad = 0.26 * headLen;
    q.setFromUnitVectors(up, dir);
    scl.set(headRad, headLen, headRad);
    pos.set(tip[0]! - dir.x * headLen, tip[1]! - dir.y * headLen, tip[2]! - dir.z * headLen);
    m.compose(pos, q, scl);
    heads.setMatrixAt(idx, m);
    col.setRGB(r, g, b);
    heads.setColorAt(idx, col);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute("color", new THREE.Float32BufferAttribute(colors, 3));
  const shafts = new THREE.LineSegments(
    geo,
    new THREE.LineBasicMaterial({ vertexColors: true })
  );

  group.add(shafts, heads);
  return group;
}
