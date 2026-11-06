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
  cardForObject,
  elevationsOf,
  galleryCards,
  groupKey,
  resolveVariation,
  speedsOf,
  solvedVariations,
  variationOf,
} from "../src/ui/galleryCard";
import { caseFromSidecar, type CaseEntry } from "../src/data/cases";
import type { SolvedJob } from "../src/data/workbenchModel";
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

function objectFixture(over: Partial<UploadedObject> = {}): UploadedObject {
  return {
    id: "obj-1",
    name: "My tower",
    ply: new ArrayBuffer(4096),
    createdAt: Date.parse("2026-11-02T10:00:00Z"),
    ...over,
  };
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
    expect(c.thumb).toEqual({ kind: "baked", url: "meshes/tower_smooth.ply", zOffset: 0 });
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
      kind: "baked",
      url: "meshes/tower_smooth.ply",
      zOffset: 3,
    });
  });
});

describe("cardForObject (uploaded)", () => {
  it("is a view/rename/delete card keyed by the object id, titled by name", () => {
    const c = cardForObject(objectFixture());
    expect(c.kind).toBe("uploaded");
    expect(c.id).toBe("obj-1");
    expect(c.title).toBe("My tower");
    expect(c.actions).toEqual(["view", "rename", "delete"]);
    expect(c.variations).toBeUndefined();
  });
  it("stats the upload date (YYYY-MM-DD) and the PLY size", () => {
    const c = cardForObject(objectFixture());
    expect(c.stats).toContainEqual({ label: "Uploaded", value: "2026-11-02" });
    expect(c.stats).toContainEqual({ label: "Size", value: "4 KB" });
  });
  it("points the thumb at the object's PLY bytes", () => {
    const obj = objectFixture();
    const c = cardForObject(obj);
    expect(c.thumb).toEqual({ kind: "uploaded", ply: obj.ply });
  });
});

describe("galleryCards (grouping + order)", () => {
  const mkObj = (id: string, createdAt: number): UploadedObject => ({
    id,
    name: id,
    ply: new ArrayBuffer(16),
    createdAt,
  });
  it("groups cases with different wind into ONE card per object", () => {
    const cards = galleryCards(
      [caseAt(5, 0), caseAt(5, 90), caseAt(10, 0)],
      []
    );
    expect(cards).toHaveLength(1);
    expect(cards[0]!.id).toBe("tower_smooth_0");
    expect(cards[0]!.variations).toHaveLength(3);
  });
  it("lists baked objects first, then uploads newest-first", () => {
    const objects = [mkObj("b", 1000), mkObj("a", 3000), mkObj("c", 2000)];
    const ids = galleryCards([BAKED], objects).map((c) => c.id);
    expect(ids).toEqual(["tower_smooth_0", "a", "c", "b"]);
  });
  it("orders multiple objects by their group key", () => {
    const lowrise = caseFromSidecar({
      ...SIDECAR,
      app_state: {
        ...SIDECAR.app_state,
        "omni:rtwt:app_state:buildingConfig": "lowrise_smooth",
      },
    });
    const ids = galleryCards([lowrise, BAKED], []).map((c) => c.id);
    expect(ids).toEqual(["lowrise_smooth_0", "tower_smooth_0"]);
  });
  it("does not mutate the objects argument", () => {
    const objects = [mkObj("b", 1000), mkObj("a", 3000)];
    galleryCards([], objects);
    expect(objects.map((o) => o.id)).toEqual(["b", "a"]);
  });
  it("is empty when there are no cases and no uploads", () => {
    expect(galleryCards([], [])).toEqual([]);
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
