import { test } from "node:test";
import assert from "node:assert/strict";

import { EQ_KEYS, frameEvent } from "../lib/contract.js";

// The SSE wire form is a cross-language contract: this JS copy must byte-match
// `app/src/solve/contract.ts` (the browser's EventSource parses whatever the
// server frames). The golden string below is the SAME literal asserted in
// app/tests/solve.contract.test.ts — change one, change both.
test("frameEvent matches the contract.ts wire form exactly", () => {
  assert.equal(
    frameEvent({ name: "done", payload: { jobId: "job-1" } }),
    'event: done\ndata: {"jobId":"job-1"}\n\n'
  );
});

test("EQ_KEYS is the same plotted-equation set the frontend plots", () => {
  assert.deepEqual(EQ_KEYS, ["U", "p", "k", "omega"]);
});
