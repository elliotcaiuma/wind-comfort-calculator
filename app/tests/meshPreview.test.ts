// Tests for the SETUP mesh preview's wake box (src/data/meshPreview.ts) —
// Phase 6 B1a. `wakeBoxOf` is the near-building refinement region make_case.py
// `wake_box` refills at base/2: the placed bbox ± WAKE_MARGIN_FACTOR × the
// object dim, clamped to the domain. (The per-zone cell SIZES + counts live in
// meshEstimate.meshCellBreakdown — the SETUP readout reuses that directly, so
// the count is tested there, not here.)

import { describe, expect, it } from "vitest";
import { WAKE_MARGIN_FACTOR } from "../src/data/meshEstimate";
import { wakeBoxOf } from "../src/data/meshPreview";
import type { BBox } from "../src/viewer/geometry";

// A grounded tower, base at z=0, centered in x/y; the domain floors at z=0.
const placed: BBox = { min: [-21, -10.5, 0], max: [21, 10.5, 22] };
const domain: BBox = { min: [-147, -73.5, 0], max: [147, 73.5, 88] };
// per-axis wake margin = WAKE_MARGIN_FACTOR × the object dim (so the box is
// (1 + 2f)× the object: 42×21×22 → padded 21 / 10.5 / 11 m per face).
const m = [42, 21, 22].map((d) => WAKE_MARGIN_FACTOR * d);

describe("wakeBoxOf", () => {
  it("extends the placed box by WAKE_MARGIN_FACTOR × the object dim per face when the domain is roomy", () => {
    const roomy: BBox = { min: [-100, -100, -50], max: [100, 100, 200] };
    const wb = wakeBoxOf(placed, roomy);
    expect(wb.min).toEqual([
      placed.min[0]! - m[0]!,
      placed.min[1]! - m[1]!,
      placed.min[2]! - m[2]!,
    ]);
    expect(wb.max).toEqual([
      placed.max[0]! + m[0]!,
      placed.max[1]! + m[1]!,
      placed.max[2]! + m[2]!,
    ]);
  });

  it("clamps each axis to the domain: wakeBox = clamp(placed ± f×dim, domain)", () => {
    const wb = wakeBoxOf(placed, domain);
    for (let a = 0; a < 3; a++) {
      expect(wb.min[a]).toBe(Math.max(domain.min[a]!, placed.min[a]! - m[a]!));
      expect(wb.max[a]).toBe(Math.min(domain.max[a]!, placed.max[a]! + m[a]!));
    }
    // grounded floor: placed.min.z = domain.min.z = 0 → the floor stays at z=0
    expect(wb.min[2]).toBe(0);
  });

  it("clamps to the domain face when the object hugs it", () => {
    const hugging: BBox = { min: [-147, -73.5, 0], max: [-147 + 42, -73.5 + 21, 22] };
    const wb = wakeBoxOf(hugging, domain);
    expect(wb.min[0]).toBe(domain.min[0]);
    expect(wb.min[1]).toBe(domain.min[1]);
  });

  it("never exceeds the domain on any axis", () => {
    const wb = wakeBoxOf(placed, domain);
    for (let a = 0; a < 3; a++) {
      expect(wb.min[a]).toBeGreaterThanOrEqual(domain.min[a]!);
      expect(wb.max[a]).toBeLessThanOrEqual(domain.max[a]!);
    }
  });
});
