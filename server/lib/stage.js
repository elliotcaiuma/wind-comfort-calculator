// Classify a run_case.sh `=== ... ===` marker into the contract's two stages.
// Everything up to the parallel solve is "meshing"; decomposePar onward is
// "solving" (the solve, reconstruction, and post-processing). Pure so the mapping
// is pinned by a test.

const SOLVING_RE =
  /decomposePar|simpleFoam|reconstructPar|foamToVTK|sample_grid|postprocess_forces|convert to cache/;

/** The stage a marker belongs to. */
export function stageForMarker(marker) {
  return SOLVING_RE.test(marker) ? "solving" : "meshing";
}
