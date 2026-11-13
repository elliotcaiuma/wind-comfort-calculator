// killTree (Phase 7 S4 terminate): the solve child is `bash run_case.sh` with
// mpirun + simpleFoam ranks beneath it — killing only the direct child orphans
// the ranks. The test spawns the same shape (bash → sleep, two generations)
// and asserts the root dies. The full /proc walk runs on Linux (the container);
// off-Linux the helper degrades to the direct child, which is what this
// asserts here.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";

import { killTree } from "../lib/kill.js";

test("killTree terminates the process tree rooted at the child", async () => {
  const child = spawn("bash", ["-c", "sleep 30 & wait"], { stdio: "ignore" });
  await new Promise((resolve, reject) => {
    child.once("spawn", resolve);
    child.once("error", reject);
  });
  // give bash a moment to fork its child (the /proc walk must see it)
  await new Promise((r) => setTimeout(r, 300));
  const signalled = killTree(child.pid);
  assert.ok(signalled >= 1, "the root pid is always signalled");
  await new Promise((resolve) => child.once("exit", resolve));
});

test("killTree on a dead pid signals nothing and throws nothing", () => {
  // a pid in the far future is guaranteed-dead on both Windows (small pids)
  // and Linux (the 32-bit pid space)
  assert.doesNotThrow(() => killTree(99999999));
});
