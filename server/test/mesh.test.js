import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  cachedPolyMeshDir,
  meshCacheDir,
  meshConfigSubset,
  meshKeyOf,
  meshRunArgs,
  stageMeshSurface,
} from "../lib/mesh.js";

const PLY = Buffer.from("ply\nformat ascii 1.0\n...");

const CONFIG = {
  scale: 0.001,
  flip: { x: 1, y: 0, z: 2 },
  ground: true,
  floatHeight: 0,
  domainMult: { px: 3, nx: 3, py: 3, ny: 3, pz: 3, nz: 3 },
  domainInc: { px: 0, nx: 0, py: 0, ny: 0, pz: 0, nz: 0 },
  // the flat free-% shape the client POSTs (S7b): base cell (m) + wake/surface
  // as a free % of it (50% = the "medium" buildable step, level 1).
  meshZones: { baseCell: 2, wake: 50, surface: 50 },
  boundaryLayer: true,
  windSpeed: 10,
  windAzimuth: 90,
  windElevation: 0,
  sweepSpeed: { enabled: false, end: 15, steps: 1 },
  turbulenceModel: "kOmegaSST",
  fluid: { density: 1.225, viscosity: 1.5e-5 },
  iterations: 500,
};

test("meshKeyOf is independent of the wind/sweep/fluid/iterations (a sweep shares one mesh)", () => {
  const a = meshKeyOf(CONFIG, PLY);
  const b = meshKeyOf(
    {
      ...CONFIG,
      windSpeed: 5,
      windAzimuth: 180,
      windElevation: 30,
      sweepSpeed: { enabled: true, end: 15, steps: 2 },
      turbulenceModel: "kEpsilon",
      fluid: { density: 998, viscosity: 1.0e-3 },
      iterations: 2000,
    },
    PLY
  );
  assert.equal(a, b);
});

test("meshKeyOf changes when any mesh-relevant field changes", () => {
  const base = meshKeyOf(CONFIG, PLY);
  assert.notEqual(base, meshKeyOf({ ...CONFIG, scale: 2 }, PLY));
  assert.notEqual(base, meshKeyOf({ ...CONFIG, flip: { x: 0, y: 0, z: 0 } }, PLY));
  // a base-cell change, or a zone whose % snaps to a DIFFERENT buildable level,
  // each build a different mesh → a different key.
  assert.notEqual(base, meshKeyOf({ ...CONFIG, meshZones: { ...CONFIG.meshZones, baseCell: 3 } }, PLY));
  assert.notEqual(base, meshKeyOf({ ...CONFIG, meshZones: { ...CONFIG.meshZones, surface: 25 } }, PLY));
  assert.notEqual(base, meshKeyOf({ ...CONFIG, boundaryLayer: false }, PLY));
  assert.notEqual(base, meshKeyOf({ ...CONFIG, domainMult: { px: 4, nx: 3, py: 3, ny: 3, pz: 3, nz: 3 } }, PLY));
  // the meshing method (8B) joins the subset — snappy and polyhedral never
  // share a key (a different cell topology).
  assert.notEqual(base, meshKeyOf({ ...CONFIG, meshMethod: "polyhedral" }, PLY));
  assert.equal(base, meshKeyOf({ ...CONFIG, meshMethod: "snappy" }, PLY));
  assert.notEqual(base, meshKeyOf(CONFIG, Buffer.from("different ply")));
});

test("meshKeyOf ignores a free-% re-dial that snaps to the SAME level (mirrors client zonesEqual)", () => {
  // 48% and 52% both round to level 1 (50%) → a byte-identical mesh → the SAME
  // key, so re-dialing within one level never re-meshes. The key hashes the
  // SNAPPED level, not the raw % — the server mirror of the client's zonesEqual.
  assert.equal(
    meshKeyOf({ ...CONFIG, meshZones: { ...CONFIG.meshZones, wake: 48 } }, PLY),
    meshKeyOf({ ...CONFIG, meshZones: { ...CONFIG.meshZones, wake: 52 } }, PLY),
  );
  // ...but a % that crosses into a different level (25% → level 2) is a new mesh.
  assert.notEqual(
    meshKeyOf({ ...CONFIG, meshZones: { ...CONFIG.meshZones, wake: 48 } }, PLY),
    meshKeyOf({ ...CONFIG, meshZones: { ...CONFIG.meshZones, wake: 25 } }, PLY),
  );
});

test("meshConfigSubset carries only the mesh-relevant fields + the format version", () => {
  const s = meshConfigSubset(CONFIG);
  assert.deepEqual(Object.keys(s).sort(), [
    "boundaryLayer",
    "domainInc",
    "domainMult",
    "flip",
    "floatHeight",
    "formatVersion",
    "ground",
    "meshMethod",
    "meshZones",
    "scale",
  ]);
});

test("meshCacheDir nests under meshcache/<key>", () => {
  assert.equal(meshCacheDir("/cases", "abc123"), path.join("/cases", "meshcache", "abc123"));
});

test("cachedPolyMeshDir points at the cached constant/polyMesh", () => {
  assert.equal(
    cachedPolyMeshDir("/cases", "abc123"),
    path.join("/cases", "meshcache", "abc123", "constant", "polyMesh")
  );
});

test("meshRunArgs: a mesh-only job runs --mesh-only", () => {
  assert.deepEqual(meshRunArgs("mesh", "abc123", "/cases", false), ["--mesh-only"]);
});

test("meshRunArgs: a solve whose mesh is cached reuses it via --mesh-from (the PARENT meshcache dir)", () => {
  assert.deepEqual(meshRunArgs("solve", "abc123", "/cases", true), [
    "--mesh-from",
    path.join("/cases", "meshcache", "abc123"),
  ]);
});

test("meshRunArgs: a solve with no cached mesh builds from scratch (no flags)", () => {
  assert.deepEqual(meshRunArgs("solve", "abc123", "/cases", false), []);
});

test("stageMeshSurface copies the ply + json, skipping a missing one", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "mesh-stage-"));
  const caseDir = path.join(tmp, "case");
  const target = path.join(tmp, "public");
  fs.mkdirSync(caseDir, { recursive: true });
  fs.writeFileSync(path.join(caseDir, "mesh_abc.ply"), "ply");
  // no mesh_abc.json — the json must be skipped, not an error

  const copied = stageMeshSurface(caseDir, "abc", target);
  assert.deepEqual(copied, ["mesh_abc.ply"]);
  assert.equal(fs.readFileSync(path.join(target, "mesh_abc.ply"), "utf8"), "ply");
  assert.equal(fs.existsSync(path.join(target, "mesh_abc.json")), false);
});
