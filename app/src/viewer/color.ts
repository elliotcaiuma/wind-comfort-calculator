// Color LUTs — ParaView-convention colormaps (design reference per
// .claude/archive/PHASE-1-VIEWER.md). All LUTs return UNROUNDED floats in 0..255 (divide by
// 255 before feeding three.js setRGB; PLY vertex colors use 0-255 ints).

/** Scene background (0-255). The streamline + vector renderers bake a per-point
 *  draw weight against this (fake alpha — three.js line/cone materials have no
 *  per-vertex alpha), so the freestream washes out to the background while the
 *  building-disturbed flow reads at full strength. Shared so both agree. */
export const SCENE_BG: [number, number, number] = [16, 20, 24]; // #101418

type Stop = [number, [number, number, number]];

const hex = (h: string): [number, number, number] => [
  parseInt(h.slice(1, 3), 16),
  parseInt(h.slice(3, 5), 16),
  parseInt(h.slice(5, 7), 16),
];

/** Speed LUT (t = v / vMax): blue -> green -> yellow -> red. */
const SPEED_STOPS: Stop[] = [
  [0.0, hex("#313695")],
  [0.5, hex("#74c476")],
  [0.75, hex("#fee08b")],
  [1.0, hex("#d73027")],
];

/** Cp LUT: ParaView RdBu diverging, clamped to ±1.
 *  Stops: -1 #053061, -0.5 #4393c3, 0 #f7f7f7, +0.5 #d6604d, +1 #67001f. */
const RDBU_STOPS: Stop[] = [
  [-1.0, hex("#053061")],
  [-0.5, hex("#4393c3")],
  [0.0, hex("#f7f7f7")],
  [0.5, hex("#d6604d")],
  [1.0, hex("#67001f")],
];

function ramp(t: number, stops: Stop[]): [number, number, number] {
  const tt = Math.min(
    stops[stops.length - 1]![0],
    Math.max(stops[0]![0], t)
  );
  for (let i = 1; i < stops.length; i++) {
    const [t1, c1] = stops[i]!;
    if (tt <= t1) {
      const [t0, c0] = stops[i - 1]!;
      const w = t1 === t0 ? 0 : (tt - t0) / (t1 - t0);
      return [
        c0[0] + w * (c1[0] - c0[0]),
        c0[1] + w * (c1[1] - c0[1]),
        c0[2] + w * (c1[2] - c0[2]),
      ];
    }
  }
  const last = stops[stops.length - 1]![1];
  return [last[0], last[1], last[2]];
}

export function speedLut(v: number, vMax: number): [number, number, number] {
  return ramp(vMax > 0 ? v / vMax : 0, SPEED_STOPS);
}

export function rdbuLut(cp: number): [number, number, number] {
  return ramp(cp, RDBU_STOPS);
}
