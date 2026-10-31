// Pure colorbar helpers for the legend (Phase 1.5 A.2). No DOM, no three.js —
// so these run under vitest's node environment. The LUTs themselves live in
// color.ts; here we turn a normalized LUT (t in [0,1] -> rgb 0..255) into a CSS
// gradient plus tick values/labels for a given [min, max] data range.

export type NormLut = (t: number) => [number, number, number];

export interface ColorScaleOpts {
  /** normalized LUT: t in [0,1] maps min -> 0, max -> 1; rgb in 0..255 */
  norm: NormLut;
  min: number;
  max: number;
  /** units shown with the legend title, e.g. "m/s" or "-" */
  unit: string;
  /** number of tick marks across the bar (default 5) */
  ticks?: number;
  /** number of gradient samples (default 8) */
  samples?: number;
}

export interface ColorScale {
  min: number;
  max: number;
  unit: string;
  /** CSS `linear-gradient(to right, rgb(...) pos%, ...)` for the bar fill */
  cssGradient: string;
  /** tick values from min to max (inclusive, evenly spaced) */
  tickValues: number[];
  /** formatted labels, same order as tickValues */
  tickLabels: string[];
}

/** rgb triple (0..255 floats) -> "rgb(r,g,b)" with rounded ints. */
export function rgbCss(c: [number, number, number]): string {
  return `rgb(${Math.round(c[0])},${Math.round(c[1])},${Math.round(c[2])})`;
}

/** Compact numeric label for a tick: "0", "2.5", "-0.5", "3.3e+7", "1.0e-4". */
export function formatTick(v: number): string {
  let x = v;
  if (Object.is(x, -0)) x = 0; // never print "-0"
  if (x === 0) return "0";
  const a = Math.abs(x);
  if (a >= 1e5 || a < 1e-3) return x.toExponential(1);
  return String(Number(x.toFixed(2)));
}

/** Build a colorbar description for a data range [min, max] rendered by `norm`. */
export function buildColorScale(o: ColorScaleOpts): ColorScale {
  const { min, max } = o;
  const span = max - min;
  const samples = Math.max(2, o.samples ?? 8);
  const stops: string[] = [];
  for (let i = 0; i < samples; i++) {
    const t = i / (samples - 1);
    stops.push(`${rgbCss(o.norm(t))} ${(t * 100).toFixed(2)}%`);
  }
  const n = Math.max(2, o.ticks ?? 5);
  const tickValues: number[] = [];
  for (let i = 0; i < n; i++) tickValues.push(min + (i / (n - 1)) * span);
  return {
    min,
    max,
    unit: o.unit,
    cssGradient: `linear-gradient(to right, ${stops.join(", ")})`,
    tickValues,
    tickLabels: tickValues.map(formatTick),
  };
}
