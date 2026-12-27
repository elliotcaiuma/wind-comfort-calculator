// The report content model (report/reportContent.ts) — the pure core of the
// Viewer's ⤓ Report / ⤓ Data exports. The main fixture mirrors the real cube
// sidecar (44114ac26e30dddc.json, a free-air 1 m cube at 1 m/s, az=0 el=0) so
// the section build is checked against the exact shape of a real result; the
// rest is the degradation contract: every section/row omits itself when its
// data is absent — the report never invents a number, and never throws.
import { describe, expect, it } from "vitest";
import { caseFromSidecar, type GridInfo, type Sidecar } from "../src/data/cases";
import { defaultBakeConfig, FLUID_PRESETS } from "../src/data/bakeConfig";
import type { CaseNpz } from "../src/data/npz";
import type { SolvedJob } from "../src/data/workbenchModel";
import {
  dataFileName,
  dataReadme,
  fieldStats,
  reportFileName,
  reportSections,
  sanitizeFileName,
  SOLVER_NU,
  type ObjectRef,
  type ReportInput,
} from "../src/report/reportContent";

// ── the fixture: the real cube sidecar (44114ac26e30dddc) ──────────────────

const CUBE_SIDECAR: Sidecar = {
  prim_path: "/World/Inference",
  requested_outputs: [
    "nvdb_pressure",
    "nvdb_velocity",
    "nvdb_velocity_magnitude",
    "nvdb_k",
    "nvdb_omega",
  ],
  app_state: {
    "omni:rtwt:app_state:mirrors": "On",
    "omni:rtwt:app_state:rims": "Standard",
    "omni:rtwt:app_state:spoiler": "On",
    "omni:rtwt:app_state:velocity": "1",
    "omni:rtwt:app_state:windSpeed": "1",
    "omni:rtwt:app_state:windDirection": "az=0;el=0",
    "omni:rtwt:app_state:terrainType": "Open",
    "omni:rtwt:app_state:buildingConfig":
      "uploaded_3872bea4-200a-4af8-ae5d-0ea6d87ecf8e",
  },
  created: "2026-11-15T16:08:33+00:00",
  grid: {
    origin: [-2.473958, -2.473958, -2.460938],
    spacing: [0.05208332631578948, 0.05208332631578948, 0.07812501587301587],
    dims: [96, 96, 64],
  },
  forces: {
    Fd_N: 0.7377274625000001,
    Fl_N: 0.0010760549205000001,
    Fside_N: -0.0006901761720000001,
    Ftotal_N: 0.7377285701150724,
    F_pressure: null,
    F_viscous: null,
    Cd: 1.204453,
    Cl: 0.00175682436,
    Cs: -0.00112681824,
    q_Pa: 0.6125,
    rho_kgm3: 1.225,
    U_inf_mps: 1.0,
    Aref_m2: 1.0,
    lRef_m: 1.0,
    CofR: [0.0, 0.0, 0.0],
    dragDir: [1.0, 0.0, 0.0],
    liftDir: [0.0, 0.0, 1.0],
    sideDir: [0.0, -1.0, 0.0],
    iterations_total: 1156,
    iterations_averaged: 1150,
    convergence: {
      cd_drift: 0.01328403848053848,
      residuals: {
        Ux: { start: 0.000258438, final: 3.19576e-05, min: 3.19576e-05 },
        Uy: { start: 0.00122275, final: 9.57662e-05, min: 9.57662e-05 },
        Uz: { start: 0.00123627, final: 9.97096e-05, min: 9.97096e-05 },
        p: { start: 0.000116048, final: 4.86803e-06, min: 4.80041e-06 },
        omega: { start: 1.17954e-05, final: 1.32195e-06, min: 1.32195e-06 },
        k: { start: 0.00054068, final: 6.09554e-05, min: 6.09554e-05 },
      },
    },
    momentum_balance: {
      deficit_N: -0.13803330758870744,
      ratio: -0.18710609893922367,
      valid: true,
      n_points: 6144,
      passed: false,
      note: "single-face momentum-flux deficit on the outflow plane; a passing drag cross-check requires a fully recovered wake. This outflow plane (~2 body-heights downstream) still carries corner jets, so the ratio is a diagnostic, not a validation; the forceCoeffs surface integral (Cd) is the drag authority.",
    },
  },
  mesh_quality: {
    points: 1722958,
    faces: 5009040,
    internal_faces: 4910640,
    cells: 1643200,
    faces_per_cell: 6.03681,
    boundary_patches: 7,
    hexahedra: 1622072,
    polyhedra: 21128,
    max_cell_openness: 4.34424e-16,
    max_aspect_ratio: 10.0278,
    min_face_area: 1.57366e-05,
    max_face_area: 0.00289168,
    min_volume: 1.65081e-07,
    max_volume: 0.000144532,
    total_volume: 124.0,
    max_non_orthogonality: 38.1071,
    avg_non_orthogonality: 3.38928,
    max_skewness: 2.2757,
    mesh_ok: true,
  },
};

const entry = caseFromSidecar(CUBE_SIDECAR);

const job: SolvedJob = {
  objectId: "3872bea4-200a-4af8-ae5d-0ea6d87ecf8e",
  speed: 1,
  thetaDeg: 90,
  phiDeg: 0,
  status: "done",
  cd: 1.204453,
  resultKey: entry.key,
  error: null,
  at: 1763280513000,
  series: [
    { iter: 1, residuals: { U: 2.58e-4, p: 1.16e-4 } },
    { iter: 500, residuals: { U: 6.1e-5, p: 9.9e-6 }, cd: 1.199 },
    { iter: 1150, residuals: { U: 3.2e-5, p: 4.9e-6 }, cd: 1.204453 },
  ],
  fluid: { ...FLUID_PRESETS.air },
};

// the viewed object: a 1 m cube centred on the origin (free-air)
const object: ObjectRef = {
  name: "cube",
  bbox: { min: [-0.5, -0.5, -0.5], max: [0.5, 0.5, 0.5] },
};

// the cube's own config: the default with the real case's ground-OFF
const cfg = { ...defaultBakeConfig("3872bea4", 1, 0), ground: false };

// a tiny SYNTHETIC field (4 voxels, one zero interior voxel, k/ω present) on
// its own small grid — fieldStats takes the grid as a parameter, so the
// pedestrian-zone + extent math is checked on a hand-verifiable field.
const FIELD_GRID: GridInfo = { origin: [0, 0, 0], spacing: [1, 1, 1], dims: [2, 2, 1] };
const npz: CaseNpz = {
  velocity: new Float32Array([0, 0, 0, 1, 0, 0, 0, 2, 0, 0, 0, 3, 0]),
  pressure: new Float32Array([-5, 0, 3, 9]),
  mag: new Float32Array([0, 1, 2, 4]),
  k: new Float32Array([0, 0.5, 0.8, 1.2]),
  omega: new Float32Array([0, 10, 12, 20]),
  extentMin: [0, 0, 0],
  extentMax: [1, 1, 0],
};

const field = () =>
  fieldStats(npz, FIELD_GRID, entry.forces!.U_inf_mps);

const FULL: ReportInput = {
  entry,
  job,
  object,
  cfg,
  field: field(),
  terrain: "Open",
  created: CUBE_SIDECAR.created,
};

// ── the full build ──────────────────────────────────────────────────────────

describe("reportSections — full build (the real cube sidecar)", () => {
  const model = reportSections(FULL);
  const rowsOf = (title: string): Record<string, string> =>
    Object.fromEntries(
      model.sections.find((s) => s.title === title)!.rows!.map((r) => [r.label, r.value])
    );

  it("builds all eight sections, in order", () => {
    expect(model.sections.map((s) => s.title)).toEqual([
      "Wind & environment",
      "Object & placement",
      "Domain & numerical setup",
      "Mesh quality (checkMesh)",
      "Convergence",
      "Forces",
      "Field statistics (sampled field)",
      "Limitations",
    ]);
  });

  it("titles from the object name and the result key", () => {
    expect(model.title).toBe("cube");
    expect(model.subtitle).toBe(`result ${entry.key}`);
  });

  it("headlines the Cd / Cl / Cs / q readout + the Lawson row", () => {
    const by = Object.fromEntries(model.headline.map((r) => [r.label, r.value]));
    expect(by["Cd"]).toBe("1.2045");
    expect(by["Cl"]).toBe("0.0018");
    expect(by["Cs"]).toBe("-0.0011");
    expect(by["q"]).toBe("0.6125 Pa");
    expect(by["Lawson (pedestrian)"]).toBe("p10 1.20 m/s → sitting");
  });

  it("states the wind in full words with the shared θ/φ conversion", () => {
    const by = rowsOf("Wind & environment");
    expect(by["Direction"]).toBe("azimuth 0°, elevation 0° (polar θ 90°, φ 0°)");
    expect(by["Terrain"]).toBe("Open");
    // Re = U∞·lRef/ν = 1·1/1.5e-5 = 6.67e4 (the solver's standard-air ν)
    expect(by["Reynolds number"]).toBe(
      `≈ ${(1.0 * 1.0 / SOLVER_NU).toExponential(2)} (U∞·lRef/ν, ν = ${SOLVER_NU} m²/s)`
    );
    expect(model.sections[0]!.note).toMatch(/standard air/);
  });

  it("reports placement, the mesh zones (with their snap level), and the method", () => {
    const by = rowsOf("Object & placement");
    expect(by["Object"]).toBe("cube");
    expect(by["Dimensions (x · y · z)"]).toBe("1.00 × 1.00 × 1.00 m");
    expect(by["Placement"]).toBe("free-air (no ground plane)");
    expect(by["Mesh zones (free % of base)"]).toMatch(
      /background .* m · wake \d+% \(snaps to level \d+\) · surface \d+% \(snaps to level \d+\)/
    );
    expect(by["Meshing method"]).toBe("snappyHexMesh (hex cells)");
    expect(by["Turbulence model"]).toBe("k-ω SST (wall functions)");
  });

  it("states the domain grid + clearances + the documented solver facts", () => {
    const by = rowsOf("Domain & numerical setup");
    expect(by["Grid"]).toBe("96 × 96 × 64 voxels (origin -2.47, -2.47, -2.46)");
    expect(by["Domain clearances (× own dim)"]).toMatch(/^\+x \d/);
    expect(by["Solver"]).toBe("simpleFoam (steady) — RAS k-ω SST + wall functions");
    expect(by["Solver viscosity"]).toMatch(/1\.5e-5/);
  });

  it("reproduces the checkMesh block, verdict included", () => {
    const by = rowsOf("Mesh quality (checkMesh)");
    expect(by["Cells"]).toBe((1643200).toLocaleString());
    expect(by["Cell types"]).toBe(`${(1622072).toLocaleString()} hex · ${(21128).toLocaleString()} polyhedral`);
    expect(by["Max aspect ratio"]).toBe("10.03×");
    expect(by["checkMesh verdict"]).toBe("mesh OK");
    expect(model.sections[3]!.note).toMatch(/no per-face y⁺/);
  });

  it("convergence: the six-equation table, the chart flag, and the momentum note VERBATIM", () => {
    const conv = model.sections.find((s) => s.title === "Convergence")!;
    expect(conv.table?.header).toEqual(["equation", "start", "final", "min"]);
    expect(conv.table?.rows?.map((r) => r[0])).toEqual(["Ux", "Uy", "Uz", "p", "k", "omega"]);
    // the Ux row: the real sidecar's start 2.58e-4 → final 3.20e-5
    expect(conv.table!.rows![0]![1]).toBe("2.58e-4");
    expect(conv.table!.rows![0]![2]).toBe("3.20e-5");
    expect(conv.image).toBe("chart"); // the job carries a series
    const by = Object.fromEntries(conv.rows!.map((r) => [r.label, r.value]));
    expect(by["Iterations"]).toBe("1156 total (coefficients averaged over the last 1150)");
    // the failed diagnostic in the row; the sidecar's explanation note verbatim
    expect(by["Momentum balance (outflow plane)"]).toBe(
      "deficit -0.138 N · ratio -0.187 · outside the [0.75, 1.3] band"
    );
    expect(conv.note).toContain(CUBE_SIDECAR.forces!.momentum_balance.note!); // verbatim
  });

  it("forces: the vector, q, the coefficients, the Aref convention, the honest null split", () => {
    const by = rowsOf("Forces");
    expect(by["Drag Fd"]).toBe("0.738 N");
    expect(by["Cd / Cl / Cs"]).toBe("1.2045 / 0.0018 / -0.0011");
    expect(by["Reference area"]).toBe("Aref = 1 m² (bounding-box projected, lRef = 1 m)");
    const note = model.sections.find((s) => s.title === "Forces")!.note!;
    expect(note).toMatch(/disk basis ÷ 0\.785/);
    expect(note).toMatch(/pressure\/viscous force split is not recorded/);
  });

  it("field statistics: whole-field |U|, peak ratio, pressure range, k/ω, Lawson", () => {
    const by = rowsOf("Field statistics (sampled field)");
    // non-zero voxels [1, 2, 4]: min 1 · max 4 · mean 7/3 · p10 1.2
    expect(by["|U| (non-zero voxels)"]).toBe("min 1.000 · max 4.000 · mean 2.333 · p10 1.200 m/s");
    expect(by["Peak |U| / U∞"]).toBe("4.00×"); // uInf = 1
    expect(by["Pressure range"]).toBe("-5.000 … 9.000 Pa");
    expect(by["Turbulence k (TKE)"]).toBe("0.50 … 1.20 m²/s²");
    expect(by["Turbulence ω"]).toBe("10.00 … 20.00 1/s");
    expect(by["Pedestrian zone (Lawson)"]).toBe("p10 1.20 m/s (3 voxels) → sitting");
    expect(by["Sampled voxels"]).toBe("4");
    expect(by["Sampled extent"]).toBe("2.00 × 2.00 × 1.00 m");
  });

  it("closes with the honest limitations", () => {
    const lim = model.sections.find((s) => s.title === "Limitations")!;
    expect(lim.note).toMatch(/\+15%/);
    expect(lim.note).toMatch(/LES\/DES/);
    expect(lim.note).toMatch(/diagnostic, not a validation/);
    expect(lim.note).toMatch(/standard air/);
  });
});

// ── the degradation contract ────────────────────────────────────────────────

describe("reportSections — degrades, never invents, never throws", () => {
  it("no mesh_quality → the section is omitted (pre-block sidecar)", () => {
    const m = reportSections({ entry: { ...entry, mesh_quality: undefined }, job, object, cfg });
    expect(m.sections.map((s) => s.title)).not.toContain("Mesh quality (checkMesh)");
  });

  it("a job without a series → no chart, and an honest note instead", () => {
    const m = reportSections({ ...FULL, job: { ...job, series: undefined } });
    const conv = m.sections.find((s) => s.title === "Convergence")!;
    expect(conv.image).toBeUndefined();
    expect(conv.note).toMatch(/not recorded/);
  });

  it("no object/cfg (a baked case) → no Object & placement; the title falls back", () => {
    const m = reportSections({ entry, field: undefined });
    expect(m.sections.map((s) => s.title)).not.toContain("Object & placement");
    expect(m.title).toBe(`${entry.building} / ${entry.facade}`);
  });

  it("no field → no Field statistics section and no Lawson headline", () => {
    const m = reportSections({ entry, job, object, cfg, field: undefined });
    expect(m.sections.map((s) => s.title)).not.toContain("Field statistics (sampled field)");
    expect(m.headline.map((r) => r.label)).not.toContain("Lawson (pedestrian)");
  });

  it("no forces at all → no Convergence/Forces sections and an empty headline", () => {
    const m = reportSections({ entry: { ...entry, forces: undefined }, job, object, cfg });
    expect(m.sections.map((s) => s.title)).not.toContain("Convergence");
    expect(m.sections.map((s) => s.title)).not.toContain("Forces");
    expect(m.headline).toEqual([]);
  });

  it("a partial mesh_quality renders only the stats that exist", () => {
    const m = reportSections({ entry: { ...entry, mesh_quality: { cells: 100, mesh_ok: true } } });
    const mq = m.sections.find((s) => s.title === "Mesh quality (checkMesh)")!;
    const by = Object.fromEntries(mq.rows!.map((r) => [r.label, r.value]));
    expect(by["Cells"]).toBe("100");
    expect(by["checkMesh verdict"]).toBe("mesh OK");
    expect(by["Max aspect ratio"]).toBeUndefined(); // absent stat → no row
  });

  it("a non-air recorded fluid carries the standard-air caveat", () => {
    const m = reportSections({
      ...FULL,
      job: { ...job, fluid: { density: 998, viscosity: 1.002e-3 } },
    });
    const wind = m.sections[0]!;
    const by = Object.fromEntries(wind.rows!.map((r) => [r.label, r.value]));
    expect(by["Fluid phase (recorded)"]).toMatch(/Water/);
    expect(wind.note).toMatch(/regardless of the recorded fluid phase/);
  });
});

// ── fieldStats ──────────────────────────────────────────────────────────────

describe("fieldStats", () => {
  it("skips zero voxels for |U| (building interior) but counts them for pressure", () => {
    const s = field();
    expect(s.voxels).toBe(4);
    expect(s.magMin).toBe(1);
    expect(s.pMin).toBe(-5); // the zero-|U| voxel's pressure is still included
  });

  it("computes the sampled extent from the IJK extents × spacing", () => {
    expect(field().extent).toEqual([2, 2, 1]); // (1−0+1) × 1 m per axis
  });

  it("omits k/ω when not sampled, and the ratio when uInf is unknown", () => {
    const s = fieldStats({ ...npz, k: undefined, omega: undefined }, FIELD_GRID, undefined);
    expect(s.kMin).toBeUndefined();
    expect(s.omegaMin).toBeUndefined();
    expect(s.maxOverUinf).toBeNull();
  });

  it("an all-zero field yields zero stats and no pedestrian zone (not a throw)", () => {
    const s = fieldStats(
      { ...npz, mag: new Float32Array(4), k: undefined, omega: undefined },
      FIELD_GRID,
      1
    );
    expect(s.magMin).toBe(0);
    expect(s.magMax).toBe(0);
    expect(s.ped).toBeNull();
  });
});

// ── naming + the README ─────────────────────────────────────────────────────

describe("export naming", () => {
  it("sanitizes the file-name-hostile characters", () => {
    expect(sanitizeFileName(`a/b\\c:d*e?f"g<h>i|j`)).toBe("a_b_c_d_e_f_g_h_i_j");
    expect(sanitizeFileName("   ")).toBe("result");
  });

  it("mirrors the workbench convergence-plot naming for the PDF", () => {
    expect(reportFileName("my cube", job)).toBe("report-my cube-1m-θ90-φ0.pdf");
    expect(reportFileName("my cube")).toBe("report-my cube.pdf"); // no job → bare name
    expect(reportFileName("x", { speed: 0.1, thetaDeg: 90, phiDeg: 12.5 })).toBe(
      "report-x-0.1m-θ90-φ12.5.pdf"
    );
  });

  it("the data zip name shares the stem", () => {
    expect(dataFileName("my cube", job)).toBe("data-my cube-1m-θ90-φ0.zip");
  });
});

describe("dataReadme", () => {
  it("lists the zip contents and flattens the report sections", () => {
    const model = reportSections(FULL);
    const text = dataReadme(model, entry.key, "cube", CUBE_SIDECAR.created);
    expect(text).toContain(`  ${entry.key}.json   sidecar`);
    expect(text).toContain(`  ${entry.key}.npz     sampled field`);
    expect(text).toContain("  cube.ply   the object mesh as imported");
    expect(text).toContain("  README.txt    this file");
    expect(text).toContain(`result key: ${entry.key}`);
    expect(text).toContain("[Forces]");
    expect(text).toContain("equation | start | final | min"); // the table flattened
    expect(text).toContain("Ux | 2.58e-4 | 3.20e-5 | 3.20e-5"); // and a data row
    expect(text).toContain("[Limitations]");
  });
});
