// Phase 3C S1: the pre-bake config model + the flip / bounding-box / domain
// math (data/bakeConfig.ts) is pure / node-testable. The flip is discrete 90°
// quarter-turns per FOAM axis (composed x→y→z); placeFlipped re-orients the
// object about its bbox centre and re-seats it grounded + centred for a bake;
// domainBox is the clearance box around a placed object. The browser store
// (bakeConfigStore) and the Workbench's SETUP panel (ui/workbench.ts) are
// scene — fact-checked on :5174, not tested here.
import { describe, expect, it } from "vitest";
import {
  IDENTITY_FLIP,
  DEFAULT_DOMAIN_MULT,
  DEFAULT_ELEMENT_SIZE_M,
  applyFlip,
  bakeTransform,
  FLUID_PRESETS,
  backgroundPresetOf,
  backgroundPresetSizes,
  BG_PRESET_DIVISORS,
  coalesceBakeConfig,
  defaultBakeConfig,
  defaultElementSizeForMaxDim,
  domainBox,
  fluidLabel,
  fluidPresetOf,
  fmtExp,
  kinematicViscosity,
  levelToPct,
  multiplierOffsets,
  objectMaxDim,
  pctToLevel,
  parseEmbeddedBakeConfig,
  parseFluid,
  placeFlipped,
  presetOf,
  ratioOffsets,
  scaleBox,
  transformForBake,
  transformThreeVertices,
  unsupportedSolveReason,
  zoneValueToPct,
  DOMAIN_PRESET_FACTOR,
  MAX_REFINE_LEVEL,
  ZERO_DOMAIN_INC,
  type BakeConfig,
  type DomainMultipliers,
  type DomainOffsets,
  type Flip,
  type MeshZones,
} from "../src/data/bakeConfig";
import { foamToThree, type BBox, type Vec3 } from "../src/viewer/geometry";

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

describe("objectMaxDim / scaleBox / ratio offsets", () => {
  it("returns the largest bbox dimension", () => {
    expect(objectMaxDim(box([0, 0, 0], [2, 3, 4]))).toBe(4);
    expect(objectMaxDim(box([0, 0, 0], [4, 3, 2]))).toBe(4);
  });
  it("scaleBox scales the bbox uniformly", () => {
    expect(scaleBox(box([1, 2, 3], [4, 5, 6]), 2)).toEqual(box([2, 4, 6], [8, 10, 12]));
    expect(scaleBox(box([-1, 0, 5], [1, 2, 7]), 0.5)).toEqual(box([-0.5, 0, 2.5], [0.5, 1, 3.5]));
  });
  it("ratioOffsets applies (ratio−1)/2 × maxDim to the five upper clearances, nz 0", () => {
    // the same formula as the presets, for an arbitrary multiple of the object size:
    // the domain spans `ratio × maxDim` across the object.
    expect(ratioOffsets(2, 2)).toEqual({ px: 1, nx: 1, py: 1, ny: 1, pz: 1, nz: 0 });
    expect(ratioOffsets(2, 4)).toEqual({ px: 3, nx: 3, py: 3, ny: 3, pz: 3, nz: 0 });
    expect(ratioOffsets(2, 8)).toEqual({ px: 7, nx: 7, py: 7, ny: 7, pz: 7, nz: 0 });
  });
  it("free air (ground=false) gives the floor the same clearance as the top", () => {
    // a free-air solve has no ground plane, so the domain is a full box around the
    // object: nz = the offset (not 0).
    expect(ratioOffsets(2, 4, false)).toEqual({
      px: 3, nx: 3, py: 3, ny: 3, pz: 3, nz: 3,
    });
  });
  it("multiplierOffsets sizes each face off its OWN axis's placed dimension", () => {
    // placed 10 wide × 4 deep × 6 tall; +x/−x off the width, +y/−y off the depth,
    // +z/−z off the height — each direction carries its own multiplier.
    const placed = box([0, 0, 0], [10, 4, 6]);
    const m: DomainMultipliers = { px: 3, nx: 2, py: 1, ny: 1, pz: 0.5, nz: 4 };
    expect(multiplierOffsets(placed, m, ZERO_DOMAIN_INC)).toEqual({
      px: 30, nx: 20, py: 4, ny: 4, pz: 3, nz: 0,
    });
  });
  it("multiplierOffsets adds the fixed metre increment on top of each ×-clearance", () => {
    // clearance = N × own dim + inc — a constant gap whatever the object size.
    const placed = box([0, 0, 0], [10, 4, 6]);
    const m: DomainMultipliers = { px: 3, nx: 2, py: 1, ny: 1, pz: 0.5, nz: 4 };
    const inc: DomainMultipliers = { px: 5, nx: 0, py: 2, ny: 0, pz: 1, nz: 9 };
    expect(multiplierOffsets(placed, m, inc)).toEqual({
      px: 35, nx: 20, py: 6, ny: 4, pz: 4, nz: 0, // grounded — the nz inc doesn't apply
    });
  });
  it("multiplierOffsets free air (ground=false) gives the floor nz × height + inc.nz", () => {
    const placed = box([0, 0, 0], [10, 4, 6]);
    const m: DomainMultipliers = { px: 1, nx: 1, py: 1, ny: 1, pz: 1, nz: 2 };
    const inc: DomainMultipliers = { px: 0, nx: 0, py: 0, ny: 0, pz: 0, nz: 3 };
    expect(multiplierOffsets(placed, m, inc, false)).toEqual({
      px: 10, nx: 10, py: 4, ny: 4, pz: 6, nz: 15,
    });
  });
});

describe("presetOf (which S/M/L preset the six multipliers match)", () => {
  const all = (f: number): DomainMultipliers => ({
    px: f, nx: f, py: f, ny: f, pz: f, nz: f,
  });
  it("matches each preset when all six faces equal its factor", () => {
    expect(presetOf(all(DOMAIN_PRESET_FACTOR.small))).toBe("small");
    expect(presetOf(all(DOMAIN_PRESET_FACTOR.medium))).toBe("medium");
    expect(presetOf(all(DOMAIN_PRESET_FACTOR.large))).toBe("large");
  });
  it("is null for a custom mix (any one face off the preset)", () => {
    const m = all(4);
    m.px = 5; // one face off → no preset active
    expect(presetOf(m)).toBeNull();
    // the default 3× (not a preset factor) is custom too
    expect(presetOf(all(3))).toBeNull();
  });
  it("the preset factors are the standard CFD sizing (2×/4×/8×)", () => {
    expect(DOMAIN_PRESET_FACTOR).toEqual({ small: 2, medium: 4, large: 8 });
  });
});

describe("defaultBakeConfig", () => {
  it("starts un-flipped, scale 1, grounded, medium domain, 10 m/s toward +x", () => {
    const c: BakeConfig = defaultBakeConfig("obj-9", 4, 123);
    expect(c.objectId).toBe("obj-9");
    expect(c.flip).toEqual({ x: 0, y: 0, z: 0 });
    expect(c.scale).toBe(1);
    expect(c.ground).toBe(true);
    expect(c.floatHeight).toBe(0);
    // domain is derived from domainMult at solve time; the default is the
    // DEFAULT_DOMAIN_MULT (3× every face = a 7× span off the max dim).
    expect(c.domainMult).toEqual(DEFAULT_DOMAIN_MULT);
    expect(c.domainInc).toEqual(ZERO_DOMAIN_INC); // no fixed gap by default — pure ×-clearance
    expect(c.domain).toEqual(ratioOffsets(4, 7)); // offset 12 = (7−1)/2·4 = 3× the max dim
    expect(c.windSpeed).toBe(10);
    expect(c.windAzimuth).toBe(0);
    expect(c.windElevation).toBe(0);
    expect(c.updatedAt).toBe(123);
  });
  it("auto-scales a fresh mm import to 0.001 (metre PLYs stay 1)", () => {
    expect(defaultBakeConfig("obj-9", 42, 123).scale).toBe(1); // a metre PLY
    expect(defaultBakeConfig("obj-9", 999, 123).scale).toBe(1); // just under the threshold
    expect(defaultBakeConfig("obj-9", 1000, 123).scale).toBe(0.001); // at threshold → mm
    expect(defaultBakeConfig("obj-9", 42000, 123).scale).toBe(0.001); // a mm PLY
    expect(defaultBakeConfig("obj-9", 0, 123).scale).toBe(1); // unknown dim → metre default
  });
  it("defaults the per-zone mesh + solver detail (bg seed, wake/surface medium, k-ω SST, 500 iters)", () => {
    const c: BakeConfig = defaultBakeConfig("obj-9", 4, 123);
    // the background seeds in METRES at the placed maxDim/20 (4/20 = 0.2 m here);
    // wake + surface seed at the "medium" buildable step (50% of the base = 2× finer).
    const seed = defaultElementSizeForMaxDim(4);
    expect(c.meshZones).toEqual({
      baseCell: seed,
      wake: 50, // medium
      surface: 50, // medium
    });
    expect(c.boundaryLayer).toBe(true);
    expect(c.turbulenceModel).toBe("kOmegaSST");
    expect(c.iterations).toBe(500);
  });
  it("defaults the meshing method to snappy (hex mesh)", () => {
    expect(defaultBakeConfig("obj-9", 4, 123).meshMethod).toBe("snappy");
  });

  it("starts with speed + φ sweeps OFF and the θ sweep ON (90°→180°, 1 part)", () => {
    // off = the single base value; end/steps are pre-seeded so the runs show a
    // sensible default range: 10→15 m/s (1 part), θ90→180° (1 part — ON: the
    // two canonical approach angles out of the box), φ0→315° in 7 parts = the
    // 8-direction circle.
    const c: BakeConfig = defaultBakeConfig("obj-9", 4, 123);
    expect(c.sweepSpeed).toEqual({ enabled: false, end: 15, steps: 1 });
    expect(c.sweepTheta).toEqual({ enabled: true, end: 180, steps: 1 });
    expect(c.sweepPhi).toEqual({ enabled: false, end: 315, steps: 7 });
  });
});

describe("background presets (8A — Coarse/Medium/Fine quick-sets of the base cell)", () => {
  it("maps to maxDim/10, /20, /40 (absolute metres — the coarsest lever)", () => {
    expect(BG_PRESET_DIVISORS).toEqual({ coarse: 10, medium: 20, fine: 40 });
    expect(backgroundPresetSizes(42)).toEqual({ coarse: 4.2, medium: 2.1, fine: 1.05 });
  });

  it("medium is exactly the defaultElementSizeForMaxDim seed (maxDim/20)", () => {
    expect(backgroundPresetSizes(42).medium).toBeCloseTo(defaultElementSizeForMaxDim(42), 12);
    expect(backgroundPresetSizes(42).medium).toBeCloseTo(2.1, 12);
  });

  it("backgroundPresetOf highlights the matching preset, null for a custom value", () => {
    expect(backgroundPresetOf(4.2, 42)).toBe("coarse");
    expect(backgroundPresetOf(2.1, 42)).toBe("medium");
    expect(backgroundPresetOf(1.05, 42)).toBe("fine");
    // a custom (off-preset) dialed cell → null (no highlight).
    expect(backgroundPresetOf(3.0, 42)).toBeNull();
  });

  it("backgroundPresetOf is null for a non-positive dim or cell", () => {
    expect(backgroundPresetOf(2.1, 0)).toBeNull();
    expect(backgroundPresetOf(0, 42)).toBeNull();
    expect(backgroundPresetOf(-1, 42)).toBeNull();
  });

  it("backgroundPresetSizes falls back for a non-positive max dim", () => {
    // an unknown dim yields the fixed DEFAULT_ELEMENT_SIZE_M (2.0) for every
    // preset (the same fallback defaultElementSizeForMaxDim uses).
    expect(backgroundPresetSizes(0).medium).toBeCloseTo(DEFAULT_ELEMENT_SIZE_M, 12);
  });
});

describe("coalesceBakeConfig (a stale saved config still gets the new defaults)", () => {
  const defaults = defaultBakeConfig("obj-9", 4, 123);

  it("returns the defaults when nothing is saved", () => {
    expect(coalesceBakeConfig(undefined, defaults)).toEqual(defaults);
  });

  it("a fresh mm PLY import auto-scales to 0.001 (no saved config)", () => {
    // a fresh mm PLY (raw 42000, no saved config) → the default's auto-scale 0.001
    // wins, so the object lands at metre size (no manual fix needed).
    const mmDefaults = defaultBakeConfig("obj-mm", 42000, 123);
    expect(coalesceBakeConfig(undefined, mmDefaults).scale).toBe(0.001);
  });

  it("a saved scale always wins over the fresh-import default", () => {
    // an existing object the user deliberately set (e.g. 2×) must NOT be silently
    // reset just because of its raw size — even a mm-sized raw dim keeps a saved 1×.
    const mmDefaults = defaultBakeConfig("obj-mm", 42000, 123);
    expect(coalesceBakeConfig({ scale: 1 }, mmDefaults).scale).toBe(1);
    expect(coalesceBakeConfig({ scale: 2 }, mmDefaults).scale).toBe(2);
    // and a saved 0.001 (a prior manual mm fix) is preserved too
    expect(coalesceBakeConfig({ scale: 0.001 }, mmDefaults).scale).toBe(0.001);
  });

  it("saved fields override the defaults, new fields fall back", () => {
    // a record written before scale/ground/floatHeight/domain (and the earlier
    // meshRefinement/boundaryLayer/turbulenceModel/iterations) existed — those
    // keys are simply absent.
    const stale: Partial<BakeConfig> = {
      objectId: "obj-9",
      flip: { x: 1, y: 0, z: 0 },
      windSpeed: 15,
      windAzimuth: 90,
      windElevation: 30,
      updatedAt: 50,
    };
    const c = coalesceBakeConfig(stale, defaults);
    expect(c.flip).toEqual({ x: 1, y: 0, z: 0 });
    expect(c.windSpeed).toBe(15);
    expect(c.windAzimuth).toBe(90);
    expect(c.windElevation).toBe(30);
    expect(c.updatedAt).toBe(50);
    // the fields a stale record lacks are back-filled from the defaults
    expect(c.scale).toBe(1);
    expect(c.ground).toBe(true);
    expect(c.floatHeight).toBe(0);
    expect(c.domain).toEqual(defaults.domain);
    expect(c.domainMult).toEqual(DEFAULT_DOMAIN_MULT); // a pre-mult record falls back to 3×
    expect(c.domainInc).toEqual(ZERO_DOMAIN_INC); // a pre-inc record falls back to 0 m
    // a pre-S6 record (no meshZones, no legacy elementSize) migrates to the
    // per-zone defaults (bg coarse, wake/surface medium, all at the bg seed).
    expect(c.meshZones).toEqual(defaults.meshZones);
    expect(c.boundaryLayer).toBe(true);
    expect(c.turbulenceModel).toBe("kOmegaSST");
    expect(c.iterations).toBe(500);
  });

  it("a fully-specified saved config keeps its own mesh/solver values (free %s pass through)", () => {
    // free %s off the buildable grid (48/30) prove the migration keeps the stored
    // value as-is — it does NOT re-snap a valid free-% config to a preset step.
    const zones: MeshZones = {
      baseCell: 3,
      wake: 48,
      surface: 30,
    };
    const full: Partial<BakeConfig> = {
      meshZones: zones,
      boundaryLayer: false, // a legacy stored value — coerced to true on load
      turbulenceModel: "kEpsilon",
      iterations: 1500,
    };
    const c = coalesceBakeConfig(full, defaults);
    expect(c.meshZones).toEqual(zones);
    expect(c.boundaryLayer).toBe(true); // always on (off option removed 2026-11-12)
    expect(c.turbulenceModel).toBe("kEpsilon");
    expect(c.iterations).toBe(1500);
  });

  it("a pre-S6 record (elementSize + meshRefinement) migrates to the Levels model", () => {
    // nothing legacy → the per-zone defaults; a legacy size + refine lands on
    // baseCell = size / wake medium / surface <refine>.
    expect(coalesceBakeConfig({ objectId: "obj-9" }, defaults).meshZones).toEqual(defaults.meshZones);
    const legacy = coalesceBakeConfig(
      { elementSize: 10, meshRefinement: "fine" } as unknown as Partial<BakeConfig>,
      defaults
    );
    expect(legacy.meshZones).toEqual({
      baseCell: 10,
      wake: 50, // medium
      surface: 25, // fine
    });
  });

  it("a pre-S7 S6 nested meshZones ({background/wake/surface:{size,refine}}) migrates to the flat shape", () => {
    const nested = coalesceBakeConfig(
      {
        meshZones: {
          background: { size: 3, refine: "coarse" },
          wake: { size: 3, refine: "fine" },
          surface: { size: 2, refine: "fine" },
        },
      } as unknown as Partial<BakeConfig>,
      defaults
    );
    expect(nested.meshZones).toEqual({ baseCell: 3, wake: 25, surface: 25 });
  });

  it("a pre-sweep record back-fills all three wind sweeps from the defaults", () => {
    // a record written before BakeConfig.sweepSpeed/Theta/Phi existed — the keys
    // are simply absent, so the object gets the current defaults: speed + φ off
    // (base value alone), θ ON 90°→180°.
    const c = coalesceBakeConfig({ objectId: "obj-9" }, defaults);
    expect(c.sweepSpeed).toEqual({ enabled: false, end: 15, steps: 1 });
    expect(c.sweepTheta).toEqual({ enabled: true, end: 180, steps: 1 });
    expect(c.sweepPhi).toEqual({ enabled: false, end: 315, steps: 7 });
  });

  it("coerces the meshing method to a known value (only polyhedral is recognised)", () => {
    // absent → snappy; polyhedral is kept; an unknown value → snappy (the mesh
    // key must never carry a malformed method).
    expect(coalesceBakeConfig({}, defaults).meshMethod).toBe("snappy");
    expect(coalesceBakeConfig({ meshMethod: "polyhedral" }, defaults).meshMethod).toBe("polyhedral");
    expect(coalesceBakeConfig({ meshMethod: "snappy" }, defaults).meshMethod).toBe("snappy");
    expect(
      coalesceBakeConfig({ meshMethod: "weird" } as unknown as Partial<BakeConfig>, defaults).meshMethod
    ).toBe("snappy");
  });

  it("a saved sweep keeps its own enabled/end/steps", () => {
    const c = coalesceBakeConfig(
      { sweepPhi: { enabled: true, end: 90, steps: 3 } },
      defaults
    );
    expect(c.sweepPhi).toEqual({ enabled: true, end: 90, steps: 3 });
    expect(c.sweepSpeed).toEqual({ enabled: false, end: 15, steps: 1 });
  });
});

describe("zoneValueToPct (the one lenient per-zone → free-% predicate)", () => {
  it("maps a legacy whole level to its buildable % (0..MAX → 100/50/25/12.5/6.25)", () => {
    expect(zoneValueToPct(0)).toBe(100);
    expect(zoneValueToPct(1)).toBe(50);
    expect(zoneValueToPct(2)).toBe(25);
    expect(zoneValueToPct(3)).toBe(12.5);
    expect(zoneValueToPct(4)).toBe(6.25);
  });
  it("passes a free % through (a positive number off the level range)", () => {
    expect(zoneValueToPct(48)).toBe(48);
    expect(zoneValueToPct(72)).toBe(72);
    expect(zoneValueToPct(30.5)).toBe(30.5);
    expect(zoneValueToPct(5)).toBe(5); // 5 > MAX → a free %, not a level
    expect(zoneValueToPct(100)).toBe(100);
  });
  it("clamps a free % above 100 to 100", () => {
    expect(zoneValueToPct(140)).toBe(100);
  });
  it("maps the legacy names to their level's % (coarse 100 / medium 50 / fine 25)", () => {
    expect(zoneValueToPct("coarse")).toBe(100);
    expect(zoneValueToPct("medium")).toBe(50);
    expect(zoneValueToPct("fine")).toBe(25);
  });
  it("falls back to medium (50%) for a negative / missing / non-number", () => {
    expect(zoneValueToPct(-3)).toBe(50);
    expect(zoneValueToPct(undefined)).toBe(50);
    expect(zoneValueToPct(null)).toBe(50);
    expect(zoneValueToPct("ultrafine")).toBe(50);
    expect(zoneValueToPct(NaN)).toBe(50);
  });
});

describe("levelToPct / pctToLevel (the free-% ↔ buildable-level seam)", () => {
  it("maps each level to its % of the Background cell (100/50/25/12.5/6.25)", () => {
    expect(levelToPct(0)).toBe(100);
    expect(levelToPct(1)).toBe(50);
    expect(levelToPct(2)).toBe(25);
    expect(levelToPct(3)).toBe(12.5);
    expect(levelToPct(4)).toBe(6.25);
  });

  it("round-trips a whole level through pct (levelToPct then pctToLevel)", () => {
    for (const n of [0, 1, 2, 3, 4]) expect(pctToLevel(levelToPct(n))).toBe(n);
  });

  it("snaps a free % to the nearest level", () => {
    expect(pctToLevel(100)).toBe(0);
    expect(pctToLevel(50)).toBe(1);
    expect(pctToLevel(75)).toBe(0); // closer to 100 (L0) than 50 (L1)
    expect(pctToLevel(40)).toBe(1); // closer to 50 (L1) than 25 (L2)
    expect(pctToLevel(30)).toBe(2); // closer to 25 (L2)
    expect(pctToLevel(10)).toBe(3); // closer to 12.5 (L3)
  });

  it("clamps an over-fine % to MAX_REFINE_LEVEL and a non-positive % to level 0", () => {
    expect(pctToLevel(0.0001)).toBe(MAX_REFINE_LEVEL);
    expect(pctToLevel(0)).toBe(0);
    expect(pctToLevel(-5)).toBe(0);
    expect(pctToLevel(NaN)).toBe(0);
    expect(pctToLevel(Infinity)).toBe(0);
  });
});

describe("unsupportedSolveReason (client mirror of server/lib/makeArgs.js)", () => {
  const supported = defaultBakeConfig("obj-9", 4, 123);

  it("is null for the default (supported) config", () => {
    expect(unsupportedSolveReason(supported)).toBeNull();
  });

  // free-air (ground off) is now SOLVED — a ground-off object is a body in a
  // uniform freestream (make_case.py opens the domain floor), so no longer blocked.
  it("no longer flags free-air (ground off)", () => {
    expect(unsupportedSolveReason({ ...supported, ground: false })).toBeNull();
  });

  it("blocks k-ε with the server's exact reason", () => {
    expect(unsupportedSolveReason({ ...supported, turbulenceModel: "kEpsilon" })).toBe(
      "k-ε not solved yet (k-ω SST only)"
    );
  });

  it("no longer flags boundary-layer-off (the off option was removed 2026-11-12)", () => {
    expect(unsupportedSolveReason({ ...supported, boundaryLayer: false })).toBeNull();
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

describe("placeFlipped / bakeTransform with a float height", () => {
  it("seats the object's bottom at floatHeight instead of 0", () => {
    const placed = placeFlipped(box([-1, -1, 0], [1, 1, 3]), IDENTITY_FLIP, 7);
    expect(placed.min).toEqual([-1, -1, 7]);
    expect(placed.max).toEqual([1, 1, 10]);
  });
  it("bakeTransform's z offset seats the mesh at floatHeight (corners still map)", () => {
    const bbox = box([3, -1, 2], [9, 4, 11]);
    const t = bakeTransform(bbox, { x: 1, y: 2, z: 1 }, 5);
    const placed = placeFlipped(bbox, { x: 1, y: 2, z: 1 }, 5);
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
    expect(placed.min[2]).toBe(5);
  });
});

describe("placeFlipped / bakeTransform in free air (ground off — centred on the origin)", () => {
  it("seats the object's z-midpoint at the origin (no longer measured from z=0)", () => {
    // a box 3 tall, ground off → z spans -1.5..1.5 (midpoint at 0), still x/y-centred
    const placed = placeFlipped(box([-1, -1, 0], [1, 1, 3]), IDENTITY_FLIP, 0, false);
    expect(placed.min).toEqual([-1, -1, -1.5]);
    expect(placed.max).toEqual([1, 1, 1.5]);
  });
  it("floatHeight is ignored in free air (the object still centres on the origin)", () => {
    // passing a non-zero floatHeight must not lift a free-air object off the origin
    const placed = placeFlipped(box([-1, -1, 0], [1, 1, 3]), IDENTITY_FLIP, 7, false);
    expect(placed.min[2]).toBeCloseTo(-1.5, 9);
    expect(placed.max[2]).toBeCloseTo(1.5, 9);
  });
  it("keeps the object x/y-centred regardless of the original offset", () => {
    // 2 tall, off-origin in x/y → z spans -1..1, x/y re-centred on the origin
    const placed = placeFlipped(box([5, 7, 2], [6, 9, 4]), IDENTITY_FLIP, 0, false);
    expect(placed.min[0]! + placed.max[0]!).toBeCloseTo(0, 9);
    expect(placed.min[1]! + placed.max[1]!).toBeCloseTo(0, 9);
    expect(placed.min[2]).toBeCloseTo(-1, 9);
    expect(placed.max[2]).toBeCloseTo(1, 9);
  });
  it("bakeTransform's free-air offset centres the mesh at the origin (corners still map)", () => {
    const bbox = box([3, -1, 2], [9, 4, 11]);
    const f = { x: 1, y: 2, z: 1 };
    const t = bakeTransform(bbox, f, 0, false);
    const placed = placeFlipped(bbox, f, 0, false);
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
    // the placed bbox is z-centred on the origin
    expect(placed.min[2]! + placed.max[2]!).toBeCloseTo(0, 9);
  });
});

describe("domainBox (clearances around a placed object)", () => {
  const off: DomainOffsets = { px: 3, nx: 2, py: 4, ny: 1, pz: 5, nz: 2 };
  it("symmetric offsets expand every upper face by the same clearance", () => {
    const sym = ratioOffsets(2, 4); // px=nx=py=ny=pz=3, nz=0
    const d = domainBox(box([-1, -1, 0], [1, 1, 3]), sym, true);
    expect(d.min).toEqual([-4, -4, 0]); // −1−3, −1−3, floor 0
    expect(d.max).toEqual([4, 4, 6]); // 1+3, 1+3, 3+3
  });
  it("expands the placed bbox by the clearances; ground on floors at z=0", () => {
    const d = domainBox(box([-1, -1, 0], [1, 1, 3]), off, true);
    expect(d.min).toEqual([-3, -2, 0]); // −1−2, −1−1, floor 0 (nz ignored)
    expect(d.max).toEqual([4, 5, 8]); // 1+3, 1+4, 3+5
  });
  it("ground off floors at the object bottom − nz", () => {
    const d = domainBox(box([-1, -1, 0], [1, 1, 3]), off, false);
    expect(d.min).toEqual([-3, -2, -2]); // 0 − nz(2)
    expect(d.max).toEqual([4, 5, 8]);
  });
  it("a floated object keeps its floor at the ground when grounded", () => {
    // object seated at floatHeight 2, grounded → floor stays 0 (not 2 − nz)
    const d = domainBox(box([-1, -1, 2], [1, 1, 5]), off, true);
    expect(d.min[2]).toBe(0);
    expect(d.max[2]).toBe(10); // 5 + pz(5)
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

describe("transformThreeVertices (THREE-space flip, for a parseBuildingPly mesh)", () => {
  it("is the identity for the identity flip on a centred/grounded box", () => {
    // a centred + grounded box + identity flip -> transformForBake is identity,
    // so the THREE-space loop must return the input unchanged (the FOAM round-trip
    // is the inverse of the parse-time remap).
    const t = bakeTransform(box([-1, -1, 0], [1, 1, 3]), IDENTITY_FLIP);
    const src = new Float32Array([0.5, 2, -0.5, -1, 1, 3]);
    expect([...transformThreeVertices(src, t)]).toEqual([0.5, 2, -0.5, -1, 1, 3]);
  });

  it("agrees with transformForBake through the FOAM round-trip", () => {
    // for any FOAM vertex v, transformThreeVertices(foamToThree(v)) must equal
    // foamToThree(transformForBake(v)) — i.e. threeToFoam really inverts
    // foamToThree, so the Viewer's flipped mesh matches the Setup preview's.
    const bbox = box([3, -1, 2], [9, 4, 11]);
    const t = bakeTransform(bbox, { x: 1, y: 2, z: 1 });
    const verts: Vec3[] = [[3, -1, 2], [9, 4, 11], [6, 1.5, 7], [8, 0, 10]];
    for (const v of verts) {
      const expected = foamToThree(transformForBake(v, t));
      const got = transformThreeVertices(new Float32Array(foamToThree(v)), t);
      expect([...got]).toEqual(expected);
    }
  });

  it("maps the 8 THREE-space corners onto placeFlipped's bbox", () => {
    // the full-corner invariant for the THREE-space path: transform the 8 corners
    // (converted to THREE) and their axis-aligned bbox must equal the THREE-space
    // image of placeFlipped's bbox — the Viewer frames/resets against it.
    const bbox = box([3, -1, 2], [9, 4, 11]);
    const flips: Flip[] = [
      { x: 0, y: 0, z: 0 },
      { x: 1, y: 0, z: 0 },
      { x: 0, y: 1, z: 1 },
      { x: 2, y: 3, z: 1 },
    ];
    for (const f of flips) {
      const t = bakeTransform(bbox, f);
      const cornersTHREE: number[] = [];
      for (const x of [bbox.min[0]!, bbox.max[0]!])
        for (const y of [bbox.min[1]!, bbox.max[1]!])
          for (const z of [bbox.min[2]!, bbox.max[2]!])
            cornersTHREE.push(...foamToThree([x, y, z]));
      const out = transformThreeVertices(new Float32Array(cornersTHREE), t);
      const min: Vec3 = [Infinity, Infinity, Infinity];
      const max: Vec3 = [-Infinity, -Infinity, -Infinity];
      for (let i = 0; i < out.length; i += 3)
        for (let a = 0; a < 3; a++) {
          if (out[i + a]! < min[a]!) min[a] = out[i + a]!;
          if (out[i + a]! > max[a]!) max[a] = out[i + a]!;
        }
      const placed = placeFlipped(bbox, f);
      const pmin = foamToThree(placed.min);
      const pmax = foamToThree(placed.max);
      expect(min).toEqual([
        Math.min(pmin[0]!, pmax[0]!),
        Math.min(pmin[1]!, pmax[1]!),
        Math.min(pmin[2]!, pmax[2]!),
      ]);
      expect(max).toEqual([
        Math.max(pmin[0]!, pmax[0]!),
        Math.max(pmin[1]!, pmax[1]!),
        Math.max(pmin[2]!, pmax[2]!),
      ]);
    }
  });
});

// The fluid phase (2026-11-07): density ρ + dynamic viscosity μ recorded per
// object, standard air by default. ν = μ/ρ is DERIVED (displayed, never
// stored). Honest scope: the live solver still solves the template's air —
// these values ride the portable .wcc and are shown in the Viewer.
describe("fluid phase (per-object density + viscosity)", () => {
  it("defaultBakeConfig carries standard air (a copy, not the shared preset)", () => {
    const c = defaultBakeConfig("o", 10, 0);
    expect(c.fluid).toEqual({ density: 1.225, viscosity: 1.8e-5 });
    expect(c.fluid).not.toBe(FLUID_PRESETS.air);
  });
  it("fluidPresetOf: exact match on BOTH fields, else custom (domain-presetOf rule)", () => {
    expect(fluidPresetOf(FLUID_PRESETS.air)).toBe("air");
    expect(fluidPresetOf(FLUID_PRESETS.water)).toBe("water");
    expect(fluidPresetOf({ density: 1.225, viscosity: 1.9e-5 })).toBe("custom"); // μ off
    expect(fluidPresetOf({ density: 1.226, viscosity: 1.8e-5 })).toBe("custom"); // ρ off
    expect(fluidPresetOf({ density: 100, viscosity: 1e-3 })).toBe("custom");
  });
  it("kinematicViscosity ν = μ/ρ (the quantity transportProperties actually carries)", () => {
    expect(kinematicViscosity(FLUID_PRESETS.air)).toBeCloseTo(1.4694e-5, 6);
    expect(kinematicViscosity(FLUID_PRESETS.water)).toBeCloseTo(1.004e-6, 8);
    expect(Number.isNaN(kinematicViscosity({ density: 0, viscosity: 1.8e-5 }))).toBe(true);
    expect(Number.isNaN(kinematicViscosity({ density: -1, viscosity: 1.8e-5 }))).toBe(true);
  });
  it("parseEmbeddedBakeConfig accepts a valid embedded fluid", () => {
    const c = parseEmbeddedBakeConfig({ fluid: { density: 998, viscosity: 1.002e-3 } }, "o");
    expect(c?.fluid).toEqual({ density: 998, viscosity: 1.002e-3 });
  });
  it("parseEmbeddedBakeConfig drops a malformed fluid (non-number / ≤ 0 / null) → air", () => {
    expect(
      parseEmbeddedBakeConfig({ fluid: { density: "x", viscosity: 1.002e-3 } }, "o")?.fluid
    ).toEqual(FLUID_PRESETS.air);
    expect(parseEmbeddedBakeConfig({ fluid: { density: 998, viscosity: -1 } }, "o")?.fluid).toEqual(
      FLUID_PRESETS.air
    );
    expect(parseEmbeddedBakeConfig({ fluid: null }, "o")?.fluid).toEqual(FLUID_PRESETS.air);
    expect(parseEmbeddedBakeConfig({}, "o")?.fluid).toEqual(FLUID_PRESETS.air); // absent
  });
  it("parseEmbeddedBakeConfig accepts elementSize (migrates to the Levels base cell)", () => {
    expect(parseEmbeddedBakeConfig({ elementSize: 10 }, "o")?.meshZones.baseCell).toBe(10);
    expect(parseEmbeddedBakeConfig({}, "o")?.meshZones.baseCell).toBe(DEFAULT_ELEMENT_SIZE_M);
    expect(parseEmbeddedBakeConfig({ elementSize: 0 }, "o")?.meshZones.baseCell).toBe(
      DEFAULT_ELEMENT_SIZE_M
    ); // ≤ 0 → default
    expect(parseEmbeddedBakeConfig({ elementSize: "x" }, "o")?.meshZones.baseCell).toBe(
      DEFAULT_ELEMENT_SIZE_M
    ); // non-number → default
  });
  it("parseEmbeddedBakeConfig accepts the flat free-% + the old S6 nested shape", () => {
    // the flat shape: a free % passes through unchanged (no re-snap on load).
    expect(
      parseEmbeddedBakeConfig({ meshZones: { baseCell: 5, wake: 48, surface: 72 } }, "o")?.meshZones
    ).toEqual({ baseCell: 5, wake: 48, surface: 72 });
    // a legacy NAME level (pre-free-%) migrates to its buildable % (fine→25, coarse→100).
    expect(
      parseEmbeddedBakeConfig({ meshZones: { baseCell: 5, wake: "fine", surface: "coarse" } }, "o")
        ?.meshZones
    ).toEqual({ baseCell: 5, wake: 25, surface: 100 });
    // the old S6 nested shape migrates too (baseCell = background.size; fine→25, coarse→100).
    expect(
      parseEmbeddedBakeConfig(
        {
          meshZones: {
            background: { size: 5, refine: "coarse" },
            wake: { size: 5, refine: "fine" },
            surface: { size: 5, refine: "coarse" },
          },
        },
        "o"
      )?.meshZones
    ).toEqual({ baseCell: 5, wake: 25, surface: 100 });
  });
  it("parseEmbeddedBakeConfig carries a recognised meshMethod, else defaults to snappy", () => {
    expect(parseEmbeddedBakeConfig({ meshMethod: "polyhedral" }, "o")?.meshMethod).toBe("polyhedral");
    expect(parseEmbeddedBakeConfig({ meshMethod: "snappy" }, "o")?.meshMethod).toBe("snappy");
    // an unrecognised method is absent → coalesceBakeConfig defaults it to snappy.
    expect(parseEmbeddedBakeConfig({ meshMethod: "nope" }, "o")?.meshMethod).toBe("snappy");
    expect(parseEmbeddedBakeConfig({}, "o")?.meshMethod).toBe("snappy");
  });
});

describe("fluidLabel (the job-identity tag the SOLVING/gallery rows show)", () => {
  it("the preset name for a preset; undefined/null (pre-fluid records) read as Air", () => {
    expect(fluidLabel(FLUID_PRESETS.air)).toBe("Air");
    expect(fluidLabel(FLUID_PRESETS.water)).toBe("Water");
    expect(fluidLabel(undefined)).toBe("Air");
    expect(fluidLabel(null)).toBe("Air");
  });
  it("an off-preset fluid carries its ρ + μ explicitly", () => {
    expect(fluidLabel({ density: 1.2, viscosity: 2e-5 })).toBe("ρ 1.2 · μ 2.00e-5");
  });
});

describe("fmtExp (the shared 2-sig-fig exponential — μ, ν, and the fluid tag)", () => {
  it("2-significant-figure exponential, no e+ noise", () => {
    expect(fmtExp(1.8e-5)).toBe("1.80e-5");
    expect(fmtExp(1.002e-3)).toBe("1.00e-3");
    expect(fmtExp(0.01)).toBe("1.00e-2");
  });
});

describe("parseFluid (the one lenient fluid predicate both loaders share)", () => {
  it("accepts a fluid with both fields finite + > 0", () => {
    expect(parseFluid({ density: 1.225, viscosity: 1.8e-5 })).toEqual(FLUID_PRESETS.air);
    expect(parseFluid(FLUID_PRESETS.water)).toEqual(FLUID_PRESETS.water);
  });
  it("drops to ABSENT on a malformed fluid (never rejects the file)", () => {
    expect(parseFluid({ density: "x", viscosity: 1.8e-5 })).toBeUndefined();
    expect(parseFluid({ density: 1.225, viscosity: 0 })).toBeUndefined();
    expect(parseFluid({ density: 1.225, viscosity: NaN })).toBeUndefined();
    expect(parseFluid({ density: 1.225 })).toBeUndefined();
    expect(parseFluid(null)).toBeUndefined();
    expect(parseFluid(undefined)).toBeUndefined();
    expect(parseFluid("air")).toBeUndefined();
  });
});
