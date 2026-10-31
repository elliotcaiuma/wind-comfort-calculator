// S7: the metrics panel formats the sidecar forces to 3-decimal kN / C-
// coefficients plus comfort, Cp and convergence — matching the tower case
// sidecar to 3 decimals (the stage's fact-check anchor).
import { describe, expect, it } from "vitest";
import {
  computeMetrics,
  flowRegime,
  gridExtent,
  reynolds,
  type MetricRow,
} from "../src/ui/metricsPanel";
import type { CaseEntry, MeshQuality } from "../src/data/cases";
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
    theta_deg: 270.0,
    phi_deg: 0.0,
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

// Real checkMesh values for the floating-tower case (a259bd795ce5ff75).
const meshQuality: MeshQuality = {
  cells: 506009,
  faces: 1583659,
  points: 571878,
  internal_faces: 1509353,
  boundary_patches: 7,
  faces_per_cell: 6.11256,
  hexahedra: 486116,
  polyhedra: 19893,
  min_face_area: 0.07771,
  max_face_area: 9.18609,
  min_volume: 0.04472,
  max_volume: 27.4794,
  total_volume: 7560010.0,
  max_cell_openness: 3.92825e-16,
  max_aspect_ratio: 1.56244,
  max_non_orthogonality: 35.3001,
  avg_non_orthogonality: 5.70626,
  max_skewness: 0.705893,
  mesh_ok: true,
};

const byLabel = (rows: MetricRow[]) => {
  const m = new Map<string, string>();
  for (const r of rows) m.set(r.label, r.value);
  return (l: string) => m.get(l);
};

describe("computeMetrics: forces to 3-decimal kN + C-coeffs (sidecar match)", () => {
  const m = byLabel(computeMetrics(entry, ped, cp).rows);
  it("force magnitudes in kN to 3 decimals", () => {
    expect(m("Fd")).toBe("134.440 kN");
    expect(m("Fl")).toBe("21.585 kN");
    expect(m("Fs")).toBe("-0.163 kN");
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
    expect(m("θ")).toBe("270°");
    expect(m("φ")).toBe("0°");
  });
  it("convergence: iterations averaged + Cd drift to 3 decimals", () => {
    expect(m("iters")).toBe("3000");
    expect(m("Cd drift")).toBe("0.026");
  });
});

describe("computeMetrics: Lawson badge, Cp stats, momentum diagnostic", () => {
  const data = computeMetrics(entry, ped, cp);
  it("badge carries the Lawson category + p10 speed", () => {
    expect(data.badge?.level).toBe("standing");
    expect(data.badge?.value).toContain("3.42");
  });
  it("Cp facade stats to 3 decimals", () => {
    const m = byLabel(data.rows);
    expect(m("Cp max")).toBe("0.870");
    expect(m("Cp min")).toBe("-0.640");
    expect(m("Cp mean-abs")).toBe("0.210");
    expect(m("Cp std")).toBe("0.310");
    expect(m("Cp p95")).toBe("0.790");
  });
  it("shows the momentum ratio and flags it as a diagnostic when it fails", () => {
    const m = byLabel(data.rows);
    expect(m("momentum")).toBe("-1.494 (diagnostic)");
  });
  it("shows the domain span from the grid (dims-1)*spacing", () => {
    const m = byLabel(data.rows);
    expect(m("Domain")).toBe("3 × 3 × 3 m");
  });
});

describe("computeMetrics: graceful when a case has no forces block", () => {
  const noForces: CaseEntry = { ...entry, forces: undefined };
  it("omits the force rows, keeps the badge + Cp, does not throw", () => {
    const data = computeMetrics(noForces, ped, cp);
    const labels = data.rows.map((r) => r.label);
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
  const m = byLabel(computeMetrics({ ...entry, mesh_quality: meshQuality }, ped, cp).rows);
  it("shows the checkMesh summary rows", () => {
    expect(m("cells")).toBe("506,009");
    expect(m("max skew")).toBe("0.706");
    expect(m("max non-orth")).toBe("35.3");
    expect(m("max aspect")).toBe("1.562");
    expect(m("mesh")).toBe("OK");
  });
  it("flags a broken mesh", () => {
    const broken = byLabel(
      computeMetrics({ ...entry, mesh_quality: { ...meshQuality, mesh_ok: false } }, ped, cp).rows
    );
    expect(broken("mesh")).toBe("broken");
  });
});

describe("computeMetrics: no mesh block -> no mesh rows", () => {
  const labels = new Set(computeMetrics(entry, ped, cp).rows.map((r) => r.label));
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
