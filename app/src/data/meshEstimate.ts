// Mesh-size estimate — mirrors the SOLVER's recipe (scripts/make_case.py) so
// the SETUP "~N cells" readout + the pre-solve cap block predict what snappyHex
// will actually build. The client is honest about being an ESTIMATE (snappy's
// final count varies with the surface); the cap (MAX_MESH_CELLS = 2.5M) is a
// client-side early warning; the server's MAX_CELLS abort stays the backstop.
//
// Per-zone model (Phase 7 S6) — three independent controls (Background / Wake
// / Surface), each a base size (m) + a Coarse/Medium/Fine refinement. A zone's
// cell = size / 2^level(refine) (ZONE_REFINE_LEVEL: coarse 0 / medium 1 /
// fine 2). Background = the blockMesh base cell (the coarsest — it defines the
// domain lattice); Wake and Surface refine RELATIVE to it (snappy can't
// un-refine below the base, so a zone coarser than the background clamps to it
// — the estimate uses each zone's own cell, and the SETUP readout notes a
// clamp). The cells are INDEPENDENT controls (Phase 7 S6):
//
//   base      = zoneCell(zones.background)  (make_case.py background cell)
//   wake      = zoneCell(zones.wake)        (refinementRegions.wake)
//   surface   = zoneCell(zones.surface)     (refinementSurfaces.bldg)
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
  ZONE_REFINE_LEVEL,
  type MeshZone,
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

/** A zone's REQUESTED cell size (m) = its base size / 2^level(refine) — the same
 *  recipe make_case.py applies (coarse = size as-is; medium = 2× finer; fine =
 *  4×). Wake / Surface refine relative to the background, so the MESHED cell is
 *  then snapped to a whole base level (see {@link refineLevel}). */
export function zoneCell(zone: MeshZone): number {
  return zone.size / 2 ** ZONE_REFINE_LEVEL[zone.refine];
}

/** The snappy refinement level a refining zone gets RELATIVE to the background
 *  base (mirrors make_case.py `refine_level` exactly): whole levels only, clamped
 *  to ≥ 0 — a zone at or coarser than the base can't un-refine, so it stays at
 *  the base. The estimate MUST derive its wake/surface cells from this
 *  (base/2^level), NOT from a zone's exact requested cell, or it drifts from
 *  what snappy actually builds the moment a zone size lands off a power-of-2
 *  ratio of the background (the honest-claims invariant). The one rounding edge
 *  (base/cell = 2^k·√2) is unreachable through the slider's discrete steps. */
export function refineLevel(base: number, cell: number): number {
  if (base <= 0 || cell >= base) return 0;
  return Math.max(0, Math.round(Math.log2(base / cell)));
}

export interface MeshEstimateInput {
  /** the object's PLACED (scaled, flipped) bounding box extents (m). */
  dims: [number, number, number];
  /** the COMPUTED full domain extents (m) — placed dim + both face clearances. */
  domain: [number, number, number];
  /** the object's SCALED surface area (m²) — the faces snappy refines. */
  surfaceArea: number;
  /** the three per-zone controls (Phase 7 S6). */
  zones: MeshZones;
}

export interface MeshCellBreakdown {
  /** background hex cell size (m) = zoneCell(zones.background) — the blockMesh base */
  baseCell: number;
  /** wake-box MESHED cell size (m) = baseCell / 2^refineLevel(base, wake) — the
   *  cell snappy actually builds (a zone off a power-of-2 ratio snaps to a level) */
  wakeCell: number;
  /** surface MESHED cell size (m) = baseCell / 2^refineLevel(base, surface) */
  surfaceCell: number;
  /** background cells (blockMesh lattice: Π round(dom-axis / base)) */
  background: number;
  /** wake-box cells (clamped to the domain) */
  wake: number;
  /** building-face cells (refinement ladder + 2-cell surface shell) */
  shell: number;
  /** total estimate */
  total: number;
  /** whether a refining zone was snapped off its requested cell to a whole base
   *  level (meshed cell ≠ requested) — the SETUP readout notes these. */
  clamped: { wake: boolean; surface: boolean };
}

/** Break the estimate into its zones. The background IS the blockMesh base;
 *  wake + surface refine relative to it, so their MESHED cells are snapped to a
 *  whole base level (refineLevel) — the same rule make_case.py uses — and the
 *  per-zone COUNTS are computed from those meshed cells (the honest-claims
 *  invariant: the readout predicts what snappy actually builds). */
export function meshCellBreakdown(i: MeshEstimateInput): MeshCellBreakdown {
  const [Lx, Ly, Lz] = i.dims;
  const maxDim = Math.max(Lx, Ly, Lz);
  const base = zoneCell(i.zones.background);
  // requested cells (each control's size/2^level), then the MESHED cells snappy
  // actually produces (base/2^level, whole levels — a coarser/off-ratio zone snaps).
  const reqWake = zoneCell(i.zones.wake);
  const reqSurface = zoneCell(i.zones.surface);
  const wakeLevel = refineLevel(base, reqWake);
  const surfaceLevel = refineLevel(base, reqSurface);
  const wakeCell = base / 2 ** wakeLevel;
  const surfaceCell = base / 2 ** surfaceLevel;
  const EPS = 1e-9 * base;
  const clamped = {
    // the meshed cell differs from the requested one (a zone coarser than the
    // base snaps UP to the base; an off-ratio zone snaps to the nearest level).
    wake: Math.abs(reqWake - wakeCell) > EPS,
    surface: Math.abs(reqSurface - surfaceCell) > EPS,
  };
  if (!(maxDim > 0) || !(base > 0)) {
    return { baseCell: base, wakeCell, surfaceCell, background: 0, wake: 0, shell: 0, total: 0, clamped };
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

  return { baseCell: base, wakeCell, surfaceCell, background, wake, shell, total: Math.round(background + wake + shell), clamped };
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
 *  The cutoff is the shared `MM_SNIFF_THRESHOLD_M` (the import-time
 *  auto-scale's cutoff — the two can't drift). */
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
