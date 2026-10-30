// S7: the metrics panel formats the sidecar forces to 3-decimal kN / C-
// coefficients plus comfort, Cp and convergence — matching the tower case
// sidecar to 3 decimals (the stage's fact-check anchor).
import { describe, expect, it } from "vitest";
import { computeMetrics, type MetricRow } from "../src/ui/metricsPanel";
import type { CaseEntry } from "../src/data/cases";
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
});

describe("computeMetrics: graceful when a case has no forces block", () => {
  const noForces: CaseEntry = { ...entry, forces: undefined };
  it("omits the force rows, keeps the badge + Cp, does not throw", () => {
    const data = computeMetrics(noForces, ped, cp);
    const labels = data.rows.map((r) => r.label);
    expect(labels).not.toContain("Fd");
    expect(labels).not.toContain("Cd");
    expect(labels).not.toContain("momentum");
    expect(labels).toContain("Cp max");
    expect(data.badge?.level).toBe("standing");
  });
});
