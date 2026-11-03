// Phase 5 W2: the workbench project model (data/workbenchModel.ts) — the
// ANSYS-style .wcc schema: a named workbench of named groups, each group a
// batch (objectIds refs + one shared BatchConditions). Spec:
// .claude/PHASE-5-WORKBENCH.md §4 (files/archive) + §9 (seam signatures) +
// §2 (the workbench-name-follows-the-first-group rule).
import { describe, expect, it } from "vitest";
import {
  addGroup,
  addObjectsToGroup,
  defaultConditions,
  newWorkbench,
  projectFromJSON,
  projectToJSON,
  removeGroup,
  removeObjectEverywhere,
  renameGroup,
  sanitizeProject,
  setConditions,
  validateProject,
  workbenchName,
  type Group,
  type WorkbenchProject,
} from "../src/data/workbenchModel";

const g = (name: string, objectIds: string[] = [], id = "g" + name): Group => ({
  id,
  name,
  objectIds,
  conditions: defaultConditions(),
});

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

describe("workbenchName — the name follows the FIRST group", () => {
  it("no groups → empty (the header shows the fallback)", () => {
    expect(workbenchName([])).toBe("");
  });
  it("the first group's name, not the second's", () => {
    expect(workbenchName([g("tower"), g("block")])).toBe("tower");
  });
});

describe("renameGroup", () => {
  const p = (): WorkbenchProject => ({ version: 1, name: "tower", groups: [g("tower"), g("block")] });

  it("renaming group 1 renames the workbench", () => {
    const next = renameGroup(p(), "gtower", "mast");
    expect(next.name).toBe("mast");
    expect(next.groups[0]!.name).toBe("mast");
  });
  it("renaming another group does NOT rename the workbench", () => {
    const next = renameGroup(p(), "gblock", "slab");
    expect(next.name).toBe("tower");
    expect(next.groups[1]!.name).toBe("slab");
  });
  it("unknown group id → unchanged", () => {
    expect(renameGroup(p(), "nope", "x")).toEqual(p());
  });
  it("does not mutate the input", () => {
    const before = p();
    renameGroup(before, "gtower", "mast");
    expect(before.name).toBe("tower");
    expect(before.groups[0]!.name).toBe("tower");
  });
});

describe("group list ops", () => {
  it("addGroup appends; removeGroup drops by id", () => {
    let p = newWorkbench();
    p = addGroup(p, g("tower", ["o1"]));
    expect(p.groups).toHaveLength(1);
    p = removeGroup(p, "gtower");
    expect(p.groups).toHaveLength(0);
  });
  it("newWorkbench is empty + unnamed, version 1", () => {
    expect(newWorkbench()).toEqual({ version: 1, name: "", groups: [] });
  });
});

describe("object refs inside groups", () => {
  it("addObjectsToGroup appends, de-duplicating ids already present", () => {
    let p = newWorkbench();
    p = addGroup(p, g("tower", ["o1"]));
    p = addObjectsToGroup(p, "gtower", ["o2", "o1", "o3"]);
    expect(p.groups[0]!.objectIds).toEqual(["o1", "o2", "o3"]);
  });
  it("addObjectsToGroup on an unknown group → unchanged", () => {
    let p = newWorkbench();
    p = addGroup(p, g("tower"));
    expect(addObjectsToGroup(p, "nope", ["o1"])).toEqual(p);
  });
  it("removeObjectEverywhere drops the id from ALL groups (objects are global)", () => {
    let p = newWorkbench();
    p = addGroup(p, g("tower", ["o1", "o2"]));
    p = addGroup(p, g("block", ["o2", "o3"]));
    p = removeObjectEverywhere(p, "o2");
    expect(p.groups[0]!.objectIds).toEqual(["o1"]);
    expect(p.groups[1]!.objectIds).toEqual(["o3"]);
  });
});

describe("sanitizeProject — stale-id cleanup on load / object delete", () => {
  it("drops objectIds that no longer exist in the library", () => {
    let p = newWorkbench();
    p = addGroup(p, g("tower", ["o1", "gone"]));
    p = addGroup(p, g("block", ["gone", "o3"]));
    const next = sanitizeProject(p, ["o1", "o3"]);
    expect(next.groups[0]!.objectIds).toEqual(["o1"]);
    expect(next.groups[1]!.objectIds).toEqual(["o3"]);
  });
  it("does not mutate the input", () => {
    let p = newWorkbench();
    p = addGroup(p, g("tower", ["o1", "gone"]));
    sanitizeProject(p, ["o1"]);
    expect(p.groups[0]!.objectIds).toEqual(["o1", "gone"]);
  });
});

describe("setConditions", () => {
  it("replaces one group's conditions; the others are untouched", () => {
    let p = newWorkbench();
    p = addGroup(p, g("a"));
    p = addGroup(p, g("b"));
    const faster = { ...defaultConditions(), windSpeed: 20 };
    const next = setConditions(p, "ga", faster);
    expect(next.groups[0]!.conditions).toEqual(faster);
    expect(next.groups[1]!.conditions).toEqual(defaultConditions());
  });
});

describe("JSON round-trip (.wcc file body)", () => {
  it("projectToJSON → projectFromJSON is identity", () => {
    let p = newWorkbench();
    p = addGroup(p, g("tower", ["o1", "o2"]));
    p = renameGroup(p, "gtower", "tower");
    expect(projectFromJSON(projectToJSON(p))).toEqual(p);
  });
  it("malformed JSON → null", () => {
    expect(projectFromJSON("{nope")).toBeNull();
  });
});

describe("validateProject — the honest load guard", () => {
  const good = () => {
    let p = newWorkbench();
    p = addGroup(p, g("tower", ["o1"]));
    return projectToJSON(p);
  };

  it("accepts a well-formed project (unknown extra fields are tolerated)", () => {
    const j = JSON.parse(good());
    j.futureField = 42;
    expect(validateProject(j)?.groups).toHaveLength(1);
  });
  it("rejects: wrong/missing version, non-object, missing groups", () => {
    expect(validateProject(null)).toBeNull();
    expect(validateProject(42)).toBeNull();
    let j = JSON.parse(good());
    j.version = 2;
    expect(validateProject(j)).toBeNull();
    j = JSON.parse(good());
    j.version = 1;
    delete j.groups;
    expect(validateProject(j)).toBeNull();
  });
  it("rejects: malformed group entries", () => {
    let j = JSON.parse(good());
    j.groups[0].objectIds = ["o1", 7];
    expect(validateProject(j)).toBeNull();
    j = JSON.parse(good());
    j.groups[0].name = 3;
    expect(validateProject(j)).toBeNull();
  });
  it("rejects: conditions with a bad enum or out-of-range value", () => {
    let j = JSON.parse(good());
    j.groups[0].conditions.turbulenceModel = "kOmegaSSS";
    expect(validateProject(j)).toBeNull();
    j = JSON.parse(good());
    j.groups[0].conditions.windSpeed = 99;
    expect(validateProject(j)).toBeNull();
    j = JSON.parse(good());
    j.groups[0].conditions.iterations = 5;
    expect(validateProject(j)).toBeNull();
  });
  it("rejects: sweep flag not a boolean", () => {
    const j = JSON.parse(good());
    j.groups[0].conditions.sweep.enabled = "on";
    expect(validateProject(j)).toBeNull();
  });
  it("rejects: sweep angles outside the §6 control ranges (0–359 / 1–360 / 1–180)", () => {
    let j = JSON.parse(good());
    j.groups[0].conditions.sweep.startDeg = 360;
    expect(validateProject(j)).toBeNull();
    j = JSON.parse(good());
    j.groups[0].conditions.sweep.endDeg = 0;
    expect(validateProject(j)).toBeNull();
    j = JSON.parse(good());
    j.groups[0].conditions.sweep.stepDeg = 360;
    expect(validateProject(j)).toBeNull();
  });
});
