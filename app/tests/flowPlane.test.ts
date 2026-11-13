import { describe, expect, it } from "vitest";
import { sampleBounds, type BBox, type Vec3 } from "../src/viewer/geometry";
import {
  planeLayer,
  planePositionLabel,
  planeReach,
  planeToAxis,
  regionBox,
  resolvePlane,
  roiBox,
  roiDefaults,
  roiExtent,
  roiFocusOffsets,
  type GridBox,
  type RoiOffsets,
} from "../src/ui/flowPlane";

describe("planeToAxis", () => {
  it("maps yz->0 (const x), xz->1 (const y), xy->2 (const z), 3d->null", () => {
    expect(planeToAxis("yz")).toBe(0);
    expect(planeToAxis("xz")).toBe(1);
    expect(planeToAxis("xy")).toBe(2);
    expect(planeToAxis("3d")).toBeNull();
  });
});

describe("planePositionLabel (S3c: the Position readout names the swept axis)", () => {
  it("names the held physics coordinate per plane (z=height, y=depth, x=across)", () => {
    expect(planePositionLabel("xy")).toBe("Height (z)");
    expect(planePositionLabel("xz")).toBe("Depth (y)");
    expect(planePositionLabel("yz")).toBe("Across (x)");
    expect(planePositionLabel("3d")).toBe("Position");
  });
});

describe("resolvePlane", () => {
  it("returns null for 3D (position ignored)", () => {
    expect(resolvePlane("3d", 99)).toBeNull();
  });
  it("resolves a plane kind to its held axis + position", () => {
    expect(resolvePlane("xy", 25)).toEqual({ axis: 2, pos: 25 });
    expect(resolvePlane("yz", 3)).toEqual({ axis: 0, pos: 3 });
    expect(resolvePlane("xz", 7)).toEqual({ axis: 1, pos: 7 });
  });
});

describe("planeLayer: snap to the nearest voxel layer (the B2 fix)", () => {
  // the real tower cache: z origin 1.17, spacing 2.344, 64 layers (z 1.2..148.8)
  const tower: GridBox = {
    origin: [0, 0, 1.17],
    spacing: [2.396, 2.292, 2.344],
    dims: [96, 96, 64],
  };

  it("snaps a target between layers to the nearest layer", () => {
    // z=25 sits between the k=10 (24.61) and k=11 (26.95) layers -> k=10
    const l = planeLayer({ axis: 2, pos: 25 }, tower);
    expect(l.index).toBe(10);
    expect(l.pos).toBeCloseTo(1.17 + 10 * 2.344, 6);
  });

  it("clamps a target below the domain to the first layer", () => {
    const l = planeLayer({ axis: 2, pos: -100 }, tower);
    expect(l.index).toBe(0);
    expect(l.pos).toBeCloseTo(1.17, 6);
  });

  it("clamps a target above the domain to the last layer", () => {
    const l = planeLayer({ axis: 2, pos: 1000 }, tower);
    expect(l.index).toBe(63);
    expect(l.pos).toBeCloseTo(1.17 + 63 * 2.344, 6);
  });

  it("snaps on the x axis too (yz plane)", () => {
    const grid: GridBox = { origin: [10, 0, 0], spacing: [2, 2, 2], dims: [20, 20, 20] };
    // x=16 is exactly the i=3 layer (10 + 3*2)
    expect(planeLayer({ axis: 0, pos: 16 }, grid)).toEqual({ index: 3, pos: 16 });
  });
});

describe("regionBox: building bbox grown x1.5 + 10 m, clipped to the domain", () => {
  const bbox: BBox = { min: [-15, -10, 0], max: [15, 10, 50] }; // 30x20x50, z 0..50
  // a domain far larger than the growth on x/y but whose floor is at z=0
  const grid: GridBox = {
    origin: [-100, -100, 0],
    spacing: [1, 1, 1],
    dims: [200, 200, 200],
  };

  it("grows each axis by extent*1.5 + 10, centred on the bbox", () => {
    const r = regionBox(bbox, grid);
    // x: 30*1.5+10=55 -> half 27.5 -> [-27.5, 27.5]
    expect(r.min[0]).toBeCloseTo(-27.5, 6);
    expect(r.max[0]).toBeCloseTo(27.5, 6);
    // y: 20*1.5+10=40 -> half 20 -> [-20, 20]
    expect(r.min[1]).toBeCloseTo(-20, 6);
    expect(r.max[1]).toBeCloseTo(20, 6);
    // z: 50*1.5+10=85 -> half 42.5, centred 25 -> [-17.5, 67.5], clipped to z>=0
    expect(r.min[2]).toBeCloseTo(0, 6);
    expect(r.max[2]).toBeCloseTo(67.5, 6);
  });

  it("honours the factor/margin overrides", () => {
    const r = regionBox(bbox, grid, 1.0, 0); // no growth: just the bbox, clipped to z>=0
    expect(r.min[0]).toBeCloseTo(-15, 6);
    expect(r.max[0]).toBeCloseTo(15, 6);
    expect(r.min[2]).toBeCloseTo(0, 6);
    expect(r.max[2]).toBeCloseTo(50, 6);
  });
});

describe("roiExtent / roiDefaults / roiBox: the region-of-interest seam", () => {
  // a domain whose x/y are centred on the building but whose floor is at z=0,
  // so the building centre (z=25) is off-centre vertically: x/y ±49, z 0..78.
  const grid: GridBox = { origin: [-49, -49, 0], spacing: [2, 2, 2], dims: [50, 50, 40] };
  const centre: Vec3 = [0, 0, 25];

  it("roiExtent: per-side extents from centre to the domain edge (+ the step)", () => {
    expect(roiExtent(centre, grid, 0)).toEqual({ negMax: 49, posMax: 49, step: 2 });
    expect(roiExtent(centre, grid, 1)).toEqual({ negMax: 49, posMax: 49, step: 2 });
    // asymmetric: the ground floor (z=0) is 25 m below, the top (z=78) 53 m above
    expect(roiExtent(centre, grid, 2)).toEqual({ negMax: 25, posMax: 53, step: 2 });
  });

  it("roiDefaults: each side reaches the domain edge (the full-domain default)", () => {
    expect(roiDefaults(centre, grid)).toEqual({
      xNeg: 49, xPos: 49, yNeg: 49, yPos: 49, zNeg: 25, zPos: 53,
    });
  });

  it("roiBox(full defaults) === the sampleable box (the D1 invariant)", () => {
    const dom = sampleBounds(grid.origin, grid.spacing, grid.dims);
    const r = roiBox(centre, grid, roiDefaults(centre, grid));
    expect(r).toEqual(dom);
  });

  it("roiBox: centre ± the offsets (an asymmetric narrow region)", () => {
    const off: RoiOffsets = { xNeg: 10, xPos: 30, yNeg: 0, yPos: 20, zNeg: 5, zPos: 40 };
    const r = roiBox(centre, grid, off);
    expect(r.min).toEqual([-10, 0, 20]);
    expect(r.max).toEqual([30, 20, 65]);
  });

  it("roiBox: clamps a side to the domain edge when it would run past it", () => {
    // zNeg 100 runs past the floor (only 25 m available) -> clamps to z=0;
    // zPos 200 runs past the top (only 53 m available) -> clamps to z=78.
    const off: RoiOffsets = { xNeg: 0, xPos: 0, yNeg: 0, yPos: 0, zNeg: 100, zPos: 200 };
    const r = roiBox(centre, grid, off);
    expect(r.min[2]).toBe(0);
    expect(r.max[2]).toBe(78);
  });

  it("roiBox: clamps the x sides to the domain bounds too", () => {
    const off: RoiOffsets = { xNeg: 999, xPos: 999, yNeg: 0, yPos: 0, zNeg: 0, zPos: 0 };
    const r = roiBox(centre, grid, off);
    expect(r.min[0]).toBe(-49);
    expect(r.max[0]).toBe(49);
  });
});

describe("planeReach: the self-defined plane's d-slider reach", () => {
  const grid: GridBox = { origin: [-49, -49, 0], spacing: [2, 2, 2], dims: [50, 50, 40] };
  const centre: Vec3 = [0, 0, 25];

  it("radius = distance from centre to the farthest domain corner", () => {
    // corners: (±49, ±49, 0 or 78). Farthest from (0,0,25) is (±49,±49,78) —
    // 53 m above vs 25 m below: sqrt(49² + 49² + 53²).
    const { radius, step } = planeReach(centre, grid);
    expect(radius).toBeCloseTo(Math.hypot(49, 49, 53), 9);
    expect(step).toBe(2); // the finest voxel spacing
  });

  it("radius covers the whole domain (every corner within reach)", () => {
    const { radius } = planeReach(centre, grid);
    const dom = sampleBounds(grid.origin, grid.spacing, grid.dims);
    for (const x of [dom.min[0]!, dom.max[0]!])
      for (const y of [dom.min[1]!, dom.max[1]!])
        for (const z of [dom.min[2]!, dom.max[2]!])
          expect(Math.hypot(x - centre[0]!, y - centre[1]!, z - centre[2]!)).toBeLessThanOrEqual(
            radius + 1e-9
          );
  });
});

describe("roiFocusOffsets: the 'shrink to object' preset (~2× front/sides, 1× top, wake to the domain)", () => {
  // the 30×20×50 tower, base at z=0 → centre (0,0,25); each face is size/2 from
  // it, so a margin fraction f puts a face size·(0.5+f) from centre. ~2× the
  // building's own length of clearance on front/sides, 1× on top; the wake face
  // is Infinity (opens to the whole domain, clamped later); the base reaches the
  // building's bottom face (z=0 here).
  const bbox: BBox = { min: [-15, -10, 0], max: [15, 10, 50] };

  it("az=0 (d=+x): front −x 2× (75 m from centre), wake +x to the domain (∞), sides 2×, top 1×", () => {
    expect(roiFocusOffsets(bbox, [1, 0, 0])).toEqual({
      xNeg: 75, xPos: Infinity, yNeg: 50, yPos: 50, zNeg: 25, zPos: 75,
    });
  });

  it("az=90 (d=+y): the wake rotates to +y (∞); x becomes a plain 2× side", () => {
    expect(roiFocusOffsets(bbox, [0, 1, 0])).toEqual({
      xNeg: 75, xPos: 75, yNeg: 50, yPos: Infinity, zNeg: 25, zPos: 75,
    });
  });

  it("az=270 (d=−y): the wake is now on the −y side (∞) — the box follows the wind", () => {
    expect(roiFocusOffsets(bbox, [0, -1, 0])).toEqual({
      xNeg: 75, xPos: 75, yNeg: Infinity, yPos: 50, zNeg: 25, zPos: 75,
    });
  });

  it("a diagonal wind (az=45) opens the box along the wake diagonal (+x and +y, both ∞)", () => {
    const s = Math.SQRT1_2; // d = (s, s, 0)
    expect(roiFocusOffsets(bbox, [s, s, 0])).toEqual({
      xNeg: 75, xPos: Infinity, yNeg: 50, yPos: Infinity, zNeg: 25, zPos: 75,
    });
  });

  it("top (1× = 75 m) and base (to the building's bottom face = 25 m) never change with the azimuth", () => {
    for (const d of [[1, 0, 0], [0, 1, 0], [0, -1, 0], [-1, 0, 0]] as Vec3[]) {
      const o = roiFocusOffsets(bbox, d);
      expect(o.zNeg).toBe(25); // to the building base (its bottom face)
      expect(o.zPos).toBe(75); // top margin 1× (50·1.5)
    }
  });

  it("a floating building (base in the air, not on the ground) gets the same size-based offsets — the box tracks it", () => {
    // the same 30×20×50 tower lifted so its base sits at z=20 (centre (0,0,45));
    // the offsets are size-relative, never tied to z=0, so the shrink box (centre
    // ± offsets) automatically reaches the elevated base, not the ground.
    const floatBbox: BBox = { min: [-15, -10, 20], max: [15, 10, 70] };
    expect(roiFocusOffsets(floatBbox, [1, 0, 0])).toEqual(roiFocusOffsets(bbox, [1, 0, 0]));
    const o = roiFocusOffsets(floatBbox, [1, 0, 0]);
    expect(o.zNeg).toBe(25); // 45 − 25 = z=20, the elevated base (NOT z=0)
    expect(o.zPos).toBe(75); // top still 1× the building's height above centre
  });
});

describe("roiFocusOffsets: a free-air case (ground off) is z-symmetric", () => {
  // a free-air object is CENTRED at the origin: the same tower with base at
  // z=−25, top at +25 (h = 50) — the solver's z-midpoint-at-zero placement
  const freeBbox: BBox = { min: [-15, -10, -25], max: [15, 10, 25] };

  it("mirrors the top margin below the base (the shrunken box is z-symmetric)", () => {
    const off = roiFocusOffsets(freeBbox, [1, 0, 0], false);
    expect(off.zPos).toBe(75); // top: 1× the height beyond the top face
    expect(off.zNeg).toBe(75); // bottom: the SAME margin below the base
    // the horizontal faces are untouched by the ground flag
    expect(off.xNeg).toBe(75);
    expect(off.xPos).toBe(Infinity);
    expect(off.yNeg).toBe(50);
  });

  it("grounded (the default) is unchanged: bottom at the base, not mirrored", () => {
    const off = roiFocusOffsets(freeBbox, [1, 0, 0]);
    expect(off.zNeg).toBe(25); // to the base (−25), NOT the mirrored 75
    expect(off.zPos).toBe(75);
  });
});
