// Phase 5 W2: the Workbench batch's pure seams (data/batchConfig.ts). A batch
// runs n objects, EACH under its OWN per-object conditions — wind + the three
// sweeps + mesh + solver all live on the object's own `BakeConfig` (the `.wcc`
// stores no shared condition set; the old `BatchConditions` is gone). So the
// math here is per-object: each object contributes (its speed values) × (its θ
// values) × (its φ values) jobs, the batch count is the SUM over objects, and
// `bakeConfigForJob` resolves ONE job into the `BakeConfig` the solver POST
// sends: the object's own config + the JOB's point in its own sweep. Also: the
// `group-ply-name` drop naming, the three independent per-quantity sweeps
// (each base → end in N EQUAL parts → N+1 values; speed / θ linear, φ
// circular), and the Sync section's field-copy. Spec:
// .claude/WORKBENCH-REQUIREMENTS.md §5.
import { describe, expect, it } from "vitest";
import { MAX_NAME_LEN } from "../src/data/objectModel";
import {
  applySyncFields,
  bakeConfigForJob,
  batchJobs,
  comboCount,
  dropNames,
  phiValues,
  speedValues,
  sweepAngles,
  sweepValues,
  thetaValues,
  type JobSpec,
  type SyncKey,
} from "../src/data/batchConfig";
import {
  FLUID_PRESETS,
  coalesceBakeConfig,
  defaultBakeConfig,
  type BakeConfig,
} from "../src/data/bakeConfig";
import { type BBox } from "../src/viewer/geometry";

/** A default per-object config with a few fields patched. */
const cfg = (patch: Partial<BakeConfig> = {}): BakeConfig =>
  coalesceBakeConfig(patch, defaultBakeConfig("o", 10, 0));

describe("sweepAngles (φ — circular, N equal parts)", () => {
  it("divides base → end into N equal parts (N+1 values, base first)", () => {
    expect(sweepAngles(0, 315, 7)).toEqual([0, 45, 90, 135, 180, 225, 270, 315]);
    expect(sweepAngles(90, 180, 2)).toEqual([90, 135, 180]);
  });
  it("end 360 wraps to 0 — N parts of a full circle give exactly N directions", () => {
    expect(sweepAngles(0, 360, 8)).toEqual([0, 45, 90, 135, 180, 225, 270, 315]);
    expect(sweepAngles(0, 360, 4)).toEqual([0, 90, 180, 270]);
  });
  it("wraps mid-circle (end < start continues past 360, base first)", () => {
    expect(sweepAngles(315, 45, 3)).toEqual([315, 345, 15, 45]);
  });
  it("rounds uneven divisions to 3 decimals (90° in 7 parts)", () => {
    expect(sweepAngles(0, 90, 7)).toEqual([0, 12.857, 25.714, 38.571, 51.429, 64.286, 77.143, 90]);
  });
  it("normalizes an off-grid base to [0, 360)", () => {
    expect(sweepAngles(370, 50, 4)).toEqual([10, 20, 30, 40, 50]);
  });
  it("a single-angle range (base = end) is just that angle, whatever N", () => {
    expect(sweepAngles(90, 90, 45)).toEqual([90]);
  });
  it("clamps a sub-1 part count to 1 (no empty list)", () => {
    expect(sweepAngles(0, 315, 0)).toEqual([0, 315]);
    expect(sweepAngles(0, 315, -5)).toEqual([0, 315]);
  });
});

describe("sweepValues (speed / θ — linear, N equal parts)", () => {
  it("divides base → end into N equal parts (N+1 values, base first)", () => {
    expect(sweepValues(10, 20, 2)).toEqual([10, 15, 20]);
    expect(sweepValues(5, 15, 4)).toEqual([5, 7.5, 10, 12.5, 15]);
  });
  it("rounds uneven divisions to 3 decimals", () => {
    expect(sweepValues(0, 1, 3)).toEqual([0, 0.333, 0.667, 1]);
    expect(sweepValues(10, 20, 3)).toEqual([10, 13.333, 16.667, 20]);
  });
  it("a single-value range (base = end) is just that value, whatever N", () => {
    expect(sweepValues(10, 10, 4)).toEqual([10]);
  });
  it("a downward range divides downward (end < base is not a point)", () => {
    expect(sweepValues(20, 10, 2)).toEqual([20, 15, 10]);
  });
  it("clamps a sub-1 part count to 1 (no empty list)", () => {
    expect(sweepValues(10, 20, 0)).toEqual([10, 20]);
    expect(sweepValues(10, 20, -2)).toEqual([10, 20]);
  });
});

describe("per-quantity values + comboCount (each object's own BakeConfig)", () => {
  it("each quantity: sweep off → the single base value (θ = 90 − elevation)", () => {
    // θ's sweep is ON by default (90→180) — turn it off here, the test is
    // about the OFF path.
    const c = cfg({
      windSpeed: 12,
      windElevation: 30,
      windAzimuth: 45,
      sweepTheta: { enabled: false, end: 180, steps: 1 },
    });
    expect(speedValues(c)).toEqual([12]);
    expect(thetaValues(c)).toEqual([60]);
    expect(phiValues(c)).toEqual([45]);
  });
  it("a swept quantity → base → end in N equal parts (the base value is the sweep's start)", () => {
    const c = cfg({
      windSpeed: 10,
      sweepSpeed: { enabled: true, end: 20, steps: 2 }, // base 10 → [10, 15, 20]
      windElevation: 0, // base θ 90
      sweepTheta: { enabled: true, end: 135, steps: 1 }, // base 90 → [90, 135]
      windAzimuth: 0,
      sweepPhi: { enabled: true, end: 315, steps: 7 }, // base 0 → the full circle
    });
    expect(speedValues(c)).toEqual([10, 15, 20]);
    expect(thetaValues(c)).toEqual([90, 135]);
    expect(phiValues(c)).toEqual([0, 45, 90, 135, 180, 225, 270, 315]);
  });
  it("comboCount = the per-object product of the three lists (2 on fresh defaults — θ sweep ON)", () => {
    // fresh defaults sweep θ 90→180 (2 values); speed + φ run their base alone.
    expect(comboCount(cfg())).toBe(2);
    const c = cfg({
      windSpeed: 10,
      sweepSpeed: { enabled: true, end: 20, steps: 2 }, // base 10 → [10,15,20] = 3
      windElevation: 0,
      sweepTheta: { enabled: true, end: 135, steps: 1 }, // base 90 → [90,135] = 2
    });
    expect(comboCount(c)).toBe(3 * 2 * 1); // × 1 φ
  });
});

describe("dropNames — the `group-ply-name` drop naming", () => {
  it("a single file keeps the plain base name — no suffix", () => {
    expect(dropNames("tower", ["solo"], [])).toEqual(["tower"]);
  });
  it("n files → the group base + each file's own stem", () => {
    expect(dropNames("tower", ["bridge-a", "bridge-b", "top"], [])).toEqual([
      "tower-bridge-a",
      "tower-bridge-b",
      "tower-top",
    ]);
  });
  it("a stem equal to the base is not doubled", () => {
    expect(dropNames("tower", ["tower", "top"], [])).toEqual(["tower", "tower-top"]);
  });
  it("an empty stem falls back to the plain base name", () => {
    expect(dropNames("tower", ["", "x"], [])).toEqual(["tower", "tower-x"]);
  });
  it("two dropped files with the same stem dedupe -2, -3", () => {
    expect(dropNames("tower", ["a", "a", "a"], [])).toEqual([
      "tower-a",
      "tower-a-2",
      "tower-a-3",
    ]);
  });
  it("a name already in the library dedupes past it", () => {
    expect(dropNames("tower", ["a", "b"], ["tower-a"])).toEqual(["tower-a-2", "tower-b"]);
    expect(dropNames("tower", ["a", "b"], ["tower-a", "tower-a-2"])).toEqual(["tower-a-3", "tower-b"]);
  });
  it("no base typed → the names come from the file stems", () => {
    expect(dropNames("", ["bridge-a", "bridge-b"], [])).toEqual(["bridge-a", "bridge-b"]);
    // single file, no base → the stem itself
    expect(dropNames("", ["solo"], [])).toEqual(["solo"]);
    // duplicate stems still dedupe without a base
    expect(dropNames("", ["a", "a"], [])).toEqual(["a", "a-2"]);
    // nothing left (empty stem, no base) → the Object fallback
    expect(dropNames("", [""], [])).toEqual(["Object"]);
  });
  it("every name fits MAX_NAME_LEN", () => {
    const names = dropNames("b".repeat(MAX_NAME_LEN), ["s".repeat(MAX_NAME_LEN)], []);
    for (const n of names) expect(n.length).toBeLessThanOrEqual(MAX_NAME_LEN);
  });
});

describe("batchJobs (per-object combos, objects outer)", () => {
  // θ's sweep is ON by default (90→180) — these fixtures turn it off so the
  // jobs below stay about their own subject (a's speed sweep, b's base combo).
  const thetaOff = { enabled: false, end: 180, steps: 1 } as const;
  const a: BakeConfig = cfg({
    objectId: "a",
    windSpeed: 10,
    sweepSpeed: { enabled: true, end: 15, steps: 1 }, // 10, 15
    sweepTheta: thetaOff,
  });
  const b: BakeConfig = cfg({ objectId: "b", sweepTheta: thetaOff }); // base only: 10 m/s, θ90, φ0
  const objects = [
    { id: "a", name: "tower-1", cfg: a },
    { id: "b", name: "tower-2", cfg: b },
  ];
  it("each object contributes its OWN (speed, θ, φ) combos — the first object's whole sweep runs first", () => {
    expect(batchJobs(objects)).toEqual([
      { objectId: "a", objectName: "tower-1", speed: 10, thetaDeg: 90, phiDeg: 0, fluid: FLUID_PRESETS.air },
      { objectId: "a", objectName: "tower-1", speed: 15, thetaDeg: 90, phiDeg: 0, fluid: FLUID_PRESETS.air },
      { objectId: "b", objectName: "tower-2", speed: 10, thetaDeg: 90, phiDeg: 0, fluid: FLUID_PRESETS.air },
    ]);
  });
  it("an object with nothing swept contributes exactly its base combo", () => {
    expect(batchJobs([objects[1]!])).toEqual([
      { objectId: "b", objectName: "tower-2", speed: 10, thetaDeg: 90, phiDeg: 0, fluid: FLUID_PRESETS.air },
    ]);
  });
  it("no objects → no jobs", () => {
    expect(batchJobs([])).toEqual([]);
  });
  it("three quantities swept on one object → that object's cartesian product (speed outermost, φ innermost)", () => {
    const c = cfg({
      objectId: "c",
      windSpeed: 5, // the base is the sweep's start
      sweepSpeed: { enabled: true, end: 10, steps: 1 }, // base 5 → [5, 10]
      windElevation: 0, // base θ 90
      sweepTheta: { enabled: true, end: 90, steps: 1 }, // base 90 → [90] (base = end)
      windAzimuth: 0,
      sweepPhi: { enabled: true, end: 45, steps: 1 }, // base 0 → [0, 45]
    });
    expect(batchJobs([{ id: "c", name: "c", cfg: c }])).toEqual([
      { objectId: "c", objectName: "c", speed: 5, thetaDeg: 90, phiDeg: 0, fluid: FLUID_PRESETS.air },
      { objectId: "c", objectName: "c", speed: 5, thetaDeg: 90, phiDeg: 45, fluid: FLUID_PRESETS.air },
      { objectId: "c", objectName: "c", speed: 10, thetaDeg: 90, phiDeg: 0, fluid: FLUID_PRESETS.air },
      { objectId: "c", objectName: "c", speed: 10, thetaDeg: 90, phiDeg: 45, fluid: FLUID_PRESETS.air },
    ]);
  });
  it("stamps the object's OWN fluid onto every spec (the job-identity tag)", () => {
    const w = cfg({ objectId: "w", fluid: FLUID_PRESETS.water });
    const specs = batchJobs([{ id: "w", name: "w", cfg: w }]);
    expect(specs).toHaveLength(2); // the default θ sweep (90→180) gives 2 jobs
    for (const s of specs) expect(s.fluid).toEqual(FLUID_PRESETS.water);
  });
});

describe("bakeConfigForJob (one job → the POSTed BakeConfig)", () => {
  const spec: JobSpec = { objectId: "o", objectName: "o", speed: 12, thetaDeg: 60, phiDeg: 45 };
  // raw PLY bbox 10 wide × 6 deep × 20 tall, scaled 2× → placed 20×12×40
  // (identity flip, seated at floatHeight 2, centred in x/y).
  const rawBbox: BBox = { min: [0, 0, 0], max: [10, 6, 20] };
  const bake: Partial<BakeConfig> = {
    scale: 2,
    ground: true,
    floatHeight: 2,
    domainMult: { px: 1, nx: 2, py: 3, ny: 4, pz: 5, nz: 6 },
  };

  it("folds the JOB's wind over the object's OWN config (grounded)", () => {
    const c = bakeConfigForJob(spec, cfg(bake), rawBbox);
    expect(c.objectId).toBe("o");
    expect(c.flip).toEqual({ x: 0, y: 0, z: 0 });
    expect(c.scale).toBe(2);
    expect(c.ground).toBe(true);
    expect(c.floatHeight).toBe(2);
    expect(c.domainMult).toEqual({ px: 1, nx: 2, py: 3, ny: 4, pz: 5, nz: 6 });
    expect(c.windSpeed).toBe(12); // the JOB's swept speed, NOT the object's base 10
    expect(c.windAzimuth).toBe(45); // the JOB's swept φ
    expect(c.windElevation).toBe(30); // θ 60° (polar from up) → 90−60
    // domain: per-axis multipliers off the PLACED size (20×12×40) — +x = 1×20,
    // −x = 2×20, +y = 3×12, −y = 4×12, +z = 5×40; grounded → nz 0.
    expect(c.domain).toEqual({ px: 20, nx: 40, py: 36, ny: 48, pz: 200, nz: 0 });
    expect(c.updatedAt).toBe(0);
  });

  it("free-air derives a full box (nz = the −z multiplier × height) and drops floatHeight", () => {
    const free: Partial<BakeConfig> = {
      ...bake,
      ground: false,
      floatHeight: 7,
      domainMult: { px: 2, nx: 2, py: 2, ny: 2, pz: 2, nz: 3 },
    };
    const c = bakeConfigForJob({ ...spec, phiDeg: 0 }, cfg(free), rawBbox);
    expect(c.ground).toBe(false);
    expect(c.floatHeight).toBe(0); // "no ground → no elevation"
    expect(c.windElevation).toBe(30); // θ 60 → 90−60
    // placed 20×12×40 (scale 2); free-air → the floor clears nz×height (3×40 = 120) too.
    expect(c.domain).toEqual({ px: 40, nx: 40, py: 24, ny: 24, pz: 80, nz: 120 });
  });

  it("carries the object's OWN mesh + solver detail + sweeps (per object, not shared)", () => {
    const c = bakeConfigForJob(
      spec,
      cfg({
        ...bake,
        meshZones: { baseCell: 2, wake: 25, surface: 30 },
        turbulenceModel: "kEpsilon",
        iterations: 800,
      }),
      rawBbox
    );
    // the object's own free % rides along (30 is off the buildable grid → builds
    // at the nearest 25%, but STORES 30; a legacy whole level would migrate).
    expect(c.meshZones.surface).toBe(30);
    expect(c.turbulenceModel).toBe("kEpsilon");
    expect(c.iterations).toBe(800);
    // the object's own sweeps ride along on the record (here: the fresh
    // defaults — speed + φ off, θ ON 90→180) — the server reads only the
    // known BakeConfig fields, so they are inert there.
    expect(c.sweepSpeed).toEqual({ enabled: false, end: 15, steps: 1 });
    expect(c.sweepTheta).toEqual({ enabled: true, end: 180, steps: 1 });
    expect(c.sweepPhi).toEqual({ enabled: false, end: 315, steps: 7 });
  });
});

describe("applySyncFields (the Sync section: copy the selected fields from one config to another)", () => {
  const src = cfg({
    windSpeed: 12,
    windElevation: 20,
    windAzimuth: 75,
    scale: 4,
    domainMult: { px: 5, nx: 5, py: 5, ny: 5, pz: 5, nz: 5 },
    meshZones: { baseCell: 3, wake: 30, surface: 40 },
    sweepSpeed: { enabled: true, end: 20, steps: 2 },
    sweepTheta: { enabled: true, end: 150, steps: 3 },
    sweepPhi: { enabled: true, end: 180, steps: 4 },
    turbulenceModel: "kEpsilon",
    fluid: FLUID_PRESETS.water,
    iterations: 900,
  });
  const dst = cfg({}); // fresh defaults (standard air)

  it("copies exactly the selected fields and nothing else", () => {
    const out = applySyncFields(dst, src, ["scale", "domain"]);
    // no wind key in play — the wind bases keep the destination's own values
    expect(out.windSpeed).toBe(10);
    expect(out.windElevation).toBe(0);
    expect(out.windAzimuth).toBe(0);
    expect(out.scale).toBe(4);
    expect(out.domainMult).toEqual({ px: 5, nx: 5, py: 5, ny: 5, pz: 5, nz: 5 });
    // the rest keeps the destination's own values
    expect(out.meshZones).toEqual(dst.meshZones);
    expect(out.boundaryLayer).toBe(true);
    expect(out.turbulenceModel).toBe("kOmegaSST");
    expect(out.fluid).toEqual(FLUID_PRESETS.air); // dst keeps its own fluid
    expect(out.iterations).toBe(500);
    expect(out.sweepSpeed).toEqual({ enabled: false, end: 15, steps: 1 });
    expect(out.ground).toBe(true); // flip / ground / elevation / float are never synced
    expect(out.floatHeight).toBe(0);
  });

  it("the fluid key deep-copies ρ/μ (editing the copy can't touch the source)", () => {
    const out = applySyncFields(dst, src, ["fluid"]);
    expect(out.fluid).toEqual(FLUID_PRESETS.water);
    expect(out.fluid).not.toBe(src.fluid);
    out.fluid.density = 1;
    expect(src.fluid.density).toBe(998);
    // nothing else travels with it
    expect(out.scale).toBe(1);
    expect(out.iterations).toBe(500);
  });

  it("copies the sweeps deep (editing the copy can't touch the source)", () => {
    const out = applySyncFields(dst, src, ["sweepSpeed", "sweepTheta", "sweepPhi", "domain"]);
    expect(out.sweepSpeed).toEqual(src.sweepSpeed);
    out.sweepSpeed.steps = 9;
    expect(src.sweepSpeed.steps).toBe(2);
    out.domainMult.px = 1;
    expect(src.domainMult.px).toBe(5);
  });

  it("a sweep key copies the quantity's BASE value AND its sweep together", () => {
    const out = applySyncFields(dst, src, ["sweepSpeed", "sweepTheta", "sweepPhi"]);
    expect(out.windSpeed).toBe(12);
    expect(out.sweepSpeed).toEqual({ enabled: true, end: 20, steps: 2 });
    expect(out.windElevation).toBe(20);
    expect(out.sweepTheta).toEqual({ enabled: true, end: 150, steps: 3 });
    expect(out.windAzimuth).toBe(75);
    expect(out.sweepPhi).toEqual({ enabled: true, end: 180, steps: 4 });
    // each quantity travels with its own base only — no cross-copying
    const speedOnly = applySyncFields(dst, src, ["sweepSpeed"]);
    expect(speedOnly.windSpeed).toBe(12);
    expect(speedOnly.windElevation).toBe(0);
    expect(speedOnly.windAzimuth).toBe(0);
    expect(speedOnly.sweepSpeed).toEqual({ enabled: true, end: 20, steps: 2 });
    expect(speedOnly.sweepTheta).toEqual({ enabled: true, end: 180, steps: 1 }); // dst's own default
    expect(speedOnly.sweepPhi).toEqual({ enabled: false, end: 315, steps: 7 });
  });

  it("an empty key list changes nothing (same values, a new object)", () => {
    const out = applySyncFields(dst, src, []);
    expect(out).toEqual(dst);
    expect(out).not.toBe(dst);
  });

  it("every SyncKey lands on its own field", () => {
    const all: SyncKey[] = [
      "scale",
      "domain",
      "meshBackground",
      "meshWake",
      "meshSurface",
      "sweepSpeed",
      "sweepTheta",
      "sweepPhi",
      "model",
      "fluid",
      "iterations",
    ];
    const out = applySyncFields(dst, src, all);
    expect(out.windSpeed).toBe(12);
    expect(out.scale).toBe(4);
    expect(out.domainMult).toEqual({ px: 5, nx: 5, py: 5, ny: 5, pz: 5, nz: 5 });
    expect(out.meshZones).toEqual(src.meshZones);
    expect(out.sweepSpeed).toEqual({ enabled: true, end: 20, steps: 2 });
    expect(out.sweepTheta).toEqual({ enabled: true, end: 150, steps: 3 });
    expect(out.sweepPhi).toEqual({ enabled: true, end: 180, steps: 4 });
    expect(out.turbulenceModel).toBe("kEpsilon");
    expect(out.fluid).toEqual(FLUID_PRESETS.water);
    expect(out.iterations).toBe(900);
  });

  it("each mesh key copies only its own zone (the other two keep the destination's)", () => {
    const bg = applySyncFields(dst, src, ["meshBackground"]);
    expect(bg.meshZones.baseCell).toBe(3);
    expect(bg.meshZones.wake).toBe(dst.meshZones.wake);
    expect(bg.meshZones.surface).toBe(dst.meshZones.surface);

    const wake = applySyncFields(dst, src, ["meshWake"]);
    expect(wake.meshZones.wake).toBe(30);
    expect(wake.meshZones.baseCell).toBe(dst.meshZones.baseCell);
    expect(wake.meshZones.surface).toBe(dst.meshZones.surface);

    const surf = applySyncFields(dst, src, ["meshSurface"]);
    expect(surf.meshZones.surface).toBe(40);
    expect(surf.meshZones.baseCell).toBe(dst.meshZones.baseCell);
    expect(surf.meshZones.wake).toBe(dst.meshZones.wake);
  });
});
