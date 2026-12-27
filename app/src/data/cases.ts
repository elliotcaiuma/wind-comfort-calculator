// Case manifest model + sidecar parsing.
//
// The sidecar `<key>.json` is written by scripts/convert_building_cfd.py
// (app_state carries the omni:rtwt:app_state: prefix; grid block; optional
// forces block from scripts/postprocess_forces.py). `app/public/
// cache/manifest.json` (written by scripts/stage_public.py) is
// `{cases: CaseEntry[]}` — one entry per staged sidecar.

import { cacheKey } from "./cachekey";

export type Vec3 = [number, number, number];

export interface GridInfo {
  origin: Vec3;
  spacing: Vec3;
  dims: [number, number, number];
}

/** One equation's residual summary across the run, as the sidecar records it
 *  (`convergence.residuals[<eq>]`): the first, last, and minimum residual the
 *  solver logged. Fields optional — the converter's best-effort parse can
 *  omit one (older sidecars), and consumers render "–" for an absent leg. */
export interface ResidualRange {
  start?: number;
  final?: number;
  min?: number;
}

export interface ConvergenceInfo {
  cd_drift: number | null;
  residuals: Record<string, ResidualRange>;
}

export interface MomentumBalance {
  deficit_N: number | null;
  ratio: number | null;
  valid: boolean;
  /** Whether the ratio landed in the [0.75, 1.3] validation band. Absent on
   *  older sidecars; `valid` only means "el=0, applicable", not "passed". */
  passed?: boolean;
  /** The outflow face's sample-point count the deficit was integrated over
   *  (informational — the real sidecars carry it). Absent on older sidecars. */
  n_points?: number;
  /** Human note explaining a failing diagnostic (wake not recovered, etc.). */
  note?: string;
}

export interface ForcesInfo {
  Fd_N: number;
  Fl_N: number;
  Fside_N: number;
  Ftotal_N: number;
  F_pressure: number | null;
  F_viscous: number | null;
  Cd: number;
  Cl: number;
  Cs: number;
  q_Pa: number;
  rho_kgm3: number;
  U_inf_mps: number;
  Aref_m2: number;
  lRef_m: number;
  CofR: Vec3;
  dragDir: Vec3;
  liftDir: Vec3;
  sideDir: Vec3;
  iterations_total: number;
  iterations_averaged: number;
  convergence: ConvergenceInfo;
  momentum_balance: MomentumBalance;
}

/** Mesh-quality summary from OpenFOAM checkMesh (scripts/check_mesh.py).
 *  Absent on cases converted before the mesh_quality block existed. checkMesh
 *  reports cell/face-quality bounds only — no per-face y+ (that needs a solved
 *  boundary layer).
 *
 *  Each stat is optional: `parse_checkmesh` is a best-effort text parse that
 *  emits a field only when checkMesh printed a matching line, and guarantees
 *  at least `cells`. Consumers (the metrics panel) render a row only when the
 *  field is present, so a partial block degrades to fewer rows instead of
 *  throwing. */
export interface MeshQuality {
  cells?: number;
  faces?: number;
  points?: number;
  internal_faces?: number;
  boundary_patches?: number;
  faces_per_cell?: number;
  hexahedra?: number;
  polyhedra?: number;
  min_face_area?: number;
  max_face_area?: number;
  min_volume?: number;
  max_volume?: number;
  total_volume?: number;
  max_cell_openness?: number;
  max_aspect_ratio?: number;
  max_non_orthogonality?: number;
  avg_non_orthogonality?: number;
  max_skewness?: number;
  /** checkMesh verdict; absent when no verdict line was parsed. */
  mesh_ok?: boolean;
}

/** Solver/model settings the case was solved with. Derived by
 *  scripts/stage_public.py from `data/case_template/` (the single template
 *  every bake is generated from) — computed once, then stamped per-entry into
 *  the manifest so the block can later be overridden per case. Absent on
 *  manifests staged before the block existed — the metrics panel omits the
 *  section. */
export interface SolverTolerance {
  /** Equation set as solved (e.g. "p", "U|k|omega|nut"). */
  equations: string;
  /** Linear solver (e.g. "GAMG", "PBiCGStab"). */
  solver?: string;
  /** Absolute residual tolerance (OpenFOAM `tolerance`). */
  tolerance?: number;
  /** Relative residual tolerance (OpenFOAM `relTol`). */
  relTol?: number;
}

export interface SolverInfo {
  /** Solver application (e.g. "simpleFoam"). */
  application: string;
  /** Turbulence model id (e.g. "kOmegaSST"). */
  model: string;
  /** "RAS" | "LES" | "laminar" (turbulenceProperties simulationType). */
  turbulence?: string;
  /** Per-equation-group solver settings; the `*Final` corrector groups
   *  (relTol 0) are deliberately not in the block. */
  solvers?: SolverTolerance[];
}

export interface CaseEntry {
  key: string;
  building: string;
  facade: string;
  speed: number;
  az: number;
  el: number;
  grid: GridInfo;
  forces?: ForcesInfo;
  /** checkMesh quality of the snappyHexMesh the solve ran on. */
  mesh_quality?: MeshQuality;
  /** Solver/model/tolerances of the bake (template-derived, see above). */
  solver?: SolverInfo;
  /** Building base height above the ground plane, m. Present (> 0) only for
   *  floating cases; the mesh is lifted by this in three coords to match the
   *  field, and the cache key is distinct from the on-ground counterpart. */
  floatHeight?: number;
}

export interface Manifest {
  cases: CaseEntry[];
}

export interface Sidecar {
  prim_path: string;
  requested_outputs: string[];
  app_state: Record<string, string>;
  created: string;
  grid: GridInfo;
  forces?: ForcesInfo;
  mesh_quality?: MeshQuality;
}

const PREFIX = "omni:rtwt:app_state:";

/** Build a CaseEntry from a sidecar: strips the app_state prefix, recomputes
 *  the key from the plain attr values (byte-matches the converter), and
 *  decodes `buildingConfig` + `windDirection`. */
export function caseFromSidecar(s: Sidecar): CaseEntry {
  const attrs: Record<string, string> = {};
  for (const [k, v] of Object.entries(s.app_state)) {
    if (k.startsWith(PREFIX)) attrs[k.slice(PREFIX.length)] = v;
  }
  const dir = attrs.windDirection ?? "az=0;el=0";
  const m = dir.match(/az=([-+0-9.eE]+)\s*;\s*el=([-+0-9.eE]+)/);
  const cfg = attrs.buildingConfig ?? "";
  const [building, facade] = cfg.split("_");
  const fh = attrs.floatHeight;
  return {
    key: cacheKey(attrs),
    building: building ?? "",
    facade: facade ?? "",
    speed: Number(attrs.windSpeed ?? 0),
    az: m ? Number(m[1]) : 0,
    el: m ? Number(m[2]) : 0,
    grid: s.grid,
    forces: s.forces,
    mesh_quality: s.mesh_quality,
    ...(fh != null ? { floatHeight: Number(fh) } : {}),
  };
}

/** Parse `app/public/cache/manifest.json` text. */
export function parseManifest(text: string): Manifest {
  const j = JSON.parse(text) as Manifest;
  if (!Array.isArray(j.cases)) throw new Error("manifest: missing cases array");
  return j;
}

/** Parse a `<key>.json` sidecar text (written by convert_building_cfd.py) into a
 *  Sidecar. The `grid` block is the one field the viewer can't render without, so
 *  a sidecar missing it is rejected loudly rather than half-loaded. */
export function parseSidecar(text: string): Sidecar {
  const j = JSON.parse(text) as Sidecar;
  if (!j.grid || !Array.isArray(j.grid.origin)) throw new Error("sidecar: missing grid");
  return j;
}

export interface CaseSelection {
  building: string;
  facade: string;
  speed: number;
  az: number;
  el: number;
}

/** Exact building/facade/speed; az/el matched to 0.05 deg (live runs carry
 *  one-decimal angles). Shared by findCase and findModeKey. */
function sameCase(c: CaseEntry, sel: CaseSelection): boolean {
  return (
    c.building === sel.building &&
    c.facade === sel.facade &&
    Math.abs(c.speed - sel.speed) < 1e-6 &&
    Math.abs(c.az - sel.az) < 0.05 &&
    Math.abs(c.el - sel.el) < 0.05
  );
}

export function findCase(
  man: Manifest,
  sel: CaseSelection
): CaseEntry | undefined {
  return man.cases.find((c) => sameCase(c, sel));
}

/** Ground/float placement of a case: "float" when the building is raised off
 *  the ground plane (floatHeight > 0), "ground" otherwise. */
export type GroundFloatMode = "ground" | "float";

export function caseMode(c: CaseEntry): GroundFloatMode {
  return (c.floatHeight ?? 0) > 0 ? "float" : "ground";
}

/** The " (float h=N)" suffix a float case's label/title carries; "" for a
 *  ground case. Shared by casePicker's caseLabel (ui/casePicker.ts) and the
 *  gallery card title (ui/galleryCard.ts) so the float-label convention has one
 *  source of truth. */
export function floatSuffix(c: CaseEntry): string {
  return caseMode(c) === "float" ? ` (float h=${c.floatHeight})` : "";
}

/** Key of the case in `mode` for the same (building, facade, speed, az, el) as
 *  `entry`, or null when no such case is cached. Used by the Ground/Float
 *  toggle to load the paired case (or disable the option when unpaired). */
export function findModeKey(
  man: Manifest,
  entry: CaseEntry,
  mode: GroundFloatMode
): string | null {
  const key = man.cases.find(
    (c) => sameCase(c, entry) && caseMode(c) === mode
  )?.key;
  return key ?? null;
}

// ---------------------------------------------------------------------------
// Grouped case selector (Phase 2 P2.4): building → facade → speed → az →
// placement. These are the pure data-layer primitives the cascading UI composes;
// the DOM layer (ui/controls.ts) stays thin and is fact-checked, not unit-tested.

/** The full grouped selection. `el` is 0 for the pre-baked matrix and kept
 *  explicit so the lookup stays unambiguous if elevation variants land in
 *  Phase 5. */
export interface GroupedSelection {
  building: string;
  facade: string;
  speed: number;
  az: number;
  el?: number;
  mode: GroundFloatMode;
}

/** A partial grouped selection: only the set fields constrain the match (unset
 *  fields match every case). */
export interface PartialGroupedSelection {
  building?: string;
  facade?: string;
  speed?: number;
  az?: number;
  el?: number;
  mode?: GroundFloatMode;
}

function near(a: number, b: number): boolean {
  return Math.abs(a - b) < 0.05;
}

/** Cases matching every field set in `sel` (az/el to 0.05°, speed exact,
 *  building/facade exact, mode by caseMode). Drives the cascading option lists. */
export function filterCases(
  cases: CaseEntry[],
  sel: PartialGroupedSelection
): CaseEntry[] {
  return cases.filter(
    (c) =>
      (sel.building === undefined || c.building === sel.building) &&
      (sel.facade === undefined || c.facade === sel.facade) &&
      (sel.speed === undefined || Math.abs(c.speed - sel.speed) < 1e-6) &&
      (sel.az === undefined || near(c.az, sel.az)) &&
      (sel.el === undefined || near(c.el, sel.el)) &&
      (sel.mode === undefined || caseMode(c) === sel.mode)
  );
}

/** Distinct, ascending values of `pick` across `cases` — the option lists for
 *  the cascading selects (numbers sort numerically, strings lexicographically). */
export function distinctValues<T extends string | number>(
  cases: CaseEntry[],
  pick: (c: CaseEntry) => T
): T[] {
  return [...new Set(cases.map(pick))].sort((a, b) =>
    a < b ? -1 : a > b ? 1 : 0
  );
}

/** θ (polar angle from +z / straight up) for a wind elevation el — the
 *  display-only conversion θ = 90° − el. Centralized so the convention lives in
 *  one place (UI-GUIDE §5 says "don't hand-roll 90 − el"); used anywhere a
 *  single el is turned into its θ label (the case picker's θ options, the
 *  gallery panel's θ select, the Setup wind controls). */
export function thetaDeg(el: number): number {
  return 90 - el;
}

/** The inverse of `thetaDeg` — a polar θ back to its data elevation el = 90° − θ.
 *  Kept next to the forward half so the θ/φ convention (UI-GUIDE §5) lives in
 *  one place; used where a stored polar θ (a SolvedJob) must become the data
 *  az/el a case key is hashed from (the solved-jobs → CaseVariation bridge). */
export function elFromThetaDeg(theta: number): number {
  return 90 - theta;
}

/** Wind direction in the DISPLAY frame — spherical θ/φ (θ = polar angle from
 *  +z / straight up, so θ = 90° − el; φ = azimuth = az). The data layer keeps
 *  az/el (the cache-key + sidecar contract — see UI-GUIDE §5); this is a
 *  display-only conversion, shared by the case label, the FLOW-CONDITIONS
 *  rows, the case picker, the gallery panel, and the Setup wind controls. */
export function windThetaPhi(
  az: number,
  el: number
): { thetaDeg: number; phiDeg: number } {
  return { thetaDeg: thetaDeg(el), phiDeg: az };
}

/** The single case matching the full grouped selection (building, facade,
 *  speed, az, el, placement) — the selector's load trigger. */
export function findCaseFor(
  cases: CaseEntry[],
  sel: GroupedSelection
): CaseEntry | undefined {
  return cases.find(
    (c) =>
      c.building === sel.building &&
      c.facade === sel.facade &&
      Math.abs(c.speed - sel.speed) < 1e-6 &&
      near(c.az, sel.az) &&
      near(c.el, sel.el ?? 0) &&
      caseMode(c) === sel.mode
  );
}
