import { test } from "node:test";
import assert from "node:assert/strict";

import { parseCoeffRows, pickCoeffFile, latestCd } from "../lib/parseCoeffs.js";

const HEADER = [
  "# Time              Cd               Cd(f)            Cd(r)            Cl",
  "# -----------       -----------      -----------      -----------      -----------",
].join("\n");

test("parseCoeffRows skips comments and maps Time/Cd as the first two columns", () => {
  const text = `${HEADER}\n50   1.234   1.2   0.0   0.1\n100   1.345   1.3   0.0   0.1\n`;
  const rows = parseCoeffRows(text);
  assert.equal(rows.length, 2);
  assert.deepEqual(rows[0].slice(0, 2), [50, 1.234]);
  assert.deepEqual(rows[1].slice(0, 2), [100, 1.345]);
});

test("pickCoeffFile selects the file whose last row has the newest Time", () => {
  const stale = { path: "/f/0/coefficient.dat", text: `${HEADER}\n50   1.2   1.1   0   0\n` };
  const fresh = { path: "/f/500/coefficient.dat", text: `${HEADER}\n550   1.4   1.3   0   0\n600   1.5   1.4   0   0\n` };
  const best = pickCoeffFile([stale, fresh]);
  assert.equal(best.path, "/f/500/coefficient.dat");
  assert.equal(best.time, 600);
});

test("latestCd returns the newest row's time + Cd, or null when no rows", () => {
  assert.deepEqual(latestCd([]), null);
  const files = [{ path: "/f/0/coefficient.dat", text: `${HEADER}\n50   1.234   1.2   0   0\n` }];
  assert.deepEqual(latestCd(files), { time: 50, cd: 1.234 });
});

test("latestCd ignores blank / comment-only files", () => {
  const files = [{ path: "/f/0/coefficient.dat", text: HEADER }];
  assert.deepEqual(latestCd(files), null);
});
