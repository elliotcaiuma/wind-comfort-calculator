import { test } from "node:test";
import assert from "node:assert/strict";

import { configToArgs, unsupportedReason } from "../lib/makeArgs.js";

const CONFIG = {
  objectId: "obj-1",
  flip: { x: 1, y: 0, z: 2 },
  scale: 0.001,
  ground: true,
  floatHeight: 0,
  domain: { px: 0.15, nx: 0.15, py: 0.2, ny: 0.2, pz: 0.15, nz: 0 },
  windSpeed: 10,
  windAzimuth: 90,
  windElevation: 0,
  meshZones: {
    background: { size: 2, refine: "coarse" },
    wake: { size: 2, refine: "medium" },
    surface: { size: 2, refine: "medium" },
  },
  boundaryLayer: true,
  turbulenceModel: "kOmegaSST",
  iterations: 500,
  updatedAt: 0,
};

function arg(argv, name) {
  const i = argv.indexOf(name);
  return argv[i + 1];
}

test("configToArgs maps every BakeConfig field to a make_case.py arg", () => {
  const argv = configToArgs(CONFIG, "/tmp/u.ply", "/tmp/case", 4);
  assert.equal(arg(argv, "--geometry"), "/tmp/u.ply");
  assert.equal(arg(argv, "--object-id"), "obj-1");
  assert.equal(arg(argv, "--scale"), "0.001");
  assert.deepEqual(argv.slice(argv.indexOf("--flip") + 1, argv.indexOf("--flip") + 4), ["1", "0", "2"]);
  assert.deepEqual(
    argv.slice(argv.indexOf("--domain-offsets") + 1, argv.indexOf("--domain-offsets") + 7),
    ["0.15", "0.15", "0.2", "0.2", "0.15", "0"],
  );
  assert.equal(arg(argv, "--mesh-zones"), JSON.stringify(CONFIG.meshZones));
  assert.equal(arg(argv, "--speed"), "10");
  assert.equal(arg(argv, "--az"), "90");
  assert.equal(arg(argv, "--el"), "0");
  assert.equal(arg(argv, "--float"), "0");
  assert.equal(arg(argv, "--iters"), "500");
  assert.equal(arg(argv, "--procs"), "4");
});

test("unsupportedReason accepts the supported common config", () => {
  assert.equal(unsupportedReason(CONFIG), null);
});

test("unsupportedReason flags the deferred configs with a one-line reason", () => {
  assert.equal(unsupportedReason({ ...CONFIG, ground: false }), "free-air (ground off) not solved yet");
  assert.equal(unsupportedReason({ ...CONFIG, turbulenceModel: "kEpsilon" }), "k-ε not solved yet (k-ω SST only)");
  assert.equal(unsupportedReason({ ...CONFIG, boundaryLayer: false }), "boundary-layer-off not solved yet");
});
