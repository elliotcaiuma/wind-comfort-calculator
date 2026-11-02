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

import { bboxCenter, foamToThree, type BBox, type Vec3 } from "./geometry";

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
