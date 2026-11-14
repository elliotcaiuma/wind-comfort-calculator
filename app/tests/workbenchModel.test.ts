// Phase 5 W2 (re-scoped): the workbench project model (data/workbenchModel.ts)
// — the ANSYS-style .wcc schema, v2 FLAT batch: a named workbench of objectIds
// only (the conditions are PER OBJECT, on each object's own BakeConfig — the
// .wcc no longer stores a shared condition set; a legacy file's `conditions`
// block is dropped on load, leniently, no version bump). The v1 named-groups
// schema is rejected. Spec: .claude/WORKBENCH-REQUIREMENTS.md §2/§5.
import { describe, expect, it } from "vitest";
import {
  addObjects,
  addResults,
  busyJobText,
  cardGates,
  comboKey,
  isDefaultProject,
  latestDoneKey,
  markSetupDone,
  newWorkbench,
  parseFileBody,
  projectFromJSON,
  projectToJSON,
  projectToFile,
  removeResults,
  removeObject,
  renameWorkbench,
  sanitizeProject,
  validateProject,
  type SolvedJob,
  type WorkbenchProject,
} from "../src/data/workbenchModel";
import { FLUID_PRESETS, defaultBakeConfig } from "../src/data/bakeConfig";

const p = (): WorkbenchProject => newWorkbench();

/** The SolvedJob test fixture (one done job) — module scope: the results,
 *  portable-file and latestDoneKey describes all build on it. */
const rec = (over: Partial<SolvedJob> = {}): SolvedJob => ({
  objectId: "o1",
  speed: 12,
  thetaDeg: 90,
  phiDeg: 0,
  status: "done",
  cd: 3.42,
  resultKey: "abc123def4567890",
  error: null,
  at: 1000,
  ...over,
});

describe("newWorkbench", () => {
  it("is empty, unnamed, v2, walkthrough not done (no shared conditions)", () => {
    expect(newWorkbench()).toEqual({
      version: 2,
      name: "",
      objectIds: [],
      setupDone: false,
      results: [],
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
  it("the file body carries no shared conditions block, and an empty results list is OMITTED (byte-identical to a pre-results file — the saved-state can't go stale)", () => {
    const j = JSON.parse(projectToJSON(addObjects(p(), ["o1"])));
    expect(j).toEqual({ version: 2, name: "", objectIds: ["o1"], setupDone: false });
    expect("results" in j).toBe(false);
  });
  it("a non-empty results list IS written to the body", () => {
    const j = JSON.parse(
      projectToJSON(
        addResults(addObjects(p(), ["o1"]), [
          { objectId: "o1", speed: 12, thetaDeg: 90, phiDeg: 0, status: "done", cd: 3.4, resultKey: "k", error: null, at: 1 },
        ])
      )
    );
    expect(j.results).toHaveLength(1);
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

describe("results (finished solve jobs — saved into the workbench; SOLVING-REQUIREMENTS §6)", () => {
  it("addResults appends a finished job's record", () => {
    const w = addResults(p(), [rec()]);
    expect(w.results).toEqual([rec()]);
  });

  it("addResults with no records → the same project (idempotent no-op)", () => {
    const base = p();
    expect(addResults(base, [])).toBe(base);
  });

  it("re-adding the SAME record reference is a no-op (same project back)", () => {
    const r = rec();
    const w1 = addResults(p(), [r]);
    expect(addResults(w1, [r])).toBe(w1);
  });

  it("re-solving the same (object, speed, θ, φ) SUPERSEDES — no duplicate rows", () => {
    let w = addResults(p(), [rec()]);
    w = addResults(w, [rec({ cd: 3.1, at: 2000 })]);
    expect(w.results).toHaveLength(1);
    expect(w.results[0]!).toEqual(rec({ cd: 3.1, at: 2000 }));
  });

  it("a FAILED re-solve KEEPS the stored DONE record (a crash is not a value — §7.4)", () => {
    const base = addResults(p(), [rec()]); // done, Cd 3.0
    const w = addResults(base, [rec({ status: "failed", cd: null, resultKey: null, error: "simpleFoam FPE", at: 2000 })]);
    expect(w).toBe(base); // nothing replaced — the same project comes back
    expect(w.results[0]!).toEqual(rec()); // the done record + its Cd survive
  });

  it("a successful re-solve replaces a stored FAILED record (a retry that works wins)", () => {
    const w = addResults(
      addResults(p(), [rec({ status: "failed", cd: null, resultKey: null, error: "boom" })]),
      [rec()]
    );
    expect(w.results).toEqual([rec()]);
  });

  it("a failed re-solve of a stored FAILED record updates it (newest failure text)", () => {
    const w = addResults(
      addResults(p(), [rec({ status: "failed", cd: null, resultKey: null, error: "boom" })]),
      [rec({ status: "failed", cd: null, resultKey: null, error: "boom again", at: 2000 })]
    );
    expect(w.results).toEqual([rec({ status: "failed", cd: null, resultKey: null, error: "boom again", at: 2000 })]);
  });

  it("a failed FIRST solve is still recorded (there is no done record to keep)", () => {
    const w = addResults(p(), [rec({ status: "failed", cd: null, resultKey: null, error: "boom" })]);
    expect(w.results).toHaveLength(1);
  });

  it("the combo identity includes the fluid — a different ρ/μ is a different combo (same wind)", () => {
    const air = rec();
    const water = rec({ fluid: FLUID_PRESETS.water, resultKey: "w1", at: 2000 });
    expect(comboKey(air)).not.toBe(comboKey(water));
    // an explicit-air record keys the same as a legacy record with no fluid field
    expect(comboKey(air)).toBe(comboKey(rec({ fluid: FLUID_PRESETS.air })));
    // a water solve APPENDS beside the stored air record (no supersede)…
    const w = addResults(addResults(p(), [air]), [water]);
    expect(w.results).toHaveLength(2);
    // …and a fresh air re-solve still supersedes the stored air record in place
    const w2 = addResults(w, [rec({ cd: 3.1, at: 3000 })]);
    expect(w2.results).toHaveLength(2);
    expect(w2.results[0]!).toEqual(rec({ cd: 3.1, at: 3000 }));
  });

  it("removeResults drops the stored record(s) of one combo (the SOLVING row's Delete)", () => {
    const air = rec();
    const water = rec({ fluid: FLUID_PRESETS.water, resultKey: "w1", at: 2000 });
    const w = addResults(addResults(p(), [air]), [water]);
    const w2 = removeResults(w, comboKey(air));
    expect(w2.results).toEqual([water]); // the sibling combo survives
    expect(w2).not.toBe(w); // a new project, the old one untouched
  });

  it("removeResults is idempotent: an unknown combo returns the same project", () => {
    const base = addResults(p(), [rec()]);
    expect(removeResults(base, "no-such-combo")).toBe(base);
    const empty = p();
    expect(removeResults(empty, comboKey(rec()))).toBe(empty);
  });

  it("removeResults drops a record WITH its convergence series — the history dies with the result", () => {
    const series = [{ iter: 1, residuals: { U: 0.4, p: 0.1, k: 0.3, omega: 1.0 } }];
    const w = addResults(p(), [rec({ series })]);
    const w2 = removeResults(w, comboKey(rec()));
    expect(w2.results).toHaveLength(0);
  });

  it("a record's fluid round-trips the .wcc body; a malformed one drops to absent (lenient)", () => {
    const w = addResults(addObjects(p(), ["o1"]), [rec({ fluid: FLUID_PRESETS.water })]);
    expect(projectFromJSON(projectToJSON(w))?.results[0]?.fluid).toEqual(FLUID_PRESETS.water);
    const body = JSON.parse(projectToJSON(w)) as { results: Record<string, unknown>[] };
    body.results[0]!.fluid = { density: "x", viscosity: 1 };
    expect(projectFromJSON(JSON.stringify(body))?.results[0]?.fluid).toBeUndefined();
  });

  it("a record WITHOUT a fluid serializes without the field (old records stay byte-stable)", () => {
    const w = addResults(addObjects(p(), ["o1"]), [rec()]);
    expect(projectToJSON(w)).not.toContain('"fluid"');
  });

  it("round-trips a record WITH its convergence series (the post-run plot data — §3.9a)", () => {
    const series = [
      { iter: 1, residuals: { U: 0.42, p: 0.1, k: 0.3, omega: 1.2 } },
      { iter: 2, residuals: { U: 0.2, p: 0.05, k: 0.1, omega: 0.8 }, cd: 0.581 },
    ];
    const w = addResults(addObjects(p(), ["o1"]), [rec({ series })]);
    expect(projectFromJSON(projectToJSON(w))?.results[0]?.series).toEqual(series);
  });

  it("a record WITHOUT a series serializes without the field (old records stay byte-stable)", () => {
    const w = addResults(addObjects(p(), ["o1"]), [rec()]);
    expect(projectToJSON(w)).not.toContain('"series"');
  });

  it("drops malformed series points on load (lenient); an empty series loads as absent", () => {
    const mk = (results: unknown): unknown => ({
      version: 2,
      name: "w",
      objectIds: ["o1"],
      setupDone: true,
      results: [rec({ series: results as SolvedJob["series"] })],
    });
    const w = validateProject(mk([
      { iter: 1, residuals: { U: 0.4, bogus: 9 } }, // unknown key dropped, point kept
      { iter: "x", residuals: { U: 1 } }, // bad iter → point dropped
      { iter: 2, residuals: { U: "nope" } }, // no finite residual → dataless, dropped
      "nope",
    ]));
    expect(w?.results[0]?.series).toEqual([{ iter: 1, residuals: { U: 0.4 } }]);
    expect(validateProject(mk([]))?.results[0]?.series).toBeUndefined();
    expect(validateProject(mk("nope"))?.results[0]?.series).toBeUndefined();
  });

  it("round-trips a failed record's stage (the reload re-classifies the same as live); a missing stage loads absent", () => {
    const w = addResults(addObjects(p(), ["o1"]), [
      rec({ status: "failed", cd: null, resultKey: null, error: "exited on signal 8 (Floating point exception)", stage: "solving" }),
    ]);
    expect(projectFromJSON(projectToJSON(w))?.results[0]?.stage).toBe("solving");
    expect(projectFromJSON(projectToJSON(addResults(addObjects(p(), ["o1"]), [rec()])))?.results[0]?.stage).toBeUndefined();
  });

  it("each swept combo is a separate record (any one of speed/θ/φ differs); other objects are independent", () => {
    let w = addResults(p(), [rec()]);
    w = addResults(w, [rec({ phiDeg: 45 }), rec({ speed: 15 }), rec({ thetaDeg: 45 }), rec({ objectId: "o2" })]);
    expect(w.results).toHaveLength(5);
    // the supersede is per-combo: o2's φ 0 record does not touch o1's
    w = addResults(w, [rec({ objectId: "o2", phiDeg: 45 })]);
    expect(w.results).toHaveLength(6);
  });

  it("comboKey is the single supersede identity — objectId|speed|θ|φ|ρ|μ, and a JobSpec keys the same way", () => {
    // the format: objectId + the three swept quantities + the fluid phase
    // (density, viscosity) (mesh/domain/iterations are NOT in it —
    // SOLVING-REQUIREMENTS §4.15; the fluid identity was added 2026-11-07)
    expect(comboKey({ objectId: "o1", speed: 12, thetaDeg: 90, phiDeg: 0 })).toBe(
      "o1|12|90|0|1.225|0.000018" // no fluid → the standard-air key
    );
    // any one of the four fields changing gives a different key — the same
    // values a JobSpec carries, so the scene's live rows and the stored
    // records share one key (addResults supersedes by it)
    const base = rec();
    expect(comboKey(base)).not.toBe(comboKey(rec({ speed: 15 })));
    expect(comboKey(base)).not.toBe(comboKey(rec({ thetaDeg: 45 })));
    expect(comboKey(base)).not.toBe(comboKey(rec({ phiDeg: 45 })));
    expect(comboKey(base)).not.toBe(comboKey(rec({ objectId: "o2" })));
    const spec = { objectId: "o1", objectName: "Tower", speed: 12, thetaDeg: 90, phiDeg: 0 };
    expect(comboKey(spec)).toBe(comboKey(base));
  });

  it("does not mutate the input", () => {
    const base = addResults(p(), [rec()]);
    const w = addResults(base, [rec({ phiDeg: 45 })]);
    expect(base.results).toHaveLength(1);
    expect(w.results).toHaveLength(2);
  });

  it("removeObject drops that object's records (other objects' survive)", () => {
    const w = removeObject(addResults(addObjects(p(), ["o1", "o2"]), [rec(), rec({ objectId: "o2" })]), "o1");
    expect(w.results).toEqual([rec({ objectId: "o2" })]);
  });

  it("sanitizeProject drops records for ids missing from the library", () => {
    const w = sanitizeProject(addResults(addObjects(p(), ["o1", "o2"]), [rec(), rec({ objectId: "o2" })]), ["o1"]);
    expect(w.results).toEqual([rec()]);
  });

  it("round-trips through the .wcc JSON (done AND failed records)", () => {
    const failed: SolvedJob = rec({ phiDeg: 45, status: "failed", cd: null, resultKey: null, error: "simpleFoam exited 1" });
    const w = addResults(addObjects(p(), ["o1"]), [rec(), failed]);
    expect(projectFromJSON(projectToJSON(w))).toEqual(w);
  });

  it("a file WITHOUT a results field loads as [] (lenient — no version bump)", () => {
    const w = projectFromJSON(JSON.stringify({ version: 2, name: "w", objectIds: ["o1"], setupDone: true }));
    expect(w?.results).toEqual([]);
  });

  it("drops malformed records on load, keeps the valid ones (lenient, not a reject)", () => {
    const j = {
      version: 2,
      name: "w",
      objectIds: [],
      setupDone: false,
      results: [rec(), { objectId: 42 }, { objectId: "o1", speed: "fast" }, { objectId: "o1", status: "maybe" }, "nope", null],
    };
    expect(validateProject(j)?.results).toEqual([rec()]);
  });

  it("a non-array results is treated as [] (lenient, not a reject)", () => {
    const j = { version: 2, name: "w", objectIds: [], setupDone: false, results: "nope" };
    expect(validateProject(j)?.results).toEqual([]);
  });

  it("results make a workbench not-the-default (the New guard warns on leaving it)", () => {
    expect(isDefaultProject(p())).toBe(true);
    expect(isDefaultProject(addResults(p(), [rec()]))).toBe(false);
  });
});

// ---- portable .wcc: embedded objects + solved fields ----
describe("portable .wcc file body (embedded objects + fields)", () => {
  const project = (): WorkbenchProject =>
    addResults(addObjects(p(), ["o1", "o2"]), [rec(), rec({ objectId: "o2", resultKey: "fed432cba0987654" })]);

  it("an empty embed yields a file body byte-identical to the slim projectToJSON (and returns the slim body)", () => {
    const w = project();
    const { file, slim } = projectToFile(w, {}, {});
    expect(file).toBe(projectToJSON(w));
    expect(slim).toBe(projectToJSON(w));
  });

  it("embeds objects + fields as base64 maps when present", () => {
    const w = project();
    const { file: body } = projectToFile(
      w,
      { o1: { name: "Tower", ply: "BASE64PLY" } },
      { abc123def4567890: { npz: "BASE64NPZ", sidecar: '{"prim_path":"/World/Inference"}' } }
    );
    const j = JSON.parse(body);
    // the project fields are all present (the slim body is a subset)
    expect(j.name).toBe(w.name);
    expect(j.objectIds).toEqual(["o1", "o2"]);
    expect(j.results).toHaveLength(2);
    expect(j.objects).toEqual({ o1: { name: "Tower", ply: "BASE64PLY" } });
    expect(j.fields).toEqual({ abc123def4567890: { npz: "BASE64NPZ", sidecar: '{"prim_path":"/World/Inference"}' } });
  });

  it("parseFileBody round-trips the project + both embedded maps", () => {
    const w = project();
    const objects = { o1: { name: "Tower", ply: "A" }, o2: { name: "Bridge", ply: "B" } };
    const fields = { k1: { npz: "N", sidecar: "S1" }, k2: { npz: "M", sidecar: "S2" } };
    const parsed = parseFileBody(projectToFile(w, objects, fields).file);
    expect(parsed).not.toBeNull();
    expect(parsed!.project).toEqual(w);
    expect(parsed!.objects).toEqual(objects);
    expect(parsed!.fields).toEqual(fields);
  });

  it("a slim (pre-portable) file loads with empty embeds, project intact", () => {
    const w = project();
    const parsed = parseFileBody(projectToJSON(w));
    expect(parsed).not.toBeNull();
    expect(parsed!.project).toEqual(w);
    expect(parsed!.objects).toEqual({});
    expect(parsed!.fields).toEqual({});
  });

  it("a non-project body still rejects (null), with or without embeds", () => {
    expect(parseFileBody("not json")).toBeNull();
    expect(parseFileBody(JSON.stringify({ version: 1, name: "x", objects: {} }))).toBeNull();
    expect(parseFileBody(JSON.stringify({ name: "x", objectIds: [], fields: {} }))).toBeNull();
  });

  it("embeds + round-trips each object's placement config (the receiver places the mesh as solved)", () => {
    const w = project();
    const cfg = { ...defaultBakeConfig("o1", 42, 1000), scale: 0.001, ground: false, floatHeight: 3 };
    const parsed = parseFileBody(projectToFile(w, { o1: { name: "Tower", ply: "A", config: cfg } }, {}).file);
    expect(parsed!.objects.o1!.config).toEqual(cfg);
  });

  it("a malformed embedded config degrades field-by-field to defaults (lenient, never rejects)", () => {
    const w = p();
    const { file: body } = projectToFile(w, { o1: { name: "T", ply: "A" } }, {});
    const j = JSON.parse(body);
    j.objects = {
      o1: { name: "T", ply: "A", config: { scale: "big", ground: false, flip: { x: 1, y: "nope", z: 0 } } },
      o2: { name: "U", ply: "B", config: 42 }, // not an object → no config at all
    };
    const parsed = parseFileBody(JSON.stringify(j));
    const c1 = parsed!.objects.o1!.config;
    expect(c1).toBeDefined();
    expect(c1!.scale).toBe(1); // invalid field → the default
    expect(c1!.ground).toBe(false); // valid field → kept
    expect(c1!.flip).toEqual({ x: 0, y: 0, z: 0 }); // one bad axis → the whole flip defaults (identity)
    expect(parsed!.objects.o2!.config).toBeUndefined(); // non-object config → absent (defaults on open)
  });

  it("drops malformed embedded entries, keeps valid ones (lenient)", () => {
    const w = p();
    const { file: body } = projectToFile(w, { o1: { name: "T", ply: "A" } }, {});
    const j = JSON.parse(body);
    j.objects = { o1: { name: "T", ply: "A" }, bad: { ply: "no-name" }, worse: 42, str: "s" };
    j.fields = { ok: { npz: "N", sidecar: "S" }, noNpz: { sidecar: "S" }, num: 7 };
    const parsed = parseFileBody(JSON.stringify(j));
    expect(parsed!.objects).toEqual({ o1: { name: "T", ply: "A" } });
    expect(parsed!.fields).toEqual({ ok: { npz: "N", sidecar: "S" } });
  });
});

describe("latestDoneKey (newest done result — the solved-mode object switcher)", () => {
  it("returns null when there is no done result", () => {
    expect(latestDoneKey([])).toBeNull();
    expect(latestDoneKey([rec({ status: "failed", resultKey: null })])).toBeNull();
    expect(latestDoneKey([rec({ resultKey: null })])).toBeNull(); // done but never converted
  });

  it("returns the single done result's key", () => {
    expect(latestDoneKey([rec()])).toBe("abc123def4567890");
  });

  it("returns the NEWEST done result's key (by at), ignoring failed + unconverted", () => {
    const jobs = [
      rec({ at: 1000, resultKey: "old" }),
      rec({ at: 3000, resultKey: "newest" }),
      rec({ at: 2000, resultKey: "mid" }),
      rec({ at: 9999, status: "failed", resultKey: null }), // failed, ignored
    ];
    expect(latestDoneKey(jobs)).toBe("newest");
  });
});

// Phase 7 S4 busy-report: the one-line identity of the job holding the solver's
// single slot (the 409 `active` field) — the SETUP mesh status and the
// solve-row failure both describe the busy job through busyJobText, so the two
// can't drift. The clock is host-local, so the tests pin the FORMAT by
// composing the same time call into the expectation.
describe("busyJobText (S4 busy-report)", () => {
  const created = 1_763_000_000_000;
  const since = new Date(created).toLocaleTimeString("en-GB", { hour12: false });

  it("names a workbench solve with the terminate-or-wait hint", () => {
    expect(
      busyJobText({ jobId: "j1", stage: "solving", mode: "solve", created }, "wcc-fc-sphere", true)
    ).toBe(
      `a solve for wcc-fc-sphere (solving, since ${since}) — terminate it, or wait for it to finish`
    );
  });

  it("describes a foreign mesh build (no name) with the honest wait hint", () => {
    expect(busyJobText({ jobId: "j2", stage: "meshing", mode: "mesh", created }, null, false)).toBe(
      `a mesh build (building a mesh, since ${since}) — it isn't in this workbench, so wait for it to finish`
    );
  });

  it("spells the reusing stage as a cache copy, not a rebuild", () => {
    expect(
      busyJobText({ jobId: "j3", stage: "reusing", mode: "solve", created }, "tower", true)
    ).toBe(`a solve for tower (reusing a cached mesh, since ${since}) — terminate it, or wait for it to finish`);
  });
});
