// coefficient.dat parsing (forceCoeffs output). Rows are whitespace-separated
// `Time Cd Cd(f) Cd(r) Cl ...`; `#` lines are comments/headers. Mirrors
// `_dat_rows` / `pick_coeff_file` in scripts/postprocess_forces.py:59-87: the
// server reads the LATEST row's Time + Cd to attach a live Cd to the matching
// iteration (forceCoeffs writes every 50 iters — writeInterval 50 in the
// forceCoeffs function block of controlDict, independent of the field-write
// interval).
//
// Pure (node-testable): operates on already-read file text, so a test pins the
// column mapping + the newest-last-row selection without touching the fs.

/** Parse a coefficient.dat body into numeric rows `[Time, Cd, Cd(f), Cd(r), ...]`. */
export function parseCoeffRows(text) {
  const rows = [];
  for (const line of text.split("\n")) {
    const s = line.trim();
    if (!s || s.startsWith("#")) continue;
    const parts = s.split(/\s+/).map(Number);
    if (parts.length >= 2 && Number.isFinite(parts[0]) && Number.isFinite(parts[1])) {
      rows.push(parts);
    }
  }
  return rows;
}

/** Pick the file whose LAST row has the newest Time (forceCoeffs appends each
 *  run's rows under the time the run started from — a restarted case can leave a
 *  stale older file). Returns `{ path, rows }` or null. */
export function pickCoeffFile(files) {
  let best = null;
  for (const f of files) {
    const rows = parseCoeffRows(f.text);
    const last = rows[rows.length - 1];
    if (last && (!best || last[0] > best.time)) {
      best = { path: f.path, time: last[0], rows };
    }
  }
  return best;
}

/** The latest `{ time, cd }` across a set of coefficient.dat files, or null. */
export function latestCd(files) {
  const best = pickCoeffFile(files);
  if (!best || best.rows.length === 0) return null;
  const last = best.rows[best.rows.length - 1];
  return { time: last[0], cd: last[1] };
}
