// S7: the metrics panel formats the sidecar forces to 3-decimal kN / C-
// coefficients plus comfort, Cp and convergence — matching the tower case
// sidecar to 3 decimals (the stage's fact-check anchor).
import { describe, expect, it } from "vitest";
import {
  computeMetrics,
  flowRegime,
  fmtTol,
  gridExtent,
  reynolds,
  solverEquationsLabel,
  solverModelLabel,
  type MetricSection,
} from "../src/ui/metricsPanel";
import { FLUID_PRESETS } from "../src/data/bakeConfig";
import type { CaseEntry } from "../src/data/cases";
import { MESH_QUALITY } from "./fixtures/meshQuality";
import type { CpStats, PedestrianStats } from "../src/data/metrics";

// Real tower sidecar values (dc799526c5707992).
const entry: CaseEntry = {
  key: "dc799526c5707992",
  building: "tower",
  facade: "smooth",
  speed: 10,
  az: 270,
  el: 0,
  grid: { origin: [0, 0, 0], spacing: [1, 1, 1], dims: [4, 4, 4] },
  forces: {
    Fd_N: 134439.5115,
    Fl_N: 21585.173137499998,
    Fside_N: -162.5562290625,
    Ftotal_N: 136161.4056047531,
    F_pressure: null,
    F_viscous: null,
    Cd: 1.4632872,
    Cl: 0.23494065999999997,
    Cs: -0.0017693194999999998,
    q_Pa: 61.25,
    rho_kgm3: 1.225,
    U_inf_mps: 10.0,
    Aref_m2: 1500.0,
    lRef_m: 50.0,
    CofR: [0, 0, 25],
    dragDir: [0, -1, 0],
    liftDir: [0, 0, 1],
    sideDir: [-1, 0, 0],
    iterations_total: 3000,
    iterations_averaged: 3000,
    convergence: { cd_drift: 0.02564705, residuals: {} },
    momentum_balance: {
      deficit_N: -200793.16,
      ratio: -1.4935576397713102,
      valid: true,
      passed: false,
    },
  },
};

const ped: PedestrianStats = {
  p10: 3.42,
  p95: 8.9,
  n: 1234,
  category: "standing",
};
const cp: CpStats = {
  max: 0.87,
  min: -0.64,
  meanAbs: 0.21,
  std: 0.31,
  p95: 0.79,
  n: 256,
  pRef: -0.087,
};

const byLabel = (sections: MetricSection[]) => {
  const m = new Map<string, string>();
  for (const s of sections) for (const r of s.rows) m.set(r.label, r.value);
  return (l: string) => m.get(l);
};

describe("computeMetrics: forces to 3-decimal kN + C-coeffs (sidecar match)", () => {
  const m = byLabel(computeMetrics(entry, ped, cp).sections);
  it("force magnitudes in kN to 3 decimals", () => {
    expect(m("Fd")).toBe("134.440 kN");
    expect(m("Fl")).toBe("21.585 kN");
    expect(m("Fs")).toBe("-162.556 N");
    expect(m("Ftotal")).toBe("136.161 kN");
  });
  it("coefficients to 3 decimals", () => {
    expect(m("Cd")).toBe("1.463");
    expect(m("Cl")).toBe("0.235");
    expect(m("Cs")).toBe("-0.002");
  });
  it("flow / area parameters", () => {
    expect(m("q")).toBe("61.250 Pa");
    expect(m("Aref")).toBe("1500 m²");
    expect(m("U∞")).toBe("10.0 m/s");
    // Re = 10·50/1.5e-5 ≈ 3.3e7 → turbulent
    expect(m("Re")).toBe("3.3e7 (turbulent)");
    expect(m("φ")).toBe("270°");
    expect(m("θ")).toBe("90°");
  });
  it("convergence: iterations averaged + Cd drift to 3 decimals", () => {
    expect(m("iters")).toBe("3000");
    expect(m("Cd drift")).toBe("0.026");
  });
});

describe("computeMetrics: tiny magnitudes render scientific, never '0'", () => {
  // A v = 0.001 m/s solve: forces ~ U², q ~ 0.5·ρ·U², all ~1e-6 — the fixed
  // kN / Pa / m/s decimals would read as "0.000" / "0.000" / "0.0".
  const tiny: CaseEntry = {
    ...entry,
    forces: {
      ...entry.forces!,
      Fd_N: 1e-6,
      Fl_N: -5e-7,
      Fside_N: 2e-7,
      Ftotal_N: 1.1e-6,
      q_Pa: 6.13e-7,
      U_inf_mps: 0.001,
    },
  };
  const m = byLabel(computeMetrics(tiny, ped, cp).sections);
  it("forces render in N with scientific below 1 N", () => {
    expect(m("Fd")).toBe("1.00e-6 N");
    expect(m("Fl")).toBe("-5.00e-7 N");
    expect(m("Fs")).toBe("2.00e-7 N");
    expect(m("Ftotal")).toBe("1.10e-6 N");
  });
  it("dynamic pressure and U∞ go scientific instead of '0.000'", () => {
    expect(m("q")).toBe("6.13e-7 Pa");
    expect(m("U∞")).toBe("1.00e-3 m/s");
  });
});

describe("computeMetrics: Re uses the fluid's own ν (not hardcoded air)", () => {
  it("water result ranks Re against water's ν, not air's", () => {
    const m = byLabel(computeMetrics(entry, ped, cp, FLUID_PRESETS.water).sections);
    // air would be 10·50/1.5e-5 ≈ 3.3e7; water ν ≈ 1.004e-6 → Re ≈ 5.0e8
    expect(m("Re")).toBe("5.0e8 (turbulent)");
    // and the fluid section reports the same ν the Re was ranked against
    expect(m("ν")).toBe("1.00e-6 m²/s");
  });
  it("no fluid context falls back to air ν (unchanged behaviour)", () => {
    const m = byLabel(computeMetrics(entry, ped, cp).sections);
    expect(m("Re")).toBe("3.3e7 (turbulent)");
  });
});

describe("computeMetrics: Lawson badge, Cp stats, momentum diagnostic", () => {
  const data = computeMetrics(entry, ped, cp);
  it("badge carries the Lawson category + p10 speed", () => {
    expect(data.badge?.level).toBe("standing");
    expect(data.badge?.value).toContain("3.42");
  });
  it("Cp facade stats to 3 decimals", () => {
    const m = byLabel(data.sections);
    expect(m("Cp max")).toBe("0.870");
    expect(m("Cp min")).toBe("-0.640");
    expect(m("Cp mean-abs")).toBe("0.210");
    expect(m("Cp std")).toBe("0.310");
    expect(m("Cp p95")).toBe("0.790");
  });
  it("shows the momentum ratio and flags it as a diagnostic when it fails", () => {
    const m = byLabel(data.sections);
    expect(m("momentum")).toBe("-1.494 (diagnostic)");
  });
  it("shows the domain span from the grid (dims-1)*spacing", () => {
    const m = byLabel(data.sections);
    expect(m("Domain")).toBe("3 × 3 × 3 m");
  });
});

describe("computeMetrics: graceful when a case has no forces block", () => {
  const noForces: CaseEntry = { ...entry, forces: undefined };
  it("omits the force rows, keeps the badge + Cp, does not throw", () => {
    const data = computeMetrics(noForces, ped, cp);
    const labels = data.sections.flatMap((s) => s.rows.map((r) => r.label));
    expect(labels).not.toContain("Fd");
    expect(labels).not.toContain("Cd");
    expect(labels).not.toContain("momentum");
    expect(labels).not.toContain("Re"); // no lRef without a forces block
    expect(labels).toContain("Cp max");
    expect(labels).toContain("Domain"); // grid is always present
    expect(data.badge?.level).toBe("standing");
  });
});

describe("reynolds / flowRegime / gridExtent (pure helpers)", () => {
  it("reynolds = U·l/ν, with an explicit ν override", () => {
    expect(reynolds(10, 50)).toBeGreaterThan(3.3e7);
    expect(reynolds(10, 50)).toBeLessThan(3.4e7);
    expect(reynolds(10, 50, 1e-5)).toBeCloseTo(50_000_000, -4);
  });
  it("flowRegime: laminar < 2300 ≤ transitional < 4000 ≤ turbulent", () => {
    expect(flowRegime(1000)).toBe("laminar");
    expect(flowRegime(2300)).toBe("transitional");
    expect(flowRegime(3999)).toBe("transitional");
    expect(flowRegime(4000)).toBe("turbulent");
    expect(flowRegime(3.3e7)).toBe("turbulent");
  });
  it("gridExtent = (dims-1)*spacing per axis", () => {
    expect(gridExtent({ origin: [0, 0, 0], spacing: [2, 3, 4], dims: [10, 5, 1] })).toEqual([
      18, 12, 0,
    ]);
  });
});

describe("computeMetrics: mesh-quality block (from checkMesh)", () => {
  const m = byLabel(computeMetrics({ ...entry, mesh_quality: MESH_QUALITY }, ped, cp).sections);
  it("shows the checkMesh summary rows", () => {
    expect(m("cells")).toBe("506,009");
    expect(m("max skew")).toBe("0.706");
    expect(m("max non-orth")).toBe("35.3");
    expect(m("max aspect")).toBe("1.562");
    expect(m("mesh")).toBe("OK");
  });
  it("flags a broken mesh", () => {
    const broken = byLabel(
      computeMetrics({ ...entry, mesh_quality: { ...MESH_QUALITY, mesh_ok: false } }, ped, cp).sections
    );
    expect(broken("mesh")).toBe("broken");
  });
  it("renders only the stats checkMesh emitted for a partial block (no throw)", () => {
    // check_mesh.py emits a field only when checkMesh printed a matching line,
    // so a partial block is legal. The panel shows the rows it has, skips the
    // rest, and never throws on a missing number.
    const partial = byLabel(
      computeMetrics({ ...entry, mesh_quality: { cells: 1234, max_skewness: 0.42 } }, ped, cp).sections
    );
    expect(partial("cells")).toBe("1,234");
    expect(partial("max skew")).toBe("0.420");
    expect(partial("mesh")).toBe("n/a"); // verdict line absent -> never assert a pass
    const labels = new Set(
      computeMetrics({ ...entry, mesh_quality: { cells: 1234 } }, ped, cp).sections.flatMap((s) => s.rows.map((r) => r.label))
    );
    expect(labels.has("max skew")).toBe(false);
    expect(labels.has("max non-orth")).toBe(false);
    expect(labels.has("max aspect")).toBe(false);
    expect(labels.has("cells")).toBe(true);
    expect(labels.has("mesh")).toBe(true);
  });
});

describe("computeMetrics: no mesh block -> no mesh rows", () => {
  const labels = new Set(computeMetrics(entry, ped, cp).sections.flatMap((s) => s.rows.map((r) => r.label)));
  it("omits the mesh rows when the block is absent", () => {
    expect(labels.has("max skew")).toBe(false);
    expect(labels.has("max non-orth")).toBe(false);
    expect(labels.has("max aspect")).toBe(false);
    expect(labels.has("cells")).toBe(false);
    expect(labels.has("mesh")).toBe(false);
    // the non-mesh rows are still there
    expect(labels.has("Domain")).toBe(true);
    expect(labels.has("Cp max")).toBe(true);
  });
});

// The solver block as scripts/stage_public.py derives it from
// data/case_template/ (the pre-baked matrix's actual settings).
const SOLVER = {
  application: "simpleFoam",
  model: "kOmegaSST",
  turbulence: "RAS",
  solvers: [
    { equations: "p", solver: "GAMG", tolerance: 1e-6, relTol: 0.1 },
    { equations: "U|k|omega|nut", solver: "PBiCGStab", tolerance: 1e-6, relTol: 0.3 },
  ],
};

describe("computeMetrics: solver block (from the case template)", () => {
  const m = byLabel(computeMetrics({ ...entry, solver: SOLVER }, ped, cp).sections);
  it("shows model, application, linear solver and tolerances", () => {
    expect(m("model")).toBe("k-ω SST (RAS)");
    expect(m("application")).toBe("simpleFoam");
    // the linear solvers differ per group -> one label-first value per group
    expect(m("linear solver")).toBe("p: GAMG · U, k, ω, νt: PBiCGStab");
    // every group shares the absolute tolerance -> one bare value
    expect(m("abs tolerance")).toBe("1e-6");
    // the relative tolerances differ -> one label-first value per group
    expect(m("rel tolerance")).toBe("p: 0.1 · U, k, ω, νt: 0.3");
  });
  it("lands in its own section, after Mesh quality", () => {
    const sections = computeMetrics(
      { ...entry, solver: SOLVER, mesh_quality: MESH_QUALITY },
      ped,
      cp
    ).sections;
    const ids = sections.map((s) => s.id);
    expect(ids.at(-1)).toBe("solver");
    expect(ids[ids.indexOf("solver") - 1]).toBe("mesh");
    const rows = sections.find((s) => s.id === "solver")?.rows.map((r) => r.label);
    expect(rows).toEqual(["model", "application", "linear solver", "abs tolerance", "rel tolerance"]);
  });
  it("degrades to model + application only when no solvers were parsed", () => {
    const m = byLabel(
      computeMetrics({ ...entry, solver: { ...SOLVER, solvers: [] } }, ped, cp).sections
    );
    expect(m("model")).toBe("k-ω SST (RAS)");
    expect(m("application")).toBe("simpleFoam");
    expect(m("linear solver")).toBeUndefined();
    expect(m("abs tolerance")).toBeUndefined();
    expect(m("rel tolerance")).toBeUndefined();
  });
});

describe("computeMetrics: no solver block -> no solver rows", () => {
  const labels = new Set(
    computeMetrics(entry, ped, cp).sections.flatMap((s) => s.rows.map((r) => r.label))
  );
  it("omits the solver rows when the block is absent", () => {
    expect(labels.has("model")).toBe(false);
    expect(labels.has("application")).toBe(false);
    expect(labels.has("linear solver")).toBe(false);
    expect(labels.has("abs tolerance")).toBe(false);
    expect(labels.has("rel tolerance")).toBe(false);
    // the non-solver rows are still there
    expect(labels.has("Domain")).toBe(true);
  });
});

describe("solverModelLabel / solverEquationsLabel / fmtTol (pure helpers)", () => {
  it("maps OpenFOAM RAS model ids to display names; unknown ids pass through", () => {
    expect(solverModelLabel("kOmegaSST")).toBe("k-ω SST");
    expect(solverModelLabel("kEpsilon")).toBe("k-ε");
    expect(solverModelLabel("SpalartAllmaras")).toBe("Spalart-Allmaras");
    expect(solverModelLabel("Mymodel2027")).toBe("Mymodel2027");
  });
  it("labels equation sets with the Greek forms (omega -> ω, nut -> νt)", () => {
    expect(solverEquationsLabel("U|k|omega|nut")).toBe("U, k, ω, νt");
    expect(solverEquationsLabel("p")).toBe("p");
  });
  it("formats tolerances without float noise", () => {
    expect(fmtTol(1e-6)).toBe("1e-6");
    expect(fmtTol(1e-7)).toBe("1e-7");
    expect(fmtTol(1.5e-5)).toBe("1.5e-5");
    expect(fmtTol(0.1)).toBe("0.1");
    expect(fmtTol(0.3)).toBe("0.3");
  });
});

describe("computeMetrics: rows land in the correct section", () => {
  const sections = computeMetrics({ ...entry, mesh_quality: MESH_QUALITY }, ped, cp).sections;
  const rowsIn = (id: string) =>
    sections.find((s) => s.id === id)?.rows.map((r) => r.label) ?? [];

  it("groups forces, flow, convergence, pressure, mesh and domain", () => {
    expect(rowsIn("forces")).toEqual(["Fd", "Fl", "Fs", "Ftotal", "Cd", "Cl", "Cs"]);
    expect(rowsIn("flow")).toEqual(["q", "Aref", "U∞", "Re", "φ", "θ"]);
    expect(rowsIn("convergence")).toEqual(["iters", "Cd drift", "momentum"]);
    expect(rowsIn("pressure")).toEqual([
      "Cp max",
      "Cp min",
      "Cp mean-abs",
      "Cp std",
      "Cp p95",
    ]);
    expect(rowsIn("mesh")).toEqual(["cells", "max skew", "max non-orth", "max aspect", "mesh"]);
    expect(rowsIn("domain")).toEqual(["Domain"]);
  });

  it("omits the force/flow/convergence sections entirely when forces is absent", () => {
    const ids = computeMetrics({ ...entry, forces: undefined }, ped, cp).sections.map(
      (s) => s.id
    );
    expect(ids).not.toContain("forces");
    expect(ids).not.toContain("flow");
    expect(ids).not.toContain("convergence");
    expect(ids).toContain("pressure");
    expect(ids).toContain("domain");
  });
});

describe("computeMetrics: fluid-phase section (the object's recorded fluid)", () => {
  it("air: preset + ρ + μ + derived ν, in its own section right after Flow", () => {
    const sections = computeMetrics(entry, ped, cp, FLUID_PRESETS.air).sections;
    const ids = sections.map((s) => s.id);
    expect(ids[ids.indexOf("fluid") - 1]).toBe("flow");
    const m = byLabel(sections);
    expect(m("preset")).toBe("Air");
    expect(m("ρ")).toBe("1.225 kg/m³");
    expect(m("μ")).toBe("1.80e-5 Pa·s");
    expect(m("ν")).toBe("1.47e-5 m²/s");
  });
  it("water: the dense, viscous contrast", () => {
    const m = byLabel(computeMetrics(entry, ped, cp, FLUID_PRESETS.water).sections);
    expect(m("preset")).toBe("Water");
    expect(m("ρ")).toBe("998.000 kg/m³");
    expect(m("μ")).toBe("1.00e-3 Pa·s");
    expect(m("ν")).toBe("1.00e-6 m²/s");
  });
  it("off-preset values are labelled Custom", () => {
    const m = byLabel(computeMetrics(entry, ped, cp, { density: 1.2, viscosity: 2e-5 }).sections);
    expect(m("preset")).toBe("Custom");
    expect(m("ρ")).toBe("1.200 kg/m³");
  });
  it("omits the section entirely when the caller has no fluid context", () => {
    const data = computeMetrics(entry, ped, cp);
    expect(data.sections.map((s) => s.id)).not.toContain("fluid");
    const labels = data.sections.flatMap((s) => s.rows.map((r) => r.label));
    expect(labels).not.toContain("preset");
    expect(labels).not.toContain("ν");
  });
});
