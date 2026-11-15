// Default camera framing (Phase 1.12 S3): the "back to default" view is derived
// from the BUILDING, not hardcoded. Target = the building centre; distance =
// a fixed multiple of the building's largest dimension; a fixed 3/4 viewing
// direction. This module is the PURE math (target + distance) — node-testable,
// no three.js. The thin three.js apply (setting camera.position + controls.
// target) lives in ./scene.ts, which imports from here.
//
// The tower (30×20×50 m) is backward-compatible: foamToThree(centre (0,0,25))
// = (0,25,0) (the old hardcoded target) and 4.5 × 50 = 225 (≈ the old 222 m
// offset), so the tower case opens on essentially the same framing it always did.

import { bboxCenter, bboxMaxDim, foamToThree, type BBox, type Vec3 } from "./geometry";

/** Fixed 3/4 viewing direction, unit, in the THREE frame (y-up): azimuth 45°,
 *  elevation ≈ 17° — the tower's historical fixed view (camera offset
 *  (150, 65, 150) from the (0, 25, 0) target, normalized). Shared by every
 *  case (one default angle for all buildings; per-building angles are out of
 *  scope). */
export const DEFAULT_VIEW_DIR: Vec3 = [0.676076, 0.292972, 0.676076];

/** Camera distance = SPAN × the building's largest dimension. 4.5 gives the
 *  tower ≈ 225 m (its old framing) and scales proportionally for any other
 *  building. */
export const DEFAULT_VIEW_SPAN = 4.5;

export interface DefaultView {
  /** world (three frame) point the camera looks at = the building centre. */
  target: Vec3;
  /** camera distance from the target (three-frame metres). */
  distance: number;
}

/** Relative tolerance for "is this the same object I framed before?". Sub-
 *  tolerance bbox drift (a facade variant of the same building, a re-parse)
 *  keeps the user's orbit; beyond it the framing — and the clip/fog planes
 *  scaled to it — no longer fit. */
export const REFRAME_REL_TOL = 0.1;

/** Should a load re-apply the adaptive default framing (camera target +
 *  distance, and the clip-plane/fog rescale that goes with it) instead of
 *  keeping the user's current orbit? Pure — `prev` is the bbox the camera was
 *  last framed to, `null` on the first load of a session.
 *
 *  Re-frames when the loaded OBJECT changed materially: a different object
 *  (2 m sphere → 40 m tower — the old framing's fog far was sized for the
 *  small object and the big one fades into it), a rescaled re-solve (the
 *  Setup scale changed), or a different float/ground position (centre moved).
 *  Does NOT re-frame a speed/θ/φ switch of the same object (identical placed
 *  bbox) or sub-tolerance facade drift — the user's orbited camera stays put.
 *
 *  "Materially different" = maxDim changed by more than REFRAME_REL_TOL
 *  (relative to the LARGER maxDim, so the test is symmetric in the switch
 *  direction) or the centre moved by more than REFRAME_REL_TOL × maxDim on
 *  any axis (both measured against the larger object). */
export function shouldReframe(prev: BBox | null, next: BBox): boolean {
  if (!prev) return true;
  const scale = Math.max(bboxMaxDim(prev), bboxMaxDim(next), 1e-9);
  if (Math.abs(bboxMaxDim(next) - bboxMaxDim(prev)) > REFRAME_REL_TOL * scale) return true;
  const pc = bboxCenter(prev);
  const nc = bboxCenter(next);
  const tol = REFRAME_REL_TOL * scale;
  for (let i = 0; i < 3; i++) {
    if (Math.abs(nc[i]! - pc[i]!) > tol) return true;
  }
  return false;
}

/** The default framing for a building bbox. `target` = foamToThree(building
 *  centre); `distance` = SPAN × max(dim). Pure (no three.js). */
export function defaultView(bbox: BBox): DefaultView {
  const maxDim = Math.max(
    bbox.max[0]! - bbox.min[0]!,
    bbox.max[1]! - bbox.min[1]!,
    bbox.max[2]! - bbox.min[2]!,
  );
  return { target: foamToThree(bboxCenter(bbox)), distance: DEFAULT_VIEW_SPAN * maxDim };
}
