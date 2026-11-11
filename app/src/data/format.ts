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
