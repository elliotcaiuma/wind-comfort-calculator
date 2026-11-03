// Phase 5 W2 (re-scoped): the workbench project model (data/workbenchModel.ts)
// — the ANSYS-style .wcc schema, v2 FLAT batch (a named workbench of objectIds +
// one shared BatchConditions; the v1 named-groups schema is rejected). Spec:
// .claude/PHASE-5-WORKBENCH.md §4 (files/archive) + §9 (seam signatures).
import { describe, expect, it } from "vitest";
import {
  addObjects,
  defaultConditions,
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
      sweep: { enabled: false, startDeg: 0, endDeg: 315, stepDeg: 45 },
      domainPreset: "large",
      meshRefinement: "medium",
      boundaryLayer: true,
      turbulenceModel: "kOmegaSST",
      iterations: 500,
    });
  });
});

describe("newWorkbench", () => {
  it("is empty, unnamed, v2, with default conditions", () => {
    expect(newWorkbench()).toEqual({
      version: 2,
      name: "",
      objectIds: [],
      conditions: defaultConditions(),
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
});

describe("setConditions", () => {
  it("replaces the shared conditions", () => {
    const faster = { ...defaultConditions(), windSpeed: 20 };
    expect(setConditions(p(), faster).conditions).toEqual(faster);
  });
});

describe("JSON round-trip (.wcc file body)", () => {
  it("projectToJSON → projectFromJSON is identity", () => {
    let w = addObjects(p(), ["o1", "o2"]);
    w = renameWorkbench(w, "tower");
    expect(projectFromJSON(projectToJSON(w))).toEqual(w);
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
  it("rejects: sweep flag not a boolean", () => {
    const j = JSON.parse(good());
    j.conditions.sweep.enabled = "on";
    expect(validateProject(j)).toBeNull();
  });
  it("rejects: sweep angles outside the §6 control ranges (0–359 / 1–360 / 1–180)", () => {
    const j = JSON.parse(good());
    j.conditions.sweep.startDeg = 360;
    expect(validateProject(j)).toBeNull();
    const j2 = JSON.parse(good());
    j2.conditions.sweep.endDeg = 0;
    expect(validateProject(j2)).toBeNull();
    const j3 = JSON.parse(good());
    j3.conditions.sweep.stepDeg = 360;
    expect(validateProject(j3)).toBeNull();
  });
});
