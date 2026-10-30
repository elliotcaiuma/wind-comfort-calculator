import { describe, expect, it } from "vitest";
import {
  caseFromSidecar,
  findCase,
  parseManifest,
  type CaseEntry,
  type ForcesInfo,
  type Sidecar,
} from "../src/data/cases";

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
  theta_deg: 270.0,
  phi_deg: 0.0,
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
