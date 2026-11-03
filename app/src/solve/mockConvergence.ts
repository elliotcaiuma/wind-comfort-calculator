// The deterministic stand-in for a real simpleFoam run. It produces a believable
// per-iteration convergence curve — each equation's final residual decaying
// log-linearly (a straight line on the log-y plot) from a plausible k-ω SST
// magnitude toward a converged ~1e-6…1e-8 value, with a small seeded wobble so
// the lines aren't sterile, and a Cd that settles upward. Same (iters, seed) →
// the same sequence, so a :5174 fact-check can reproduce what it saw.
//
// Pure (node-testable): a function of its inputs, no DOM/HTTP/three.js.
//
// This is the MOCK adapter's physics. The real stage replaces it by tailing
// `log.simpleFoam` (via a `parseFoamLog` seam) — the downstream UI only ever
// sees the contract's `iter` events, never this.

import { type EqKey, type Residuals, type SolvePoint } from "./contract";

// Per-equation log10(start) → log10(end) + a phase that de-syncs the wobble so
// the four lines don't breathe in lockstep.
const EQS: { key: EqKey; startLog: number; endLog: number; phase: number }[] = [
  { key: "U", startLog: -1, endLog: -6.5, phase: 0.0 },
  { key: "p", startLog: -1, endLog: -7.0, phase: 1.3 },
  { key: "k", startLog: -2, endLog: -6.5, phase: 2.7 },
  { key: "omega", startLog: -3, endLog: -6.0, phase: 4.1 },
];
const WOBBLE_AMP = 0.05; // decades — small enough to stay in-band
const WOBBLE_FREQ = 0.7; // rad / iteration
const CD_BASE = 1.1; // Cd at the start of the settle
const CD_RISE = 0.3; // ...settling toward CD_BASE + CD_RISE ≈ 1.4
const CD_TAU = 150; // iterations to settle

export function mockConvergence(iters: number, seed = 0): SolvePoint[] {
  const n = Math.max(1, Math.floor(iters));
  const points: SolvePoint[] = [];
  for (let i = 1; i <= n; i++) {
    const t = n > 1 ? (i - 1) / (n - 1) : 0;
    const residuals: Residuals = { U: 0, p: 0, k: 0, omega: 0 };
    for (const eq of EQS) {
      const logVal =
        eq.startLog + (eq.endLog - eq.startLog) * t +
        WOBBLE_AMP * Math.sin(i * WOBBLE_FREQ + eq.phase + seed * 0.31);
      residuals[eq.key] = Math.pow(10, logVal);
    }
    const pt: SolvePoint = { iter: i, residuals };
    if (i % 50 === 0) pt.cd = CD_BASE + CD_RISE * (1 - Math.exp(-i / CD_TAU));
    points.push(pt);
  }
  return points;
}
