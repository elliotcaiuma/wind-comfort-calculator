// The predicted near-building refinement box for the SETUP mesh preview (Phase
// 6 B1a): the region `make_case.py`'s `wake_box` refills at base/2 — the placed
// bbox extended by WAKE_MARGIN_FACTOR × the object dim per face (so the box is
// (1 + 2·f)× the object), clamped to the domain. The SETUP 3D
// preview draws it as an amber box nested inside the blue domain box; the SETUP
// Mesh section's per-zone cell SIZES (base / wake / surface) come from
// meshEstimate.meshCellBreakdown (the calibrated recipe — the SETUP readout
// reuses it directly so the count and the estimate can't drift), so this module
// holds only the box's POSITION, not its cell count.
//
// Pure — node-tested in tests/meshPreview.test.ts. No three.js / DOM.

import { WAKE_MARGIN_FACTOR } from "./meshEstimate";
import type { BBox, Vec3 } from "../viewer/geometry";

/** The near-building refinement box: the placed bbox extended by
 *  WAKE_MARGIN_FACTOR × the object's dimension on every face (so the box is
 *  (1 + 2·f)× the object — it scales in lockstep with the object), clamped to
 *  the domain on every axis — make_case.py `wake_box`, the region
 *  snappyHexMesh refills at base/2. Pure geometry (no cell counts), so the
 *  SETUP preview can draw it without recomputing the breakdown. */
export function wakeBoxOf(placed: BBox, domain: BBox): BBox {
  const min: Vec3 = [0, 0, 0];
  const max: Vec3 = [0, 0, 0];
  for (let a = 0; a < 3; a++) {
    const m = WAKE_MARGIN_FACTOR * (placed.max[a]! - placed.min[a]!);
    min[a]! = Math.max(domain.min[a]!, placed.min[a]! - m);
    max[a]! = Math.min(domain.max[a]!, placed.max[a]! + m);
  }
  return { min, max };
}
