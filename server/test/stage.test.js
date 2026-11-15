import { test } from "node:test";
import assert from "node:assert/strict";

import { stageForMarker, meshProgressFor } from "../lib/stage.js";

test("stageForMarker classifies the pre-solve steps as meshing", () => {
  assert.equal(stageForMarker("blockMesh"), "meshing");
  assert.equal(stageForMarker("snappyHexMesh"), "meshing");
  assert.equal(stageForMarker("promote snapped mesh (2) -> constant/polyMesh"), "meshing");
  assert.equal(stageForMarker("mesh guard (max 2500000 cells) + quality"), "meshing");
  assert.equal(stageForMarker("check_mesh.py (quality stats -> mesh_quality.json)"), "meshing");
  assert.equal(stageForMarker("make_case.py --finalise"), "meshing");
});

test("stageForMarker classifies the solve + post-processing steps as solving", () => {
  assert.equal(stageForMarker("decomposePar (4 subdomains)"), "solving");
  assert.equal(stageForMarker("mpirun -np 4 simpleFoam -parallel"), "solving");
  assert.equal(stageForMarker("reconstructPar -latestTime"), "solving");
  assert.equal(stageForMarker("foamToVTK -latestTime (ParaView fact-check only)"), "solving");
  assert.equal(stageForMarker("sample_grid.py (time 500)"), "solving");
  assert.equal(stageForMarker("postprocess_forces.py"), "solving");
  assert.equal(stageForMarker("convert to cache (/work/data/building_cache)"), "solving");
});

// Phase 7 S4: the mesh was a cache hit (job.meshReused) — the whole pre-solve
// run reads "reusing" (the mesh is COPIED in + checked, not built), while the
// solve-side markers stay "solving" whatever the flag.
test("stageForMarker reads the pre-solve steps as reusing on a cache hit", () => {
  // the markers as run_case.sh emits them (a hit skips blockMesh/snappy and
  // copies the cached polyMesh instead — the "skipped" marker carries the
  // word "snappyHexMesh" and must still read "reusing", not "meshing")
  assert.equal(stageForMarker("copy polyMesh from /work/data/cases/meshcache/abc123 (latest time dir)", true), "reusing");
  assert.equal(stageForMarker("snappyHexMesh (skipped — using existing mesh)", true), "reusing");
  assert.equal(stageForMarker("promote snapped mesh (2) -> constant/polyMesh", true), "reusing");
  assert.equal(stageForMarker("mesh guard (max 2500000 cells) + quality", true), "reusing");
  assert.equal(stageForMarker("check_mesh.py (quality stats -> mesh_quality.json)", true), "reusing");
  assert.equal(stageForMarker("make_case.py --finalise", true), "reusing");
});

test("stageForMarker keeps the solve + post-processing steps as solving on a cache hit", () => {
  assert.equal(stageForMarker("decomposePar (4 subdomains)", true), "solving");
  assert.equal(stageForMarker("mpirun -np 4 simpleFoam -parallel", true), "solving");
  assert.equal(stageForMarker("reconstructPar -latestTime", true), "solving");
  assert.equal(stageForMarker("sample_grid.py (time 500)", true), "solving");
  assert.equal(stageForMarker("convert to cache (/work/data/building_cache)", true), "solving");
});

test("stageForMarker defaults to the built (not reused) behaviour without the flag", () => {
  assert.equal(stageForMarker("blockMesh", undefined), "meshing");
  assert.equal(stageForMarker("decomposePar (4 subdomains)", undefined), "solving");
});

// meshProgressFor: the mesh sub-step → a named stage fraction for the determinate
// mesh-build bar. Solve markers are null (the iter-based bar covers solving).
test("meshProgressFor maps each mesh step to its stage fraction", () => {
  assert.deepEqual(meshProgressFor("blockMesh"), { label: "blockMesh", progress: 0.05 });
  assert.deepEqual(meshProgressFor("snappyHexMesh"), { label: "snappyHexMesh", progress: 0.1 });
  assert.deepEqual(meshProgressFor("promote snapped mesh (2) -> constant/polyMesh"), { label: "promote", progress: 0.72 });
  assert.deepEqual(meshProgressFor("polyDualMesh (polyhedral)"), { label: "polyDualMesh", progress: 0.74 });
  assert.deepEqual(meshProgressFor("mesh guard (max 2500000 cells) + quality"), { label: "quality", progress: 0.79 });
  assert.deepEqual(meshProgressFor("check_mesh.py (quality stats -> mesh_quality.json)"), { label: "quality stats", progress: 0.83 });
  assert.deepEqual(meshProgressFor("make_case.py --finalise"), { label: "finalise", progress: 0.87 });
  assert.deepEqual(meshProgressFor("postprocess_mesh.py (building surface + stats)"), { label: "surface", progress: 0.93 });
  assert.deepEqual(meshProgressFor("mesh built"), { label: "built", progress: 0.98 });
});

test("meshProgressFor returns null for solve markers", () => {
  assert.equal(meshProgressFor("decomposePar (4 subdomains)"), null);
  assert.equal(meshProgressFor("mpirun -np 4 simpleFoam -parallel"), null);
  assert.equal(meshProgressFor("reconstructPar -latestTime"), null);
  assert.equal(meshProgressFor("sample_grid.py (time 500)"), null);
  assert.equal(meshProgressFor("postprocess_forces.py"), null);
  assert.equal(meshProgressFor("convert to cache (/work/data/building_cache)"), null);
});
