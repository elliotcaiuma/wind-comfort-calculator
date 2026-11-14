// A byte count as a human-readable size — the ONE seam for every size readout
// in the UI (the Workbench's portable-save status line, the gallery card's
// Size stat). Pure — node-tested.
function round1(x: number): string {
  return String(Math.round(x * 10) / 10);
}

/** "512 B", "51.2 KB", "1.4 MB" — one decimal past the bytes range. */
export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  const kb = n / 1024;
  if (kb < 1024) return `${round1(kb)} KB`;
  return `${round1(kb / 1024)} MB`;
}

/** A metre value for the cell-size + object-size readouts (Phase 7 S6b): whole
 *  metres at 100 m and up, one decimal from 10 m, two decimals down to 0.01 m,
 *  then 3-significant-figure scientific below that (0.004 → "4.00e-3"). The
 *  switch to scientific is the point — a fixed-point would round a sub-cm cell
 *  (fine surface at a small background) to "0.00", which reads as "nothing".
 *  Pure — node-tested. */
export function formatMetres(v: number): string {
  if (v >= 100) return `${Math.round(v)}`;
  if (v >= 10) return `${v.toFixed(1)}`;
  if (v >= 0.01) return `${v.toFixed(2)}`;
  if (v > 0) return v.toExponential(2).replace("e+", "e");
  return "0";
}

/** A scientific readout to `sigFigs` significant figures (default 3), with the
 *  `e+` noise stripped: 1e-6 → "1.00e-6", 6.13e-7 → "6.13e-7". Pure — node-tested.
 *  The private core both public formatters below fall back to. */
function formatSig(v: number, sigFigs = 3): string {
  if (!Number.isFinite(v)) return "–";
  if (v === 0) return "0";
  return v.toExponential(sigFigs - 1).replace("e+", "e");
}

/** A physical quantity that guarantees a ≥3-significant-figure readout across any
 *  magnitude: fixed decimal while |v| >= 10^-decimals, else scientific — the
 *  generalisation of {@link formatMetres}. A value that would round to all zeros
 *  at the current decimals (a 1e-6 force at 3 decimals) switches to scientific
 *  instead of reading "0.000". Large values keep the site's existing precision
 *  byte-identical. Pure — node-tested. */
export function formatFixedOrSci(v: number, decimals: number): string {
  if (!Number.isFinite(v)) return "–";
  if (v === 0) return "0";
  if (Math.abs(v) >= 10 ** -decimals) return v.toFixed(decimals);
  return formatSig(v, 3);
}

/** A force in Newtons: kN above 1 kN (matches the existing tower readout), else N
 *  with the adaptive decimals — a sub-kN side force reads "162.556 N" (not the
 *  misleading "0.163 kN"), a micro-scale force "1.00e-6 N" (not "1.00e-6 kN").
 *  `decimals` is the fixed-band precision (the force-arrow sprites pass 1 for a
 *  compact "134.4 kN"); the scientific band is always 3 sig figs. Pure — node-tested. */
export function formatForce(n: number, decimals = 3): string {
  return Math.abs(n) >= 1000
    ? `${(n / 1000).toFixed(decimals)} kN`
    : `${formatFixedOrSci(n, decimals)} N`;
}
