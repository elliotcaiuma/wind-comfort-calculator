// Phase 5 W2: the Workbench batch's pure seams (data/batchConfig.ts) — group
// naming (incl. the single-object no-suffix rule), the angle sweep (inclusive
// range + step, 360→0 wrap, de-dup), and the batch job expansion
// (objects outer, angles inner). Spec: .claude/PHASE-5-WORKBENCH.md §6/§7/§8.
import { describe, expect, it } from "vitest";
import { MAX_NAME_LEN } from "../src/data/objectModel";
import {
  anglesFor,
  baseOf,
  batchJobs,
  groupNames,
  jobPayload,
  nextGroupStart,
  sweepAngles,
  type SweepConfig,
} from "../src/data/batchConfig";

const on = (startDeg: number, endDeg: number, stepDeg: number): SweepConfig => ({
  enabled: true,
  startDeg,
  endDeg,
  stepDeg,
});

describe("sweepAngles", () => {
  it("steps an inclusive range from start to end", () => {
    expect(sweepAngles(on(0, 315, 45))).toEqual([0, 45, 90, 135, 180, 225, 270, 315]);
  });
  it("a step that does not divide the range stops at the last value ≤ end", () => {
    expect(sweepAngles(on(0, 100, 30))).toEqual([0, 30, 60, 90]);
  });
  it("end 360 wraps to 0 — a full circle with no duplicate first angle", () => {
    expect(sweepAngles(on(0, 360, 45))).toEqual([0, 45, 90, 135, 180, 225, 270, 315]);
  });
  it("wraps mid-circle (end < start continues past 360 back to end)", () => {
    expect(sweepAngles(on(315, 45, 45))).toEqual([0, 45, 315]);
  });
  it("normalizes off-grid starts to [0, 360) and de-duplicates", () => {
    expect(sweepAngles(on(350, 50, 10))).toEqual([0, 10, 20, 30, 40, 50, 350]);
  });
  it("a single-angle range is just that angle", () => {
    expect(sweepAngles(on(90, 90, 45))).toEqual([90]);
  });
  it("clamps a sub-degree step to 1 (no infinite loop, ≤ 360 values)", () => {
    const a = sweepAngles(on(0, 359, 0.25));
    expect(a.length).toBe(360);
    expect(a[0]).toBe(0);
    expect(a[a.length - 1]).toBe(359);
  });
});

describe("anglesFor", () => {
  it("sweep off → the single base φ", () => {
    expect(
      anglesFor({ enabled: false, startDeg: 0, endDeg: 315, stepDeg: 45 }, 135)
    ).toEqual([135]);
  });
  it("sweep on → the swept angles (the base φ is ignored)", () => {
    expect(anglesFor(on(0, 315, 45), 135)).toEqual([0, 45, 90, 135, 180, 225, 270, 315]);
  });
});

describe("groupNames", () => {
  it("a single object keeps the plain base name — no -1 suffix", () => {
    expect(groupNames("solo", 1)).toEqual(["solo"]);
  });
  it("n objects → base-1 … base-n", () => {
    expect(groupNames("tower", 3)).toEqual(["tower-1", "tower-2", "tower-3"]);
  });
  it("a start index continues an existing group (collision-safe)", () => {
    expect(groupNames("tower", 2, 4)).toEqual(["tower-4", "tower-5"]);
  });
  it("truncates the base so the longest entry fits MAX_NAME_LEN", () => {
    const base = "x".repeat(MAX_NAME_LEN); // 60 chars — leaves no room for "-1"
    const names = groupNames(base, 3);
    for (const n of names) expect(n.length).toBeLessThanOrEqual(MAX_NAME_LEN);
    expect(names).toEqual([
      `${"x".repeat(MAX_NAME_LEN - 2)}-1`,
      `${"x".repeat(MAX_NAME_LEN - 2)}-2`,
      `${"x".repeat(MAX_NAME_LEN - 2)}-3`,
    ]);
  });
});

describe("nextGroupStart", () => {
  it("starts at 1 when the group has no numbered names yet", () => {
    expect(nextGroupStart([], "tower")).toBe(1);
    expect(nextGroupStart(["tower", "tower-b", "other-2"], "tower")).toBe(1);
  });
  it("continues after the highest existing base-k", () => {
    expect(nextGroupStart(["tower-1", "tower-3"], "tower")).toBe(4);
  });
  it("ignores other groups' numbers", () => {
    expect(nextGroupStart(["block-9"], "tower")).toBe(1);
  });
});

describe("batchJobs", () => {
  const objects = [
    { id: "a", name: "tower-1" },
    { id: "b", name: "tower-2" },
  ];
  it("expands objects OUTER × angles INNER (the first object's sweep runs first)", () => {
    expect(batchJobs(objects, [0, 45, 90])).toEqual([
      { objectId: "a", objectName: "tower-1", phiDeg: 0 },
      { objectId: "a", objectName: "tower-1", phiDeg: 45 },
      { objectId: "a", objectName: "tower-1", phiDeg: 90 },
      { objectId: "b", objectName: "tower-2", phiDeg: 0 },
      { objectId: "b", objectName: "tower-2", phiDeg: 45 },
      { objectId: "b", objectName: "tower-2", phiDeg: 90 },
    ]);
  });
  it("no objects or no angles → no jobs", () => {
    expect(batchJobs([], [0])).toEqual([]);
    expect(batchJobs(objects, [])).toEqual([]);
  });
});

describe("jobPayload", () => {
  it("builds one POST body per job: shared conditions + the object's own bake config + the job's φ", () => {
    const spec = { objectId: "a", objectName: "tower-1", phiDeg: 45 };
    const p = jobPayload(
      spec,
      { flip: { x: 0, y: 1, z: 0 }, scale: 0.5, ground: true, floatHeight: 2 },
      {
        windSpeed: 12,
        windTheta: 90, // horizontal
        basePhi: 0,
        sweep: { enabled: false, startDeg: 0, endDeg: 315, stepDeg: 45 },
        domainPreset: "large",
        meshRefinement: "fine",
        boundaryLayer: true,
        turbulenceModel: "kOmegaSST",
        iterations: 800,
      }
    );
    // the mock runner consumes `iters`; the rest document the future real
    // runner's per-job fields (PHASE-3B-DESIGN §8) and must be exact:
    expect(p.iters).toBe(800);
    expect(p.object).toBe("a");
    expect(p.speed).toBe(12);
    expect(p.el).toBe(0); // θ 90° (polar from up) → elevation 0 (horizontal)
    expect(p.az).toBe(45); // the JOB's swept φ, not the base φ
    expect(p.flip).toEqual({ x: 0, y: 1, z: 0 });
    expect(p.scale).toBe(0.5);
    expect(p.ground).toBe(true);
    expect(p.floatHeight).toBe(2);
    expect(p.domainPreset).toBe("large");
    expect(p.mesh).toBe("fine");
    expect(p.boundaryLayer).toBe(true);
    expect(p.turbulence).toBe("kOmegaSST");
  });
});

describe("baseOf — the `base-1…base-N` stem (add-objects field prefill)", () => {
  it("strips the numeric suffix; a plain name is its own base", () => {
    expect(baseOf("tower-3")).toBe("tower");
    expect(baseOf("tower")).toBe("tower");
    expect(baseOf("a-b-2")).toBe("a-b");
  });
});
