import { test } from "node:test";
import assert from "node:assert/strict";

import { createJobStore } from "../lib/jobs.js";

test("one active job at a time: a second create returns null until the first finishes", () => {
  const store = createJobStore({ now: () => 1, id: () => "job-1" });
  const first = store.create();
  assert.ok(first);
  assert.equal(first.id, "job-1");
  assert.equal(store.hasActive(), true);

  assert.equal(store.create(), null); // blocked while first is running

  store.finish(first.id);
  assert.equal(store.hasActive(), false);
  const second = store.create();
  assert.ok(second);
});

test("active() reports the slot holder while unfinished, null when free", () => {
  const store = createJobStore({ now: () => 7, id: () => "job-a" });
  assert.equal(store.active(), null); // nothing yet

  const job = store.create();
  assert.equal(store.active(), job);
  job.lastStage = "solving"; // the server attaches runtime fields after create
  job.mode = "solve";

  store.finish(job.id, "exit code 1");
  assert.equal(store.active(), null); // finished frees the slot
});

test("get returns the job or null; finish records an error string", () => {
  const store = createJobStore({ now: () => 1, id: () => "job-9" });
  assert.equal(store.get("missing"), null);

  const job = store.create();
  assert.equal(store.get("job-9"), job);

  store.finish("job-9", "exit code 3");
  assert.equal(job.finished, true);
  assert.equal(job.error, "exit code 3");
});
