// Estimate the snapped-mesh cell count BEFORE solving (SOLVING-REQUIREMENTS
// §8 error handling, added 2026-11-06), so SETUP can show a live "~N cells"
// readout under Mesh refinement and block a solve that the server would
// refuse anyway (run_case.sh aborts past MAX_CELLS).
//
// The math mirrors scripts/make_case.py's geometry-mode recipe exactly:
//   base      = placedMaxDim × elementSizePct/100   (make_case.py `--element-size`)
//   background= ∏ round(domLen / base)              (blockMeshDict cells)
//   wake      = wakeBoxVol / (base/2)³              (searchableBox, levels (1 1))
//   shell     = surface shells around the STL       (refinementSurfaces level L L)
// with the wake box = placed bbox extended by WAKE_MARGIN, clamped to the
// domain (make_case.py `wake_box`). Calibrated 2026-11-06 against a real
// medium-refinement solve (estimate ≈ 623k vs 608,048 actual cells —
// ~2.5% high, i.e. a conservative upper bound) and its 1000×-scaled twin
// (identical estimate — the cap correctly does NOT catch a scale error;
// the scale-sanity warning below is what does).
//
// Pure — node-tested in tests/meshEstimate.test.ts.
import { DEFAULT_ELEMENT_SIZE_PCT, MM_SNIFF_THRESHOLD_M } from "./bakeConfig";

export const MESH_REFINEMENT = ["coarse", "medium", "fine"] as const;
export type MeshRefinement = (typeof MESH_REFINEMENT)[number];

// make_case.py MESH_REFINEMENT_LEVEL.
export const MESH_REFINEMENT_LEVEL: Record<MeshRefinement, number> = {
  coarse: 2,
  medium: 3,
  fine: 4,
};

// make_case.py WAKE_MARGIN.
export const WAKE_MARGIN = 15;
// run_case.sh MAX_CELLS — the server aborts a snapped mesh above this.
export const MAX_MESH_CELLS = 2_500_000;

export interface MeshEstimateInput {
  /** the placed object's bbox dims (m) — after scale + flip */
  dims: [number, number, number];
  /** the solved domain's length per axis (m) — placed bbox + the six
   *  face clearances */
  domain: [number, number, number];
  /** the object's surface area (m²) — the scaled PLY triangles */
  surfaceArea: number;
  refinement: MeshRefinement;
  /** the background cell size as a PERCENT of the object's max dim (default 5
   *  = the old `maxDim/20`) — `base = maxDim × pct/100`. Optional; missing/≤0
   *  falls back to {@link DEFAULT_ELEMENT_SIZE_PCT}. */
  elementSizePct?: number;
}

/** The per-refinement-zone breakdown of the snapped-mesh cell count (the
 *  zones `make_case.py` actually generates):
 *
 *  background: the blockMesh hex, one cell per base per axis.
 *  wake: the near-building refinement box (placed bbox + WAKE_MARGIN,
 *  clamped to the domain) refilled at base/2.
 *  shell: around the STL, one transition cell per level below the build
 *  level plus a 2-cell-thick shell at the build level — each ≈
 *  surfaceArea / cell². An upper bound (a real shell is thinner than a
 *  full-area layer), so erring high is the point: a solve we estimate
 *  under MAX_MESH_CELLS is safe, one we estimate over is likely to be
 *  refused.
 *
 *  Also returns each zone's CELL SIZE (m) — the `base` background hex,
 *  `base/2` wake box, and `base/2^level` surface — which the SETUP mesh
 *  preview shows alongside the counts. */
export interface MeshCellBreakdown {
  /** snappy build level (coarse 2 / medium 3 / fine 4); 0 for a degenerate object */
  level: number;
  /** background hex cell size (m) = placedMaxDim × elementSizePct/100 */
  baseCell: number;
  /** wake-box cell size (m) = baseCell / 2 */
  wakeCell: number;
  /** surface (refinementSurfaces) cell size (m) = baseCell / 2^level */
  surfaceCell: number;
  /** estimated cell count in each zone */
  background: number;
  wake: number;
  shell: number;
  total: number;
}

export function meshCellBreakdown(i: MeshEstimateInput): MeshCellBreakdown {
  const [Lx, Ly, Lz] = i.dims;
  const maxDim = Math.max(Lx, Ly, Lz);
  if (!(maxDim > 0)) {
    return {
      level: 0,
      baseCell: 0,
      wakeCell: 0,
      surfaceCell: 0,
      background: 0,
      wake: 0,
      shell: 0,
      total: 0,
    };
  }
  const pct = i.elementSizePct && i.elementSizePct > 0 ? i.elementSizePct : DEFAULT_ELEMENT_SIZE_PCT;
  const base = maxDim * (pct / 100);

  let background = 1;
  for (const L of i.domain) background *= Math.max(1, Math.round(L / base));

  // wake box = placed bbox extended by WAKE_MARGIN per face, clamped to the
  // domain (make_case.py wake_box) — in base/2 cells.
  const wl = [0, 0, 0];
  for (let ax = 0; ax < 3; ax++)
    wl[ax]! = Math.min(i.domain[ax]!, i.dims[ax]! + 2 * WAKE_MARGIN);
  const wake = (wl[0]! * wl[1]! * wl[2]!) / Math.pow(base / 2, 3);

  const c = (l: number) => base / Math.pow(2, l);
  const L = MESH_REFINEMENT_LEVEL[i.refinement];
  let shell = 0;
  for (let l = 1; l < L; l++) shell += i.surfaceArea / (c(l) * c(l));
  shell += (2 * i.surfaceArea) / (c(L) * c(L));

  return {
    level: L,
    baseCell: base,
    wakeCell: base / 2,
    surfaceCell: c(L),
    background,
    wake,
    shell,
    total: Math.round(background + wake + shell),
  };
}

/** Upper-bound estimate of the snapped-mesh cell count (the breakdown's
 *  `total`) — the SETUP readout + pre-solve cap block. */
export function estimateMeshCells(i: MeshEstimateInput): number {
  return meshCellBreakdown(i).total;
}

/** A scale-sanity warning for the Object setting: the real 2026-11-06
 *  FPE (a tower left at Scale 1.0 reading as 42 km) meshed FINE and
 *  passed the cell cap — the mesh is size-agnostic, so the ONLY pre-solve
 *  signal is "this object is absurdly big". 1000 m is 10× the largest
 *  sane pedestrian-scale object; at or above it, the PLY is almost
 *  certainly in mm. The cutoff is the shared `MM_SNIFF_THRESHOLD_M` (the
 *  same value the import-time auto-scale sniffs off — the two can't drift). */
export function scaleSanityWarning(placedMaxDim: number): string | null {
  if (!(placedMaxDim >= MM_SNIFF_THRESHOLD_M)) return null;
  return `the object is ${Math.round(placedMaxDim)} m across — likely a PLY in millimetres at Scale 1.0; try Scale 0.001`;
}

/** Triangle surface area (m²) from PLY positions + triangle indices.
 *  `positions` is x-fastest flat; `indices` is per-vertex (null = the
 *  positions are already the triangle list). Scaled by the visitor's
 *  scale at the CALL SITE (area scales with scale²). */
export function triangleSurfaceArea(
  positions: ArrayLike<number>,
  indices: ArrayLike<number> | null
): number {
  const triCount = indices
    ? indices.length / 3
    : positions.length / 9;
  let area = 0;
  for (let t = 0; t < triCount; t++) {
    const a = indices ? indices[t * 3]! * 3 : t * 9;
    const b = indices ? indices[t * 3 + 1]! * 3 : t * 9 + 3;
    const d = indices ? indices[t * 3 + 2]! * 3 : t * 9 + 6;
    // e1 = v_b − v_a, e2 = v_d − v_a; area = ½|e1 × e2|
    const e1x = positions[b]! - positions[a]!;
    const e1y = positions[b + 1]! - positions[a + 1]!;
    const e1z = positions[b + 2]! - positions[a + 2]!;
    const e2x = positions[d]! - positions[a]!;
    const e2y = positions[d + 1]! - positions[a + 1]!;
    const e2z = positions[d + 2]! - positions[a + 2]!;
    const cx = e1y * e2z - e1z * e2y;
    const cy = e1z * e2x - e1x * e2z;
    const cz = e1x * e2y - e1y * e2x;
    area += 0.5 * Math.hypot(cx, cy, cz);
  }
  return area;
}
