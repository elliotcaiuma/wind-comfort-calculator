// C2 — vertical |U|-vs-height probe profiles (the classic upwind-vs-wake
// velocity-deficit figure). A pure seam: three.js/DOM-free, node-testable.
// Reuses the trilinear field sampler + wind-direction math from
// viewer/geometry.ts (both pure). The chart (ui/profileChart.ts) is the
// thin canvas consumer of these profiles.
//
// Frame: FOAM (z-up). The wind blows TOWARD flowDirection(az, el); the wake
// develops DOWNWIND of the building along that horizontal direction. Each
// probe line is a vertical column at the building's crosswind-centre, offset
// along the downwind axis by (offset × building height H).

import {
  type UniformField,
  sampleField,
  sampleBounds,
  flowDirection,
} from "../viewer/geometry";

/** One vertical probe line: a fixed (x, y) column sampled over heights `zs`
 *  (metres). `u[i]` = |U| at (x, y, zs[i]) in m/s; a point outside the field's
 *  sampleable box samples 0 (honest "no flow" — outside the domain). */
export interface ProbeLine {
  x: number;
  y: number;
  /** Sample heights, metres, bottom → top. */
  zs: number[];
  /** |U| at each sample, m/s (aligned with `zs`). */
  u: number[];
  /** Display label (e.g. "−1H", "0H", "+1H", "+4H"). */
  label: string;
}

/** The default downwind station offsets, in building heights H, from the
 *  building centre: one upwind, one at the building, one near-wake, one
 *  far-wake. The figure reads "approach → blockage → wake deficit recovering". */
export const WAKE_OFFSETS_H = [-1, 0, 1, 4] as const;

/** Lay out the vertical probe lines for the upwind-vs-wake figure. Pure: the
 *  caller supplies the world building centre (x, y), height H, the horizontal
 *  downwind unit vector, the z-window (already clamped to the field), and the
 *  sample count. Returns one column definition per offset (order preserved). */
export function wakeProbeLayout(opts: {
  /** Building centre x, y in world (FOAM) coords. */
  center: [number, number];
  /** Building height H, metres. */
  height: number;
  /** Horizontal downwind unit vector (dx, dy). */
  dir: [number, number];
  /** Bottom sample height, metres. */
  zMin: number;
  /** Top sample height, metres. */
  zMax: number;
  /** Number of height samples per line (floored at 2). */
  nSamples: number;
  /** Station offsets in building heights (default {@link WAKE_OFFSETS_H}). */
  readonly offsetsH?: readonly number[];
}): { x: number; y: number; zs: number[]; label: string }[] {
  const { center, height, dir, zMin, zMax, nSamples } = opts;
  const offsetsH = opts.offsetsH ?? WAKE_OFFSETS_H;
  const n = Math.max(2, Math.round(nSamples));
  const zs = new Array<number>(n);
  for (let i = 0; i < n; i++)
    zs[i] = n > 1 ? zMin + (i / (n - 1)) * (zMax - zMin) : 0.5 * (zMin + zMax);
  return offsetsH.map((h) => ({
    x: center[0]! + h * height * dir[0]!,
    y: center[1]! + h * height * dir[1]!,
    zs,
    label:
      (h < 0 ? "−" : h > 0 ? "+" : "") + `${Math.abs(h)}H`,
  }));
}

/** Sample |U| along a set of vertical probe lines with the trilinear field
 *  sampler. Returns one {@link ProbeLine} per input line, order preserved. */
export function sampleProbeLines(
  field: UniformField,
  lines: { x: number; y: number; zs: number[]; label: string }[],
): ProbeLine[] {
  return lines.map((ln) => {
    const u = new Array<number>(ln.zs.length);
    for (let i = 0; i < ln.zs.length; i++) {
      const v = sampleField(field, [ln.x, ln.y, ln.zs[i]!]);
      u[i] = v ? Math.hypot(v[0]!, v[1]!, v[2]!) : 0;
    }
    return { x: ln.x, y: ln.y, zs: ln.zs, u, label: ln.label };
  });
}

/** Compose layout + sampling into chart-ready profiles for a loaded case. The
 *  z-window is clamped to the field's sampleable box so no sample falls outside
 *  the domain; stations are laid out downwind of the building along the wind's
 *  horizontal projection. `azDeg`/`elDeg` are the wind's azimuth/elevation
 *  (the direction the wind blows TOWARD, per {@link flowDirection}). */
export function probeProfiles(opts: {
  field: UniformField;
  /** Building centre x, y (world). */
  center: [number, number];
  /** Building height H (m). */
  height: number;
  /** Building base height (m) — the profile floor. */
  baseZ: number;
  azDeg: number;
  elDeg: number;
  /** Profile top = baseZ + topZMultiple × H (default 4). */
  topZMultiple?: number;
  /** Height samples per line (default 40). */
  nSamples?: number;
  readonly offsetsH?: readonly number[];
}): { lines: ProbeLine[]; zMin: number; zMax: number } {
  const { field, center, height, baseZ, azDeg, elDeg } = opts;
  const topMultiple = opts.topZMultiple ?? 4;
  const nSamples = opts.nSamples ?? 40;
  const offsetsH = opts.offsetsH ?? WAKE_OFFSETS_H;

  const b = sampleBounds(field.origin, field.spacing, field.dims);
  const d = flowDirection(azDeg, elDeg);
  const dl = Math.hypot(d[0]!, d[1]!);
  const dir: [number, number] =
    dl > 1e-6 ? [d[0]! / dl, d[1]! / dl] : [1, 0];

  // z-window: from the building base up to a few building heights, both
  // clamped into the sampleable box (a short domain shows less height — honest).
  const zMin = Math.max(b.min[2]!, Math.min(baseZ, b.max[2]!));
  const zMax = Math.min(
    b.max[2]!,
    Math.max(baseZ + topMultiple * height, b.min[2]!)
  );

  const lines = sampleProbeLines(
    field,
    wakeProbeLayout({ center, height, dir, zMin, zMax, nSamples, offsetsH })
  );
  return { lines, zMin, zMax };
}

// ── Adaptive velocity-axis scaling for the wake-profiles figure (C2) ──
// The chart's velocity axis used to run 0 → niceCeil(1.12 · U∞) on a coarse
// 1/2/5/10 ladder, so a freestream just past a power of ten over-rounded to
// 2× (U∞ = 10 → axis 0..20, half empty) and a free-air body's deficit (which
// never touches the no-slip floor) was buried in the left half of the axis.
// These helpers compute the axis from the DATA instead: a finer nice-number
// ladder, and a floor that only anchors at 0 when the profiles actually reach
// the floor (an on-ground building's boundary layer) — otherwise it zooms to
// the deficit. Pure — node-tested.

/** The "nice number" ladder for axis limits (finer than 1/2/5/10 so a value
 *  just past a power of ten doesn't round up to 2× it). */
const NICE_STEPS = [1, 1.2, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10] as const;

/** The smallest nice number >= v (the axis upper limit). */
export function niceCeil(v: number): number {
  if (!(v > 0)) return 1;
  const pow = Math.pow(10, Math.floor(Math.log10(v)));
  const n = v / pow;
  const step = NICE_STEPS.find((s) => n <= s) ?? 10;
  return step * pow;
}

/** The largest nice number <= v (the axis lower limit when zooming to data). */
export function niceFloor(v: number): number {
  if (!(v > 0)) return 0;
  const pow = Math.pow(10, Math.floor(Math.log10(v)));
  const n = v / pow;
  const step = [...NICE_STEPS].reverse().find((s) => n >= s) ?? NICE_STEPS[0]!;
  return step * pow;
}

/** The velocity axis [uMin, uMax] for the wake-profiles figure, adapted to the
 *  profiles: `uMin` anchors at 0 only when the profiles reach the no-slip floor
 *  (an on-ground building's ground boundary layer drives |U| toward 0); a
 *  free-air / floating body's deficit stays above ~0.25 · U∞, so the floor
 *  zooms to the data's minimum instead of wasting the left half on empty space.
 *  `uMax` is a tight nice ceiling of the data (incl. U∞) with 5% headroom for
 *  the reference line. */
export function velocityAxisRange(
  lines: ProbeLine[],
  uInf: number
): { uMin: number; uMax: number } {
  const us = lines.flatMap((l) => l.u);
  const dataMax = us.length ? Math.max(uInf, ...us) : uInf;
  const dataMin = us.length ? Math.min(...us) : 0;
  const uMin = Math.min(
    dataMin > 0.25 * uInf ? niceFloor(dataMin) : 0,
    uInf // the U∞ reference line must stay on-axis
  );
  const uMax = niceCeil(Math.max(dataMax, uInf) * 1.05);
  return { uMin, uMax };
}

/** The adaptive height-axis top for the wake-profiles figure: the lowest sample
 *  height ABOVE the building top where the wake has recovered to freestream
 *  (every station within `tolerance` of U∞, held for `minGap` consecutive
 *  samples so a single noisy voxel can't cut the axis early). Returns the first
 *  recovered height, or `undefined` if the wake never recovers within the
 *  sampled window — the caller then keeps its full (4H) top. This replaces a
 *  fixed `4H` top that left the upper half of the axis as flat, merged
 *  freestream lines and squashed the building + near-wake into the bottom.
 *  Assumes all lines share identical `zs` (wakeProbeLayout guarantees it).
 *  Pure — node-tested. */
export function wakeRecoveryTop(
  lines: ProbeLine[],
  buildingTop: number,
  uInf: number,
  opts: { tolerance?: number; minGap?: number } = {}
): number | undefined {
  if (!(uInf > 0) || lines.length === 0 || lines[0]!.zs.length === 0) return undefined;
  const tol = opts.tolerance ?? 0.05 * uInf;
  const minGap = Math.max(1, Math.round(opts.minGap ?? 3));
  const zs = lines[0]!.zs;
  let run = 0;
  for (let i = 0; i < zs.length; i++) {
    if (zs[i]! < buildingTop) continue; // only look above the building
    const recovered = lines.every((l) => Math.abs(l.u[i]! - uInf) <= tol);
    run = recovered ? run + 1 : 0;
    if (run >= minGap) return zs[i - minGap + 1]!; // first height of the run
  }
  return undefined;
}
