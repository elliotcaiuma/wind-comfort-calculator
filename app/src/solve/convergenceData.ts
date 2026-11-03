// The convergence graph's geometry, kept pure (node-testable) so the canvas in
// ui/solveProgress.ts only strokes pixels. x = iteration (linear, 0→iters);
// y = log10(residual). The decade band is fixed ONCE — from a 1e-8 floor up to
// one decade above the largest initial residual, snapped to decade bounds — and
// held for the whole solve, so you watch the lines fall rather than the axis
// jump. No DOM, no three.js, no canvas.

import { EQ_KEYS, type EqKey, type Residuals, type SolvePoint } from "./contract";

/** The fixed log10 band. Computed once at the first `iter` event. */
export interface LogYDomain {
  yMinLog: number;
  yMaxLog: number;
}

/** Floor of the band (1e-8) — a well-converged final residual lives here. */
const FLOOR_LOG = -8;

/** The decade band for a solve, from the 1e-8 floor up to one decade above the
 *  largest initial residual, snapped up to a whole decade. */
export function convergenceDomain(maxInitialResidual: number): LogYDomain {
  // A small negative fraction's ceil is -0 in JS; normalize so the band bound is
  // a clean whole decade (+0), never -0 (which would leak into residualToY).
  const yMaxLog = Math.ceil(Math.log10(maxInitialResidual) + 1);
  return { yMinLog: FLOOR_LOG, yMaxLog: yMaxLog === 0 ? 0 : yMaxLog };
}

/** The largest residual in a (possibly partial) per-equation set, or 0 if none —
 *  the "largest initial residual" that `convergenceDomain` is computed from. Pure
 *  over the weak `Residuals` type: an iteration may report a subset of equations. */
export function maxResidual(residuals: Residuals): number {
  let max = 0;
  for (const eq of EQ_KEYS) {
    const r = residuals[eq];
    if (r !== undefined && r > max) max = r;
  }
  return max;
}

/** x = iteration → px, linear across the plot width (0→iters). */
export function iterToX(iter: number, iters: number, width: number): number {
  return iters > 0 ? (iter / iters) * width : 0;
}

/** y = residual → px, log-scaled: the band top (1e^yMaxLog) is at y=0, the
 *  floor (1e^yMinLog) at y=height. Larger residuals → smaller y (higher). */
export function residualToY(residual: number, domain: LogYDomain, height: number): number {
  const span = domain.yMaxLog - domain.yMinLog;
  // A converged equation prints `Initial residual = 0` (the real simpleFoam
  // output), whose log10 is -Infinity — and a negative residual would NaN the
  // plot. Clamp to the band floor (1e^yMinLog) so residual 0 maps exactly to
  // y=height (the floor), never below the canvas.
  const clamped = Math.max(residual, Math.pow(10, domain.yMinLog));
  const t = span > 0 ? (domain.yMaxLog - Math.log10(clamped)) / span : 0;
  return t * height;
}

/** One gridline per decade across the band, top (1e^yMaxLog) to bottom (1e^yMinLog). */
export function decadeTicks(domain: LogYDomain, height: number): { y: number; label: string }[] {
  const ticks: { y: number; label: string }[] = [];
  for (let e = domain.yMaxLog; e >= domain.yMinLog; e--) {
    ticks.push({ y: residualToY(Math.pow(10, e), domain, height), label: `1e${e}` });
  }
  return ticks;
}

/** A fully-mapped plot: per-equation pixel polylines, end-of-line label anchors
 *  (for direct-labelling each line), and the decade ticks. `points` are the
 *  solver's iterations; a residual absent at an iteration simply isn't plotted
 *  (a real log line can report a subset of the equations). */
export interface ConvergencePlot {
  lines: Record<EqKey, [number, number][]>;
  endLabels: Record<EqKey, { x: number; y: number } | null>;
  ticks: { y: number; label: string }[];
}

export function plotConvergence(
  points: SolvePoint[],
  iters: number,
  domain: LogYDomain,
  width: number,
  height: number,
): ConvergencePlot {
  const lines = {} as Record<EqKey, [number, number][]>;
  for (const eq of EQ_KEYS) lines[eq] = [];
  for (const pt of points) {
    for (const eq of EQ_KEYS) {
      const r = pt.residuals[eq];
      if (r === undefined) continue;
      lines[eq].push([iterToX(pt.iter, iters, width), residualToY(r, domain, height)]);
    }
  }
  const endLabels = {} as Record<EqKey, { x: number; y: number } | null>;
  for (const eq of EQ_KEYS) endLabels[eq] = null;
  for (const eq of EQ_KEYS) {
    const segs = lines[eq];
    const last = segs[segs.length - 1];
    if (last) {
      const [x, y] = last;
      endLabels[eq] = { x, y };
    }
  }
  return { lines, endLabels, ticks: decadeTicks(domain, height) };
}

/** An end-of-line label ready to stroke: which line it names, and where. */
export interface EndLabel {
  eq: EqKey;
  x: number;
  y: number;
}

/** De-collide the end-of-line labels so two lines that end at the same residual
 *  (U and k do in the mock) don't print on top of each other: sort top-to-bottom,
 *  then push any label closer than `minGap` down to `minGap` below the one above
 *  it. Returns the labels in stroke order; the caller adds its own padding. */
export function decollideEndLabels(
  endLabels: Record<EqKey, { x: number; y: number } | null>,
  minGap = 11,
): EndLabel[] {
  const items: EndLabel[] = [];
  for (const eq of EQ_KEYS) {
    const a = endLabels[eq];
    if (a) items.push({ eq, x: a.x, y: a.y });
  }
  items.sort((a, b) => a.y - b.y);
  for (let i = 1; i < items.length; i++) {
    const cur = items[i];
    const prev = items[i - 1];
    if (cur && prev && cur.y - prev.y < minGap) cur.y = prev.y + minGap;
  }
  return items;
}
