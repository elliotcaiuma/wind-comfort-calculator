// Pure flow-visualization config (Phase 1.6 F.1): the plane the streamlines /
// vectors live on, their density, and the vector arrow size. Mirrors
// `displayConfig.ts` — pure state + converters so the mappings are unit-testable
// under vitest's node env; the DOM layer (controls.ts) reads/writes it.
//
// The plane *geometry* (which axis is held, the region of interest, the snapped
// voxel layer) lives in ./flowPlane — `FlowPlane` aliases its `PlaneKind` and
// `planeToAxis` is re-exported from there.

import type { PlaneKind } from "./flowPlane";

export type FlowPlane = PlaneKind;

export interface FlowChange {
  /** which plane the flow lives on: "3d" = full volume, else an axis-aligned
   *  plane (xy = horizontal, yz/xz = vertical). */
  plane: FlowPlane;
  /** normalized density 0..1 (maps to streamline seed spacing / quiver step). */
  density: number;
  /** arrow length scale for the vector quiver (dimensionless). */
  vectorScale: number;
  /** the held coordinate of the plane, world metres along the plane's normal
   *  axis (the sweep). Ignored for "3d". A placeholder here — the DOM slider is
   *  rescaled to the case's real domain (and defaulted to the building centre)
   *  by controls.setPlaneDomain on load / plane change. */
  position: number;
  /** Streamline path on a cut plane: `true` = PINNED to the plane (the held axis
   *  is zeroed so the path stays a clean 2D slice — the default); `false` = FREE
   *  (integrate the full 3D velocity, so only the seed sits on the plane and the
   *  path may cross out of it). Ignored for "3d" and for the vector quiver. */
  pinToPlane: boolean;
}

/** The defaults the viewer opens with. Density 0.4 (≈ 11 m seed spacing /
 *  step=7 quiver) — a touch sparser than the old 0.5 so the freestream stays airy; the
 *  emphasis fade already hides the far field, so less combing reads cleaner.
 *  `position` is a placeholder (0) until setPlaneDomain rescales the slider. */
export function defaultFlow(): FlowChange {
  return { plane: "3d", density: 0.4, vectorScale: 1.0, position: 0, pinToPlane: true };
}

/** Streamline seed **spacing** (metres between neighbouring seeds) from the
 *  normalized density: 16 m at 0 (sparse) → 4 m at 1 (dense). A *physical*
 *  spacing — not a fixed count — so narrowing the ROI keeps the same
 *  seeds-per-metre and simply drops seeds from the smaller region (Phase 1.11
 *  S1: density must be invariant under an ROI change). The seed *count* is
 *  derived per-axis from the region's in-plane extent / spacing in geometry.ts. */
export function seedSpacing(density: number): number {
  return 16 - 12 * density;
}

/** Quiver subsample step from the normalized density: 10 at 0 → 2 at 1 (more
 *  dense = smaller step). */
export function quiverStep(density: number): number {
  return Math.max(2, Math.round(10 - density * 8));
}

// `planeToAxis` / `planePositionLabel` moved to ./flowPlane (the flow-plane
// seam); re-exported here so existing imports (main.ts, controls.ts,
// flowConfig.test.ts) are unchanged.
export { planeToAxis, planePositionLabel } from "./flowPlane";
