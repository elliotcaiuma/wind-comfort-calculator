import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { parseDoneLine, stageResult } from "../lib/result.js";

test("parseDoneLine extracts the key and cache dir from a done line", () => {
  assert.deepEqual(
    parseDoneLine("done: cache key dc799526c5707992 in /work/data/building_cache"),
    { key: "dc799526c5707992", dir: "/work/data/building_cache" }
  );
});

test("parseDoneLine tolerates surrounding whitespace and returns null otherwise", () => {
  assert.equal(parseDoneLine("  done: cache key abc123 in /x  ").key, "abc123");
  assert.equal(parseDoneLine("=== convert to cache (dir) ==="), null);
  assert.equal(parseDoneLine("done (conversion skipped with --no-convert)"), null);
  assert.equal(parseDoneLine(""), null);
});

test("stageResult copies the .npz and .json that exist, skipping the missing one", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "stage-"));
  const src = path.join(tmp, "src");
  const dst = path.join(tmp, "dst");
  fs.mkdirSync(src);
  fs.writeFileSync(path.join(src, "key1.npz"), "npz");
  fs.writeFileSync(path.join(src, "key1.json"), "json");
  // no .npz for key2 — a solve that stopped before conversion
  fs.writeFileSync(path.join(src, "key2.json"), "json");

  assert.deepEqual(stageResult("key1", src, dst), ["key1.npz", "key1.json"]);
  assert.equal(fs.readFileSync(path.join(dst, "key1.npz"), "utf8"), "npz");
  assert.equal(fs.readFileSync(path.join(dst, "key1.json"), "utf8"), "json");

  assert.deepEqual(stageResult("key2", src, dst), ["key2.json"]);

  assert.deepEqual(stageResult("key3", src, dst), []); // nothing present
});
