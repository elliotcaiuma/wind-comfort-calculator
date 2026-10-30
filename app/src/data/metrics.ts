// Wind-comfort + facade-pressure metrics (port of the RTWT wind_metrics.py
// formulas, per CLAUDE.md). Pure functions over grid arrays so they are
// unit-testable without three.js.

import type { GridInfo } from "./cases";

/** Air density used for Cp (RTWT convention). */
export const RHO = 1.225;

/** Per-voxel world coordinates (x/y/z) of a uniform grid, in the same
 *  x-fastest flat order as the cache .npz (i = (iz·ny + iy)·nx + ix). Voxel
 *  center at index (ix,iy,iz) = origin + (ix, iy, iz)·spacing — the sidecar
 *  `origin` is the FIRST voxel center (matches sampleField() in
 *  viewer/geometry.ts and the pipeline's sample_grid.py). */
export interface GridCoords {
  x: Float32Array;
  y: Float32Array;
  z: Float32Array;
}
export function gridCoordArrays(grid: GridInfo): GridCoords {
  const [nx, ny, nz] = grid.dims;
  const n = nx * ny * nz;
  const x = new Float32Array(n);
  const y = new Float32Array(n);
  const z = new Float32Array(n);
  const [ox, oy, oz] = grid.origin;
  const [sx, sy, sz] = grid.spacing;
  let i = 0;
  for (let iz = 0; iz < nz; iz++)
    for (let iy = 0; iy < ny; iy++)
      for (let ix = 0; ix < nx; ix++, i++) {
        x[i] = ox + ix * sx;
        y[i] = oy + iy * sy;
        z[i] = oz + iz * sz;
      }
  return { x, y, z };
}

// ------------------------------------------------------------------- Lawson

/** Lawson LDDC pedestrian categories (m/s, exceeded <5% of the time).
 *  "sitting" is the strictest (lowest tolerance). */
export type LawsonCategory =
  | "sitting"
  | "standing"
  | "strolling"
  | "fast-walking"
  | "uncomfortable";

export const LAWSON_THRESHOLDS: [LawsonCategory, number][] = [
  ["sitting", 2.5],
  ["standing", 4.0],
  ["strolling", 6.0],
  ["fast-walking", 8.0],
  ["uncomfortable", 10.0],
];

/** Most restrictive category whose threshold is NOT exceeded (a value equal
 *  to a threshold counts as not exceeded). Above the top threshold →
 *  "uncomfortable". */
export function lawsonCategory(p10: number): LawsonCategory {
  for (const [name, t] of LAWSON_THRESHOLDS) {
    if (p10 <= t) return name;
  }
  return "uncomfortable";
}

/** Linear-interpolated percentile (numpy 'linear') of a SORTED array. */
export function percentile(sortedAsc: number[], q: number): number {
  if (sortedAsc.length === 0) return 0;
  const idx = (q / 100) * (sortedAsc.length - 1);
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  const w = idx - lo;
  return sortedAsc[lo]! * (1 - w) + sortedAsc[hi]! * w;
}

export interface PedestrianStats {
  p10: number;
  p95: number;
  n: number;
  category: LawsonCategory;
}

/** Pedestrian-zone |U| stats: voxels with 0 <= z <= 2.5 m and
 *  |x|,|y| <= 60 m (documented approximation of RTWT's pedestrian zone).
 *  Zero-filled voxels (building interior / outside cells) are skipped.
 *  Pedestrian speed = p10; category per lawsonCategory. */
export function pedestrianZoneStats(
  mag: Float32Array,
  x: Float32Array,
  y: Float32Array,
  z: Float32Array,
  grid: GridInfo
): PedestrianStats {
  const vals: number[] = [];
  for (let i = 0; i < mag.length; i++) {
    const v = mag[i]!;
    if (v <= 0) continue;
    if (z[i]! < 0 || z[i]! > 2.5) continue;
    if (Math.abs(x[i]!) > 60 || Math.abs(y[i]!) > 60) continue;
    vals.push(v);
  }
  vals.sort((a, b) => a - b);
  const p10 = percentile(vals, 10);
  const p95 = percentile(vals, 95);
  return { p10, p95, n: vals.length, category: lawsonCategory(p10) };
}

// ----------------------------------------------------------- facade Cp stats

export interface CpStats {
  max: number;
  min: number;
  meanAbs: number;
  std: number;
  p95: number;
  n: number;
  pRef: number;
}

type Bbox = [[number, number], [number, number], [number, number]];

/** Freestream pressure reference for Cp = (p - pRef)/q: the mean of p over
 *  freestream-region voxels (|x|>40 or |y|>40 or z>40), falling back to the
 *  mean of all non-zero p when that region is empty (small grids). Shared by
 *  the facade stats and the slice-plane Cp coloring. */
export function freestreamPRef(
  p: Float32Array,
  x: Float32Array,
  y: Float32Array,
  z: Float32Array
): number {
  let refSum = 0;
  let refN = 0;
  let allSum = 0;
  let allN = 0;
  for (let i = 0; i < p.length; i++) {
    const pv = p[i]!;
    const isFs =
      Math.abs(x[i]!) > 40 || Math.abs(y[i]!) > 40 || z[i]! > 40;
    if (pv === 0) continue;
    allSum += pv;
    allN++;
    if (isFs) {
      refSum += pv;
      refN++;
    }
  }
  return refN > 0 ? refSum / refN : allN > 0 ? allSum / allN : 0;
}

/** Facade Cp statistics (documented approximation of RTWT's):
 *  Cp = (p - p_ref)/(0.5*RHO*U_inf^2), p_ref = freestreamPRef. Computed over
 *  the 1-voxel outer shell of the building bbox (voxels within one spacing of
 *  the bbox in every axis and outside it in at least one). */
export function facadeCpStats(
  p: Float32Array,
  x: Float32Array,
  y: Float32Array,
  z: Float32Array,
  grid: GridInfo,
  bbox: Bbox,
  uInf: number
): CpStats {
  const [sx, sy, sz] = grid.spacing;
  const n = p.length;

  const pRef = freestreamPRef(p, x, y, z);
  const q = 0.5 * RHO * uInf * uInf;

  // 1-voxel outer shell of the bbox
  const cps: number[] = [];
  for (let i = 0; i < n; i++) {
    if (p[i] === 0) continue;
    const d = [x[i]!, y[i]!, z[i]!];
    let insideAll = true;
    let withinAll = true;
    for (let a = 0; a < 3; a++) {
      const s = [sx, sy, sz]![a]!;
      const [lo, hi] = bbox[a]!;
      if (d[a]! >= lo && d[a]! <= hi) continue;
      insideAll = false;
      if (d[a]! < lo - s || d[a]! > hi + s) {
        withinAll = false;
        break;
      }
    }
    if (withinAll && !insideAll) {
      cps.push((p[i]! - pRef) / q);
    }
  }

  if (cps.length === 0) {
    return {
      max: 0,
      min: 0,
      meanAbs: 0,
      std: 0,
      p95: 0,
      n: 0,
      pRef,
    };
  }
  let max = -Infinity;
  let min = Infinity;
  let sumAbs = 0;
  let sum = 0;
  let sumSq = 0;
  for (const c of cps) {
    max = Math.max(max, c);
    min = Math.min(min, c);
    sumAbs += Math.abs(c);
    sum += c;
    sumSq += c * c;
  }
  const mean = sum / cps.length;
  const std = Math.sqrt(Math.max(0, sumSq / cps.length - mean * mean));
  const sorted = [...cps].sort((a, b) => a - b);
  return {
    max,
    min,
    meanAbs: sumAbs / cps.length,
    std,
    p95: percentile(sorted, 95),
    n: cps.length,
    pRef,
  };
}
