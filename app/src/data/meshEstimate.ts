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
// Cell COUNT per zone (what the readout shows; ~N = their sum):
//   background = Π round(domain-axis / base)
//   wake       = (wake-box x × wake-box y × wake-box z) / wake^3
//   surface    = the building-face area over the refinement ladder from base
//                down to surface, + a 2-cell-thick shell at the surface cell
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

/** The browser-side solver cap (client-side warning). The server enforces
 *  MAX_CELLS = 5,000,000 as the hard backstop — this lower bound warns early.
 *  (SOLVING-REQ §8.) */
export const MAX_MESH_CELLS = 2_500_000;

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
  /** wake-box cells (clamped to the domain) */
  wake: number;
  /** building-face cells (refinement ladder + 2-cell surface shell) */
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
  const surfaceLevel = pctToLevel(i.zones.surface); // the shell ladder iterates it (a whole level)
  if (!(maxDim > 0) || !(base > 0)) {
    return { baseCell: base, wakeCell, surfaceCell, background: 0, wake: 0, shell: 0, total: 0 };
  }

  // (1) background — the blockMesh base lattice.
  let background = 1;
  for (const L of i.domain) background *= Math.max(1, Math.round(L / base));

  // (2) wake-box cells — the near-building region (placed bbox padded by
  //     WAKE_MARGIN_FACTOR × the object dim per axis, clamped to the domain) at
  //     the MESHED wake cell.
  const wl = [0, 0, 0];
  for (let ax = 0; ax < 3; ax++) {
    wl[ax]! = Math.min(i.domain[ax]!, i.dims[ax]! * (1 + 2 * WAKE_MARGIN_FACTOR));
  }
  const wake = (wl[0]! * wl[1]! * wl[2]!) / Math.pow(wakeCell, 3);

  // (3) building-face cells — the refinement ladder from the background base
  //     down to the meshed surface cell, + a 2-cell-thick shell at the surface
  //     cell. (make_case.py derives the surface level from the base, so the
  //     intermediate shells exist — the loop mirrors that ladder exactly.)
  let shell = 0;
  for (let l = 1; l < surfaceLevel; l++) {
    shell += i.surfaceArea / Math.pow(base / 2 ** l, 2);
  }
  shell += (2 * i.surfaceArea) / Math.pow(surfaceCell, 2);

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
