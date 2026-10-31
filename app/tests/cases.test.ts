import { describe, expect, it } from "vitest";
import {
  caseFromSidecar,
  caseMode,
  distinctValues,
  filterCases,
  findCase,
  findCaseFor,
  findModeKey,
  parseManifest,
  type CaseEntry,
  type ForcesInfo,
  type Manifest,
  type Sidecar,
} from "../src/data/cases";
import { MESH_QUALITY } from "./fixtures/meshQuality";

// Mirrors the sidecar shape written by scripts/convert_building_cfd.py
// (app_state with the omni:rtwt:app_state: prefix, grid block, optional
// forces block from scripts/postprocess_forces.py).
const FORCES: ForcesInfo = {
  Fd_N: 45123.4,
  Fl_N: 12.5,
  Fside_N: -33.2,
  Ftotal_N: 45123.6,
  F_pressure: null,
  F_viscous: null,
  Cd: 1.128,
  Cl: 0.0003,
  Cs: -0.0008,
  q_Pa: 61.25,
  rho_kgm3: 1.225,
  U_inf_mps: 10.0,
  Aref_m2: 1000.0,
  lRef_m: 50.0,
  CofR: [0, 0, 25],
  dragDir: [0, -1, 0],
  liftDir: [0, 0, 1],
  sideDir: [-1, 0, 0],
  iterations_total: 500,
  iterations_averaged: 50,
  convergence: {
    cd_drift: 0.004,
    residuals: { Ux: 1.2e-6, p: 3.4e-4 },
  },
  momentum_balance: { deficit_N: 43000.0, ratio: 0.953, valid: true },
};

const SIDECAR: Sidecar = {
  prim_path: "/World/Inference",
  requested_outputs: [
    "nvdb_pressure",
    "nvdb_velocity",
    "nvdb_velocity_magnitude",
  ],
  app_state: {
    "omni:rtwt:app_state:mirrors": "On",
    "omni:rtwt:app_state:rims": "Standard",
    "omni:rtwt:app_state:spoiler": "On",
    "omni:rtwt:app_state:velocity": "10",
    "omni:rtwt:app_state:windDirection": "az=270;el=0",
    "omni:rtwt:app_state:windSpeed": "10",
    "omni:rtwt:app_state:terrainType": "Open",
    "omni:rtwt:app_state:buildingConfig": "tower_smooth",
  },
  created: "2026-10-31T00:00:00+00:00",
  grid: {
    origin: [-59.0625, -59.375, 0.78125],
    spacing: [1.875, 1.25, 1.5625],
    dims: [96, 96, 64],
  },
  forces: FORCES,
  mesh_quality: MESH_QUALITY,
};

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
