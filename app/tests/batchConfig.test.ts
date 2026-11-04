// Phase 5 W2: the Workbench batch's pure seams (data/batchConfig.ts) — the
// `group-ply-name` drop naming (single file keeps the plain base name), the
// three independent per-quantity sweeps (speed / θ linear, φ circular), the
// job-count product, and the batch job expansion (objects outer, the
// speed × θ × φ combinations inner). Spec:
// .claude/WORKBENCH-REQUIREMENTS.md §5.
import { describe, expect, it } from "vitest";
import { MAX_NAME_LEN } from "../src/data/objectModel";
import {
  bakeConfigForJob,
  batchJobs,
  comboCount,
  dropNames,
  phiValues,
  speedValues,
  sweepAngles,
  sweepValues,
  thetaValues,
  type BatchConditions,
  type QuantitySweep,
} from "../src/data/batchConfig";
import { type BBox } from "../src/viewer/geometry";

const offSweep = (): QuantitySweep => ({ enabled: false, start: 0, end: 315, step: 45 });
const conds = (patch: Partial<BatchConditions> = {}): BatchConditions => ({
  windSpeed: 10,
  windTheta: 90,
  basePhi: 0,
  sweepSpeed: offSweep(),
  sweepTheta: offSweep(),
  sweepPhi: offSweep(),
  meshRefinement: "medium",
  boundaryLayer: true,
  turbulenceModel: "kOmegaSST",
  iterations: 500,
  ...patch,
});

describe("sweepAngles (φ — circular)", () => {
  it("steps an inclusive range from start to end", () => {
    expect(sweepAngles(0, 315, 45)).toEqual([0, 45, 90, 135, 180, 225, 270, 315]);
  });
  it("a step that does not divide the range stops at the last value ≤ end", () => {
    expect(sweepAngles(0, 100, 30)).toEqual([0, 30, 60, 90]);
  });
  it("end 360 wraps to 0 — a full circle with no duplicate first angle", () => {
    expect(sweepAngles(0, 360, 45)).toEqual([0, 45, 90, 135, 180, 225, 270, 315]);
  });
  it("wraps mid-circle (end < start continues past 360 back to end)", () => {
    expect(sweepAngles(315, 45, 45)).toEqual([0, 45, 315]);
  });
  it("normalizes off-grid starts to [0, 360) and de-duplicates", () => {
    expect(sweepAngles(350, 50, 10)).toEqual([0, 10, 20, 30, 40, 50, 350]);
  });
  it("a single-angle range is just that angle", () => {
    expect(sweepAngles(90, 90, 45)).toEqual([90]);
  });
  it("clamps a sub-degree step to 1 (no infinite loop, ≤ 360 values)", () => {
    const a = sweepAngles(0, 359, 0.25);
    expect(a.length).toBe(360);
    expect(a[0]).toBe(0);
    expect(a[a.length - 1]).toBe(359);
  });
});

describe("sweepValues (speed / θ — linear)", () => {
  it("steps an inclusive range from start to end", () => {
    expect(sweepValues(5, 15, 5)).toEqual([5, 10, 15]);
  });
  it("keeps fractional values to 3 decimals", () => {
    expect(sweepValues(5, 8, 0.5)).toEqual([5, 5.5, 6, 6.5, 7, 7.5, 8]);
  });
  it("a non-positive step or end < start → the single start value", () => {
    expect(sweepValues(10, 15, 0)).toEqual([10]);
    expect(sweepValues(15, 10, 5)).toEqual([15]);
  });
  it("stops at the last value ≤ end when the step doesn't divide the range", () => {
    expect(sweepValues(0, 100, 30)).toEqual([0, 30, 60, 90]);
  });
});

describe("per-quantity values + comboCount", () => {
  it("each quantity: sweep off → the single base value", () => {
    const c = conds();
    expect(speedValues(c)).toEqual([10]);
    expect(thetaValues(c)).toEqual([90]);
    expect(phiValues(c)).toEqual([0]);
  });
  it("a swept quantity → its range (the base value is ignored)", () => {
    const c = conds({
      sweepSpeed: { enabled: true, start: 5, end: 15, step: 5 },
      sweepTheta: { enabled: true, start: 45, end: 135, step: 45 },
      sweepPhi: { enabled: true, start: 0, end: 315, step: 45 },
    });
    expect(speedValues(c)).toEqual([5, 10, 15]);
    expect(thetaValues(c)).toEqual([45, 90, 135]);
    expect(phiValues(c)).toEqual([0, 45, 90, 135, 180, 225, 270, 315]);
  });
  it("comboCount = the product of the three per-quantity lists (1 when nothing swept)", () => {
    expect(comboCount(conds())).toBe(1);
    const c = conds({
      sweepSpeed: { enabled: true, start: 5, end: 15, step: 5 }, // 3 speeds
      sweepTheta: { enabled: true, start: 45, end: 90, step: 45 }, // 2 θ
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

describe("batchJobs", () => {
  const objects = [
    { id: "a", name: "tower-1" },
    { id: "b", name: "tower-2" },
  ];
  it("expands objects OUTER × (speed × θ × φ) INNER (the first object's whole sweep runs first)", () => {
    // only φ swept (0/45/90), speed + θ off → 3 combos
    const c = conds({ sweepPhi: { enabled: true, start: 0, end: 90, step: 45 } });
    expect(batchJobs(objects, c)).toEqual([
      { objectId: "a", objectName: "tower-1", speed: 10, thetaDeg: 90, phiDeg: 0 },
      { objectId: "a", objectName: "tower-1", speed: 10, thetaDeg: 90, phiDeg: 45 },
      { objectId: "a", objectName: "tower-1", speed: 10, thetaDeg: 90, phiDeg: 90 },
      { objectId: "b", objectName: "tower-2", speed: 10, thetaDeg: 90, phiDeg: 0 },
      { objectId: "b", objectName: "tower-2", speed: 10, thetaDeg: 90, phiDeg: 45 },
      { objectId: "b", objectName: "tower-2", speed: 10, thetaDeg: 90, phiDeg: 90 },
    ]);
  });
  it("no objects → no jobs", () => {
    expect(batchJobs([], conds())).toEqual([]);
  });
  it("three quantities swept → the cartesian product per object (speed outermost, φ innermost)", () => {
    const c = conds({
      sweepSpeed: { enabled: true, start: 5, end: 10, step: 5 }, // 2 speeds
      sweepTheta: { enabled: true, start: 90, end: 90, step: 45 }, // 1 θ
      sweepPhi: { enabled: true, start: 0, end: 45, step: 45 }, // 2 φ
    });
    expect(batchJobs([objects[0]!], c)).toEqual([
      { objectId: "a", objectName: "tower-1", speed: 5, thetaDeg: 90, phiDeg: 0 },
      { objectId: "a", objectName: "tower-1", speed: 5, thetaDeg: 90, phiDeg: 45 },
      { objectId: "a", objectName: "tower-1", speed: 10, thetaDeg: 90, phiDeg: 0 },
      { objectId: "a", objectName: "tower-1", speed: 10, thetaDeg: 90, phiDeg: 45 },
    ]);
  });
});

describe("bakeConfigForJob", () => {
  it("carries the JOB's own (speed, θ, φ) — not the base conditions — into the BakeConfig", () => {
    // spec speed 12 / θ 60 / φ 45; the base conditions are 10 / 90 / 0 — the job's
    // own point in the sweep must win.
    const spec = { objectId: "a", objectName: "tower-1", speed: 12, thetaDeg: 60, phiDeg: 45 };
    // raw PLY bbox 10 wide × 6 deep × 20 tall, scaled 2× → placed 20×12×40
    // (identity flip, seated at floatHeight 2, centred in x/y).
    const rawBbox: BBox = { min: [0, 0, 0], max: [10, 6, 20] };
    const cfg = bakeConfigForJob(
      spec,
      {
        flip: { x: 0, y: 0, z: 0 },
        scale: 2,
        ground: true,
        floatHeight: 2,
        domainMult: { px: 1, nx: 2, py: 3, ny: 4, pz: 5, nz: 6 },
      },
      conds({ windSpeed: 10, windTheta: 90, basePhi: 0, meshRefinement: "fine", iterations: 800 }),
      rawBbox
    );
    expect(cfg.objectId).toBe("a");
    expect(cfg.flip).toEqual({ x: 0, y: 0, z: 0 });
    expect(cfg.scale).toBe(2);
    expect(cfg.ground).toBe(true);
    expect(cfg.floatHeight).toBe(2);
    expect(cfg.domainMult).toEqual({ px: 1, nx: 2, py: 3, ny: 4, pz: 5, nz: 6 });
    expect(cfg.windSpeed).toBe(12); // the JOB's swept speed, NOT the base 10
    expect(cfg.windAzimuth).toBe(45); // the JOB's swept φ
    expect(cfg.windElevation).toBe(30); // θ 60° (polar from up) → 90−60
    expect(cfg.meshRefinement).toBe("fine");
    expect(cfg.boundaryLayer).toBe(true);
    expect(cfg.turbulenceModel).toBe("kOmegaSST");
    expect(cfg.iterations).toBe(800);
    // domain: per-axis multipliers off the PLACED size (20×12×40) — +x = 1×20,
    // −x = 2×20, +y = 3×12, −y = 4×12, +z = 5×40; grounded → nz 0.
    expect(cfg.domain).toEqual({ px: 20, nx: 40, py: 36, ny: 48, pz: 200, nz: 0 });
  });

  it("free-air derives a full box (nz = the −z multiplier × height) and drops floatHeight", () => {
    const spec = { objectId: "b", objectName: "tower-2", speed: 10, thetaDeg: 60, phiDeg: 0 };
    const rawBbox: BBox = { min: [0, 0, 0], max: [10, 6, 20] };
    const cfg = bakeConfigForJob(
      spec,
      {
        flip: { x: 0, y: 0, z: 0 },
        scale: 1,
        ground: false,
        floatHeight: 7,
        domainMult: { px: 2, nx: 2, py: 2, ny: 2, pz: 2, nz: 3 },
      },
      conds({ windSpeed: 10, windTheta: 90, basePhi: 0 }),
      rawBbox
    );
    expect(cfg.ground).toBe(false);
    expect(cfg.floatHeight).toBe(0); // "no ground → no elevation"
    expect(cfg.windElevation).toBe(30); // θ 60 → 90−60
    // placed 10×6×20 (scale 1, identity, seated at 0); free-air → the floor clears
    // nz×height (3×20 = 60) too.
    expect(cfg.domain).toEqual({ px: 20, nx: 20, py: 12, ny: 12, pz: 40, nz: 60 });
  });
});
