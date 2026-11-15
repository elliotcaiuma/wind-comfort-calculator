// Classify a run_case.sh `=== ... ===` marker into the contract's stages.
// Everything up to the parallel solve is mesh-side; decomposePar onward is
// "solving" (the solve, reconstruction, and post-processing). When the job's
// mesh was a cache hit (`meshReused`), the whole pre-solve run reads
// "reusing" — the mesh already exists for this key and is being copied in +
// checked, NOT built (the honest phase label, Phase 7 S4); without the flag
// the same markers read "meshing". Pure so the mapping is pinned by a test.

const SOLVING_RE =
  /decomposePar|simpleFoam|reconstructPar|foamToVTK|sample_grid|postprocess_forces|convert to cache/;

/** The stage a marker belongs to. */
export function stageForMarker(marker, meshReused = false) {
  if (SOLVING_RE.test(marker)) return "solving";
  return meshReused ? "reusing" : "meshing";
}

// Fine-grained mesh sub-steps, in build order. The `progress` event the client
// turns into a determinate mesh-build bar carries one of these per `=== step ===`
// marker — a STAGE fraction (the step's position in the build sequence), not a
// wall-clock or cell-count percentage. snappyHexMesh is the long step, so the bar
// sits at its fraction while it runs and then steps forward — honest, not a live %.
const MESH_STEPS = [
  { re: /blockMesh/, label: "blockMesh", progress: 0.05 },
  { re: /snappyHexMesh/, label: "snappyHexMesh", progress: 0.1 },
  { re: /promote snapped mesh/, label: "promote", progress: 0.72 },
  { re: /polyDualMesh/, label: "polyDualMesh", progress: 0.74 },
  { re: /mesh guard/, label: "quality", progress: 0.79 },
  { re: /check_mesh\.py/, label: "quality stats", progress: 0.83 },
  { re: /make_case\.py --finalise/, label: "finalise", progress: 0.87 },
  { re: /postprocess_mesh\.py/, label: "surface", progress: 0.93 },
  { re: /mesh built/, label: "built", progress: 0.98 },
];

/** The mesh sub-step a marker names, or null for a solve marker (decomposePar
 *  onward) — those drive the iter-based bar, not the mesh bar. */
export function meshProgressFor(marker) {
  for (const s of MESH_STEPS) {
    if (s.re.test(marker)) return { label: s.label, progress: s.progress };
  }
  return null;
}
