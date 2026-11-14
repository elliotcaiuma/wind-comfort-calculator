// Metrics panel (Phase 1 S7): formats a CaseEntry + computed comfort/Cp stats
// into display rows. `computeMetrics` is pure (unit-tested against the tower
// case sidecar to 3 decimals); `renderMetricsPanel` is the thin DOM assembly
// and is only called from the browser entry point.

import { windThetaPhi, type CaseEntry, type GridInfo, type SolverTolerance } from "../data/cases";
import type { CpStats, LawsonCategory, PedestrianStats } from "../data/metrics";
import {
  FLUID_PRESET_LABEL,
  fluidPresetOf,
  fmtExp,
  kinematicViscosity,
  type FluidPhase,
} from "../data/bakeConfig";
import { formatFixedOrSci, formatForce } from "../data/format";

export interface MetricRow {
  label: string;
  value: string;
}
/** A collapsible group of metric rows (Phase 1.6 F.3). */
export interface MetricSection {
  id:
    | "forces"
    | "flow"
    | "fluid"
    | "convergence"
    | "pressure"
    | "mesh"
    | "domain"
    | "solver";
  title: string;
  rows: MetricRow[];
}
export interface MetricsData {
  badge: { label: string; value: string; level: LawsonCategory } | null;
  sections: MetricSection[];
}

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

/** OpenFOAM RAS model id → display name; unknown ids pass through raw
 *  (never invent a name for a model we don't recognise). */
export function solverModelLabel(model: string): string {
  switch (model) {
    case "kOmegaSST":
      return "k-ω SST";
    case "kEpsilon":
      return "k-ε";
    case "SpalartAllmaras":
      return "Spalart-Allmaras";
    default:
      return model;
  }
}

/** OpenFOAM equation-set name → compact label: "U|k|omega|nut" → "U, k, ω, νt". */
export function solverEquationsLabel(equations: string): string {
  return equations
    .split("|")
    .map((e) => (e === "omega" ? "ω" : e === "nut" ? "νt" : e))
    .join(", ");
}

/** Tolerance formatting without float noise: 1e-6 → "1e-6", 0.1 → "0.1". */
export function fmtTol(n: number): string {
  if (n >= 1e-3) return String(n);
  return n.toExponential().replace(/\.?0+e/, "e");
}

export function computeMetrics(
  entry: CaseEntry,
  ped: PedestrianStats,
  cp: CpStats,
  fluid?: FluidPhase
): MetricsData {
  const sections: MetricSection[] = [];
  const f = entry.forces;

  if (f) {
    sections.push({
      id: "forces",
      title: "Forces",
      rows: [
        { label: "Fd", value: formatForce(f.Fd_N) },
        { label: "Fl", value: formatForce(f.Fl_N) },
        { label: "Fs", value: formatForce(f.Fside_N) },
        { label: "Ftotal", value: formatForce(f.Ftotal_N) },
        { label: "Cd", value: f.Cd.toFixed(3) },
        { label: "Cl", value: f.Cl.toFixed(3) },
        { label: "Cs", value: f.Cs.toFixed(3) },
      ],
    });

    // Re uses the fluid's OWN ν (μ/ρ) so the Re row stays consistent with the
    // "Fluid phase" ν readout rendered right below it — a water/custom result
    // must not be ranked against air's 1.5e-5. Falls back to air (the solver's
    // standard fluid) when the caller has no fluid context.
    const nu = fluid ? kinematicViscosity(fluid) : NU_AIR;
    const re = reynolds(f.U_inf_mps, f.lRef_m, Number.isNaN(nu) ? NU_AIR : nu);
    const { thetaDeg, phiDeg } = windThetaPhi(entry.az, entry.el);
    sections.push({
      id: "flow",
      title: "Flow conditions",
      rows: [
        { label: "q", value: `${formatFixedOrSci(f.q_Pa, 3)} Pa` },
        { label: "Aref", value: `${f.Aref_m2.toFixed(0)} m²` },
        { label: "U∞", value: `${formatFixedOrSci(f.U_inf_mps, 1)} m/s` },
        { label: "Re", value: `${fmtRe(re)} (${flowRegime(re)})` },
        { label: "φ", value: `${phiDeg}°` },
        { label: "θ", value: `${thetaDeg}°` },
      ],
    });

    // Fluid phase — the fluid the field represents, directly under Flow
    // conditions. Standard air for baked cases (what the pre-bake solved); the
    // viewed object's OWN recorded fluid for a solved upload (its BakeConfig).
    // ν is derived (μ/ρ) — display only. Omitted when the caller has no fluid
    // context (mirrors the mesh-quality / solver omission rule).
    if (fluid) {
      const nu = kinematicViscosity(fluid);
      sections.push({
        id: "fluid",
        title: "Fluid phase",
        rows: [
          { label: "preset", value: FLUID_PRESET_LABEL[fluidPresetOf(fluid)] },
          { label: "ρ", value: `${fluid.density.toFixed(3)} kg/m³` },
          { label: "μ", value: `${fmtExp(fluid.viscosity)} Pa·s` },
          { label: "ν", value: Number.isNaN(nu) ? "–" : `${fmtExp(nu)} m²/s` },
        ],
      });
    }

    const conv: MetricRow[] = [
      { label: "iters", value: `${f.iterations_averaged}` },
      {
        label: "Cd drift",
        value:
          f.convergence.cd_drift != null
            ? f.convergence.cd_drift.toFixed(3)
            : "n/a",
      },
    ];
    // Single-face momentum deficit: a DIAGNOSTIC, not a drag validation.
    // Show the ratio and, when it leaves [0.75, 1.3], say so — never let a
    // failing diagnostic read as a pass.
    const mb = f.momentum_balance;
    if (mb.ratio != null) {
      const suffix = mb.passed ? "" : " (diagnostic)";
      conv.push({ label: "momentum", value: `${mb.ratio.toFixed(3)}${suffix}` });
    }
    sections.push({ id: "convergence", title: "Convergence", rows: conv });
  }

  sections.push({
    id: "pressure",
    title: "Pressure (Cp)",
    rows: [
      { label: "Cp max", value: cp.max.toFixed(3) },
      { label: "Cp min", value: cp.min.toFixed(3) },
      { label: "Cp mean-abs", value: cp.meanAbs.toFixed(3) },
      { label: "Cp std", value: cp.std.toFixed(3) },
      { label: "Cp p95", value: cp.p95.toFixed(3) },
    ],
  });

  // Domain span — always available from the grid. Readout-only: the viewer
  // cannot resize the domain without a new simulation.
  const [ex, ey, ez] = gridExtent(entry.grid);
  sections.push({
    id: "domain",
    title: "Domain",
    rows: [
      {
        label: "Domain",
        value: `${ex.toFixed(0)} × ${ey.toFixed(0)} × ${ez.toFixed(0)} m`,
      },
    ],
  });

  // Mesh quality (from checkMesh, via the sidecar block): a compact summary of
  // the snappyHexMesh the solve ran on. Absent on cases converted before the
  // mesh_quality block existed — omit the section rather than show blanks.
  const mq = entry.mesh_quality;
  if (mq) {
    // The block is a best-effort parse of checkMesh: render each stat only when
    // the field is present, so a partial block degrades to fewer rows instead
    // of throwing on a missing number.
    const mesh: MetricRow[] = [];
    if (mq.cells != null)
      mesh.push({ label: "cells", value: mq.cells.toLocaleString("en-US") });
    if (mq.max_skewness != null)
      mesh.push({ label: "max skew", value: mq.max_skewness.toFixed(3) });
    if (mq.max_non_orthogonality != null)
      mesh.push({ label: "max non-orth", value: mq.max_non_orthogonality.toFixed(1) });
    if (mq.max_aspect_ratio != null)
      mesh.push({ label: "max aspect", value: mq.max_aspect_ratio.toFixed(3) });
    // Verdict: "OK" only when checkMesh said so, "broken" on failure, "n/a" when
    // the verdict line was absent — never assert a pass we didn't see.
    mesh.push({
      label: "mesh",
      value: mq.mesh_ok === false ? "broken" : mq.mesh_ok === true ? "OK" : "n/a",
    });
    sections.push({ id: "mesh", title: "Mesh quality", rows: mesh });
  }

  // Solver (from the template-derived block): what the solve was actually run
  // with. Absent on cases staged before the solver block existed — omit the
  // section rather than show blanks, mirroring the mesh-quality treatment.
  const sv = entry.solver;
  if (sv) {
    const model = solverModelLabel(sv.model);
    const solver: MetricRow[] = [
      { label: "model", value: sv.turbulence ? `${model} (${sv.turbulence})` : model },
      { label: "application", value: sv.application },
    ];
    const groups = sv.solvers ?? [];
    // One row summarising a per-group attribute: a bare value when every group
    // shares it, else one label-first value per group ("p: 0.1 · U, k, ω, νt:
    // 0.3"). The label leads (not trailing) so each pair reads as
    // "equations: setting". null when no group carries the attribute.
    const groupRow = (
      pick: (g: SolverTolerance) => string | undefined
    ): string | null => {
      const vals = groups.map(pick).filter((v): v is string => v != null);
      if (vals.length === 0) return null;
      if (vals.every((v) => v === vals[0])) return vals[0]!;
      return groups
        .map((g) =>
          pick(g) != null ? `${solverEquationsLabel(g.equations)}: ${pick(g)}` : null
        )
        .filter((s): s is string => s != null)
        .join(" · ");
    };
    const tol = (pick: (g: SolverTolerance) => number | undefined) =>
      groupRow((g) => {
        const v = pick(g);
        return v != null ? fmtTol(v) : undefined;
      });
    const lin = groupRow((g) => g.solver);
    const abs = tol((g) => g.tolerance);
    const rel = tol((g) => g.relTol);
    if (lin != null) solver.push({ label: "linear solver", value: lin });
    if (abs != null) solver.push({ label: "abs tolerance", value: abs });
    if (rel != null) solver.push({ label: "rel tolerance", value: rel });
    sections.push({ id: "solver", title: "Solver", rows: solver });
  }

  const badge = {
    label: "Lawson",
    value: `${ped.category} (p10 ${formatFixedOrSci(ped.p10, 2)} m/s)`,
    level: ped.category,
  };

  return { badge, sections };
}

/**
 * Sections open on first render — empty, so every metrics section starts
 * collapsed (the user's open/closed choice still persists across reloads via
 * `priorOpen` below, so a section they expand stays open when they switch cases).
 */
const OPEN_BY_DEFAULT = new Set<string>();

/** Render into a container element (browser-only; not exercised in node). */
export function renderMetricsPanel(el: HTMLElement, data: MetricsData): void {
  // The comfort badge is a PERSISTENT slot at the top of the aside (index 0),
  // updated in place each load. It is kept OUT of .metrics-body so the Display
  // menu — a persistent sibling main.ts inserts between the badge and
  // .metrics-body — reads as the section just above FORCES (matching the
  // metrics-section UI), with the badge on top.
  let badgeSlot = el.querySelector<HTMLElement>(".metrics-badge");
  if (!badgeSlot) {
    badgeSlot = document.createElement("div");
    badgeSlot.className = "metrics-badge";
    el.prepend(badgeSlot); // first render: above any persistent controls
  }
  badgeSlot.replaceChildren();
  if (data.badge) {
    const b = document.createElement("div");
    b.className = `badge badge-${data.badge.level}`;
    b.textContent = data.badge.value;
    badgeSlot.appendChild(b);
  }

  // Rebuild ONLY the metric sections, inside a dedicated .metrics-body child
  // that is created once (right after the badge) and reused. Persistent controls
  // the caller appends directly to `el` (the coordinate + point-inspection
  // blocks) are siblings of .metrics-body and are never touched here — so a
  // case reload neither collapses their state nor forces a re-append.
  let body = el.querySelector<HTMLElement>(".metrics-body");
  if (!body) {
    body = document.createElement("div");
    body.className = "metrics-body";
    el.insertBefore(body, badgeSlot.nextSibling);
  }
  // Preserve the user's open/closed choice per section across a reload: the
  // panel is rebuilt from scratch on every load, so without this a section the
  // user had expanded (e.g. Convergence) would snap back to its default when
  // they pick a new speed. On the first render there is no prior state, so the
  // defaults below apply.
  const priorOpen = new Map<string, boolean>();
  for (const d of body.querySelectorAll<HTMLDetailsElement>("details.metrics-section")) {
    const id = d.dataset.id;
    if (id) priorOpen.set(id, d.open);
  }
  body.innerHTML = "";
  for (const s of data.sections) {
    const details = document.createElement("details");
    details.className = "metrics-section";
    details.dataset.id = s.id;
    details.open = priorOpen.get(s.id) ?? OPEN_BY_DEFAULT.has(s.id);
    const summary = document.createElement("summary");
    summary.textContent = s.title;
    details.appendChild(summary);
    const list = document.createElement("dl");
    list.className = "metrics";
    for (const r of s.rows) {
      const dt = document.createElement("dt");
      dt.textContent = r.label;
      const dd = document.createElement("dd");
      dd.textContent = r.value;
      list.append(dt, dd);
    }
    details.appendChild(list);
    body.appendChild(details);
  }
}
