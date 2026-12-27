// The shared baked-case sidecar fixture (Phase 3, P3.5). Mirrors the sidecar
// shape written by scripts/convert_building_cfd.py (app_state with the
// omni:rtwt:app_state: prefix, grid block, optional forces block from
// scripts/postprocess_forces.py). Promoted out of cases.test.ts so both the
// cases tests and the gallery-card tests derive entries from the SAME real
// sidecar — one source of truth for the golden 16-char key dc799526c5707992.
import type { ForcesInfo, Sidecar } from "../../src/data/cases";
import { MESH_QUALITY } from "./meshQuality";

export const FORCES: ForcesInfo = {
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
    // the converter's real shape: per-equation {start, final, min}
    residuals: {
      Ux: { start: 2.4e-4, final: 1.2e-6, min: 1.1e-6 },
      p: { start: 8.7e-4, final: 3.4e-4, min: 3.1e-4 },
    },
  },
  momentum_balance: { deficit_N: 43000.0, ratio: 0.953, valid: true },
};

export const SIDECAR: Sidecar = {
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
