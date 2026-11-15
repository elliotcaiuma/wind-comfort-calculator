// Mesh-size estimate — mirrors the SOLVER's recipe (scripts/make_case.py) so
// the SETUP "~N cells" readout + the pre-solve cap block predict what snappyHex
// will actually build. The client is honest about being an ESTIMATE (snappy's
// final count varies with the surface); the cap (MAX_MESH_CELLS = 2.5M) is a
// client-side early warning; the server's MAX_CELLS abort stays the backstop.
//
// Free-% model (Phase 7 S7b) — three independent controls (Background / Wake /
// Surface), ONE control per zone: the background is a base cell SIZE (m); the
// wake + surface are a FREE % of that base (0–100 — the user dials any value).
// Background = the blockMesh base cell (the coarsest — it defines the domain
// lattice); Wake and Surface refine RELATIVE to it (snappy can't un-refine
// below the base). Because snappyHexMesh refines by WHOLE levels only
// (base/2^N), the estimate (and the solver + readout) SNAP a free % to the
// nearest buildable level via the shared `pctToLevel` seam — so the estimate,
// preview + solver all build the SAME cell. No cascade, no redundancy.
//
//   base      = zones.baseCell                          (make_case.py base cell)
//   wake      = base / 2^pctToLevel(zones.wake)         (zones.wake a free %, 0..100)
//   surface   = base / 2^pctToLevel(zones.surface)      (zones.surface a free %)
//
// Cell COUNT (what the readout shows; ~N = their sum — the DELTAS model, so the
// refined regions add only their EXTRA cells, never a double-count):
//   background = Π round(domain-axis / base)                    (the whole domain at base)
//   wake       = wake-box vol × (1/wake³ − 1/base³)             (EXTRA cells refining base→wake; 0 at base level)
//   surface    = face-area × (1/surface² − 1/base²)             (EXTRA cells refining the wall band base→surface)
//                + SNAPPY_WALL_LAYERS × area/surface²           (the boundary-layer stack)
//
// The WAKE BOX geometry mirrors make_case.py `wake_box`: the placed building
// bbox padded by WAKE_MARGIN_FACTOR × the building dim on every axis (so the
// box is (1 + 2·f)× the building), clamped to the domain. The
// surface AREA is the scaled object mesh area (workbench passes
// triangleSurfaceArea × scale² — snappy refines off faces, not the bbox
// surface, and a tall tower's ~1100 m² faces are what the count should track).
//
// All node-testable: pure math, no DOM / three.js / fetch.

import {
  MM_SNIFF_THRESHOLD_M,
  pctToLevel,
  type MeshZones,
} from "./bakeConfig";

/** Near-building wake-region factor: the wake box is padded by this FRACTION of
 *  the object's dimension on every axis, so the box is (1 + 2·f)× the object,
 *  clamped to the domain. A fixed 15 m (the old `WAKE_MARGIN`) did not scale
 *  with the object — it dwarfed a small object and vanished for a big one — so
 *  the wake region now tracks the object's size. Mirrors make_case.py
 *  WAKE_MARGIN_FACTOR. */
export const WAKE_MARGIN_FACTOR = 0.5;

/** The browser-side solver cap (client-side warning). Mirrors the server's
 *  `run_case.sh` MAX_CELLS = 2,500,000 (the hard backstop — the server aborts a
 *  solve whose final mesh exceeds it), so the client warns at the SAME number
 *  the server refuses. (SOLVING-REQ §8.) */
export const MAX_MESH_CELLS = 2_500_000;

/** Wall boundary-layer cells ADDED PER wall face by snappyHexMesh
 *  (data/case_template snappyHexMeshDict `addLayersControls`: 5 relative layers
 *  off the `bldg` patch — `nSurfaceLayers 5` + `finalLayerThickness 0.25`, the
 *  EWS-2412 layerControls key names; the legacy `nLayers`/`finalThickness`
 *  are silently ignored by this build, which is how a "layered" mesh once came
 *  back with a single layer). Mirrors the template constant so the estimate
 *  counts the layer cells the solver ACTUALLY builds — the stack totals ~0.9×
 *  one surface cell in volume, but it is 5 cells per face. Verified on real
 *  sphere meshes (2026-11-13): the 48³ check mesh extruded 5/5 layers on 100%
 *  of the wall faces at exactly the design 0.131 m overall thickness, and the
 *  full-res 128³ build (2,118,632 cells) carries the same stack (its minimum
 *  cell volume is the innermost layer cell) — no suppression, the estimate
 *  matches the mesh. */
export const SNAPPY_WALL_LAYERS = 5;

/** The three MESHED cells (m) from a free-% config — background = `baseCell`
 *  (the blockMesh base); wake/surface = `baseCell / 2^level` where the zone's
 *  FREE % (0–100) is SNAPPED to the nearest buildable whole level via
 *  `pctToLevel` (snappy refines by whole levels only). This is the SAME recipe
 *  make_case.py uses (its `_refine_level` snaps the same way), and the SETUP
 *  per-zone readout + the preview lattices consume it — so estimate/readout/
 *  preview/solver can't drift. */
export function meshCells(zones: MeshZones): { base: number; wake: number; surface: number } {
  const base = zones.baseCell;
  return {
    base,
    wake: base / 2 ** pctToLevel(zones.wake),
    surface: base / 2 ** pctToLevel(zones.surface),
  };
}

export interface MeshEstimateInput {
  /** the object's PLACED (scaled, flipped) bounding box extents (m). */
  dims: [number, number, number];
  /** the COMPUTED full domain extents (m) — placed dim + both face clearances. */
  domain: [number, number, number];
  /** the object's SCALED surface area (m²) — the faces snappy refines. */
  surfaceArea: number;
  /** the three per-zone controls (Phase 7 S7 — Levels model). */
  zones: MeshZones;
}

export interface MeshCellBreakdown {
  /** background hex cell size (m) = zones.baseCell — the blockMesh base */
  baseCell: number;
  /** wake-box cell size (m) = baseCell / 2^pctToLevel(zones.wake) — the cell
   *  snappy actually builds (the free % snapped to the nearest buildable level) */
  wakeCell: number;
  /** surface cell size (m) = baseCell / 2^pctToLevel(zones.surface) */
  surfaceCell: number;
  /** background cells (blockMesh lattice: Π round(dom-axis / base)) */
  background: number;
  /** wake-box EXTRA cells (refining base → wake level; 0 when the wake snaps to
   *  the base level) */
  wake: number;
  /** building-face EXTRA cells (the wall band refined base → surface level) +
   *  the boundary-layer stack (SNAPPY_WALL_LAYERS cells per wall face) */
  shell: number;
  /** total estimate */
  total: number;
}

/** Break the estimate into its zones. The background IS the blockMesh base;
 *  wake + surface refine relative to it (each zone's free % SNAPPED to the
 *  nearest buildable whole level via `pctToLevel`), and the per-zone COUNTS are
 *  computed from those meshed cells (the honest-claims invariant: the readout
 *  predicts what snappy actually builds). */
export function meshCellBreakdown(i: MeshEstimateInput): MeshCellBreakdown {
  const [Lx, Ly, Lz] = i.dims;
  const maxDim = Math.max(Lx, Ly, Lz);
  // the three MESHED cells come from the one `meshCells` seam (the SAME recipe
  // the preview lattices + the per-zone readout use — no inlined base/2^level here).
  const { base, wake: wakeCell, surface: surfaceCell } = meshCells(i.zones);
  if (!(maxDim > 0) || !(base > 0)) {
    return { baseCell: base, wakeCell, surfaceCell, background: 0, wake: 0, shell: 0, total: 0 };
  }

  // (1) background — the blockMesh base lattice (the WHOLE domain at base).
  let background = 1;
  for (const L of i.domain) background *= Math.max(1, Math.round(L / base));

  // (2) wake-box refinement — the near-building region (placed bbox padded by
  //     WAKE_MARGIN_FACTOR × the object dim per axis, clamped to the domain),
  //     counted as the EXTRA cells from refining base → wake level (a DELTA: the
  //     box's base cells are already in `background`). 0 when the wake snaps to
  //     the base level (no refinement) — the old code re-counted the box's full
  //     cells, a pure double-count.
  const wl = [0, 0, 0];
  for (let ax = 0; ax < 3; ax++) {
    wl[ax]! = Math.min(i.domain[ax]!, i.dims[ax]! * (1 + 2 * WAKE_MARGIN_FACTOR));
  }
  const wake = (wl[0]! * wl[1]! * wl[2]!) * (1 / wakeCell ** 3 - 1 / base ** 3);

  // (3) surface refinement — the building-face band refined base → surface
  //     level (a DELTA: the band's cells at the surface cell minus its cells at
  //     base, which are already in `background`), + the boundary-layer stack
  //     (SNAPPY_WALL_LAYERS cells per wall face at the surface cell — the
  //     template's intended addLayers growth off the wall). The old code summed
  //     the absolute per-level ladder + a "2-cell shell", which double-counted
  //     the nested refinement.
  const shell =
    i.surfaceArea * (1 / surfaceCell ** 2 - 1 / base ** 2) +
    (SNAPPY_WALL_LAYERS * i.surfaceArea) / surfaceCell ** 2;

  // The hex total IS the estimate: polyDualMesh (8B) converts those hex cells to
  // polyhedra as a topological dual — one dual cell per hex VERTEX, so the dual
  // has roughly the SAME cell count as the hex mesh (not ÷5: that figure is the
  // tet→poly merge property, a different operation). The estimate therefore
  // reads the hex total for BOTH meshing methods.
  return { baseCell: base, wakeCell, surfaceCell, background, wake, shell, total: Math.round(background + wake + shell) };
}

/** Total estimated cell count (the SETUP readout + the pre-solve cap block). */
export function estimateMeshCells(i: MeshEstimateInput): number {
  return meshCellBreakdown(i).total;
}

/** A scale-sanity warning for a mis-scaled object (Phase 3C): the real
 *  2026-11-06 FPE (a tower left at Scale 1.0 reading as 42 km) meshed and
 *  passed the cell cap — the mesh is size-agnostic, so the ONLY pre-solve
 *  signal is "this object is absurdly big". 1000 m is 10× the largest sane
 *  pedestrian-scale object; at or above it the PLY is almost certainly in mm.
 *  The cutoff is the shared `MM_SNIFF_THRESHOLD_M` (bakeConfig.ts). A fresh mm
 *  import is now auto-scaled to 0.001 at config creation, so it never lands
 *  here — but any object the user later scales up past the threshold re-surfaces
 *  this warning (and it still fires for a mm PLY that was saved at Scale 1.0
 *  before the auto-scale). */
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
