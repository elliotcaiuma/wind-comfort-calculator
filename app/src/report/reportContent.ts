// The pure core of the Viewer's ⤓ Report / ⤓ Data exports: turns the data the
// Viewer already holds — the sidecar-derived CaseEntry, the workbench's
// SolvedJob record, the object's BakeConfig, the decoded field — into a
// structured ReportModel that reportHtml renders. No DOM, no fetch:
// node-testable.
//
// The report can only claim what exists: every section and row omits itself
// when its data is absent (the same leniency as the metrics panel) — a report
// never invents a number. Known-absent facts (per-face y⁺, the pressure/
// viscous force split) are stated as such, and the Limitations section carries
// the honest-claims text (see .claude/SOLVER-LIMITATIONS.md): the ~+15% RANS
// bluff-body Cd bias, the standard-air-only solver, the Aref convention, and
// "momentum balance is a diagnostic, not a validation".

import { windThetaPhi, type CaseEntry, type Vec3 } from "../data/cases";
import { formatFixedOrSci, formatForce, formatMetres } from "../data/format";
import {
  gridCoordArrays,
  pedestrianZoneStats,
  percentile,
  type LawsonCategory,
} from "../data/metrics";
import {
  fmtExp,
  fluidLabel,
  kinematicViscosity,
  pctToLevel,
  type BakeConfig,
} from "../data/bakeConfig";
import type { CaseNpz } from "../data/npz";
import type { SolvedJob } from "../data/workbenchModel";

/** The solver's documented template kinematic viscosity (m²/s): the case
 *  template hardcodes standard air, so Re is always computed with this — the
 *  honest value even when a non-air fluid phase is recorded. */
export const SOLVER_NU = 1.5e-5;

// ------------------------------------------------------------------ the model

/** The uploaded object the result was solved on — its name and (when the
 *  Viewer has placed it) the placed bbox in the solve's FOAM frame
 *  (post scale/flip/float — the same `BBox` renderCase renders from). */
export interface ObjectRef {
  name: string;
  bbox?: { min: Vec3; max: Vec3 };
}

/** Whole-field statistics over the decoded .npz (the Field-statistics section
 *  + the headline's Lawson row). |U| stats are over the NON-ZERO voxels only
 *  (zero = building interior / unsampled, per the converter); pressure over
 *  all of them; k/ω (when sampled) over their non-zero values. */
export interface FieldStats {
  magMin: number;
  magMax: number;
  magMean: number;
  magP10: number;
  /** peak |U| / U∞ (null when U∞ is unknown or zero — the field's peak is
   *  then reported without a ratio). */
  maxOverUinf: number | null;
  pMin: number;
  pMax: number;
  kMin?: number;
  kMax?: number;
  omegaMin?: number;
  omegaMax?: number;
  voxels: number;
  /** the sampled region's physical extent in metres (IJK extents × spacing). */
  extent: [number, number, number] | null;
  /** pedestrian-zone stats (0 ≤ z ≤ 2.5 m, the Lawson feed) — null when the
   *  zone holds no live flow (e.g. an all-interior field). */
  ped: { p10: number; p95: number; n: number; category: LawsonCategory } | null;
}

export interface ReportRow {
  label: string;
  value: string;
}

export interface ReportSection {
  title: string;
  rows?: ReportRow[];
  /** a ruled table (the convergence residuals): header + data rows. */
  table?: { header: string[]; rows: string[][] };
  /** a free-text note under the section (paragraphs separated by blank
   *  lines): the momentum-balance note, the Aref convention, limitations. */
  note?: string;
  /** an image slot the PDF layer fills from its own sources: the page-1
   *  scene snapshot lives before the sections; "chart" = the convergence
   *  plot inside the Convergence section. */
  image?: "chart";
}

export interface ReportModel {
  /** page-1 title (the object's name, or the building for a baked case). */
  title: string;
  /** the result key line under the title + the running header. */
  subtitle: string;
  /** the page-1 headline readout (Cd / Cl / Cs / q / Lawson). */
  headline: ReportRow[];
  sections: ReportSection[];
}

/** Everything the report can claim — every field optional and omitting
 *  itself downstream when absent (a baked case has no job/object/cfg; a
 *  reload before the npz decoded has no field; …). */
export interface ReportInput {
  /** the sidecar-derived case: grid, forces (+ convergence + mesh_quality). */
  entry: CaseEntry;
  /** the workbench record for this result (speed/θ/φ, series, fluid) —
   *  absent for a baked manifest case. */
  job?: SolvedJob | null;
  /** the uploaded object (name + placed bbox) — absent for a baked case. */
  object?: ObjectRef | null;
  /** the object's bake config (placement, domain, mesh zones, method, fluid). */
  cfg?: BakeConfig | null;
  field?: FieldStats | null;
  /** the sidecar's terrainType ("Open"/…) — CaseEntry drops app_state, so the
   *  caller passes it from the raw sidecar. */
  terrain?: string | null;
  /** the sidecar's created timestamp (ISO). */
  created?: string | null;
}

// -------------------------------------------------------------- field stats

/** Compute the field statistics for `npz` against its grid. `uInf` (the
 *  freestream speed) enables the peak-ratio; the pedestrian-zone stats reuse
 *  the same pure helpers the metrics panel does, so the report's Lawson
 *  number can't drift from the on-screen one. */
export function fieldStats(
  npz: CaseNpz,
  grid: CaseEntry["grid"],
  uInf?: number
): FieldStats {
  const { mag, pressure, k, omega } = npz;
  const nz: number[] = [];
  let sum = 0;
  let max = 0;
  for (let i = 0; i < mag.length; i++) {
    const v = mag[i]!;
    if (v <= 0) continue;
    sum += v;
    if (v > max) max = v;
    nz.push(v);
  }
  nz.sort((a, b) => a - b);
  let pMin = Infinity;
  let pMax = -Infinity;
  for (let i = 0; i < pressure.length; i++) {
    const v = pressure[i]!;
    if (v < pMin) pMin = v;
    if (v > pMax) pMax = v;
  }
  const nonZeroRange = (a: Float32Array): [number, number] | undefined => {
    let lo = Infinity;
    let hi = -Infinity;
    for (let i = 0; i < a.length; i++) {
      const v = a[i]!;
      if (v <= 0) continue;
      if (v < lo) lo = v;
      if (v > hi) hi = v;
    }
    return lo <= hi ? [lo, hi] : undefined;
  };
  const kR = k ? nonZeroRange(k) : undefined;
  const oR = omega ? nonZeroRange(omega) : undefined;
  const [nx, ny, nzd] = grid.dims;
  const extent: [number, number, number] | null =
    nx > 0 && ny > 0 && nzd > 0
      ? [
          (npz.extentMax[0] - npz.extentMin[0] + 1) * grid.spacing[0],
          (npz.extentMax[1] - npz.extentMin[1] + 1) * grid.spacing[1],
          (npz.extentMax[2] - npz.extentMin[2] + 1) * grid.spacing[2],
        ]
      : null;
  const { x, y, z } = gridCoordArrays(grid);
  const ped = pedestrianZoneStats(mag, x, y, z);
  return {
    magMin: nz.length > 0 ? nz[0]! : 0,
    magMax: max,
    magMean: nz.length > 0 ? sum / nz.length : 0,
    magP10: percentile(nz, 10),
    maxOverUinf: uInf !== undefined && uInf > 0 ? max / uInf : null,
    pMin: pressure.length > 0 ? pMin : 0,
    pMax: pressure.length > 0 ? pMax : 0,
    voxels: mag.length,
    extent,
    ped: ped.n > 0 ? ped : null,
    ...(kR ? { kMin: kR[0], kMax: kR[1] } : {}),
    ...(oR ? { omegaMin: oR[0], omegaMax: oR[1] } : {}),
  };
}

// --------------------------------------------------------- the section builders

/** Wind & environment: speed, direction (az/el in full words + the polar
 *  display pair via the shared `windThetaPhi` — never hand-rolled), terrain,
 *  the recorded fluid phase (with the standard-air caveat), and Re. */
function windSection(inp: ReportInput): ReportSection {
  const { entry } = inp;
  const { thetaDeg: th, phiDeg: ph } = windThetaPhi(entry.az, entry.el);
  const rows: ReportRow[] = [
    { label: "Wind speed", value: `${entry.speed} m/s` },
    {
      label: "Direction",
      value: `azimuth ${entry.az}°, elevation ${entry.el}° (polar θ ${th}°, φ ${ph}°)`,
    },
  ];
  if (inp.terrain) rows.push({ label: "Terrain", value: inp.terrain });
  const fluid = inp.job?.fluid ?? inp.cfg?.fluid;
  rows.push(
    fluid
      ? {
          label: "Fluid phase (recorded)",
          value: `${fluidLabel(fluid)} — ρ ${fluid.density} kg/m³, μ ${fmtExp(fluid.viscosity)} Pa·s, ν ${fmtExp(kinematicViscosity(fluid))} m²/s`,
        }
      : { label: "Fluid phase", value: "standard air (the solver's fluid)" }
  );
  const uInf = entry.forces?.U_inf_mps ?? entry.speed;
  if (entry.forces?.lRef_m) {
    rows.push({
      label: "Reynolds number",
      value: `≈ ${(uInf * entry.forces.lRef_m / SOLVER_NU).toExponential(2)} (U∞·lRef/ν, ν = ${SOLVER_NU} m²/s)`,
    });
  }
  return {
    title: "Wind & environment",
    rows,
    note:
      fluid && fluidLabel(fluid) !== "Air"
        ? "The solver solves the case template's standard air (ν = 1.5e-5 m²/s, ρ = 1.225 kg/m³) regardless of the recorded fluid phase — wiring it into the case is a flagged follow-up, not a bug."
        : "The case template solves standard air (ν = 1.5e-5 m²/s, ρ = 1.225 kg/m³).",
  };
}

/** Object & placement: name + placed dimensions, ground/free-air, the
 *  per-zone mesh controls (free % + the level they snap to), meshing method,
 *  turbulence model. Omitted entirely for a baked case. */
function objectSection(inp: ReportInput): ReportSection | null {
  const { object, cfg } = inp;
  if (!object && !cfg) return null;
  const rows: ReportRow[] = [];
  if (object) rows.push({ label: "Object", value: object.name });
  if (object?.bbox) {
    const dims = [0, 1, 2].map(
      (i) => formatMetres(object.bbox!.max[i]! - object.bbox!.min[i]!)
    );
    rows.push({
      label: "Dimensions (x · y · z)",
      value: `${dims[0]} × ${dims[1]} × ${dims[2]} m`,
    });
  }
  if (cfg) {
    rows.push({
      label: "Placement",
      value: cfg.ground
        ? cfg.floatHeight > 0
          ? `grounded, ${cfg.floatHeight} m above ground`
          : "grounded"
        : "free-air (no ground plane)",
    });
    rows.push({
      label: "Mesh zones (free % of base)",
      value: `background ${formatMetres(cfg.meshZones.baseCell)} m · wake ${cfg.meshZones.wake}% (snaps to level ${pctToLevel(cfg.meshZones.wake)}) · surface ${cfg.meshZones.surface}% (snaps to level ${pctToLevel(cfg.meshZones.surface)})`,
    });
    rows.push({
      label: "Meshing method",
      value:
        cfg.meshMethod === "polyhedral"
          ? "snappyHexMesh + polyDualMesh (polyhedral cells)"
          : "snappyHexMesh (hex cells)",
    });
    rows.push({
      label: "Turbulence model",
      value: cfg.turbulenceModel === "kEpsilon" ? "k-ε" : "k-ω SST (wall functions)",
    });
  }
  return rows.length > 0 ? { title: "Object & placement", rows } : null;
}

/** Domain & numerical setup: the grid (dims/spacing/extent), the object's
 *  domain clearances (the × multipliers + fixed increments — reported as
 *  configured, which is what the solve used), and the solver facts as
 *  documented template constants. */
function domainSection(inp: ReportInput): ReportSection {
  const { entry, cfg } = inp;
  const g = entry.grid;
  const [nx, ny, nzd] = g.dims;
  const rows: ReportRow[] = [
    {
      label: "Grid",
      value: `${nx} × ${ny} × ${nzd} voxels (origin ${g.origin
        .map((v) => v.toFixed(2))
        .join(", ")})`,
    },
    {
      label: "Spacing",
      value: `${formatMetres(g.spacing[0])} × ${formatMetres(g.spacing[1])} × ${formatMetres(g.spacing[2])} m`,
    },
    {
      label: "Extent (centre to centre)",
      value: `${((nx - 1) * g.spacing[0]).toFixed(2)} × ${((ny - 1) * g.spacing[1]).toFixed(2)} × ${((nzd - 1) * g.spacing[2]).toFixed(2)} m`,
    },
  ];
  if (cfg) {
    const m = cfg.domainMult;
    const inc = cfg.domainInc;
    rows.push({
      label: "Domain clearances (× own dim)",
      value: `+x ${m.px} / −x ${m.nx} / +y ${m.py} / −y ${m.ny} / +z ${m.pz} / −z ${m.nz}`,
    });
    rows.push({
      label: "Domain increments",
      value: `+${inc.px} / −${inc.nx} / +${inc.py} / −${inc.ny} / +${inc.pz} / −${inc.nz} m`,
    });
  }
  const s = entry.solver;
  rows.push({
    label: "Solver",
    value: s
      ? `${s.application} — ${s.turbulence ?? "RAS"} ${s.model}`
      : "simpleFoam (steady) — RAS k-ω SST + wall functions",
  });
  rows.push({
    label: "Solver viscosity",
    // "1.5e-5" written as a literal — the same notation every other
    // standard-air mention in the report uses (a template literal would
    // render the constant 1.5e-5 as 0.000015).
    value: `ν = 1.5e-5 m²/s (hardcoded in the case template — standard air)`,
  });
  return { title: "Domain & numerical setup", rows };
}

/** Mesh quality: the checkMesh block, one row per stat, rows omitting
 *  themselves when the stat is absent (the best-effort parse's contract). */
function meshQualitySection(inp: ReportInput): ReportSection | null {
  const q = inp.entry.mesh_quality;
  if (!q) return null;
  const num = (v: number | undefined, decimals: number, unit = ""): string | null =>
    v === undefined ? null : `${formatFixedOrSci(v, decimals)}${unit}`;
  const count = (v: number | undefined): string | null =>
    v === undefined ? null : v.toLocaleString();
  const rows: ReportRow[] = [];
  const push = (label: string, value: string | null): void => {
    if (value !== null) rows.push({ label, value });
  };
  push("Cells", count(q.cells));
  if (q.hexahedra !== undefined || q.polyhedra !== undefined)
    rows.push({
      label: "Cell types",
      value: `${q.hexahedra?.toLocaleString() ?? "–"} hex · ${q.polyhedra?.toLocaleString() ?? "–"} polyhedral`,
    });
  push("Faces", count(q.faces));
  push("Points", count(q.points));
  push("Max aspect ratio", num(q.max_aspect_ratio, 2, "×"));
  if (q.max_non_orthogonality !== undefined || q.avg_non_orthogonality !== undefined)
    rows.push({
      label: "Non-orthogonality (max · avg)",
      value: `${q.max_non_orthogonality !== undefined ? formatFixedOrSci(q.max_non_orthogonality, 1) : "–"}° · ${q.avg_non_orthogonality !== undefined ? formatFixedOrSci(q.avg_non_orthogonality, 1) : "–"}°`,
    });
  push("Max skewness", num(q.max_skewness, 2));
  if (q.min_volume !== undefined || q.max_volume !== undefined)
    rows.push({
      label: "Cell volume (min · max)",
      value: `${q.min_volume !== undefined ? formatFixedOrSci(q.min_volume, 2) : "–"} … ${q.max_volume !== undefined ? formatFixedOrSci(q.max_volume, 2) : "–"} m³`,
    });
  push("checkMesh verdict", q.mesh_ok === undefined ? null : q.mesh_ok ? "mesh OK" : "mesh NOT ok");
  if (rows.length === 0) return null;
  return {
    title: "Mesh quality (checkMesh)",
    rows,
    note: "checkMesh reports cell-quality bounds only — no per-face y⁺ (that needs a solved boundary layer). The wall-function first cell sits in the log-law region, not the viscous sublayer.",
  };
}

/** Convergence: iterations + Cd drift, the sidecar's start/final/min
 *  residuals table, the per-iteration chart when the record carries a series
 *  (else an honest "not recorded" note), and the momentum-balance diagnostic
 *  with its note VERBATIM from the sidecar. */
function convergenceSection(inp: ReportInput): ReportSection | null {
  const f = inp.entry.forces;
  if (!f) return null;
  const rows: ReportRow[] = [
    {
      label: "Iterations",
      value: `${f.iterations_total} total (coefficients averaged over the last ${f.iterations_averaged})`,
    },
  ];
  const drift = f.convergence?.cd_drift;
  if (drift != null)
    rows.push({
      label: "Cd drift (averaged window)",
      value: `${formatFixedOrSci(drift, 3)} (relative)`,
    });
  const notes: string[] = [];
  let table: ReportSection["table"];
  const res = f.convergence?.residuals;
  if (res) {
    const keys = ["Ux", "Uy", "Uz", "p", "k", "omega"];
    const leg = (v: number | undefined): string =>
      v === undefined ? "–" : formatFixedOrSci(v, 3);
    const data = keys
      .filter((k) => res[k] !== undefined)
      .map((k) => {
        const r = res[k]!;
        return [k, leg(r.start), leg(r.final), leg(r.min)];
      });
    if (data.length > 0)
      table = { header: ["equation", "start", "final", "min"], rows: data };
  }
  const section: ReportSection = {
    title: "Convergence",
    rows,
    ...(table ? { table } : {}),
  };
  if (inp.job?.series && inp.job.series.length > 0) section.image = "chart";
  else
    notes.push(
      "Per-iteration residuals were not recorded for this result, so its convergence chart is omitted; the table above is the sidecar's own start/final/min summary."
    );
  const mb = f.momentum_balance;
  if (mb && mb.valid && (mb.deficit_N != null || mb.ratio != null)) {
    rows.push({
      label: "Momentum balance (outflow plane)",
      value: `deficit ${mb.deficit_N != null ? formatForce(mb.deficit_N) : "–"} · ratio ${mb.ratio != null ? mb.ratio.toFixed(3) : "–"} · ${mb.passed === undefined ? "no band check recorded" : mb.passed ? "in the [0.75, 1.3] band" : "outside the [0.75, 1.3] band"}`,
    });
    if (mb.note) notes.push(mb.note);
  }
  if (notes.length > 0) section.note = notes.join("\n\n");
  return section;
}

const vec = (v: Vec3): string => `(${v[0].toFixed(0)}, ${v[1].toFixed(0)}, ${v[2].toFixed(0)})`;

/** Forces: the force vector (N), q, the coefficients, the reference-area
 *  convention (the one that surprises literature comparisons), CofR, and the
 *  force directions; the absent pressure/viscous split is stated as absent. */
function forcesSection(inp: ReportInput): ReportSection | null {
  const f = inp.entry.forces;
  if (!f) return null;
  const rows: ReportRow[] = [
    { label: "Drag Fd", value: formatForce(f.Fd_N) },
    { label: "Lift Fl", value: formatForce(f.Fl_N) },
    { label: "Side Fs", value: formatForce(f.Fside_N) },
    { label: "Total", value: formatForce(f.Ftotal_N) },
    { label: "Dynamic pressure q", value: `${f.q_Pa} Pa` },
    { label: "Freestream", value: `U∞ = ${f.U_inf_mps} m/s, ρ = ${f.rho_kgm3} kg/m³` },
    {
      label: "Cd / Cl / Cs",
      value: `${formatFixedOrSci(f.Cd, 4)} / ${formatFixedOrSci(f.Cl, 4)} / ${formatFixedOrSci(f.Cs, 4)}`,
    },
    {
      label: "Reference area",
      value: `Aref = ${f.Aref_m2} m² (bounding-box projected, lRef = ${f.lRef_m} m)`,
    },
    {
      label: "Centre of force",
      value: `(${f.CofR.map((v) => v.toFixed(3)).join(", ")}) m`,
    },
    {
      label: "Force directions",
      value: `drag ${vec(f.dragDir)} · lift ${vec(f.liftDir)} · side ${vec(f.sideDir)}`,
    },
  ];
  const notes: string[] = [
    "Cd is on the bounding-box projected reference area (Aref = lRef²): for a box that is the exact face; for a sphere the box basis is the disk basis ÷ 0.785.",
  ];
  if (f.F_pressure == null || f.F_viscous == null)
    notes.push("The pressure/viscous force split is not recorded for this result (null in the sidecar).");
  return { title: "Forces", rows, note: notes.join("\n\n") };
}

/** Field statistics over the sampled .npz (the decoded field, whole-domain). */
function fieldSection(inp: ReportInput): ReportSection | null {
  const s = inp.field;
  if (!s) return null;
  const rows: ReportRow[] = [
    {
      label: "|U| (non-zero voxels)",
      value: `min ${s.magMin.toFixed(3)} · max ${s.magMax.toFixed(3)} · mean ${s.magMean.toFixed(3)} · p10 ${s.magP10.toFixed(3)} m/s`,
    },
  ];
  if (s.maxOverUinf != null)
    rows.push({ label: "Peak |U| / U∞", value: `${s.maxOverUinf.toFixed(2)}×` });
  rows.push({
    label: "Pressure range",
    value: `${formatFixedOrSci(s.pMin, 3)} … ${formatFixedOrSci(s.pMax, 3)} Pa`,
  });
  if (s.kMin !== undefined && s.kMax !== undefined)
    rows.push({
      label: "Turbulence k (TKE)",
      value: `${formatFixedOrSci(s.kMin, 2)} … ${formatFixedOrSci(s.kMax, 2)} m²/s²`,
    });
  if (s.omegaMin !== undefined && s.omegaMax !== undefined)
    rows.push({
      label: "Turbulence ω",
      value: `${formatFixedOrSci(s.omegaMin, 2)} … ${formatFixedOrSci(s.omegaMax, 2)} 1/s`,
    });
  if (s.ped)
    rows.push({
      label: "Pedestrian zone (Lawson)",
      value: `p10 ${s.ped.p10.toFixed(2)} m/s (${s.ped.n.toLocaleString()} voxels) → ${s.ped.category}`,
    });
  rows.push({ label: "Sampled voxels", value: s.voxels.toLocaleString() });
  if (s.extent)
    rows.push({
      label: "Sampled extent",
      value: `${s.extent[0].toFixed(2)} × ${s.extent[1].toFixed(2)} × ${s.extent[2].toFixed(2)} m`,
    });
  return { title: "Field statistics (sampled field)", rows };
}

/** The honest-claims close, derived from .claude/SOLVER-LIMITATIONS.md: what
 *  to believe, what not to, and the ceiling. Static on purpose — these are
 *  the solver's documented limits, not per-result data. */
function limitationsSection(): ReportSection {
  return {
    title: "Limitations",
    note: [
      "• Drag coefficient: RANS k-ω SST with wall functions over-predicts bluff-body drag by roughly +15% (a 1 m free-air cube reads ≈1.20–1.22 against ≈1.05 in the literature) — the model reads the separated base suction as too low-pressure, and the wall-function first cell (log-law region) guesses the sharp-edge separation rather than resolving it. Resolving the boundary layer (y⁺ ≲ 1) plus a finer surface mesh closes most of it (≈1.10–1.15); only LES/DES reaches the literature value.",
      "• The velocity field — which drives the Lawson comfort categories, i.e. the actual product — is far more accurate than the Cd error implies.",
      "• The momentum-balance line is a diagnostic, not a validation: a single-face outflow deficit only passes with a fully recovered wake. The forceCoeffs surface integral (Cd) is the drag authority.",
      "• The solver solves standard air (ν = 1.5e-5 m²/s, ρ = 1.225 kg/m³); a recorded non-air fluid phase is not wired into the case yet.",
    ].join("\n"),
  };
}

// ------------------------------------------------------------------- assembly

/** Build the ReportModel from the available data, in fixed order, omitting
 *  every section (and within it, every row) whose data is absent. Never
 *  throws on a partial input — the report degrades, like the metrics panel. */
export function reportSections(input: ReportInput): ReportModel {
  const { entry } = input;
  const f = entry.forces;
  const title =
    input.object?.name ||
    (entry.building
      ? entry.facade
        ? `${entry.building} / ${entry.facade}`
        : entry.building
      : entry.key);
  const sections: ReportSection[] = [];
  const push = (s: ReportSection | null): void => {
    if (!s) return;
    const empty = !s.rows?.length && !s.table && !s.note && !s.image;
    if (!empty) sections.push(s);
  };
  push(windSection(input));
  push(objectSection(input));
  push(domainSection(input));
  push(meshQualitySection(input));
  push(convergenceSection(input));
  push(forcesSection(input));
  push(fieldSection(input));
  push(limitationsSection());
  const headline: ReportRow[] = [];
  if (f) {
    headline.push(
      { label: "Cd", value: formatFixedOrSci(f.Cd, 4) },
      { label: "Cl", value: formatFixedOrSci(f.Cl, 4) },
      { label: "Cs", value: formatFixedOrSci(f.Cs, 4) },
      { label: "q", value: `${f.q_Pa} Pa` }
    );
  }
  if (input.field?.ped) {
    const p = input.field.ped;
    headline.push({
      label: "Lawson (pedestrian)",
      value: `p10 ${p.p10.toFixed(2)} m/s → ${p.category}`,
    });
  }
  return { title, subtitle: `result ${entry.key}`, headline, sections };
}

// ------------------------------------------------------------------- naming

/** Strip the characters a file name can't carry (path separators, the Windows
 *  set) — the one sanitizer both downloads share. */
export function sanitizeFileName(s: string): string {
  return s.replace(/[\\/:*?"<>|]/g, "_").trim() || "result";
}

/** The shared export-name stem `<object>-<speed>m-θ<θ>-φ<φ>` (mirrors the
 *  workbench's convergence-plot naming); a bare name when no job (a baked
 *  case has no per-job speed/θ/φ in the report's hands). */
export function resultStem(
  name: string,
  job: Pick<SolvedJob, "speed" | "thetaDeg" | "phiDeg"> | null | undefined
): string {
  const n = sanitizeFileName(name);
  if (!job) return n;
  const a = (v: number): string => (Number.isInteger(v) ? String(v) : v.toFixed(1));
  return `${n}-${a(job.speed)}m-θ${a(job.thetaDeg)}-φ${a(job.phiDeg)}`;
}

export function reportFileName(
  name: string,
  job?: Pick<SolvedJob, "speed" | "thetaDeg" | "phiDeg"> | null
): string {
  return `report-${resultStem(name, job)}.pdf`;
}

export function dataFileName(
  name: string,
  job?: Pick<SolvedJob, "speed" | "thetaDeg" | "phiDeg"> | null
): string {
  return `data-${resultStem(name, job)}.zip`;
}

/** The README.txt for the ⤓ Data zip: what the files are, where they came
 *  from, and the report's sections flattened — so the archive stands alone
 *  on a machine that has never seen the app. */
export function dataReadme(
  model: ReportModel,
  key: string,
  objectName: string | null,
  created: string | null | undefined
): string {
  const lines: string[] = [];
  lines.push("wind-comfort-calculator — result data");
  lines.push(`object: ${objectName ?? "(baked case — no uploaded object)"}`);
  lines.push(`result key: ${key}`);
  if (created) lines.push(`created: ${created}`);
  lines.push("");
  lines.push("contents:");
  lines.push(`  ${key}.json   sidecar (forces, mesh quality, grid, convergence)`);
  lines.push(`  ${key}.npz     sampled field (velocity / pressure / |U| [+ k/ω] + extents)`);
  if (objectName) lines.push(`  ${sanitizeFileName(objectName)}.ply   the object mesh as imported`);
  lines.push("  README.txt    this file");
  lines.push("");
  for (const s of model.sections) {
    lines.push(`[${s.title}]`);
    for (const r of s.rows ?? []) lines.push(`  ${r.label}: ${r.value}`);
    if (s.table) {
      lines.push(`  ${s.table.header.join(" | ")}`);
      for (const row of s.table.rows) lines.push(`  ${row.join(" | ")}`);
    }
    if (s.note) for (const para of s.note.split("\n\n")) lines.push(`  ${para}`);
    lines.push("");
  }
  return lines.join("\n");
}
