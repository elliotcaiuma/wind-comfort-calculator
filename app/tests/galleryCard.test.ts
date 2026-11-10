// P3.5: the unified gallery card (ui/galleryCard.ts) is pure / node-testable —
// one { id, title, kind, stats, actions, variations?, thumb? } shape. A baked
// *object* (building + facade + placement) is ONE card whose solved wind-
// configurations are its `variations` (revealed on hover); an uploaded object is
// the visitor's PLY (view / rename / delete). The actions differ by kind. The
// thin DOM that renders these cards (ui/gallery.ts) is fact-checked on :5174.
import { describe, expect, it } from "vitest";
import {
  azimuthsOf,
  cardForBuildingGroup,
  cardForWorkbench,
  elevationsOf,
  galleryCards,
  groupKey,
  jobRowsOf,
  resolveScrub,
  resolveVariation,
  speedsOf,
  solvedVariations,
  variationOf,
  workbenchCards,
  type WorkbenchCardInput,
} from "../src/ui/galleryCard";
import { caseFromSidecar, type CaseEntry } from "../src/data/cases";
import { FLUID_PRESETS } from "../src/data/bakeConfig";
import type { SolvedJob, WorkbenchProject } from "../src/data/workbenchModel";
import type { UploadedObject } from "../src/data/objectModel";
import { SIDECAR } from "./fixtures/sidecar";

// The baked entry is grounded in the repo's real sidecar fixture (the same one
// cases.test.ts derives its entries from), so the card is exercised against a
// real 16-char key + real az/el/floatHeight shapes — not a hand-invented
// CaseEntry. SIDECAR is tower_smooth @ 10 m/s, azimuth 270°, ground.
const BAKED: CaseEntry = caseFromSidecar(SIDECAR);

/** A baked entry at a given speed / azimuth (same building + facade + ground). */
function caseAt(speed: number, az: number, el = 0): CaseEntry {
  return caseFromSidecar({
    ...SIDECAR,
    app_state: {
      ...SIDECAR.app_state,
      "omni:rtwt:app_state:windSpeed": String(speed),
      "omni:rtwt:app_state:windDirection": `az=${az};el=${el}`,
    },
  });
}

describe("groupKey", () => {
  it("identifies an object by building + facade + placement", () => {
    expect(groupKey(BAKED)).toBe("tower_smooth_0");
    expect(groupKey({ ...BAKED, floatHeight: 3 })).toBe("tower_smooth_3");
  });
});

describe("variationOf", () => {
  it("carries key, wind, voxel count and Cd", () => {
    const v = variationOf(BAKED);
    expect(v.speed).toBe(10);
    expect(v.az).toBe(270);
    expect(v.el).toBe(0);
    expect(v.voxels).toBe(96 * 96 * 64); // 589824
    expect(v.cd).toBe(1.128); // the fixture forces Cd
  });
  it("nulls Cd when the case has no forces block", () => {
    const noForces = caseFromSidecar({ ...SIDECAR, forces: undefined });
    expect(variationOf(noForces).cd).toBeNull();
  });
});

describe("panel option lists + resolution", () => {
  // a small variation matrix: speeds 5 & 10, azimuths 0 & 90, el 0 (+ one el 45)
  const vs = [
    variationOf(caseAt(5, 0)),
    variationOf(caseAt(5, 90)),
    variationOf(caseAt(10, 0)),
    variationOf(caseAt(10, 90)),
    variationOf(caseAt(10, 90, 45)),
  ];

  it("speedsOf lists solved speeds ascending", () => {
    expect(speedsOf(vs)).toEqual([5, 10]);
  });

  it("azimuthsOf cascades on the chosen speed", () => {
    expect(azimuthsOf(vs, 5)).toEqual([0, 90]);
    expect(azimuthsOf(vs, 10)).toEqual([0, 90]);
    expect(azimuthsOf(vs, 15)).toEqual([]); // no 15 m/s cases
  });

  it("elevationsOf cascades on speed + azimuth", () => {
    expect(elevationsOf(vs, 10, 90)).toEqual([0, 45]);
    expect(elevationsOf(vs, 10, 0)).toEqual([0]);
    expect(elevationsOf(vs, 5, 90)).toEqual([0]);
  });

  it("resolveVariation maps a full pick back to a key, else null", () => {
    const hit = resolveVariation(vs, 10, 90, 45);
    expect(hit).not.toBeNull();
    expect(hit!.el).toBe(45);
    expect(resolveVariation(vs, 5, 90, 45)).toBeNull(); // no 5 m/s el 45
    expect(resolveVariation(vs, 15, 0, 0)).toBeNull();
  });
});

describe("resolveScrub (C8 quick-scrub resolution)", () => {
  // Same matrix as above: speeds 5 & 10; az 0 & 90 at both; el 0 everywhere,
  // el 45 only at (speed 10, az 90). Lets us pin each cascade level.
  const vs = [
    variationOf(caseAt(5, 0)),
    variationOf(caseAt(5, 90)),
    variationOf(caseAt(10, 0)),
    variationOf(caseAt(10, 90)),
    variationOf(caseAt(10, 90, 45)),
  ];

  it("keeps the full combo unchanged when no axis is passed and it is solved", () => {
    expect(resolveScrub(vs, { speed: 10, az: 90, el: 45 }, {})).toEqual({
      speed: 10,
      az: 90,
      el: 45,
    });
  });

  it("changing speed keeps az/el that are still solved for the new speed", () => {
    // 5→10, cur az 0 el 0: (10,0) is solved at el 0 → all kept.
    expect(resolveScrub(vs, { speed: 5, az: 0, el: 0 }, { speed: 10 })).toEqual({
      speed: 10,
      az: 0,
      el: 0,
    });
  });

  it("changing speed cascades az→el off the NEW speed (el 45 unsolved at 5)", () => {
    // 10→5, cur az 90 el 45: (5,90) is solved but only at el 0 → az kept, el→0.
    expect(resolveScrub(vs, { speed: 10, az: 90, el: 45 }, { speed: 5 })).toEqual({
      speed: 5,
      az: 90,
      el: 0,
    });
  });

  it("changing az cascades el off the new az (el 45 unsolved at az 0)", () => {
    // cur (10,90,45), az 90→0: (10,0) is solved only at el 0 → el→0, speed kept.
    expect(resolveScrub(vs, { speed: 10, az: 90, el: 45 }, { az: 0 })).toEqual({
      speed: 10,
      az: 0,
      el: 0,
    });
  });

  it("changing el keeps speed + az when the elevation is solved", () => {
    // (10,90,0) → el 45: (10,90) is solved at el 45 → all kept.
    expect(resolveScrub(vs, { speed: 10, az: 90, el: 0 }, { el: 45 })).toEqual({
      speed: 10,
      az: 90,
      el: 45,
    });
  });

  it("an unsolvable requested axis falls back to the first valid value", () => {
    // el 45 at (10,0) isn't solved → el falls to 0.
    expect(resolveScrub(vs, { speed: 10, az: 0, el: 0 }, { el: 45 })).toEqual({
      speed: 10,
      az: 0,
      el: 0,
    });
  });

  it("returns null when there are no variations", () => {
    expect(resolveScrub([], { speed: 5, az: 0, el: 0 }, {})).toBeNull();
  });
});

describe("cardForBuildingGroup (baked)", () => {
  it("is one card per object — actions [] (variations are the open-a-case path)", () => {
    const c = cardForBuildingGroup([BAKED]);
    expect(c.kind).toBe("baked");
    expect(c.id).toBe("tower_smooth_0");
    expect(c.title).toBe("tower smooth");
    expect(c.actions).toEqual([]);
    expect(c.variations).toHaveLength(1);
    expect(c.variations![0]!.key).toBe("dc799526c5707992");
  });
  it("stats the solved-case count and points the thumb at the mesh URL", () => {
    const c = cardForBuildingGroup([BAKED]);
    expect(c.stats).toContainEqual({ label: "Solved", value: "1 cases" });
    expect(c.thumb).toEqual({ url: "meshes/tower_smooth.ply", zOffset: 0 });
  });
  it("sorts variations speed → azimuth → elevation", () => {
    const c = cardForBuildingGroup([caseAt(10, 0), caseAt(5, 90), caseAt(5, 0)]);
    const keyOrder = c.variations!.map((v) => [v.speed, v.az, v.el]);
    expect(keyOrder).toEqual([
      [5, 0, 0],
      [5, 90, 0],
      [10, 0, 0],
    ]);
  });
  it("suffixes the title and the group key for a float case", () => {
    const c = cardForBuildingGroup([{ ...BAKED, floatHeight: 3 }]);
    expect(c.title).toBe("tower smooth (float h=3)");
    expect(c.id).toBe("tower_smooth_3");
    expect(c.thumb).toEqual({
      url: "meshes/tower_smooth.ply",
      zOffset: 3,
    });
  });
});

describe("galleryCards (grouping + order)", () => {
  // A solved workbench card input (one done result) + its library objects.
  const solvedWb = (id: string, at: number, savedAt: number): WorkbenchCardInput => ({
    id,
    name: id,
    savedAt,
    project: {
      version: 2,
      name: id,
      objectIds: ["o1"],
      setupDone: true,
      results: [
        {
          objectId: "o1",
          speed: 10,
          thetaDeg: 90,
          phiDeg: 0,
          status: "done",
          cd: 0.5,
          resultKey: "k",
          error: null,
          at,
        },
      ],
    },
  });
  it("groups cases with different wind into ONE card per object", () => {
    const cards = galleryCards([caseAt(5, 0), caseAt(5, 90), caseAt(10, 0)], [], []);
    expect(cards).toHaveLength(1);
    expect(cards[0]!.id).toBe("tower_smooth_0");
    expect(cards[0]!.variations).toHaveLength(3);
  });
  it("lists baked objects first, then workbench cards", () => {
    const ids = galleryCards([BAKED], [solvedWb("wb", 1, 1)], []).map((c) => c.id);
    expect(ids).toEqual(["tower_smooth_0", "wb"]);
  });
  it("orders multiple objects by their group key", () => {
    const lowrise = caseFromSidecar({
      ...SIDECAR,
      app_state: {
        ...SIDECAR.app_state,
        "omni:rtwt:app_state:buildingConfig": "lowrise_smooth",
      },
    });
    const ids = galleryCards([lowrise, BAKED], [], []).map((c) => c.id);
    expect(ids).toEqual(["lowrise_smooth_0", "tower_smooth_0"]);
  });
  it("gates out unsolved workbenches (no card, ever)", () => {
    const unsolved: WorkbenchCardInput = {
      id: "u",
      name: "u",
      savedAt: 1,
      project: { version: 2, name: "u", objectIds: ["o1"], setupDone: true, results: [] },
    };
    const ids = galleryCards([], [unsolved], []).map((c) => c.id);
    expect(ids).toEqual([]);
  });
  it("is empty when there are no cases and no solved workbench", () => {
    expect(galleryCards([], [], [])).toEqual([]);
  });
});

// ---- solvedVariations — a workbench SolvedJob list → the top-bar cascade ----
// The Viewer's solved-mode selectors reuse the SAME cascade as the gallery
// hover panel (speedsOf/azimuthsOf/elevationsOf/resolveVariation over
// CaseVariation). This mapping is the bridge between the two, and it is where
// the θ/φ convention can silently flip: SolvedJob stores polar θ + azimuth φ,
// CaseVariation stores data az/el with el = 90 − θ.
describe("solvedVariations", () => {
  const job = (over: Partial<SolvedJob> = {}): SolvedJob => ({
    objectId: "o1",
    speed: 10,
    thetaDeg: 90,
    phiDeg: 0,
    status: "done",
    cd: 0.554,
    resultKey: "key-a",
    error: null,
    at: 1,
    ...over,
  });

  it("maps a done job: key + speed + cd, with az = φ and el = 90 − θ", () => {
    const vs = solvedVariations([job()]);
    expect(vs).toEqual([
      { key: "key-a", speed: 10, az: 0, el: 0, cd: 0.554, voxels: 0 },
    ]);
  });

  it("converts an off-axis job (θ 45°, φ 135°) to az 135 / el 45", () => {
    const vs = solvedVariations([
      job({ thetaDeg: 45, phiDeg: 135, resultKey: "key-b" }),
    ]);
    expect(vs[0]).toEqual({
      key: "key-b",
      speed: 10,
      az: 135,
      el: 45,
      cd: 0.554,
      voxels: 0,
    });
  });

  it("drops failed jobs and done jobs without a result key", () => {
    const vs = solvedVariations([
      job({ status: "failed", resultKey: null, error: "FPE" }),
      job({ resultKey: null }),
      job({ resultKey: "key-c" }),
    ]);
    expect(vs).toHaveLength(1);
    expect(vs[0]!.key).toBe("key-c");
  });

  it("keeps input order and is empty for an empty list", () => {
    expect(
      solvedVariations([
        job({ speed: 5, resultKey: "k1" }),
        job({ speed: 10, resultKey: "k2" }),
        job({ speed: 15, resultKey: "k3" }),
      ]).map((v) => v.speed)
    ).toEqual([5, 10, 15]);
    expect(solvedVariations([])).toEqual([]);
  });
});

// ---- workbench cards (.claude/GALLERY-REQUIREMENTS.md) ----
// One card per archived workbench with ≥1 done result; its objects are the
// thumbnail carousel (objectIds order, library-present only) and its done
// results the hover-panel job rows.
describe("workbench cards", () => {
  const wbJob = (over: Partial<SolvedJob> = {}): SolvedJob => ({
    objectId: "o1",
    speed: 10,
    thetaDeg: 90,
    phiDeg: 0,
    status: "done",
    cd: 0.554,
    resultKey: "key-a",
    error: null,
    at: 1,
    ...over,
  });
  const wbProject = (over: Partial<WorkbenchProject> = {}): WorkbenchProject => ({
    version: 2,
    name: "wb",
    objectIds: ["o1", "o2"],
    setupDone: true,
    results: [],
    ...over,
  });
  const wb = (over: Partial<WorkbenchCardInput> = {}): WorkbenchCardInput => ({
    id: "rec-1",
    name: "My workbench",
    savedAt: 1000,
    project: wbProject(),
    ...over,
  });
  const libObject = (id: string, name = id): UploadedObject => ({
    id,
    name,
    ply: new ArrayBuffer(16),
    createdAt: 1,
  });

  describe("jobRowsOf", () => {
    it("keeps done + resultKey only (a failed solve and a never-converted done have no field to open)", () => {
      const rows = jobRowsOf(
        wbProject({
          results: [
            wbJob(),
            wbJob({ status: "failed", resultKey: null, error: "FPE", at: 2 }),
            wbJob({ resultKey: null, at: 3 }),
          ],
        }),
        new Map()
      );
      expect(rows).toHaveLength(1);
      expect(rows[0]!.resultKey).toBe("key-a");
    });
    it("orders by objectIds, then by at (oldest → newest within an object)", () => {
      const rows = jobRowsOf(
        wbProject({
          results: [
            wbJob({ objectId: "o2", at: 5, resultKey: "k-o2a" }),
            wbJob({ objectId: "o1", at: 9, resultKey: "k-o1b" }),
            wbJob({ objectId: "o1", at: 4, resultKey: "k-o1a" }),
          ],
        }),
        new Map()
      );
      expect(rows.map((r) => r.resultKey)).toEqual([
        "k-o1a",
        "k-o1b",
        "k-o2a",
      ]);
    });
    it("names rows from the library and falls back to a truncated id for a deleted object", () => {
      const rows = jobRowsOf(
        wbProject({ results: [wbJob(), wbJob({ objectId: "o2", at: 2 })] }),
        new Map([["o1", libObject("o1", "demo-1")]])
      );
      expect(rows.map((r) => r.objectName)).toEqual([
        "demo-1",
        "o2".slice(0, 8),
      ]);
    });
    it("sorts a result whose object left objectIds after the listed ones", () => {
      const rows = jobRowsOf(
        wbProject({
          objectIds: ["o1"],
          results: [
            wbJob({ objectId: "ogone", at: 1, resultKey: "k-gone" }),
            wbJob({ resultKey: "k-kept" }),
          ],
        }),
        new Map()
      );
      expect(rows.map((r) => r.objectId)).toEqual(["o1", "ogone"]);
    });
    it("carries the record's fluid (the row's tag source); absent stays absent", () => {
      const rows = jobRowsOf(
        wbProject({
          results: [
            wbJob({ resultKey: "k-w", fluid: FLUID_PRESETS.water, at: 2 }),
            wbJob({ resultKey: "k-a", at: 1 }),
          ],
        }),
        new Map()
      );
      // rows sort by `at` ascending within the object: the air row (at 1)
      // first, the water row (at 2) second
      expect(rows.map((r) => r.fluid)).toEqual([undefined, FLUID_PRESETS.water]);
    });
    it("carries the wind config + Cd the row's label shows", () => {
      const [r] = jobRowsOf(
        wbProject({
          results: [wbJob({ speed: 15, thetaDeg: 45, phiDeg: 135, cd: null })],
        }),
        new Map()
      );
      expect(r).toMatchObject({
        objectId: "o1",
        speed: 15,
        thetaDeg: 45,
        phiDeg: 135,
        cd: null,
        resultKey: "key-a",
      });
    });
  });

  describe("cardForWorkbench", () => {
    const lib = [libObject("o1", "demo-1"), libObject("o2", "demo-2")];
    it("is null without a done result (the gate — objects alone earn no card)", () => {
      expect(cardForWorkbench(wb(), lib)).toBeNull();
      expect(
        cardForWorkbench(
          wb({ project: wbProject({ results: [wbJob({ status: "failed", resultKey: null, error: "x" })] }) }),
          lib
        )
      ).toBeNull();
    });
    it("is a workbench card: record id + name, Open + Delete actions", () => {
      const c = cardForWorkbench(
        wb({ project: wbProject({ results: [wbJob()] }) }),
        lib
      );
      expect(c).not.toBeNull();
      expect(c!.id).toBe("rec-1");
      expect(c!.title).toBe("My workbench");
      expect(c!.kind).toBe("workbench");
      expect(c!.actions).toEqual(["open", "delete"]);
      expect(c!.thumb).toBeUndefined();
      expect(c!.variations).toBeUndefined();
    });
    it("stats Objects = library-present, Solved = done count", () => {
      const c = cardForWorkbench(
        wb({
          project: wbProject({
            objectIds: ["o1", "o2", "o-gone"],
            results: [wbJob(), wbJob({ objectId: "o2", at: 2 }), wbJob({ status: "failed", resultKey: null, error: "x", at: 3 })],
          }),
        }),
        lib
      );
      expect(c!.stats).toContainEqual({ label: "Objects", value: "2" });
      expect(c!.stats).toContainEqual({ label: "Solved", value: "2" });
    });
    it("carousel = the library-present objects in objectIds order (a deleted one is skipped)", () => {
      const c = cardForWorkbench(
        wb({ project: wbProject({ objectIds: ["o2", "o-gone", "o1"], results: [wbJob()] }) }),
        lib
      );
      expect(c!.carousel!.map((o) => o.id)).toEqual(["o2", "o1"]);
    });
    it("lists its job rows on the card", () => {
      const c = cardForWorkbench(
        wb({ project: wbProject({ results: [wbJob()] }) }),
        lib
      );
      expect(c!.jobRows).toHaveLength(1);
      expect(c!.jobRows![0]!.objectName).toBe("demo-1");
    });
  });

  describe("workbenchCards (gating + order)", () => {
    const solvedAt = (id: string, at: number, savedAt: number): WorkbenchCardInput =>
      wb({ id, savedAt, project: wbProject({ results: [wbJob({ at })] }) });
    it("drops workbenches without a done result", () => {
      const cards = workbenchCards(
        [solvedAt("a", 1, 1), wb({ id: "unsolved" })],
        []
      );
      expect(cards.map((c) => c.id)).toEqual(["a"]);
    });
    it("orders most-recently-solved first (newest done at, descending)", () => {
      const cards = workbenchCards(
        [solvedAt("old", 10, 900), solvedAt("new", 90, 100)],
        []
      );
      expect(cards.map((c) => c.id)).toEqual(["new", "old"]);
    });
    it("ties on the newest done by savedAt, descending", () => {
      const cards = workbenchCards(
        [solvedAt("a", 5, 10), solvedAt("b", 5, 20)],
        []
      );
      expect(cards.map((c) => c.id)).toEqual(["b", "a"]);
    });
    it("does not mutate its inputs", () => {
      const wbs = [solvedAt("a", 1, 1), solvedAt("b", 2, 2)];
      workbenchCards(wbs, []);
      expect(wbs.map((w) => w.id)).toEqual(["a", "b"]);
    });
  });
});
