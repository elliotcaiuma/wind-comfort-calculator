import { test } from "node:test";
import assert from "node:assert/strict";

import { stageForMarker } from "../lib/stage.js";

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
