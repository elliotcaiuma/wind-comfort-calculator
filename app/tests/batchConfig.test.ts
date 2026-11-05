// Phase 5 W2: the Workbench batch's pure seams (data/batchConfig.ts) — the
// `group-ply-name` drop naming (single file keeps the plain base name), the
// three independent per-quantity sweeps (each base → end in N EQUAL parts →
// N+1 values; speed / θ linear, φ circular), the job-count product, and the
// batch job expansion (objects outer, the speed × θ × φ combinations inner).
// Spec: .claude/WORKBENCH-REQUIREMENTS.md §5.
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

const offSweep = (): QuantitySweep => ({ enabled: false, end: 315, steps: 7 });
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

describe("per-quantity values + comboCount", () => {
  it("each quantity: sweep off → the single base value", () => {
    const c = conds();
    expect(speedValues(c)).toEqual([10]);
    expect(thetaValues(c)).toEqual([90]);
    expect(phiValues(c)).toEqual([0]);
  });
  it("a swept quantity → base → end in N equal parts (the base value is the sweep's start)", () => {
    const c = conds({
      sweepSpeed: { enabled: true, end: 20, steps: 2 }, // base 10 → [10, 15, 20]
      sweepTheta: { enabled: true, end: 135, steps: 1 }, // base 90 → [90, 135]
      sweepPhi: { enabled: true, end: 315, steps: 7 }, // base 0 → the full circle
    });
    expect(speedValues(c)).toEqual([10, 15, 20]);
    expect(thetaValues(c)).toEqual([90, 135]);
    expect(phiValues(c)).toEqual([0, 45, 90, 135, 180, 225, 270, 315]);
  });
  it("comboCount = the product of the three per-quantity lists (1 when nothing swept)", () => {
    expect(comboCount(conds())).toBe(1);
    const c = conds({
      sweepSpeed: { enabled: true, end: 20, steps: 2 }, // base 10 → [10,15,20] = 3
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

describe("batchJobs", () => {
  const objects = [
    { id: "a", name: "tower-1" },
    { id: "b", name: "tower-2" },
  ];
  it("expands objects OUTER × (speed × θ × φ) INNER (the first object's whole sweep runs first)", () => {
    // only φ swept (base 0 → 0/45/90), speed + θ off → 3 combos
    const c = conds({ sweepPhi: { enabled: true, end: 90, steps: 2 } });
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
      windSpeed: 5, // the base is the sweep's start
      sweepSpeed: { enabled: true, end: 10, steps: 1 }, // base 5 → [5, 10]
      sweepTheta: { enabled: true, end: 90, steps: 1 }, // base 90 → [90] (base = end)
      sweepPhi: { enabled: true, end: 45, steps: 1 }, // base 0 → [0, 45]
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
