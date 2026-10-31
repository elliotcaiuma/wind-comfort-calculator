// Metrics panel (Phase 1 S7): formats a CaseEntry + computed comfort/Cp stats
// into display rows. `computeMetrics` is pure (unit-tested against the tower
// case sidecar to 3 decimals); `renderMetricsPanel` is the thin DOM assembly
// and is only called from the browser entry point.

import type { CaseEntry, GridInfo } from "../data/cases";
import type { CpStats, LawsonCategory, PedestrianStats } from "../data/metrics";

export interface MetricRow {
  label: string;
  value: string;
}
export interface MetricsData {
  badge: { label: string; value: string; level: LawsonCategory } | null;
  rows: MetricRow[];
  /** Small-print caveats (e.g. the momentum-balance diagnostic note). */
  notes: string[];
}

const kN = (n: number): string => `${(n / 1000).toFixed(3)} kN`;

// Kinematic viscosity of air (~15 °C). Used only for the Re *readout*; the
// regime label below is a generic indicator. Building-scale Re
// (U∞·l/ν ≈ 10·50/1.5e-5 ≈ 3e7) is unambiguously turbulent regardless of the
// exact threshold — the band boundaries only matter for sub-critical toy cases.
const NU_AIR = 1.5e-5;

/** Reynolds number Re = U∞·l/ν. */
export function reynolds(uInf: number, lRef: number, nu: number = NU_AIR): number {
  return (uInf * lRef) / nu;
}

export type FlowRegime = "laminar" | "transitional" | "turbulent";

/** Canonical internal-flow bands, used here as a generic flow-regime label. */
export function flowRegime(re: number): FlowRegime {
  if (re < 2300) return "laminar";
  if (re < 4000) return "transitional";
  return "turbulent";
}

/** Physical span (first → last voxel centre) per axis, in metres. */
export function gridExtent(g: GridInfo): [number, number, number] {
  return [
    (g.dims[0] - 1) * g.spacing[0],
    (g.dims[1] - 1) * g.spacing[1],
    (g.dims[2] - 1) * g.spacing[2],
  ];
}

/** Compact Re formatting: 3.3e7 for 3.3e7, plain integer below 1e6. */
const fmtRe = (re: number): string =>
  re >= 1e6 ? re.toExponential(1).replace("e+", "e") : re.toFixed(0);

export function computeMetrics(
  entry: CaseEntry,
  ped: PedestrianStats,
  cp: CpStats
): MetricsData {
  const rows: MetricRow[] = [];
  const notes: string[] = [];
  const f = entry.forces;

  if (f) {
    const re = reynolds(f.U_inf_mps, f.lRef_m);
    rows.push(
      { label: "Fd", value: kN(f.Fd_N) },
      { label: "Fl", value: kN(f.Fl_N) },
      { label: "Fs", value: kN(f.Fside_N) },
      { label: "Ftotal", value: kN(f.Ftotal_N) },
      { label: "Cd", value: f.Cd.toFixed(3) },
      { label: "Cl", value: f.Cl.toFixed(3) },
      { label: "Cs", value: f.Cs.toFixed(3) },
      { label: "q", value: `${f.q_Pa.toFixed(3)} Pa` },
      { label: "Aref", value: `${f.Aref_m2.toFixed(0)} m²` },
      { label: "U∞", value: `${f.U_inf_mps.toFixed(1)} m/s` },
      { label: "Re", value: `${fmtRe(re)} (${flowRegime(re)})` },
      { label: "θ", value: `${f.theta_deg}°` },
      { label: "φ", value: `${f.phi_deg}°` },
      { label: "iters", value: `${f.iterations_averaged}` },
      { label: "Cd drift", value: f.convergence.cd_drift != null ? f.convergence.cd_drift.toFixed(3) : "n/a" },
    );
    // Single-face momentum deficit: a DIAGNOSTIC, not a drag validation.
    // Show the ratio and, when it leaves [0.75, 1.3], say so — never let a
    // failing diagnostic read as a pass.
    const mb = f.momentum_balance;
    if (mb.ratio != null) {
      const suffix = mb.passed ? "" : " (diagnostic)";
      rows.push({ label: "momentum", value: `${mb.ratio.toFixed(3)}${suffix}` });
      if (mb.note) notes.push(mb.note);
    }
  }

  rows.push(
    { label: "Cp max", value: cp.max.toFixed(3) },
    { label: "Cp min", value: cp.min.toFixed(3) },
    { label: "Cp mean-abs", value: cp.meanAbs.toFixed(3) },
    { label: "Cp std", value: cp.std.toFixed(3) },
    { label: "Cp p95", value: cp.p95.toFixed(3) },
  );

  // Domain span — always available from the grid. Readout-only: the viewer
  // cannot resize the domain without a new simulation.
  const [ex, ey, ez] = gridExtent(entry.grid);
  rows.push({
    label: "Domain",
    value: `${ex.toFixed(0)} × ${ey.toFixed(0)} × ${ez.toFixed(0)} m`,
  });

  // Mesh quality (from checkMesh, via the sidecar block): a compact summary of
  // the snappyHexMesh the solve ran on. Absent on cases converted before the
  // mesh_quality block existed — omit the rows rather than show blanks.
  const mq = entry.mesh_quality;
  if (mq) {
    rows.push(
      { label: "cells", value: mq.cells.toLocaleString("en-US") },
      { label: "max skew", value: mq.max_skewness.toFixed(3) },
      { label: "max non-orth", value: mq.max_non_orthogonality.toFixed(1) },
      { label: "max aspect", value: mq.max_aspect_ratio.toFixed(3) },
      { label: "mesh", value: mq.mesh_ok === false ? "broken" : "OK" },
    );
  }

  const badge = {
    label: "Lawson",
    value: `${ped.category} (p10 ${ped.p10.toFixed(2)} m/s)`,
    level: ped.category,
  };

  return { badge, rows, notes };
}

/** Render into a container element (browser-only; not exercised in node). */
export function renderMetricsPanel(el: HTMLElement, data: MetricsData): void {
  el.innerHTML = "";
  if (data.badge) {
    const b = document.createElement("div");
    b.className = `badge badge-${data.badge.level}`;
    b.textContent = data.badge.value;
    el.appendChild(b);
  }
  const list = document.createElement("dl");
  list.className = "metrics";
  for (const r of data.rows) {
    const dt = document.createElement("dt");
    dt.textContent = r.label;
    const dd = document.createElement("dd");
    dd.textContent = r.value;
    list.append(dt, dd);
  }
  el.appendChild(list);
  for (const n of data.notes) {
    const p = document.createElement("p");
    p.className = "note";
    p.textContent = n;
    el.appendChild(p);
  }
}
