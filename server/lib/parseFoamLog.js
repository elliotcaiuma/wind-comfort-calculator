// Streaming parser for log.simpleFoam (v2412 native output). Feeds one line at a
// time and emits one `{ iter, residuals }` point when the next `Time = N` line
// closes the previous iteration's residual set. Mirrors the parse_residuals
// logic in scripts/postprocess_forces.py:90-130, but streaming (the server tails
// the log as it grows) and reduced to the contract's equation keys:
//
//   - the three velocity components Ux/Uy/Uz collapse to U = max of the three
//     (the contract plots one "U" line);
//   - p / k / omega map straight through;
//   - anything else (e.g. k-ε's `epsilon`) is ignored (k-ε is deferred).
//
// Pure (node-testable): no fs, no HTTP, a function of the lines it's fed.

const TIME_RE = /^\s*Time\s*=\s*(\d+)/;
const SOLVE_RE = /Solving for\s+(\w+),\s+Initial residual\s*=\s*([0-9.eE+-]+)/;

/** Collapse the raw field-name -> initial-residual map for one iteration into the
 *  contract's `Residuals` (U from the max component, p/k/omega direct). */
export function reduceResiduals(fields) {
  const out = {};
  const u = ["Ux", "Uy", "Uz"].map((k) => fields[k]).filter((v) => v !== undefined);
  if (u.length > 0) out.U = Math.max(...u);
  for (const k of ["p", "k", "omega"]) {
    if (fields[k] !== undefined) out[k] = fields[k];
  }
  return out;
}

/** A line-by-line state machine. `feed(line)` returns an `{ iter, residuals }`
 *  point when the line closes a completed iteration (i.e. a new `Time =` line is
 *  seen), or null otherwise. `end()` flushes the final (incomplete) iteration. */
export function createFoamLogParser() {
  let curIter = 0;
  let acc = {};
  let has = false;

  function flush() {
    if (!has) return null;
    const residuals = reduceResiduals(acc);
    acc = {};
    has = false;
    return { iter: curIter, residuals };
  }

  return {
    feed(line) {
      const t = TIME_RE.exec(line);
      if (t) {
        const ev = flush();
        curIter = parseInt(t[1], 10);
        return ev;
      }
      const s = SOLVE_RE.exec(line);
      if (s) {
        acc[s[1]] = parseFloat(s[2]);
        has = true;
      }
      return null;
    },
    end() {
      return flush();
    },
  };
}

/** Parse a whole log at once (for tests / a finished case): the sequence of
 *  per-iteration points, in iteration order. */
export function parseFoamLog(text) {
  const p = createFoamLogParser();
  const points = [];
  for (const line of text.split("\n")) {
    const ev = p.feed(line);
    if (ev) points.push(ev);
  }
  const last = p.end();
  if (last) points.push(last);
  return points;
}
