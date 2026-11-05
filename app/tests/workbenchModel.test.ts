// Phase 5 W2 (re-scoped): the workbench project model (data/workbenchModel.ts)
// — the ANSYS-style .wcc schema, v2 FLAT batch (a named workbench of objectIds +
// one shared BatchConditions; the v1 named-groups schema is rejected). Spec:
// .claude/PHASE-5-WORKBENCH.md §4 (files/archive) + §9 (seam signatures).
import { describe, expect, it } from "vitest";
import {
  addObjects,
  cardGates,
  defaultConditions,
  isDefaultProject,
  markSetupDone,
  newWorkbench,
  projectFromJSON,
  projectToJSON,
  removeObject,
  renameWorkbench,
  sanitizeProject,
  setConditions,
  validateProject,
  type WorkbenchProject,
} from "../src/data/workbenchModel";

const p = (): WorkbenchProject => newWorkbench();

describe("defaultConditions", () => {
  it("is the doc §6 default set", () => {
    expect(defaultConditions()).toEqual({
      windSpeed: 10,
      windTheta: 90,
      basePhi: 0,
      sweepSpeed: { enabled: false, end: 15, steps: 1 },
      sweepTheta: { enabled: false, end: 135, steps: 1 },
      sweepPhi: { enabled: false, end: 315, steps: 7 },
      meshRefinement: "medium",
      boundaryLayer: true,
      turbulenceModel: "kOmegaSST",
      iterations: 500,
    });
  });
});

describe("newWorkbench", () => {
  it("is empty, unnamed, v2, with default conditions, walkthrough not done", () => {
    expect(newWorkbench()).toEqual({
      version: 2,
      name: "",
      objectIds: [],
      conditions: defaultConditions(),
      setupDone: false,
    });
  });
});

describe("isDefaultProject (the New-workbench guard — still the untouched default?)", () => {
  it("a fresh workbench is the default — even one that only has a name", () => {
    expect(isDefaultProject(newWorkbench())).toBe(true);
    expect(isDefaultProject(renameWorkbench(newWorkbench(), "tower-study"))).toBe(true);
  });
  it("an object makes it not the default", () => {
    expect(isDefaultProject(addObjects(newWorkbench(), ["a"]))).toBe(false);
  });
  it("a changed condition makes it not the default", () => {
    expect(isDefaultProject(setConditions(newWorkbench(), { ...defaultConditions(), windSpeed: 12 }))).toBe(false);
  });
  it("setupDone makes it not the default", () => {
    expect(isDefaultProject(markSetupDone(newWorkbench()))).toBe(false);
  });
});

describe("markSetupDone (the walkthrough flag — SETUP was opened)", () => {
  it("sets the flag; idempotent (same object when already done)", () => {
    const w = p();
    const done = markSetupDone(w);
    expect(done.setupDone).toBe(true);
    expect(markSetupDone(done)).toBe(done);
  });
  it("does not mutate the input", () => {
    const w = p();
    markSetupDone(w);
    expect(w.setupDone).toBe(false);
  });
});

describe("cardGates (the three rectangles are a walkthrough)", () => {
  it("fresh workbench: all three red; only OBJECTS is clickable", () => {
    const g = cardGates(0, false);
    expect(g.objects).toEqual({ enabled: true, done: false, hint: "no object loaded" });
    expect(g.setup).toEqual({ enabled: false, done: false, hint: "no object loaded" });
    expect(g.solving).toEqual({ enabled: false, done: false, hint: "no object loaded" });
  });
  it("objects uploaded: OBJECTS + SETUP green/unlocked, SOLVING locked (no setup is configured)", () => {
    const g = cardGates(3, false);
    expect(g.objects).toEqual({ enabled: true, done: true, hint: null });
    expect(g.setup).toEqual({ enabled: true, done: true, hint: null });
    expect(g.solving).toEqual({ enabled: false, done: false, hint: "no setup is configured" });
  });
  it("SETUP opened: SOLVING green/unlocked", () => {
    const g = cardGates(3, true);
    expect(g.solving).toEqual({ enabled: true, done: true, hint: null });
  });
  it("zero objects: back to the original state regardless of setupDone", () => {
    // the model clears setupDone on the last removeObject, so (0, true) is not
    // reachable through it — but the gate renders the original state either way.
    expect(cardGates(0, true).setup.enabled).toBe(false);
    expect(cardGates(0, true).solving).toEqual({
      enabled: false,
      done: false,
      hint: "no object loaded",
    });
  });
});

describe("renameWorkbench", () => {
  it("sets the name directly (no first-group rule in v2)", () => {
    expect(renameWorkbench(p(), "tower").name).toBe("tower");
  });
  it("does not mutate the input", () => {
    const before = p();
    renameWorkbench(before, "tower");
    expect(before.name).toBe("");
  });
});

describe("object refs (flat batch)", () => {
  it("addObjects appends, de-duplicating ids already present", () => {
    let w = newWorkbench();
    w = addObjects(w, ["o1"]);
    w = addObjects(w, ["o2", "o1", "o3"]);
    expect(w.objectIds).toEqual(["o1", "o2", "o3"]);
  });
  it("addObjects with an empty list → unchanged", () => {
    const before = p();
    expect(addObjects(before, [])).toEqual(before);
  });
  it("removeObject drops the id; unknown id → unchanged", () => {
    let w = addObjects(p(), ["o1", "o2"]);
    w = removeObject(w, "o2");
    expect(w.objectIds).toEqual(["o1"]);
    expect(removeObject(w, "nope")).toEqual(w);
  });
  it("removing the LAST object resets the walkthrough (back to the original state)", () => {
    let w = markSetupDone(addObjects(p(), ["o1", "o2"]));
    expect(w.setupDone).toBe(true);
    w = removeObject(w, "o1");
    expect(w.setupDone).toBe(true); // an object still remains — setup stays done
    w = removeObject(w, "o2");
    expect(w.objectIds).toEqual([]);
    expect(w.setupDone).toBe(false); // empty batch → the walkthrough starts over
  });
});

describe("sanitizeProject — stale-id cleanup on load / object delete", () => {
  it("drops objectIds that no longer exist in the library", () => {
    const w = addObjects(p(), ["o1", "gone"]);
    expect(sanitizeProject(w, ["o1", "o3"]).objectIds).toEqual(["o1"]);
  });
  it("does not mutate the input", () => {
    const w = addObjects(p(), ["o1", "gone"]);
    sanitizeProject(w, ["o1"]);
    expect(w.objectIds).toEqual(["o1", "gone"]);
  });
  it("clears setupDone when sanitizing drops the last object (walkthrough resets)", () => {
    const w = markSetupDone(addObjects(p(), ["gone"]));
    expect(sanitizeProject(w, ["other"]).setupDone).toBe(false);
  });
});

describe("setConditions", () => {
  it("replaces the shared conditions", () => {
    const faster = { ...defaultConditions(), windSpeed: 20 };
    expect(setConditions(p(), faster).conditions).toEqual(faster);
  });
});

describe("JSON round-trip (.wcc file body)", () => {
  it("projectToJSON → projectFromJSON is identity (incl. setupDone)", () => {
    let w = addObjects(p(), ["o1", "o2"]);
    w = renameWorkbench(w, "tower");
    w = markSetupDone(w);
    expect(projectFromJSON(projectToJSON(w))).toEqual(w);
  });
  it("a file without setupDone (saved before the flag existed) loads locked", () => {
    const j = JSON.parse(projectToJSON(addObjects(p(), ["o1"])));
    delete j.setupDone;
    const w = validateProject(j);
    expect(w?.setupDone).toBe(false);
  });
  it("a non-boolean setupDone is treated as locked (lenient, not a reject)", () => {
    const j = JSON.parse(projectToJSON(addObjects(p(), ["o1"])));
    j.setupDone = "yes";
    const w = validateProject(j);
    expect(w?.setupDone).toBe(false);
  });
  it("malformed JSON → null", () => {
    expect(projectFromJSON("{nope")).toBeNull();
  });
});

describe("validateProject — the honest load guard", () => {
  const good = (): string => projectToJSON(addObjects(renameWorkbench(p(), "tower"), ["o1"]));

  it("accepts a well-formed project (unknown extra fields are tolerated)", () => {
    const j = JSON.parse(good());
    j.futureField = 42;
    expect(validateProject(j)?.objectIds).toEqual(["o1"]);
  });
  it("rejects: wrong/missing version, non-object, missing objectIds/conditions", () => {
    expect(validateProject(null)).toBeNull();
    expect(validateProject(42)).toBeNull();
    // v1 (named-groups) is rejected outright — no migration.
    const v1 = JSON.parse(good());
    v1.version = 1;
    v1.groups = [];
    expect(validateProject(v1)).toBeNull();
    const j = JSON.parse(good());
    j.version = 3;
    expect(validateProject(j)).toBeNull();
    const j2 = JSON.parse(good());
    delete j2.objectIds;
    expect(validateProject(j2)).toBeNull();
  });
  it("rejects: a non-string object id", () => {
    const j = JSON.parse(good());
    j.objectIds = ["o1", 7];
    expect(validateProject(j)).toBeNull();
  });
  it("rejects: conditions with a bad enum or out-of-range value", () => {
    const j = JSON.parse(good());
    j.conditions.turbulenceModel = "kOmegaSSS";
    expect(validateProject(j)).toBeNull();
    const j2 = JSON.parse(good());
    j2.conditions.windSpeed = 99;
    expect(validateProject(j2)).toBeNull();
    const j3 = JSON.parse(good());
    j3.conditions.iterations = 5;
    expect(validateProject(j3)).toBeNull();
  });
  it("rejects: a sweep's `enabled` not a boolean", () => {
    const j = JSON.parse(good());
    j.conditions.sweepSpeed.enabled = "on";
    expect(validateProject(j)).toBeNull();
  });
  it("migrates a legacy single `sweep` (φ-only) onto sweepPhi; the other two default off", () => {
    // A file saved before the 3-quantity split carries the old `conditions.sweep`
    // (startDeg/endDeg/stepDeg). It must still load, mapped onto sweepPhi, with
    // sweepSpeed + sweepTheta defaulting off (§6 sensible ranges). `startDeg` is
    // dropped — the φ sweep now starts at the file's base φ, not the explicit
    // start — and stepDeg maps to an equal-part count (315 ÷ 45 = 7 parts).
    const j = JSON.parse(good());
    delete j.conditions.sweepSpeed;
    delete j.conditions.sweepTheta;
    delete j.conditions.sweepPhi;
    j.conditions.sweep = { enabled: true, startDeg: 45, endDeg: 315, stepDeg: 45 };
    const w = validateProject(j);
    expect(w).not.toBeNull();
    expect(w!.conditions.sweepPhi).toEqual({ enabled: true, end: 315, steps: 7 });
    expect(w!.conditions.sweepSpeed).toEqual({ enabled: false, end: 15, steps: 1 });
    expect(w!.conditions.sweepTheta).toEqual({ enabled: false, end: 135, steps: 1 });
  });
  it("migrates a legacy per-sweep fixed `step` onto a step count (pre-change files) — still loads", () => {
    // A file saved before the step→step-count change carries an explicit `start`
    // + fixed `step` per sweep. It must still load: the `start` is dropped (the
    // sweep now starts at the base value) and the fixed step maps to
    // N = span ÷ step equal parts (clamped to the control range).
    const j = JSON.parse(good());
    j.conditions.sweepSpeed = { enabled: true, start: 10, end: 20, step: 5 }; // base 10, span 10 → N 2
    j.conditions.sweepTheta = { enabled: true, start: 90, end: 180, step: 45 }; // base 90, span 90 → N 2
    j.conditions.sweepPhi = { enabled: true, start: 0, end: 315, step: 45 }; // base 0, span 315 → N 7
    const w = validateProject(j);
    expect(w).not.toBeNull();
    expect(w!.conditions.sweepSpeed).toEqual({ enabled: true, end: 20, steps: 2 });
    expect(w!.conditions.sweepTheta).toEqual({ enabled: true, end: 180, steps: 2 });
    expect(w!.conditions.sweepPhi).toEqual({ enabled: true, end: 315, steps: 7 });
  });
  it("a legacy `step` that can't be derived falls back to the default step count (lenient, not a reject)", () => {
    const j = JSON.parse(good());
    j.conditions.sweepSpeed = { enabled: true, end: 15, step: 0 }; // step ≤ 0 → default count
    const j2 = JSON.parse(good());
    j2.conditions.sweepPhi = { enabled: true, end: 315, step: 999 }; // N rounds to 0 → clamped to 1
    expect(validateProject(j)?.conditions.sweepSpeed).toEqual({ enabled: true, end: 15, steps: 1 });
    expect(validateProject(j2)?.conditions.sweepPhi).toEqual({ enabled: true, end: 315, steps: 1 });
  });
  it("ignores a legacy shared domain field (domainRatio / domainPreset) — files still load", () => {
    // The domain is now per-object (each object's BakeConfig.domainMult), so the
    // old shared conditions.domainRatio (and the older domainPreset) are unknown
    // extra fields: a file saved before the change loads fine and the field is
    // dropped from the validated project (no version bump).
    const j = JSON.parse(good());
    j.conditions.domainRatio = 8;
    const ok = validateProject(j);
    expect(ok).not.toBeNull();
    expect("domainRatio" in ok!.conditions).toBe(false);
    const j2 = JSON.parse(good());
    j2.conditions.domainPreset = "medium";
    expect(validateProject(j2)?.objectIds).toEqual(["o1"]);
  });
  it("rejects: a sweep end or step count outside the per-quantity control ranges", () => {
    // φ steps ∈ [1,360]
    const j = JSON.parse(good());
    j.conditions.sweepPhi.steps = 361;
    expect(validateProject(j)).toBeNull();
    // θ end ∈ [0,180]
    const j2 = JSON.parse(good());
    j2.conditions.sweepTheta.end = 181;
    expect(validateProject(j2)).toBeNull();
    // speed end ∈ [1,30]
    const j3 = JSON.parse(good());
    j3.conditions.sweepSpeed.end = 31;
    expect(validateProject(j3)).toBeNull();
    // a non-integer step count is a corrupt file — not a rounding to do
    const j4 = JSON.parse(good());
    j4.conditions.sweepSpeed.steps = 2.5;
    expect(validateProject(j4)).toBeNull();
  });
});
