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
