// Site wind climates (Phase 6 §4.1). A built-in list of named cities, each with
// a 16-sector direction-frequency profile + a Weibull (k, A) wind-speed
// distribution. Pure + node-tested: no DOM, no three.js. The Viewer's "Wind
// climate" section reads these, and A1/A2 (comfort maps + a full wind-climate
// study) will sample from them.
//
// HONEST CLAIM: the sector frequencies are APPROXIMATE annual direction
// profiles (rough prevailing direction + variability), and k/A are typical
// climate-typical Weibull fits — they are a DEMO dataset, not site studies. The
// UI caption says so. Weights are stored UNNORMALISED (relative frequencies);
// `probabilities` / `dominantSector` normalise on read, so the authored numbers
// need not sum to 1.

export interface Weibull {
  /** shape: ~1 very variable, ~2 typical (Rayleigh), 3+ steady */
  k: number;
  /** scale, m/s (≈ mean wind speed for k ≈ 2) */
  A: number;
}

export interface WindRose {
  name: string;
  /** 16 relative direction-frequency weights; index 0 = N, then NNE, NE, … clockwise. */
  weights: number[];
  weibull: Weibull;
}

export const SECTOR_COUNT = 16;

/** 16 compass labels, index 0 = N, clockwise (indexes match `weights`). */
export const SECTOR_LABELS = [
  "N", "NNE", "NE", "ENE", "E", "ESE", "SE", "SSE",
  "S", "SSW", "SW", "WSW", "W", "WNW", "NW", "NNW",
] as const;

/** Compass azimuth (deg, N = 0, E = 90, S = 180, W = 270, clockwise) of sector `i`'s centre. */
export function sectorCenterAzimuth(i: number): number {
  return (i * 360) / SECTOR_COUNT;
}

/**
 * Normalise a sector-weight vector to a probability vector (sum 1). Negative /
 * zero entries are treated as 0; a non-positive total (empty / all-zero) yields
 * an all-zero vector rather than NaN.
 */
export function normalizeSectors(weights: readonly number[]): number[] {
  const sum = weights.reduce((a, w) => a + (w > 0 ? w : 0), 0);
  if (sum <= 0) return weights.map(() => 0);
  return weights.map((w) => (w > 0 ? w / sum : 0));
}

/** The normalized 16-sector direction probabilities (share of time) for a city. */
export function probabilities(rose: WindRose): number[] {
  return normalizeSectors(rose.weights);
}

/** The sector that carries the largest share of time (ties -> the earlier sector). */
export function dominantSector(rose: WindRose): { label: string; azDeg: number; prob: number } {
  const probs = probabilities(rose);
  let best = 0;
  for (let i = 1; i < probs.length; i++) {
    if ((probs[i] ?? 0) > (probs[best] ?? 0)) best = i;
  }
  return {
    label: SECTOR_LABELS[best] ?? "N",
    azDeg: sectorCenterAzimuth(best),
    prob: probs[best] ?? 0,
  };
}

export function windRoseByName(name: string): WindRose | undefined {
  return WIND_ROSES.find((r) => r.name === name);
}

/**
 * Built-in site wind climates (10 cities). Each profile is shaped by the city's
 * prevailing direction(s) + overall variability; values are APPROXIMATE (demo).
 * Index 0 is the default (London).
 */
export const WIND_ROSES: readonly WindRose[] = [
  {
    name: "London, UK",
    weights: [3, 3, 5, 6, 7, 8, 9, 9, 8, 9, 14, 9, 5, 3, 2, 1],
    weibull: { k: 2.0, A: 4.5 },
  },
  {
    name: "Melbourne, AU",
    weights: [4, 5, 6, 5, 4, 4, 5, 6, 7, 12, 22, 16, 12, 6, 3, 3],
    weibull: { k: 2.0, A: 6.5 },
  },
  {
    name: "New York, US",
    weights: [5, 6, 9, 8, 8, 9, 13, 9, 7, 5, 4, 3, 3, 2, 1, 1],
    weibull: { k: 2.0, A: 4.5 },
  },
  {
    name: "Singapore",
    weights: [6, 10, 14, 9, 5, 4, 5, 4, 3, 4, 6, 5, 4, 5, 8, 6],
    weibull: { k: 2.0, A: 4.0 },
  },
  {
    name: "San Francisco, US",
    weights: [2, 3, 4, 5, 6, 6, 6, 5, 4, 5, 6, 9, 12, 9, 7, 5],
    weibull: { k: 2.5, A: 5.5 },
  },
  {
    name: "Tokyo, JP",
    weights: [4, 8, 7, 8, 9, 13, 10, 8, 6, 4, 4, 3, 2, 1, 1, 1],
    weibull: { k: 2.0, A: 3.5 },
  },
  {
    name: "Sydney, AU",
    weights: [3, 4, 5, 6, 7, 8, 13, 10, 7, 8, 7, 6, 6, 3, 2, 2],
    weibull: { k: 2.2, A: 5.0 },
  },
  {
    name: "Cairo, EG",
    weights: [10, 12, 13, 10, 8, 6, 4, 4, 3, 3, 3, 4, 4, 3, 4, 5],
    weibull: { k: 1.8, A: 4.0 },
  },
  {
    name: "Amsterdam, NL",
    weights: [3, 3, 4, 5, 6, 7, 8, 9, 8, 10, 13, 10, 8, 4, 3, 2],
    weibull: { k: 2.0, A: 5.0 },
  },
  {
    name: "Denver, US",
    weights: [4, 4, 5, 6, 6, 6, 6, 7, 7, 8, 9, 10, 11, 8, 5, 4],
    weibull: { k: 2.2, A: 5.5 },
  },
];
