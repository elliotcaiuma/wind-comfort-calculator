// Phase 3C S1: the pre-bake config model + the flip / bounding-box / domain
// math (data/bakeConfig.ts) is pure / node-testable. The flip is discrete 90°
// quarter-turns per FOAM axis (composed x→y→z); placeFlipped re-orients the
// object about its bbox centre and re-seats it grounded + centred for a bake;
// domainBox is a ground-sitting box of the preset side. The browser store
// (bakeConfigStore) and the Setup page (ui/setup.ts) are scene — fact-checked
// on :5174, not tested here.
import { describe, expect, it } from "vitest";
import {
  IDENTITY_FLIP,
  applyFlip,
  bakeTransform,
  defaultBakeConfig,
  domainBox,
  objectMaxDim,
  placeFlipped,
  presetDomainSide,
  presetForSide,
  transformForBake,
  type BakeConfig,
  type Flip,
} from "../src/data/bakeConfig";
import type { BBox, Vec3 } from "../src/viewer/geometry";

const near = (a: Vec3, b: Vec3): boolean =>
  Math.abs(a[0]! - b[0]!) < 1e-9 && Math.abs(a[1]! - b[1]!) < 1e-9 && Math.abs(a[2]! - b[2]!) < 1e-9;
const box = (min: Vec3, max: Vec3): BBox => ({ min, max });

describe("applyFlip (90° quarter-turns, composed x→y→z)", () => {
  it("is the identity for the identity flip", () => {
    expect(applyFlip([1, 2, 3], IDENTITY_FLIP)).toEqual([1, 2, 3]);
  });
  it("one +90° turn about each axis sends the + basis vector to the next", () => {
    // about +z: +x -> +y; about +x: +y -> +z; about +y: +x -> -z
    expect(near(applyFlip([1, 0, 0], { x: 0, y: 0, z: 1 }), [0, 1, 0])).toBe(true);
    expect(near(applyFlip([0, 1, 0], { x: 1, y: 0, z: 0 }), [0, 0, 1])).toBe(true);
    expect(near(applyFlip([1, 0, 0], { x: 0, y: 1, z: 0 }), [0, 0, -1])).toBe(true);
  });
  it("two turns about an axis = 180° (negates the in-plane pair)", () => {
    expect(near(applyFlip([1, 0, 0], { x: 0, y: 0, z: 2 }), [-1, 0, 0])).toBe(true);
  });
  it("four turns about any axis = identity", () => {
    expect(near(applyFlip([1, 2, 3], { x: 0, y: 0, z: 4 }), [1, 2, 3])).toBe(true);
  });
  it("tips the +z (up) face down to -z with a 180° turn about x", () => {
    // the face-normal +z points down after tipping the object over
    expect(near(applyFlip([0, 0, 1], { x: 2, y: 0, z: 0 }), [0, 0, -1])).toBe(true);
  });
  it("composes x before z", () => {
    // applyFlip(p, {x:1, z:1}) = turnZ(turnX(p)). +x -> (turnX) +x -> (turnZ) +y
    expect(near(applyFlip([1, 0, 0], { x: 1, y: 0, z: 1 }), [0, 1, 0])).toBe(true);
  });
  it("pins the composition order (x, then y, then z)", () => {
    // one turn about each axis: x→y→z gives [3,2,-1]; the reverse z→x→y order
    // would give [1,-3,2], so this fails if the axes are applied in any other order.
    expect(near(applyFlip([1, 2, 3], { x: 1, y: 1, z: 1 }), [3, 2, -1])).toBe(true);
  });
});

describe("objectMaxDim / preset sizing", () => {
  it("returns the largest bbox dimension", () => {
    expect(objectMaxDim(box([0, 0, 0], [2, 3, 4]))).toBe(4);
    expect(objectMaxDim(box([0, 0, 0], [4, 3, 2]))).toBe(4);
  });
  it("scales the preset side off the object's largest dimension (2x/4x/8x)", () => {
    expect(presetDomainSide(2, "small")).toBe(4);
    expect(presetDomainSide(2, "medium")).toBe(8);
    expect(presetDomainSide(2, "large")).toBe(16);
  });
  it("maps a side back to its preset, or null when custom", () => {
    expect(presetForSide(2, 4)).toBe("small");
    expect(presetForSide(2, 8)).toBe("medium");
    expect(presetForSide(2, 16)).toBe("large");
    expect(presetForSide(2, 12)).toBeNull();
  });
});

describe("defaultBakeConfig", () => {
  it("starts un-flipped, medium domain, 10 m/s toward +x on the horizon", () => {
    const c: BakeConfig = defaultBakeConfig("obj-9", 4, 123);
    expect(c.objectId).toBe("obj-9");
    expect(c.flip).toEqual({ x: 0, y: 0, z: 0 });
    expect(c.domainSide).toBe(16); // 4 x medium(4)
    expect(c.windSpeed).toBe(10);
    expect(c.windAzimuth).toBe(0);
    expect(c.windElevation).toBe(0);
    expect(c.updatedAt).toBe(123);
  });
});

describe("placeFlipped (re-orient + re-seat grounded/centred)", () => {
  it("is a no-op for a box already centred in x/y and grounded", () => {
    const placed = placeFlipped(box([-1, -1, 0], [1, 1, 3]), IDENTITY_FLIP);
    expect(placed.min).toEqual([-1, -1, 0]);
    expect(placed.max).toEqual([1, 1, 3]);
  });
  it("re-seats an uncentred / ungrounded box to centred-x-y + grounded", () => {
    const placed = placeFlipped(box([5, 7, 2], [6, 9, 4]), IDENTITY_FLIP);
    // extents 1 x 2 x 2 -> centred in x/y, min z lifted to 0
    expect(placed.min).toEqual([-0.5, -1, 0]);
    expect(placed.max).toEqual([0.5, 1, 2]);
  });
  it("leaves the placed box centred in x/y (min.x = -max.x, min.y = -max.y)", () => {
    // an offset, off-ground box (not just a symmetric one) — the x/y re-centre
    // is checked on top of the grounded-z the other test covers.
    const placed = placeFlipped(box([3, -1, 5], [8, 2, 11]), IDENTITY_FLIP);
    expect(placed.min[0]! + placed.max[0]!).toBeCloseTo(0, 9);
    expect(placed.min[1]! + placed.max[1]!).toBeCloseTo(0, 9);
  });
  it("a 90° turn about z swaps the x and y extents", () => {
    // 2 long in x, 1 in y, 1 tall -> after +90° about z: 1 in x, 2 in y, grounded
    const placed = placeFlipped(box([0, 0, 0], [2, 1, 1]), { x: 0, y: 0, z: 1 });
    expect(placed.min).toEqual([-0.5, -1, 0]);
    expect(placed.max).toEqual([0.5, 1, 1]);
  });
  it("laying a tall box down makes it lie along y, still grounded", () => {
    // 4 tall in z, 1 in x/y -> one turn about x: 4 long in y, 1 tall in z
    const placed = placeFlipped(box([0, 0, 0], [1, 1, 4]), { x: 1, y: 0, z: 0 });
    expect(placed.min).toEqual([-0.5, -2, 0]);
    expect(placed.max).toEqual([0.5, 2, 1]);
  });
  it("permutes the extents correctly for a box with three distinct dimensions", () => {
    // extents x:3, y:5, z:7 — a 90° turn about y swaps x and z, so the result
    // is x:7, y:5, z:3. With all three extents distinct this pins which went
    // where (a no-op or a wrong-axis flip would leave the multiset in the wrong
    // slots, so the corner rotation is genuinely exercised).
    const placed = placeFlipped(box([0, 0, 0], [3, 5, 7]), { x: 0, y: 1, z: 0 });
    expect(placed.min).toEqual([-3.5, -2.5, 0]);
    expect(placed.max).toEqual([3.5, 2.5, 3]);
  });
  it("always grounds the placed box on z=0 regardless of the flip", () => {
    const flips: Flip[] = [
      { x: 0, y: 0, z: 0 },
      { x: 1, y: 0, z: 0 },
      { x: 0, y: 1, z: 0 },
      { x: 0, y: 0, z: 1 },
      { x: 2, y: 0, z: 0 },
    ];
    for (const f of flips) expect(placeFlipped(box([3, -1, 5], [8, 2, 11]), f).min[2]).toBe(0);
  });
});

describe("domainBox (grounded box of the preset side)", () => {
  it("is centred on the object in x/y, sits on the ground, top = side", () => {
    const d = domainBox(box([-1, -1, 0], [1, 1, 3]), 8);
    expect(d.min).toEqual([-4, -4, 0]);
    expect(d.max).toEqual([4, 4, 8]);
  });
  it("tracks a non-origin object centre", () => {
    // centre (11, 0); side 6 -> x [8,14], y [-3,3], grounded, top at 6
    const d = domainBox(box([10, -1, 0], [12, 1, 3]), 6);
    expect(d.min).toEqual([8, -3, 0]);
    expect(d.max).toEqual([14, 3, 6]);
  });
});

describe("bakeTransform / transformForBake (preview lines up with the placed bbox)", () => {
  it("maps the 8 original corners onto placeFlipped's corners", () => {
    // an offset, non-cubic box; across several flips (incl. a multi-axis one)
    // the per-vertex transform must reproduce the placed bbox exactly, so the
    // previewed mesh sits where placeFlipped says the object is.
    const bbox = box([3, -1, 2], [9, 4, 11]);
    const flips: Flip[] = [
      { x: 0, y: 0, z: 0 },
      { x: 1, y: 0, z: 0 },
      { x: 0, y: 1, z: 1 },
      { x: 2, y: 3, z: 1 },
    ];
    for (const f of flips) {
      const t = bakeTransform(bbox, f);
      const placed = placeFlipped(bbox, f);
      const min: Vec3 = [Infinity, Infinity, Infinity];
      const max: Vec3 = [-Infinity, -Infinity, -Infinity];
      for (const x of [bbox.min[0]!, bbox.max[0]!])
        for (const y of [bbox.min[1]!, bbox.max[1]!])
          for (const z of [bbox.min[2]!, bbox.max[2]!]) {
            const p = transformForBake([x, y, z], t);
            for (let a = 0; a < 3; a++) {
              if (p[a]! < min[a]!) min[a] = p[a]!;
              if (p[a]! > max[a]!) max[a] = p[a]!;
            }
          }
      expect(min).toEqual(placed.min);
      expect(max).toEqual(placed.max);
    }
  });
  it("is the identity transform for the identity flip", () => {
    const bbox = box([-1, -1, 0], [1, 1, 3]); // already centred + grounded
    const t = bakeTransform(bbox, IDENTITY_FLIP);
    expect(transformForBake([0.5, -0.5, 2], t)).toEqual([0.5, -0.5, 2]);
  });
});
