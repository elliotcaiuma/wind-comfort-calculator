// Shared test fixture: the real checkMesh values for the floating-tower case
// (a259bd795ce5ff75), exactly as parsed by scripts/check_mesh.py. Imported by
// cases.test.ts (sidecar decode) and metricsPanel.test.ts (panel render) so
// the 18-field block has a single source of truth.
import type { MeshQuality } from "../../src/data/cases";

export const MESH_QUALITY: MeshQuality = {
  cells: 506009,
  faces: 1583659,
  points: 571878,
  internal_faces: 1509353,
  boundary_patches: 7,
  faces_per_cell: 6.11256,
  hexahedra: 486116,
  polyhedra: 19893,
  min_face_area: 0.07771,
  max_face_area: 9.18609,
  min_volume: 0.04472,
  max_volume: 27.4794,
  total_volume: 7560010.0,
  max_cell_openness: 3.92825e-16,
  max_aspect_ratio: 1.56244,
  max_non_orthogonality: 35.3001,
  avg_non_orthogonality: 5.70626,
  max_skewness: 0.705893,
  mesh_ok: true,
};
