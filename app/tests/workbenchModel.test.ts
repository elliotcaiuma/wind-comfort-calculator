// Phase 5 W2 (re-scoped): the workbench project model (data/workbenchModel.ts)
// — the ANSYS-style .wcc schema, v2 FLAT batch: a named workbench of objectIds
// only (the conditions are PER OBJECT, on each object's own BakeConfig — the
// .wcc no longer stores a shared condition set; a legacy file's `conditions`
// block is dropped on load, leniently, no version bump). The v1 named-groups
// schema is rejected. Spec: .claude/WORKBENCH-REQUIREMENTS.md §2/§5.
import { describe, expect, it } from "vitest";
import {
  addObjects,
  cardGates,
  isDefaultProject,
  markSetupDone,
  newWorkbench,
  projectFromJSON,
  projectToJSON,
  removeObject,
  renameWorkbench,
  sanitizeProject,
  validateProject,
  type WorkbenchProject,
} from "../src/data/workbenchModel";

const p = (): WorkbenchProject => newWorkbench();

describe("newWorkbench", () => {
  it("is empty, unnamed, v2, walkthrough not done (no shared conditions)", () => {
    expect(newWorkbench()).toEqual({
      version: 2,
      name: "",
      objectIds: [],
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

describe("JSON round-trip (.wcc file body)", () => {
  it("projectToJSON → projectFromJSON is identity (incl. setupDone)", () => {
    let w = addObjects(p(), ["o1", "o2"]);
    w = renameWorkbench(w, "tower");
    w = markSetupDone(w);
    expect(projectFromJSON(projectToJSON(w))).toEqual(w);
  });
  it("the file body carries no shared conditions block", () => {
    const j = JSON.parse(projectToJSON(addObjects(p(), ["o1"])));
    expect(j).toEqual({ version: 2, name: "", objectIds: ["o1"], setupDone: false });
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
  it("rejects: wrong/missing version, non-object, missing objectIds", () => {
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
  it("ignores a legacy shared `conditions` block (the conditions are per-object now) — files still load", () => {
    // A .wcc saved before the per-object move carries a whole `conditions`
    // block (wind / sweeps / mesh / solver, even malformed). It's simply
    // dropped — the object conditions live on each BakeConfig, so there is
    // nothing to validate or migrate (no version bump).
    const j = JSON.parse(good());
    j.conditions = {
      windSpeed: 99,
      turbulenceModel: "kOmegaSSS",
      sweepPhi: { enabled: "on", end: 315, steps: 7 },
    };
    const w = validateProject(j);
    expect(w).not.toBeNull();
    expect(w?.objectIds).toEqual(["o1"]);
    expect(w?.name).toBe("tower");
    expect("conditions" in (w as object)).toBe(false);
  });
});
