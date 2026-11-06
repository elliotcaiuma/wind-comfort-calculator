import { describe, expect, it } from "vitest";
import {
  caseFromSidecar,
  caseMode,
  distinctValues,
  elFromThetaDeg,
  filterCases,
  findCase,
  findCaseFor,
  findModeKey,
  parseManifest,
  parseSidecar,
  thetaDeg,
  windThetaPhi,
  type CaseEntry,
  type Manifest,
} from "../src/data/cases";
import { MESH_QUALITY } from "./fixtures/meshQuality";
import { FORCES, SIDECAR } from "./fixtures/sidecar";

describe("caseFromSidecar", () => {
  const c = caseFromSidecar(SIDECAR);

  it("recomputes the key from app_state (golden vector)", () => {
    expect(c.key).toBe("dc799526c5707992");
  });

  it("decodes building, facade, speed, az, el", () => {
    expect(c.building).toBe("tower");
    expect(c.facade).toBe("smooth");
    expect(c.speed).toBe(10);
    expect(c.az).toBe(270);
    expect(c.el).toBe(0);
  });

  it("carries grid and forces through", () => {
    expect(c.grid).toEqual(SIDECAR.grid);
    expect(c.forces?.Cd).toBe(1.128);
    expect(c.forces?.CofR).toEqual([0, 0, 25]);
  });

  it("carries the mesh_quality block through", () => {
    expect(c.mesh_quality).toEqual(MESH_QUALITY);
    expect(c.mesh_quality?.cells).toBe(506009);
    expect(c.mesh_quality?.mesh_ok).toBe(true);
  });
});

describe("caseFromSidecar: without a mesh_quality block", () => {
  it("leaves mesh_quality undefined (older sidecars)", () => {
    const c = caseFromSidecar({ ...SIDECAR, mesh_quality: undefined });
    expect(c.mesh_quality).toBeUndefined();
  });
});

describe("parseSidecar + caseFromSidecar (a solved uploaded-geometry sidecar)", () => {
  // A live Phase 3B result sidecar: buildingConfig = "uploaded_<uuid>", a
  // non-zero floatHeight present only because the object floats. The uuid is
  // hyphen-separated so `split("_")` yields exactly ["uploaded", "<uuid>"].
  const uploaded: Record<string, unknown> = {
    prim_path: "/World/Inference",
    requested_outputs: ["nvdb_pressure", "nvdb_velocity", "nvdb_velocity_magnitude"],
    app_state: {
      "omni:rtwt:app_state:mirrors": "On",
      "omni:rtwt:app_state:rims": "Standard",
      "omni:rtwt:app_state:spoiler": "On",
      "omni:rtwt:app_state:velocity": "12",
      "omni:rtwt:app_state:windDirection": "az=45;el=0",
      "omni:rtwt:app_state:windSpeed": "12",
      "omni:rtwt:app_state:terrainType": "Open",
      "omni:rtwt:app_state:buildingConfig": "uploaded_0c6f9a2e-4b1d-4a5e-8f3c-1234567890ab",
      "omni:rtwt:app_state:floatHeight": "15",
    },
    created: "2026-11-03T00:00:00+00:00",
    grid: {
      origin: [-59.0625, -59.375, 0.78125],
      spacing: [1.875, 1.25, 1.5625],
      dims: [96, 96, 64],
    },
  };

  it("parseSidecar round-trips a sidecar with a grid", () => {
    const s = parseSidecar(JSON.stringify(uploaded));
    expect(s.grid.dims).toEqual([96, 96, 64]);
    expect(s.app_state["omni:rtwt:app_state:buildingConfig"]).toBe(
      "uploaded_0c6f9a2e-4b1d-4a5e-8f3c-1234567890ab"
    );
  });

  it("parseSidecar rejects a sidecar without a grid", () => {
    expect(() => parseSidecar(JSON.stringify({ prim_path: "/x", app_state: {} }))).toThrow(
      /missing grid/
    );
  });

  it("caseFromSidecar decodes building=\"uploaded\", facade=<uuid>, floatHeight", () => {
    const c = caseFromSidecar(parseSidecar(JSON.stringify(uploaded)));
    expect(c.building).toBe("uploaded");
    expect(c.facade).toBe("0c6f9a2e-4b1d-4a5e-8f3c-1234567890ab");
    expect(c.speed).toBe(12);
    expect(c.az).toBe(45);
    expect(c.el).toBe(0);
    expect(c.floatHeight).toBe(15);
  });

  it("floatHeight is absent when the object is on the ground", () => {
    const appState = { ...(uploaded.app_state as Record<string, string>) };
    delete appState["omni:rtwt:app_state:floatHeight"];
    const grounded = { ...uploaded, app_state: appState };
    const c = caseFromSidecar(parseSidecar(JSON.stringify(grounded)));
    expect(c.floatHeight).toBeUndefined();
  });
});

describe("parseManifest + findCase", () => {
  const manifest = parseManifest(
    JSON.stringify({
      cases: [
        {
          key: "dc799526c5707992",
          building: "tower",
          facade: "smooth",
          speed: 10,
          az: 270,
          el: 0,
          grid: SIDECAR.grid,
          forces: FORCES,
        },
        {
          key: "bb61cac4dd209151",
          building: "tower",
          facade: "smooth",
          speed: 10,
          az: 270,
          el: 45,
          grid: SIDECAR.grid,
        },
      ],
    })
  );

  it("parses all entries", () => {
    expect(manifest.cases).toHaveLength(2);
    expect(manifest.cases[0]!.forces).toBeDefined();
    expect(manifest.cases[1]!.forces).toBeUndefined();
  });

  it("finds a case by (building, facade, speed, az, el)", () => {
    const c = findCase(manifest, {
      building: "tower",
      facade: "smooth",
      speed: 10,
      az: 270,
      el: 45,
    });
    expect(c?.key).toBe("bb61cac4dd209151");
  });

  it("returns undefined for an unknown combo", () => {
    expect(
      findCase(manifest, {
        building: "tower",
        facade: "fins",
        speed: 10,
        az: 270,
        el: 0,
      })
    ).toBeUndefined();
  });

  it("matches angles to one decimal (live-run keys)", () => {
    const m2 = parseManifest(
      JSON.stringify({
        cases: [
          {
            key: "k",
            building: "tower",
            facade: "smooth",
            speed: 10,
            az: 269.5,
            el: 0.0,
            grid: SIDECAR.grid,
          } as CaseEntry,
        ],
      })
    );
    const got = findCase(m2, {
      building: "tower",
      facade: "smooth",
      speed: 10,
      az: 269.5,
      el: 0,
    });
    expect(got?.key).toBe("k");
  });
});

describe("caseMode / findModeKey (ground ↔ float pairing)", () => {
  const mk = (over: Partial<CaseEntry>): CaseEntry =>
    ({
      key: "k",
      building: "tower",
      facade: "smooth",
      speed: 10,
      az: 270,
      el: 0,
      grid: SIDECAR.grid,
      ...over,
    }) as CaseEntry;

  const man: Manifest = {
    cases: [
      mk({ key: "ground_key" }),
      mk({ key: "float_key", floatHeight: 15 }),
      // same placement, different angle → NOT a pair
      mk({ key: "el45_key", el: 45 }),
      // different building → NOT a pair
      mk({ key: "block_key", building: "block" }),
    ],
  };

  it("caseMode: >0 floatHeight = float, absent/0 = ground", () => {
    expect(caseMode(mk({}))).toBe("ground");
    expect(caseMode(mk({ floatHeight: 0 }))).toBe("ground");
    expect(caseMode(mk({ floatHeight: 15 }))).toBe("float");
  });

  it("findModeKey returns the paired key for the opposite mode", () => {
    const ground = mk({ key: "ground_key" });
    expect(findModeKey(man, ground, "ground")).toBe("ground_key");
    expect(findModeKey(man, ground, "float")).toBe("float_key");

    const float = mk({ key: "float_key", floatHeight: 15 });
    expect(findModeKey(man, float, "float")).toBe("float_key");
    expect(findModeKey(man, float, "ground")).toBe("ground_key");
  });

  it("findModeKey returns null when no case exists in that mode", () => {
    // el=45 has a ground case (itself) but no float case
    expect(findModeKey(man, mk({ key: "el45_key", el: 45 }), "float")).toBeNull();
    // a different building has its own ground case but no float case
    const block = mk({ key: "block_key", building: "block" });
    expect(findModeKey(man, block, "float")).toBeNull();
  });

  it("a case always pairs with itself for its own mode", () => {
    expect(
      findModeKey(man, mk({ key: "el45_key", el: 45 }), "ground")
    ).toBe("el45_key");
    expect(
      findModeKey(man, mk({ key: "block_key", building: "block" }), "ground")
    ).toBe("block_key");
  });

  it("a tower entry never resolves to a different building's key", () => {
    const tower = mk({ key: "ground_key" });
    // ground → itself (the tower ground key), never the block key
    expect(findModeKey(man, tower, "ground")).toBe("ground_key");
    expect(findModeKey(man, tower, "float")).toBe("float_key");
  });
});

describe("windThetaPhi (θ/φ display conversion)", () => {
  it("θ = 90 − el, φ = az", () => {
    expect(windThetaPhi(0, 0)).toEqual({ thetaDeg: 90, phiDeg: 0 });
    expect(windThetaPhi(270, 0)).toEqual({ thetaDeg: 90, phiDeg: 270 });
    expect(windThetaPhi(0, 45)).toEqual({ thetaDeg: 45, phiDeg: 0 });
    expect(windThetaPhi(0, -45)).toEqual({ thetaDeg: 135, phiDeg: 0 });
  });

  it("thetaDeg is the centralized 90 − el (no hand-rolled copies)", () => {
    expect(thetaDeg(0)).toBe(90);
    expect(thetaDeg(45)).toBe(45);
    expect(thetaDeg(-45)).toBe(135);
    expect(thetaDeg(90)).toBe(0);
  });

  it("elFromThetaDeg is the exact inverse of thetaDeg (the θ-stored → data-el half)", () => {
    expect(elFromThetaDeg(90)).toBe(0);
    expect(elFromThetaDeg(45)).toBe(45);
    expect(elFromThetaDeg(135)).toBe(-45);
    for (const el of [0, 45, -45, 89]) expect(elFromThetaDeg(thetaDeg(el))).toBe(el);
  });
});

describe("grouped selector data layer (P2.4)", () => {
  const grid = SIDECAR.grid;
  const mk = (over: Partial<CaseEntry>): CaseEntry =>
    ({
      key: "k",
      building: "tower",
      facade: "smooth",
      speed: 10,
      az: 0,
      el: 0,
      grid,
      ...over,
    }) as CaseEntry;

  // a small matrix: tower_smooth at 3 speeds x 2 az, a float partner at az 90,
  // and a different building — enough to exercise every cascade level
  const cases: CaseEntry[] = [
    mk({ key: "t_5_0", speed: 5, az: 0 }),
    mk({ key: "t_10_0", speed: 10, az: 0 }),
    mk({ key: "t_15_0", speed: 15, az: 0 }),
    mk({ key: "t_10_90", speed: 10, az: 90 }),
    mk({ key: "t_10_90_float", speed: 10, az: 90, floatHeight: 15 }),
    mk({ key: "b_10_0", building: "block", speed: 10, az: 0 }),
  ];

  it("distinctValues: dedup + ascending (numeric and string)", () => {
    expect(distinctValues(cases, (c) => c.speed)).toEqual([5, 10, 15]);
    expect(distinctValues(cases, (c) => c.az)).toEqual([0, 90]);
    expect(distinctValues(cases, (c) => c.building)).toEqual(["block", "tower"]);
    expect(distinctValues(cases, (c) => c.facade)).toEqual(["smooth"]);
  });

  it("filterCases: unset fields match all, set fields constrain", () => {
    expect(filterCases(cases, {})).toHaveLength(cases.length);
    expect(
      filterCases(cases, { building: "tower" }).map((c) => c.key)
    ).toEqual(["t_5_0", "t_10_0", "t_15_0", "t_10_90", "t_10_90_float"]);
    expect(
      filterCases(cases, {
        building: "tower",
        facade: "smooth",
        speed: 10,
      }).map((c) => c.key)
    ).toEqual(["t_10_0", "t_10_90", "t_10_90_float"]);
    expect(
      filterCases(cases, {
        building: "tower",
        facade: "smooth",
        speed: 10,
        az: 90,
      }).map((c) => c.key)
    ).toEqual(["t_10_90", "t_10_90_float"]);
    expect(
      filterCases(cases, {
        building: "tower",
        facade: "smooth",
        speed: 10,
        az: 90,
        mode: "float",
      }).map((c) => c.key)
    ).toEqual(["t_10_90_float"]);
  });

  it("filterCases constrains by el (wind elevation)", () => {
    const withEl = [mk({ key: "el0" }), mk({ key: "el45", el: 45 })];
    expect(filterCases(withEl, { el: 45 }).map((c) => c.key)).toEqual(["el45"]);
    expect(filterCases(withEl, { el: 0 }).map((c) => c.key)).toEqual(["el0"]);
  });

  it("findCaseFor: resolves the full selection incl. placement mode", () => {
    expect(
      findCaseFor(cases, {
        building: "tower",
        facade: "smooth",
        speed: 10,
        az: 0,
        mode: "ground",
      })?.key
    ).toBe("t_10_0");
    expect(
      findCaseFor(cases, {
        building: "tower",
        facade: "smooth",
        speed: 10,
        az: 90,
        mode: "float",
      })?.key
    ).toBe("t_10_90_float");
    // az 0 has a ground case but no float case -> undefined
    expect(
      findCaseFor(cases, {
        building: "tower",
        facade: "smooth",
        speed: 10,
        az: 0,
        mode: "float",
      })
    ).toBeUndefined();
  });

  it("findCaseFor never crosses into another building", () => {
    expect(
      findCaseFor(cases, {
        building: "block",
        facade: "smooth",
        speed: 10,
        az: 0,
        mode: "ground",
      })?.key
    ).toBe("b_10_0");
  });
});
