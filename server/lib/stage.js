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
