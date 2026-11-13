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

import {
  growAxis,
  sampleBounds,
  type BBox,
  type GridBox,
  type Vec3,
} from "../viewer/geometry";
import { planeAt, type Plane } from "../viewer/plane";

/** which cut: a held-FOAM-axis plane ("xy/yz/xz"), a self-defined plane
 *  ("custom"), or "3d" (no plane — the full volume). */
export type PlaneKind = "3d" | "xy" | "yz" | "xz" | "custom";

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

/** The physics coordinate the plane's Position slider sweeps, as a UI label so
 *  "which axis am I moving" is unambiguous (Phase 1.11 S3c): the XY plane holds
 *  z (the height), XZ holds y (the depth), YZ holds x (across). "3d" holds no
 *  axis (the row is hidden), so it labels the row generically. */
export function planePositionLabel(p: PlaneKind): string {
  switch (p) {
    case "xy":
      return "Height (z)";
    case "xz":
      return "Depth (y)";
    case "yz":
      return "Across (x)";
    default:
      return "Position";
  }
}

/** Resolve the user's plane selection to a PlaneSpec, or null for "3d".
 *  `position` is the held coordinate value in FOAM metres (the sweep). "custom"
 *  has no held axis, so it also resolves to null here — the canonical plane comes
 *  from `resolveFlowPlane` (the self-defined path). */
export function resolvePlane(kind: PlaneKind, position: number): PlaneSpec | null {
  const axis = planeToAxis(kind);
  return axis == null ? null : { axis, pos: position };
}

/** Resolve the flow's plane to its canonical `{ normal, point }` — the one seam
 *  the streamline pinning, the arbitrary-plane seeder and the drag handle all
 *  read, so the XY/YZ/XZ presets and a self-defined plane share one downstream
 *  path. "3d" → null (no plane). An axis-aligned kind maps to `normal = ±axis`
 *  through `position` (the held coordinate); "custom" uses its unit `normal` +
 *  signed `offset` measured from the building `center`, anchoring `point` at
 *  `center + offset·normal`. */
export function resolveFlowPlane(
  kind: PlaneKind,
  position: number,
  normal: Vec3,
  offset: number,
  center: Vec3
): Plane | null {
  if (kind === "3d") return null;
  if (kind === "custom") return planeAt(normal, offset, center);
  const axis = planeToAxis(kind)!;
  const n: Vec3 = [0, 0, 0];
  n[axis] = 1;
  // the axis-aligned plane through `position` = the centre offset by
  // (position − center[axis]) along that axis.
  return planeAt(n, position - center[axis]!, center);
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

/** Region-of-interest offsets, in metres, measured from the building centre.
 *  Each side (−/＋ per axis) is how far the box extends that direction from
 *  centre; the control keeps them >= 0. `roiBox` turns these into the ONE BBox
 *  the quiver AND the streamline seeder/integrator both honour, so the two flow
 *  modes draw the same neighbourhood by construction. */
export interface RoiOffsets {
  xNeg: number;
  xPos: number;
  yNeg: number;
  yPos: number;
  zNeg: number;
  zPos: number;
}

/** Per-axis slider geometry the ROI control needs: how far the −/＋ sides can
 *  extend from `centre` before hitting the sampleable domain, and the grid step.
 *  The −/＋ extents are asymmetric when the building is off-centre (e.g. the
 *  ground floor limits −z). `roiDefaults` is derived from these, so the domain
 *  edges have a single source of truth. */
export function roiExtent(
  centre: Vec3,
  grid: GridBox,
  axis: 0 | 1 | 2
): { negMax: number; posMax: number; step: number } {
  const dom = sampleBounds(grid.origin, grid.spacing, grid.dims);
  const lo = dom.min[axis]!;
  const hi = dom.max[axis]!;
  const c = centre[axis]!;
  return {
    negMax: Math.max(0, c - lo),
    posMax: Math.max(0, hi - c),
    step: grid.spacing[axis]!,
  };
}

/** The self-defined plane's `d` slider reach: `radius` = the distance from the
 *  building centre to the farthest sampleable-domain corner, so the plane can be
 *  slid to cover the whole solved domain (offset ∈ [−radius, radius] reaches every
 *  domain point), and `step` = the finest voxel spacing (the slider's step). */
export function planeReach(center: Vec3, grid: GridBox): { radius: number; step: number } {
  const dom = sampleBounds(grid.origin, grid.spacing, grid.dims);
  let radius = 0;
  for (const x of [dom.min[0]!, dom.max[0]!])
    for (const y of [dom.min[1]!, dom.max[1]!])
      for (const z of [dom.min[2]!, dom.max[2]!])
        radius = Math.max(radius, Math.hypot(x - center[0]!, y - center[1]!, z - center[2]!));
  const step = Math.min(grid.spacing[0]!, grid.spacing[1]!, grid.spacing[2]!);
  return { radius, step };
}

/** Full-domain offsets: each side reaches that axis's domain edge (>= 0).
 *  `roiBox(centre, grid, roiDefaults(...))` is exactly the sampleable box — the
 *  region defaults to the whole domain the CFD was solved on (D1), so the arrows
 *  already span as far as the streamlines flow, with no interaction. */
export function roiDefaults(centre: Vec3, grid: GridBox): RoiOffsets {
  const x = roiExtent(centre, grid, 0);
  const y = roiExtent(centre, grid, 1);
  const z = roiExtent(centre, grid, 2);
  return {
    xNeg: x.negMax,
    xPos: x.posMax,
    yNeg: y.negMax,
    yPos: y.posMax,
    zNeg: z.negMax,
    zPos: z.posMax,
  };
}

// The "shrink to object" preset margins, each a fraction of the building's own
// size along that axis, measured as the clearance BEYOND the building face (the
// face sits size/2 from centre, so a margin fraction `f` puts the box edge
// size·(0.5+f) from centre). Front and the two transverse sides keep ~2× the
// building's own length of clearance; the top keeps 1× (2× read too tall); the
// leeward (wake) face is unbounded (Infinity) so it opens to the whole domain —
// the caller and roiBox clamp it to the domain edge; the bottom reaches the
// building's base (0) — its base, wherever it is (ground, or a float case up in
// the air), since the offset is size-relative and never tied to z=0.
const FOCUS_FRONT = 2.0;
const FOCUS_SIDE = 2.0;
const FOCUS_TOP = 1.0; // up keeps 1× the building's z-length (2× was too tall)
const FOCUS_WAKE = Number.POSITIVE_INFINITY;
// "the wind runs parallel to this horizontal axis" tolerance when picking which
// side is the front vs the wake (a wind component smaller than this is ~0).
const PARALLEL_EPS = 1e-6;

/** The "shrink to object" ROI preset: a box that stays around the building with
 *  a roomy, wind-aware margin. The front (windward) face and the two transverse
 *  sides keep ~2× the building's own length of clearance, the top keeps 1× (a
 *  fraction of its size along that axis, measured beyond the face); the leeward
 *  (wake) face is unbounded so it opens to the whole domain (clamped by the
 *  caller + roiBox). The bottom depends on `ground`: a **grounded** case keeps
 *  the bottom at the building's base (no flow exists below the ground plane,
 *  so a bottom margin would cut nothing of interest); a **free-air** case
 *  (`ground = false` — the object was solved as a body in a uniform freestream,
 *  z-midpoint at the origin) is Z-SYMMETRIC instead: the bottom keeps the SAME
 *  1× top margin beyond the base, so the box mirrors the object top-to-bottom
 *  and the flow below the object is shown like the flow above it. The front/back
 *  split follows the wind direction `d` — on each horizontal axis the side the
 *  wind blows TOWARD (downstream, +d) is the wake and the side it comes from
 *  (upstream, −d) is the front; an axis the wind runs parallel to
 *  (|d| < PARALLEL_EPS) is a plain side. So the box stays wake-aware as the
 *  azimuth changes. Assumes the ROI centre is the building's geometric centre
 *  (bboxCenter), so each face sits `size/2` from it and a face with margin
 *  fraction `f` is `size·(0.5+f)` from centre. Returns the six per-side extents
 *  in metres from centre, unclamped — the caller clamps to the slider domain
 *  and `roiBox` clamps to the sampleable box. */
export function roiFocusOffsets(bbox: BBox, d: Vec3, ground = true): RoiOffsets {
  const size = [
    bbox.max[0]! - bbox.min[0]!,
    bbox.max[1]! - bbox.min[1]!,
    bbox.max[2]! - bbox.min[2]!,
  ];
  const to = (axis: 0 | 1 | 2, frac: number): number => size[axis]! * (0.5 + frac);
  // the wind's sign on a horizontal axis picks which side is the wake (+d) vs
  // the front (−d); a zero component means the wind is parallel (both are sides)
  const pair = (axis: 0 | 1): [number, number] => {
    const dv = d[axis]!;
    if (Math.abs(dv) < PARALLEL_EPS) return [FOCUS_SIDE, FOCUS_SIDE];
    return dv > 0 ? [FOCUS_FRONT, FOCUS_WAKE] : [FOCUS_WAKE, FOCUS_FRONT];
  };
  const [xneg, xpos] = pair(0);
  const [yneg, ypos] = pair(1);
  return {
    xNeg: to(0, xneg),
    xPos: to(0, xpos),
    yNeg: to(1, yneg),
    yPos: to(1, ypos),
    // grounded → down to the base (ground plane below); free-air → mirror the
    // top margin, so the shrunken domain is z-symmetric about the object
    zNeg: ground ? to(2, 0) : to(2, FOCUS_TOP),
    zPos: to(2, FOCUS_TOP),
  };
}

/** centre ± the offsets, clamped to the sampleable box (the voxel-centre
 *  envelope). This is THE region both flow renderers honour. No min-span guard:
 *  a zero-span region is empty and correctly draws nothing, while a thin-but-
 *  nonzero region is still populated by the quiver's narrow-region fallback and
 *  the seeder's inclusive inRegion filter. */
export function roiBox(centre: Vec3, grid: GridBox, off: RoiOffsets): BBox {
  const dom = sampleBounds(grid.origin, grid.spacing, grid.dims);
  const clamp = (v: number, i: 0 | 1 | 2): number =>
    Math.max(dom.min[i]!, Math.min(dom.max[i]!, v));
  return {
    min: [
      clamp(centre[0]! - off.xNeg, 0),
      clamp(centre[1]! - off.yNeg, 1),
      clamp(centre[2]! - off.zNeg, 2),
    ],
    max: [
      clamp(centre[0]! + off.xPos, 0),
      clamp(centre[1]! + off.yPos, 1),
      clamp(centre[2]! + off.zPos, 2),
    ],
  };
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
