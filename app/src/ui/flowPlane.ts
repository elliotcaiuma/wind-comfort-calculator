// The flow plane (Phase 1.9): the single source of truth for "which plane /
// region is the user viewing", consumed by BOTH the streamline seeder and the
// vector quiver so the two flow modes draw the same neighbourhood. Pure (FOAM
// coords, no three.js) and node-unit-testable.
//
// Background: before this, "the plane" lived in two places with two different
// representations (an axis+centre seed grid for streamlines, an axis+pos half-
// voxel slab for vectors). They disagreed about where to draw, and the vector
// slab skipped its layer entirely when no `step`-subsampled layer coincided with
// the target — so an XY plane rendered zero vectors. One PlaneSpec + one region
// + a snapped layer fixes all of it.

import { growAxis, type BBox, type GridBox } from "../viewer/geometry";

/** which cut: a held-FOAM-axis plane, or "3d" (no plane — the full volume). */
export type PlaneKind = "3d" | "xy" | "yz" | "xz";

/** The geometric viewing plane: the coordinate on `axis` is held at `pos` (m).
 *  xy → constant z (axis 2); yz → constant x (axis 0); xz → constant y (axis 1). */
export interface PlaneSpec {
  axis: 0 | 1 | 2;
  /** the held coordinate value, FOAM metres (the sweep position). */
  pos: number;
}

// the uniform velocity-grid envelope is owned by viewer/geometry (the single
// GridBox); re-exported so flowPlane's public API names the same type rather
// than a hand-kept third copy.
export type { GridBox };

/** Held axis for a plane kind (null for "3d"). Moved here from flowConfig.ts
 *  (re-exported there for existing imports). */
export function planeToAxis(p: PlaneKind): 0 | 1 | 2 | null {
  switch (p) {
    case "yz":
      return 0; // constant x
    case "xz":
      return 1; // constant y
    case "xy":
      return 2; // constant z
    default:
      return null;
  }
}

/** Resolve the user's plane selection to a PlaneSpec, or null for "3d".
 *  `position` is the held coordinate value in FOAM metres (the sweep). */
export function resolvePlane(kind: PlaneKind, position: number): PlaneSpec | null {
  const axis = planeToAxis(kind);
  return axis == null ? null : { axis, pos: position };
}

/** The region of interest: the building bbox grown ×`factor` + `marginM` on
 *  every axis, clipped to the sampleable domain. Uses the SAME `growAxis` that
 *  `axisSeedPlane` uses, so the streamline seed footprint and the quiver bounds
 *  are identical by construction. Both flow renderers clip to this box. */
export function regionBox(
  bbox: BBox,
  grid: GridBox,
  factor = 1.5,
  marginM = 10
): BBox {
  const a = growAxis(bbox, grid, 0, factor, marginM);
  const b = growAxis(bbox, grid, 1, factor, marginM);
  const c = growAxis(bbox, grid, 2, factor, marginM);
  return { min: [a[0]!, b[0]!, c[0]!], max: [a[1]!, b[1]!, c[1]!] };
}

/** Snap a plane to the nearest voxel layer (the B2 fix): the index along
 *  `spec.axis` whose layer is closest to `spec.pos`, clamped into [0, dims-1].
 *  Testing a half-voxel tolerance against a `step`-subsampled grid skips the
 *  whole layer when no sampled layer coincides with the target; snapping to the
 *  nearest layer guarantees a populated one. Returns the layer index + its
 *  world position. */
export function planeLayer(
  spec: PlaneSpec,
  grid: GridBox
): { index: number; pos: number } {
  const n = grid.dims[spec.axis]!;
  const o = grid.origin[spec.axis]!;
  const s = grid.spacing[spec.axis]!;
  const raw = (spec.pos - o) / s;
  const index = Math.max(0, Math.min(n - 1, Math.round(raw)));
  return { index, pos: o + index * s };
}
