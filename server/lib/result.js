// Parse run_case.sh's completion line and stage the solved cache files where the
// viewer serves them. run_case.sh's final stdout line is
// `done: cache key <KEY> in <CACHE_DIR>` — KEY is the 16-hex cache key and
// CACHE_DIR holds <key>.npz + <key>.json (written by convert_building_cfd.py).
// The frontend fetches `cache/<key>.{json,npz}` from app/public/cache (served by
// Vite), so a finished solve must be copied there before the `done` event hands
// the key back. Both functions are pure over injected paths so node --test can
// pin the parse + copy without the http app.

import fs from "node:fs";
import path from "node:path";

/** Parse a `done: cache key <key> in <dir>` line → { key, dir }, or null for any
 *  other line (a `=== step ===` marker, a blank line, …). */
export function parseDoneLine(line) {
  const m = /^done:\s+cache key\s+(\S+)\s+in\s+(.+)$/.exec(line.trim());
  if (!m) return null;
  return { key: m[1], dir: m[2].trim() };
}

/** Copy <key>.npz + <key>.json from `sourceDir` to `targetDir`. Returns the list
 *  of copied filenames — a solve that stopped before conversion copies nothing
 *  (each file is guarded by existsSync), so a missing result is not an error. */
export function stageResult(key, sourceDir, targetDir) {
  const copied = [];
  for (const ext of [".npz", ".json"]) {
    const src = path.join(sourceDir, key + ext);
    if (!fs.existsSync(src)) continue;
    if (copied.length === 0) fs.mkdirSync(targetDir, { recursive: true });
    fs.copyFileSync(src, path.join(targetDir, key + ext));
    copied.push(key + ext);
  }
  return copied;
}
