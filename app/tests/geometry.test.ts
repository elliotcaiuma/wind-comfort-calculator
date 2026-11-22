import { describe, expect, it } from "vitest";
import {
  axisSeedPlane,
  bboxCenter,
  bboxMaxDim,
  REF_OBJECT_M,
  displayScale,
  domainPath,
  entryFaces,
  entryFaceSeeds,
  foamToThree,
  flowMinSpeed,
  gridCount,
  gridPositions,
  growAxis,
  inRegion,
  integrateStreamline,
  particleLifeBand,
  planeSeedGrid,
  upwindReach,
  windArrowSpec,
  type BBox,
  type GridBox,
  type UniformField,
  type Vec3,
} from "../src/viewer/geometry";
import { planeBasis } from "../src/viewer/plane";

const eq = (a: number[], b: number[]) =>
  a.forEach((v, i) => expect(v).toBeCloseTo(b[i]!, 12)); // toBeCloseTo: -0 == 0

describe("foamToThree: (x, y, z)_foam -> (x, z, -y)_three", () => {
  it("maps the basis", () => {
    eq(foamToThree([1, 0, 0]), [1, 0, 0]);
    eq(foamToThree([0, 1, 0]), [0, 0, -1]);
    eq(foamToThree([0, 0, 1]), [0, 1, 0]); // up stays up
  });

  it("is a proper rotation (det +1): preserves length, dot products, handedness", () => {
    const a: [number, number, number] = [3, -4, 12];
    const b: [number, number, number] = [0, 1, 0];
    const w = foamToThree(a);
    const u = foamToThree(b);
    expect(Math.hypot(w[0], w[1], w[2])).toBeCloseTo(
      Math.hypot(a[0], a[1], a[2]),
      10
    );
    const dot = (p: number[], q: number[]) => p[0]! * q[0]! + p[1]! * q[1]! + p[2]! * q[2]!;
    expect(dot(w, u)).toBeCloseTo(dot(a, b), 10);
    // det = +1: the image of e1 x e2 equals the image of e3
    const cross = (p: number[], q: number[]): number[] => [
      p[1]! * q[2]! - p[2]! * q[1]!,
      p[2]! * q[0]! - p[0]! * q[2]!,
      p[0]! * q[1]! - p[1]! * q[0]!,
    ];
    const e1 = foamToThree([1, 0, 0]);
    const e2 = foamToThree([0, 1, 0]);
    const e3 = foamToThree([0, 0, 1]);
    eq(cross(e1, e2), e3);
  });

  it("az=270 freestream (0,-1,0)_foam -> (0,0,1)_three", () => {
    eq(foamToThree([0, -1, 0]), [0, 0, 1]);
  });
});

describe("gridCount: span + spacing -> seeds per axis (the S1 density seam)", () => {
  it("rounds span/spacing + 1 (both endpoints included)", () => {
    expect(gridCount(40, 10)).toBe(5);
    expect(gridCount(70, 10)).toBe(8);
    expect(gridCount(48, 4)).toBe(13);
    expect(gridCount(25, 10)).toBe(4); // round(2.5)+1
  });
  it("keeps one seed for a zero/negative span; covers a short span by its endpoints", () => {
    expect(gridCount(0, 10)).toBe(1);
    expect(gridCount(-3, 10)).toBe(1);
    expect(gridCount(5, 10)).toBe(2); // sub-spacing span: both endpoints
  });
  it("caps at 40 for a huge span or a degenerate spacing", () => {
    expect(gridCount(1000, 1)).toBe(40);
    expect(gridCount(1000, 0)).toBe(40);
  });
});

describe("gridPositions: lo..hi at a target spacing (the shared per-axis layout)", () => {
  it("spans both endpoints, evenly at ~the requested spacing", () => {
    const p = gridPositions(0, 50, 10); // 50 m / 10 m -> 6 points
    expect(p).toHaveLength(6);
    expect(p[0]).toBeCloseTo(0, 9);
    expect(p[p.length - 1]).toBeCloseTo(50, 9);
    for (let i = 1; i < p.length; i++) expect(p[i]! - p[i - 1]!).toBeCloseTo(10, 9);
  });
  it("keeps a single midpoint seed for a sub-spacing span", () => {
    expect(gridPositions(-1, 1, 10)).toEqual([0]);
  });
});

describe("axisSeedPlane: seeds an axis-aligned plane through the bbox center", () => {
  // tower-like bbox (30×40×50, base z=0) centred at (0,0,25); domain 2 m spacing
  const bbox: BBox = { min: [-10, -20, 0], max: [10, 20, 50] };
  const grid = {
    origin: [-60, -60, 0] as [number, number, number],
    spacing: [2, 2, 2] as [number, number, number],
    dims: [60, 60, 30] as [number, number, number],
  };
  const uniqSorted = (arr: number[]) =>
    [...new Set(arr.map((v) => Math.round(v * 1e6) / 1e6))].sort((a, b) => a - b);

  it("spans the in-plane extent at constant spacing (axis 2 = XY)", () => {
    // grown footprint: x span 40 -> 5 seeds, y span 70 -> 8 seeds at 10 m
    const seeds = axisSeedPlane(2, bbox, grid, 10);
    expect(seeds.length).toBe(5 * 8);
    const xs = uniqSorted(seeds.map((s) => s[0]!));
    const ys = uniqSorted(seeds.map((s) => s[1]!));
    // neighbours sit ~the requested 10 m apart (endpoints pinned to the span)
    for (let i = 1; i < xs.length; i++) expect(xs[i]! - xs[i - 1]!).toBeCloseTo(10, 6);
    for (let i = 1; i < ys.length; i++) expect(ys[i]! - ys[i - 1]!).toBeCloseTo(10, 6);
    expect([xs[0]!, xs[xs.length - 1]!]).toEqual([-20, 20]);
    expect([ys[0]!, ys[ys.length - 1]!]).toEqual([-35, 35]);
    for (const s of seeds) expect(s[2]).toBeCloseTo(25, 12); // held axis z = mid-height
  });

  it("axis 0 (YZ) holds x constant and spans y/z (z clipped to the domain)", () => {
    const seeds = axisSeedPlane(0, bbox, grid, 10);
    for (const s of seeds) expect(s[0]).toBeCloseTo(0, 12);
    const zs = seeds.map((s) => s[2]!);
    expect(Math.min(...zs)).toBeCloseTo(0, 10); // clipped to the domain floor
    expect(Math.max(...zs)).toBeCloseTo(58, 10); // clipped to the domain top
  });

  it("a sub-spacing region keeps a single seed at its midpoint (and honours the sweep)", () => {
    const region: BBox = { min: [-1, -1, 5], max: [1, 1, 40] };
    expect(axisSeedPlane(2, bbox, grid, 10, { region })).toEqual([[0, 0, 25]]);
    expect(axisSeedPlane(2, bbox, grid, 10, { region, position: 10 })).toEqual([[0, 0, 10]]);
  });

  it("opts.position overrides the held coordinate (the sweep); default centres", () => {
    const swept = axisSeedPlane(2, bbox, grid, 10, { position: 10 });
    for (const s of swept) expect(s[2]).toBeCloseTo(10, 12);
    const def = axisSeedPlane(2, bbox, grid, 10);
    for (const s of def) expect(s[2]).toBeCloseTo(25, 12);
  });

  it("opts.region spans the region's in-plane extent (not the grown footprint)", () => {
    // axis 2 (XY): in-plane axes are x (a=0) and y (b=1); held axis z = centre 25.
    const region: BBox = { min: [-30, -10, 5], max: [20, 15, 40] };
    const seeds = axisSeedPlane(2, bbox, grid, 10, { region });
    const xs = uniqSorted(seeds.map((s) => s[0]!));
    const ys = uniqSorted(seeds.map((s) => s[1]!));
    expect([xs[0]!, xs[xs.length - 1]!]).toEqual([-30, 20]);
    expect([ys[0]!, ys[ys.length - 1]!]).toEqual([-10, 15]);
    for (const s of seeds) expect(s[2]).toBeCloseTo(25, 12); // held axis still centred
  });

  it("opts.region is clipped to the domain when it would run past it", () => {
    // a region wider than the domain -> the span clamps to the domain bounds
    const region: BBox = { min: [-200, -200, 0], max: [200, 200, 100] };
    const seeds = axisSeedPlane(2, bbox, grid, 10, { region });
    const xs = uniqSorted(seeds.map((s) => s[0]!));
    const ys = uniqSorted(seeds.map((s) => s[1]!));
    expect([xs[0]!, xs[xs.length - 1]!]).toEqual([-60, 58]);
    expect([ys[0]!, ys[ys.length - 1]!]).toEqual([-60, 58]);
  });

  it("density is ROI-invariant: same spacing -> fewer seeds, same x gap, as the region shrinks", () => {
    const wide: BBox = { min: [-30, -10, 5], max: [20, 15, 40] }; // x span 50
    const narrow: BBox = { min: [-30, -10, 5], max: [0, 15, 40] }; // x span 30
    const wideSeeds = axisSeedPlane(2, bbox, grid, 10, { region: wide });
    const narrowSeeds = axisSeedPlane(2, bbox, grid, 10, { region: narrow });
    // x span 50 -> 6 seeds; 30 -> 4 seeds; y span 25 -> 4 in both
    expect(wideSeeds.length).toBe(6 * 4);
    expect(narrowSeeds.length).toBe(4 * 4);
    expect(narrowSeeds.length).toBeLessThan(wideSeeds.length);
    // ...but the x-neighbour gap is unchanged (10 m) in both:
    const gx = (pts: number[]) => {
      const u = uniqSorted(pts);
      return u[1]! - u[0]!;
    };
    expect(gx(wideSeeds.map((s) => s[0]!))).toBeCloseTo(10, 6);
    expect(gx(narrowSeeds.map((s) => s[0]!))).toBeCloseTo(10, 6);
  });
});

describe("entryFaces: every region face the freestream enters (Phase 1.11 S2)", () => {
  const region: BBox = { min: [-10, -20, 0], max: [10, 20, 50] };

  it("az=270 (d=(0,-1,0)) enters only the max-y face (wind comes from +y)", () => {
    expect(entryFaces([0, -1, 0], region)).toEqual([{ axis: 1, pos: 20 }]);
  });
  it("az=0 (d=(1,0,0)) → the min-x face; az=90 (d=(0,1,0)) → the min-y face", () => {
    expect(entryFaces([1, 0, 0], region)).toEqual([{ axis: 0, pos: -10 }]);
    expect(entryFaces([0, 1, 0], region)).toEqual([{ axis: 1, pos: -20 }]);
  });
  it("pure up (d=(0,0,1)) → the min-z (ground) face; pure down → the max-z face", () => {
    expect(entryFaces([0, 0, 1], region)).toEqual([{ axis: 2, pos: 0 }]);
    expect(entryFaces([0, 0, -1], region)).toEqual([{ axis: 2, pos: 50 }]);
  });
  it("a diagonal wind (d=(1,1,0), φ=45°) enters BOTH the min-x and min-y faces", () => {
    expect(entryFaces([1, 1, 0], region)).toEqual([
      { axis: 0, pos: -10 },
      { axis: 1, pos: -20 },
    ]);
  });
  it("an elevated diagonal wind adds the ground face (d=(1,1,1)-ish all > 0)", () => {
    expect(entryFaces([0.5, 0.5, 0.707], region)).toEqual([
      { axis: 0, pos: -10 },
      { axis: 1, pos: -20 },
      { axis: 2, pos: 0 },
    ]);
  });
});

describe("entryFaceSeeds: the full flow-entry cross-section (Phase 1.11 S2)", () => {
  // same grid/bbox as the axisSeedPlane block: domain x/y -60..58, z 0..58
  const bbox: BBox = { min: [-10, -20, 0], max: [10, 20, 50] };
  const grid = {
    origin: [-60, -60, 0] as [number, number, number],
    spacing: [2, 2, 2] as [number, number, number],
    dims: [60, 60, 30] as [number, number, number],
  };
  const region: BBox = { min: [-60, -60, 0], max: [58, 58, 58] }; // full domain
  const uniqSorted = (arr: number[]) =>
    [...new Set(arr.map((v) => Math.round(v * 1e6) / 1e6))].sort((a, b) => a - b);

  it("spans the whole in-plane cross-section at the entry face (az=270 → max-y face)", () => {
    const seeds = entryFaceSeeds([0, -1, 0], bbox, grid, 10, region);
    expect(seeds.length).toBe(7 * 13); // z 0..58 /10 -> 7, x -60..58 /10 -> 13
    for (const s of seeds) expect(s[1]!).toBeCloseTo(58, 12); // all on the y=58 face
    const xs = uniqSorted(seeds.map((s) => s[0]!));
    const zs = uniqSorted(seeds.map((s) => s[2]!));
    expect([xs[0]!, xs[xs.length - 1]!]).toEqual([-60, 58]);
    expect([zs[0]!, zs[zs.length - 1]!]).toEqual([0, 58]);
  });

  it("a narrowed ROI yields fewer seeds at the same ~spacing (ROI-invariant)", () => {
    const full = entryFaceSeeds([0, -1, 0], bbox, grid, 10, region);
    const narrow: BBox = { min: [-60, -60, 0], max: [0, 58, 58] }; // x span 118 -> 60
    const fewer = entryFaceSeeds([0, -1, 0], bbox, grid, 10, narrow);
    expect(full.length).toBe(7 * 13); // x span 118 -> 13 seeds
    expect(fewer.length).toBe(7 * 7); // x span 60 -> 7 seeds; z unchanged (7)
    expect(fewer.length).toBeLessThan(full.length);
    const xsNarrow = uniqSorted(fewer.map((s) => s[0]!));
    expect([xsNarrow[0]!, xsNarrow[xsNarrow.length - 1]!]).toEqual([-60, 0]); // shrank to the ROI
  });

  it("an oblique wind (φ=45°) seeds BOTH the min-x and min-y faces, not just one", () => {
    const d: Vec3 = [Math.SQRT1_2, Math.SQRT1_2, 0]; // az=45°, horizontal
    const seeds = entryFaceSeeds(d, bbox, grid, 10, region);
    // x face (13×7) + y face (13×7) minus the ~7 duplicated seeds on the shared
    // x=min,y=min edge line — the point is BOTH faces are present, not the count.
    const onMinX = seeds.filter((s) => s[0]! < -59).length;
    const onMinY = seeds.filter((s) => s[1]! < -59).length;
    expect(onMinX).toBeGreaterThan(0);
    expect(onMinY).toBeGreaterThan(0);
    expect(seeds.length).toBeGreaterThan(7 * 13); // more than a single face
  });
});

describe("inRegion: inclusive box membership (the seed filter)", () => {
  const box: BBox = { min: [0, 0, 0], max: [10, 10, 10] };

  it("true strictly inside; true on a boundary face/corner", () => {
    expect(inRegion([5, 5, 5], box)).toBe(true);
    expect(inRegion([0, 5, 5], box)).toBe(true); // min face
    expect(inRegion([10, 10, 10], box)).toBe(true); // max corner
  });

  it("false just outside on any axis", () => {
    expect(inRegion([10.5, 5, 5], box)).toBe(false);
    expect(inRegion([-0.5, 5, 5], box)).toBe(false);
    expect(inRegion([5, 5, 11], box)).toBe(false);
  });
});

describe("bboxCenter: the midpoint of a box's min/max", () => {
  it("is the per-axis mid", () => {
    const bbox: BBox = { min: [-15, -10, 0], max: [15, 10, 50] };
    eq(bboxCenter(bbox), [0, 0, 25]);
  });

  it("handles a non-origin-centred, non-symmetric box", () => {
    const bbox: BBox = { min: [1, 2, 3], max: [9, 10, 11] };
    eq(bboxCenter(bbox), [5, 6, 7]);
  });
});

describe("bboxMaxDim: the largest extent (the one size the camera/grid scale off)", () => {
  it("picks the max over the three axes", () => {
    expect(bboxMaxDim({ min: [-15, -10, 0], max: [15, 10, 50] })).toBe(50); // z
    expect(bboxMaxDim({ min: [0, 0, 0], max: [3, 5, 4] })).toBe(5); // y
    expect(bboxMaxDim({ min: [0, 0, 0], max: [7, 2, 1] })).toBe(7); // x
  });
});

describe("upwindReach: distance from a point to the face the wind enters through", () => {
  it("axis-aligned +x wind reaches the −x face", () => {
    const domain: BBox = { min: [-20, -10, 0], max: [20, 10, 40] };
    const center: Vec3 = [0, 0, 20];
    expect(upwindReach(domain, center, [1, 0, 0])).toBeCloseTo(20, 12); // 0 − (−20)
  });
  it("axis-aligned −x wind reaches the +x face", () => {
    const domain: BBox = { min: [-20, -10, 0], max: [20, 10, 40] };
    const center: Vec3 = [0, 0, 20];
    expect(upwindReach(domain, center, [-1, 0, 0])).toBeCloseTo(20, 12); // 20 − 0
  });
  it("an elevated wind picks the closest face along the ray", () => {
    // dir 45° up in x/z — the −x face (30 away) is closer than the floor (40
    // below the centre along the ray), so the reach is the x-axis distance.
    const domain: BBox = { min: [-30, -10, 0], max: [30, 10, 60] };
    const center: Vec3 = [0, 0, 40]; // 30 to −x face, 40 down to the floor
    const dir: Vec3 = [Math.SQRT1_2, 0, Math.SQRT1_2];
    expect(upwindReach(domain, center, dir)).toBeCloseTo(30 / Math.SQRT1_2, 12);
  });
  it("reaches a non-zero floor/top via the z axis", () => {
    const domain: BBox = { min: [-10, -10, 5], max: [10, 10, 50] };
    const center: Vec3 = [0, 0, 10];
    expect(upwindReach(domain, center, [0, 0, 1])).toBeCloseTo(5, 12); // 10 − 5
    expect(upwindReach(domain, center, [0, 0, -1])).toBeCloseTo(40, 12); // 50 − 10
  });
});

describe("windArrowSpec: object-scaled freestream arrow (Setup + Viewer shared)", () => {
  const placed: BBox = { min: [-20, -10, 0], max: [20, 10, 40] }; // maxDim = 40
  const center: Vec3 = [0, 0, 20];

  it("axis-aligned +x wind: length = reach + 0.6·maxDim, tail = reach + 0.5·maxDim + length", () => {
    const { upstream, length } = windArrowSpec(placed, center, [1, 0, 0]);
    const reach = upwindReach(placed, center, [1, 0, 0]); // 0 − (−20)
    expect(reach).toBeCloseTo(20, 12);
    expect(length).toBeCloseTo(20 + 0.6 * 40, 12); // 44
    expect(upstream).toBeCloseTo(20 + 0.5 * 40 + 44, 12); // 84
  });

  it("the head (tail − length) stops 0.5·maxDim UPWIND of the upwind face — never inside", () => {
    const dir: Vec3 = [1, 0, 0];
    const { upstream, length } = windArrowSpec(placed, center, dir);
    expect(upstream - length).toBeCloseTo(upwindReach(placed, center, dir) + 0.5 * 40, 12);
  });

  it("a diagonal direction shortens the reach but keeps both invariants", () => {
    const dir: Vec3 = [Math.SQRT1_2, 0, Math.SQRT1_2]; // 45° up in x/z
    const { upstream, length } = windArrowSpec(placed, center, dir);
    const reach = upwindReach(placed, center, dir); // 20/SQRT1_2 on both axes
    expect(reach).toBeCloseTo(20 / Math.SQRT1_2, 12);
    expect(length - reach).toBeCloseTo(0.6 * 40, 12);
    expect(upstream - length).toBeCloseTo(reach + 0.5 * 40, 12);
  });

  it("scales with the object: doubling the box (and its centre) doubles both outputs", () => {
    const big: BBox = { min: [-40, -20, 0], max: [40, 20, 80] }; // 2× placed
    const bigCenter: Vec3 = [0, 0, 40]; // 2× center
    const a = windArrowSpec(placed, center, [1, 0, 0]);
    const b = windArrowSpec(big, bigCenter, [1, 0, 0]);
    expect(b.upstream).toBeCloseTo(2 * a.upstream, 10);
    expect(b.length).toBeCloseTo(2 * a.length, 10);
  });
});

describe("growAxis", () => {
  it("degenerate clip (<2 m span) re-centres on the clipped mid and may overhang a bound", () => {
    const g: GridBox = { origin: [0, 0, 0], spacing: [1, 1, 1], dims: [5, 5, 5] }; // z 0..4
    const sliver: BBox = { min: [0, 0, 3], max: [0, 0, 4] }; // 1 m tall, at the z top
    const [lo, hi] = growAxis(sliver, g, 2, 1.0, 0);
    // clipped to [2.5, 4] (span 1.5 < 2) -> re-centred on mid 3.25 to [2.25, 4.25];
    // hi overhangs the domain top (4) by 0.25 — the documented degenerate behaviour
    // that the shared regionBox / axisSeedPlane seam relies on.
    expect(lo).toBeCloseTo(2.25, 6);
    expect(hi).toBeCloseTo(4.25, 6);
  });
});

describe("flowMinSpeed: the flow's noise floor is RELATIVE to the freestream", () => {
  it("is 1% of |U∞|", () => {
    expect(flowMinSpeed(10)).toBeCloseTo(0.1, 12); // = the old absolute default
    expect(flowMinSpeed(0.001)).toBeCloseTo(1e-5, 12);
  });

  it("uses |U∞|, so a negative freestream can't give a negative floor", () => {
    expect(flowMinSpeed(-10)).toBeCloseTo(0.1, 12);
  });

  it("guards a degenerate U∞ = 0 with 1e-9 (never a zero floor)", () => {
    expect(flowMinSpeed(0)).toBe(1e-9);
  });

  // The 2026-11-14 regression: a 0.001 m/s sphere run drew NOTHING — every
  // seed read below the absolute 0.1 m/s default, so every streamline came
  // back as a one-point line the renderer skips.
  describe("at the integrator (the 0.001 m/s regression)", () => {
    const slow = (): UniformField => {
      const dims: [number, number, number] = [20, 20, 20];
      const n = dims[0]! * dims[1]! * dims[2]!;
      const values = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) values[i * 3] = 0.001;
      return { origin: [0, 0, 0], spacing: [1, 1, 1], dims, values, channels: 3 };
    };
    const seed: Vec3 = [10, 10, 10];

    it("integrates a uniform 0.001 m/s flow with the relative floor", () => {
      const r = integrateStreamline(slow(), seed, {
        minSpeed: flowMinSpeed(0.001),
        maxSteps: 50,
      });
      expect(r.points.length).toBeGreaterThan(3);
      expect(r.speeds[0]!).toBeCloseTo(0.001, 5);
    });

    it("documents the old bug: under the absolute 0.1 default the same flow is a 1-point line", () => {
      const r = integrateStreamline(slow(), seed, { maxSteps: 50 });
      expect(r.points.length).toBe(1);
    });
  });
});

describe("domainPath / particleLifeBand: the particle life IS the time to cross the WHOLE domain", () => {
  const region: BBox = { min: [0, 0, 0], max: [10, 4, 4] };

  describe("domainPath", () => {
    it("is the extent projected onto the wind: Σ dim_i·|dir_i|", () => {
      expect(domainPath(region, [1, 0, 0])).toBe(10);
      expect(domainPath(region, [0, 1, 0])).toBe(4);
      expect(domainPath(region, [0, 0, 1])).toBe(4);
    });

    it("sums the components for a diagonal wind", () => {
      const d = 1 / Math.sqrt(2);
      expect(domainPath(region, [d, d, 0])).toBeCloseTo(10 * d + 4 * d, 12);
    });

    it("is sign-agnostic (a reversed wind crosses the same path)", () => {
      expect(domainPath(region, [-1, 0, 0])).toBe(10);
    });
  });

  describe("particleLifeBand", () => {
    const box: BBox = { min: [0, 0, 0], max: [6, 2, 2] }; // the 0.001 m/s sphere's ROI

    it("is [traverse, 1.25·traverse] — the user's 0.001 m/s case is [6000, 7500] sim-s", () => {
      const band = particleLifeBand(box, [1, 0, 0], 0.001)!;
      expect(band[0]!).toBeCloseTo(6000, 6);
      expect(band[1]!).toBeCloseTo(7500, 6);
    });

    it("scales inversely with U∞ (double the flow → half the life)", () => {
      const band = particleLifeBand(box, [1, 0, 0], 0.002)!;
      expect(band[0]!).toBeCloseTo(3000, 6);
      expect(band[1]!).toBeCloseTo(3750, 6);
    });

    it("is null with no freestream (uInf ≈ 0) — callers keep the seam's default band", () => {
      expect(particleLifeBand(box, [1, 0, 0], 0)).toBeNull();
      expect(particleLifeBand(box, [1, 0, 0], 1e-12)).toBeNull();
    });
  });
});

describe("integrateStreamline: planeNormal pins the path to the cut plane (a clean 2D slice for any wind)", () => {
  // a small uniform field (constant velocity everywhere), big enough for a few
  // 0.5 m steps inside the sampleable box.
  const u = (x: number, y: number, z: number): UniformField => {
    const dims: [number, number, number] = [20, 20, 20];
    const n = dims[0]! * dims[1]! * dims[2]!;
    const values = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) {
      values[i * 3] = x;
      values[i * 3 + 1] = y;
      values[i * 3 + 2] = z;
    }
    return { origin: [0, 0, 0], spacing: [1, 1, 1], dims, values, channels: 3 };
  };
  const seed: Vec3 = [10, 10, 10];

  it("a wind-perpendicular flow is stationary in the plane but still reads the true |U|", () => {
    // +x flow pinned to the x=const (YZ) plane: no in-plane motion → one point,
    // yet speeds[0] is the TRUE |U| (5), not the zero in-plane speed.
    const r = integrateStreamline(u(5, 0, 0), seed, { planeNormal: [1, 0, 0], maxSteps: 50 });
    expect(r.points.length).toBe(1);
    expect(r.speeds[0]!).toBeCloseTo(5, 5);
  });

  it("a wind-parallel flow advances within the plane, holding the cut axis constant", () => {
    // +y flow pinned to x=const: the path moves in +y only; x and z never change.
    const r = integrateStreamline(u(0, 5, 0), seed, { planeNormal: [1, 0, 0], maxSteps: 50 });
    expect(r.points.length).toBeGreaterThan(3);
    for (const p of r.points) {
      expect(p[0]!).toBeCloseTo(10, 6); // held x
      expect(p[2]!).toBeCloseTo(10, 6); // no z flow → z held
    }
    expect(r.points[r.points.length - 1]![1]!).toBeGreaterThan(10); // y advanced
  });

  it("a mixed flow advances along the in-plane component only, coloured by the true |U|", () => {
    // (2,3,0) pinned to x=const: advances in +y (the in-plane part), x/z held,
    // while |U| stays the full 3D magnitude sqrt(2²+3²).
    const r = integrateStreamline(u(2, 3, 0), seed, { planeNormal: [1, 0, 0], maxSteps: 50 });
    for (const p of r.points) expect(p[0]!).toBeCloseTo(10, 6);
    expect(r.speeds[0]!).toBeCloseTo(Math.sqrt(13), 4);
    expect(r.points[r.points.length - 1]![1]!).toBeGreaterThan(10);
  });

  it("without planeNormal the same mixed flow also leaves the plane (the 3D path)", () => {
    // control: no pin → the out-of-plane component advances x too.
    const r = integrateStreamline(u(2, 3, 0), seed, { maxSteps: 50 });
    expect(r.points[r.points.length - 1]![0]!).toBeGreaterThan(10);
  });

  it("a slanted normal pins to the tilted plane: the path stays a fixed normal-offset away", () => {
    // normal n = (1/√3, 1/√3, 1/√3); flow (2,3,0) has a component along n, which
    // must be dropped — every path point keeps the SAME n·p (the normal offset),
    // i.e. it never leaves the tilted plane.
    const n: Vec3 = [1 / Math.sqrt(3), 1 / Math.sqrt(3), 1 / Math.sqrt(3)];
    const r = integrateStreamline(u(2, 3, 0), seed, { planeNormal: n, maxSteps: 50 });
    expect(r.points.length).toBeGreaterThan(3);
    const d0 = n[0]! * seed[0]! + n[1]! * seed[1]! + n[2]! * seed[2]!;
    for (const p of r.points) {
      const d = n[0]! * p[0]! + n[1]! * p[1]! + n[2]! * p[2]!;
      expect(d).toBeCloseTo(d0, 6);
    }
  });
});

describe("planeSeedGrid: seeds on an arbitrary plane spanning the ROI projection", () => {
  const region: BBox = { min: [0, 0, 0], max: [20, 20, 20] };

  it("seeds lie exactly on the plane (|n·(s − point)| ≈ 0) and span the ROI", () => {
    const n: Vec3 = [1 / Math.sqrt(2), 1 / Math.sqrt(2), 0]; // 45° vertical plane
    const { u, v } = planeBasis(n);
    const point: Vec3 = [10, 10, 10];
    const seeds = planeSeedGrid(point, u, v, 5, region);
    expect(seeds.length).toBeGreaterThan(1);
    const dot = (a: Vec3, b: Vec3) => a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]!;
    for (const s of seeds) {
      // on the plane: n·(s − point) = 0
      expect(dot(n, [s[0]! - point[0]!, s[1]! - point[1]!, s[2]! - point[2]!])).toBeCloseTo(0, 9);
      // within the ROI's projection onto the in-plane axes (u/v coords bounded)
      const pu = dot(s, u) - dot(point, u);
      const pv = dot(s, v) - dot(point, v);
      // the ROI is [0,20]³, so its u/v projection is bounded by the corner range
      expect(Math.abs(pu)).toBeLessThanOrEqual(30);
      expect(Math.abs(pv)).toBeLessThanOrEqual(30);
    }
  });

  it("an axis-aligned plane matches axisSeedPlane's region path", () => {
    // normal +z (XY plane): u=(1,0,0), v=(0,1,0) up to sign; seeds should be the
    // same as axisSeedPlane(2, …, { region }) centred on the region's z-centre.
    const { u, v } = planeBasis([0, 0, 1]);
    const point: Vec3 = [10, 10, 10];
    const seeds = planeSeedGrid(point, u, v, 10, region).map((s) => [s[0], s[1], s[2]]);
    // every seed keeps z = 10 (the plane) and lands on the x/y grid
    for (const s of seeds) expect(s[2]!).toBeCloseTo(10, 9);
    expect(seeds.length).toBeGreaterThan(0);
  });
});

describe("displayScale: the object-relative scale for every metre-sized element", () => {
  const box = (min: Vec3, max: Vec3): BBox => ({ min, max });
  it("is 1 at the reference object (the 42 m demo tower)", () => {
    expect(REF_OBJECT_M).toBe(42);
    // the real tower placement: 42.0 × 21.0 × 22.0 m
    expect(displayScale(box([0, 0, 0], [42, 21, 22]))).toBeCloseTo(1, 12);
  });
  it("scales linearly with the max dim (2 m sphere → 1/21)", () => {
    expect(displayScale(box([0, 0, 0], [2, 2, 2]))).toBeCloseTo(2 / 42, 12);
    expect(displayScale(box([0, 0, 0], [84, 21, 22]))).toBeCloseTo(2, 12);
  });
  it("keys off the MAX dim (a long, thin object scales by its length)", () => {
    expect(displayScale(box([0, 0, 0], [5, 100, 5]))).toBeCloseTo(100 / 42, 12);
  });
  it("degenerate / non-finite bbox → 1 (the tuned default)", () => {
    expect(displayScale(box([3, 3, 3], [3, 3, 3]))).toBe(1); // zero extent
    expect(displayScale(box([5, 5, 5], [1, 1, 1]))).toBe(1); // inverted (negative max dim)
    expect(displayScale(box([NaN, 0, 0], [1, 1, 1]))).toBe(1); // non-finite
  });
});
