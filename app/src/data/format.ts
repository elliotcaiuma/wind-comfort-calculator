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
