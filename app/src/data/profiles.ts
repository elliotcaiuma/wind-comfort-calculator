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
