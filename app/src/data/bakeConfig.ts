// The pre-bake (OpenFOAM solve) configuration for an uploaded object — the
// setup the visitor tunes in the Setup tab (Phase 3C). The solve itself stays
// Phase 3B; this is the config that phase will consume to drive make_case.py.
// Pure — no DOM, no three.js, no IndexedDB — so the flip / bounding-box /
// domain math is node-testable. `Vec3`/`BBox` are the pure shapes from
// viewer/geometry (type-only: that module has no three.js, so a data/ module can
// take its types without a runtime coupling). The IndexedDB store that persists
// a config per object (data/bakeConfigStore.ts) is a thin browser adapter,
// mirroring the objectModel/objectStore split.
import { foamToThree, threeToFoam, type BBox, type Vec3 } from "../viewer/geometry";

/** The domain box as six clearances from the placed object's bounding-box faces
 *  (world metres — independent of the object's own `scale`). `nz` (the floor
 *  clearance below the object) is only meaningful when the solve has no ground
 *  plane; when grounded the domain floor is the ground (z=0) and `nz` is ignored
 *  (see {@link domainBox}). */
export interface DomainOffsets {
  /** +x: object +x face → domain +x face. */
  px: number;
  /** −x: domain −x face ← object −x face. */
  nx: number;
  /** +y: object +y face → domain +y face. */
  py: number;
  /** −y: domain −y face ← object −y face. */
  ny: number;
  /** +z: object top → domain top. */
  pz: number;
  /** −z: object bottom → domain floor (ground off only). */
  nz: number;
}

/** The per-object domain size as SIX independent multipliers, one per direction
 *  — the user's "the domain extends N × the object's own size in this
 *  direction" control. Each clearance (object face → domain face) is
 *  `N × the object's dimension along that axis`: +x/−x off the width, +y/−y off
 *  the depth, +z/−z off the height. Stored per object in
 *  {@link BakeConfig.domainMult} — every object keeps its OWN six values, never
 *  shared across a batch (replaces the old single shared `domainRatio`). */
export interface DomainMultipliers {
  /** +x clearance = px × width. */
  px: number;
  /** −x clearance = nx × width. */
  nx: number;
  /** +y clearance = py × depth. */
  py: number;
  /** −y clearance = ny × depth. */
  ny: number;
  /** +z clearance = pz × height. */
  pz: number;
  /** −z clearance = nz × height (ground off only). */
  nz: number;
}

/** The default per-axis domain multiplier: a 3× clearance on every face, so the
 *  domain spans 7× the object along each axis (1 + 2·3), per object and per
 *  axis. (The old shared `domainRatio` was an 8× SPAN — a different number; the
 *  default here is the 3× CLEARANCE, not an 8× span.) */
export const DEFAULT_DOMAIN_MULT: DomainMultipliers = {
  px: 3,
  nx: 3,
  py: 3,
  ny: 3,
  pz: 3,
  nz: 3,
};

/** The default background-cell size as a DIVISOR of the object's max dim — the
 *  seed is `maxDim / 20` (5% = the old fixed `maxDim / 20`). The element size is
 *  stored in METRES (absolute — see {@link defaultElementSizeForMaxDim}), seeded
 *  from this divisor so the default stays size-agnostic. Shared by
 *  `defaultBakeConfig` and the mesh estimate so the two can't drift. */
export const DEFAULT_ELEMENT_SIZE_DIVISOR = 20;

/** The fallback element size (m) when the max dim is unknown (0) — a sensible
 *  building-scale background cell. Only reachable from the embedded-config
 *  parse (`defaultBakeConfig(id, 0, …)`); every real object defaults off its own
 *  placed max dim. NOTE this is a DIFFERENT role from the per-object seed above:
 *  a flat metre value, not a divisor — and it is NOT mirrored by `make_case.py`
 *  (the solver always meshes off the config's per-zone metre values, so a
 *  direct-CLI caller is the only thing that would ever need a fixed default). */
export const DEFAULT_ELEMENT_SIZE_M = 2.0;

/** The default background (blockMesh) cell size in METRES for an object whose
 *  placed max dim is `maxDimM`: `maxDimM / {@link DEFAULT_ELEMENT_SIZE_DIVISOR}`
 *  (5% of the max dim — the old fixed `maxDim/20`). Absolute metres, seeded once
 *  per object at config creation; the user then edits the metre value directly
 *  (the SETUP control is a metre slider, not a percentage). A non-positive max
 *  dim (unknown) yields {@link DEFAULT_ELEMENT_SIZE_M}. */
export function defaultElementSizeForMaxDim(maxDimM: number): number {
  return maxDimM > 0 ? maxDimM / DEFAULT_ELEMENT_SIZE_DIVISOR : DEFAULT_ELEMENT_SIZE_M;
}

/** The three domain-size presets (S/M/L — the old preset trio, rebased onto the
 *  per-axis multipliers): every face clears N × the object's OWN dimension
 *  along that axis, so the object is 1/2, 1/4, 1/8 of the domain — standard CFD
 *  domain sizing. Small 2×, Medium 4×, Large 8×. */
export type DomainPreset = "small" | "medium" | "large";
export const DOMAIN_PRESET_FACTOR: Record<DomainPreset, number> = {
  small: 2,
  medium: 4,
  large: 8,
};

/** The default per-axis domain increment: 0 m — the pure multiplier clearance
 *  (no fixed gap). `DomainMultipliers` shape, metre units. */
export const ZERO_DOMAIN_INC: DomainMultipliers = {
  px: 0,
  nx: 0,
  py: 0,
  ny: 0,
  pz: 0,
  nz: 0,
};

/** Which domain preset (if any) these multipliers match — ALL six values must
 *  equal the preset's factor; `null` = custom (no preset active). This compares
 *  the STORED multipliers; the −z (floor) face is forced to a 0 OFFSET while
 *  grounded by {@link multiplierOffsets}, so the stored `nz` only takes effect
 *  in free-air — a preset applied while grounded still sets `nz`, so flipping
 *  ground off later keeps the floor clearance at the preset's value. */
export function presetOf(mult: DomainMultipliers): DomainPreset | null {
  const vals = [mult.px, mult.nx, mult.py, mult.ny, mult.pz, mult.nz];
  for (const p of ["small", "medium", "large"] as const) {
    const f = DOMAIN_PRESET_FACTOR[p];
    if (vals.every((v) => v === f)) return p;
  }
  return null;
}

/** A discrete 90° flip: how many quarter-turns to apply about each FOAM axis
 *  (each 0..3; 1 = one 90° right-hand turn). Composed x→y→z. Identity = zero.
 *  This is how the user picks which face is the ground: each axis flip turns the
 *  object a quarter-turn, so the 24 reachable orientations cover any face-down
 *  choice. */
export interface Flip {
  x: number;
  y: number;
  z: number;
}
export const IDENTITY_FLIP: Flip = { x: 0, y: 0, z: 0 };

/** The named refinement presets (Coarse / Medium / Fine buttons) — a quick-set
 *  on each zone's FREE refine slider (S7b). The slider itself is FREE (any % of
 *  the background cell, 0–100), so a zone can be finer than "Fine"; these three
 *  names map to the three most common buildable levels. */
export type MeshRefinement = "coarse" | "medium" | "fine";

/** The refinement LEVEL each named preset maps to (S7b): coarse = same as the
 *  background base (1×), medium = 2× finer, fine = 4× finer. The Coarse/
 *  Medium/Fine presets are quick-sets that set a zone's FREE % to the buildable
 *  step at this level (level 0/1/2 → 100/50/25%); a zone's meshed cell =
 *  `baseCell / 2^level` (snappy levels are relative to the background base). */
export const ZONE_REFINE_LEVEL: Record<MeshRefinement, number> = {
  coarse: 0,
  medium: 1,
  fine: 2,
};

/** The finest refinement level the solver can BUILD (S7b): level N = the cell is
 *  `baseCell / 2^N`, i.e. 100/2^N % of the Background cell: 0→100%, 1→50%,
 *  2→25%, 3→12.5%, 4→6.25%. The Wake/Surface slider is FREE (any % of the
 *  background cell, 0–100 — the user picks any value), but snappyHexMesh refines
 *  by whole levels only, so the estimate + solver + readout SNAP the chosen % to
 *  the nearest buildable level (clamped to 0..MAX_REFINE_LEVEL via
 *  {@link pctToLevel}). The solver's cell cap (MAX_MESH_CELLS) is the practical
 *  floor on how fine a level is usable. */
export const MAX_REFINE_LEVEL = 4;

/** The Background Coarse/Medium/Fine quick-sets (Phase 8A): each maps to an
 *  ABSOLUTE background cell = maxDim / divisor. Unlike the Wake/Surface presets
 *  (which set a FREE % of the background base), the Background IS the base cell,
 *  so its presets are DIVISORS of the object's placed max dim: coarse =
 *  maxDim/10 (10% — a ~10-cell span), medium = maxDim/20 (the default seed,
 *  5%), fine = maxDim/40 (2.5% — a ~40-cell span). These are the three coarsest
 *  lever on the cell count: the cubic background lattice dominates the estimate,
 *  so a coarser Background is the single biggest knob for getting under the
 *  2.5M-cell cap. */
export const BG_PRESET_DIVISORS: Record<MeshRefinement, number> = {
  coarse: 10,
  medium: 20,
  fine: 40,
};

/** The three Background preset cell sizes (m) for an object whose placed max dim
 *  is `maxDimM`: `maxDimM / {@link BG_PRESET_DIVISORS}[p]`. Absolute metres (the
 *  Background is a base cell SIZE, not a %) — medium is exactly the
 *  {@link defaultElementSizeForMaxDim} seed (maxDim/20). A non-positive max dim
 *  falls back to {@link DEFAULT_ELEMENT_SIZE_M} for every preset. */
export function backgroundPresetSizes(maxDimM: number): Record<MeshRefinement, number> {
  const d = maxDimM > 0 ? maxDimM : DEFAULT_ELEMENT_SIZE_M * DEFAULT_ELEMENT_SIZE_DIVISOR;
  return {
    coarse: d / BG_PRESET_DIVISORS.coarse,
    medium: d / BG_PRESET_DIVISORS.medium,
    fine: d / BG_PRESET_DIVISORS.fine,
  };
}

/** Which Background preset (if any) the current baseCell matches — the
 *  preset-sync highlight. `null` = custom (off-preset). The Background is a
 *  CONTINUOUS metre value (a log slider), so unlike the Wake/Surface % presets
 *  there is no snap to reconcile: a preset only highlights when the dialed
 *  baseCell equals the preset size to within a relative 1e-6 tolerance (the log
 *  slider's raw-position quantization is the only source of drift). */
export function backgroundPresetOf(
  baseCell: number,
  maxDimM: number
): MeshRefinement | null {
  if (!(maxDimM > 0) || !(baseCell > 0)) return null;
  for (const p of ["coarse", "medium", "fine"] as const) {
    const target = maxDimM / BG_PRESET_DIVISORS[p];
    if (Math.abs(baseCell - target) <= 1e-6 * target) return p;
  }
  return null;
}

/** The three per-zone mesh controls (Phase 7 S7b): the background is a base
 *  cell SIZE (m); wake + surface are a FREE % of the background cell (0..100) —
 *  the user dials ANY value on the slider, and the estimate + solver + readout
 *  all SNAP it to the nearest buildable level (snappy refines by whole levels
 *  only, base/2^N — a free % is not directly buildable). One control per zone —
 *  no redundant size+refine pairing (the S6 complaint), no background-refine
 *  cascade. A zone's meshed cell = `baseCell / 2^pctToLevel(pct)`. */
export interface MeshZones {
  baseCell: number;          // background (blockMesh) base cell (m) — the coarsest
  wake: number;              // wake cell as a FREE % of the background cell (0..100)
  surface: number;           // surface cell as a FREE % of the background cell (0..100)
}

/** The meshing method (Phase 8B): `snappy` = the standard blockMesh →
 *  snappyHexMesh hex mesh; `polyhedral` = the same snap followed by
 *  `polyDualMesh -overwrite`, which converts the hex cells to polyhedra as a
 *  topological dual (one dual cell per hex vertex, so a SIMILAR cell count to
 *  the hex mesh — a different cell topology, not a smaller one). Both run on the
 *  same background + snap; only the final cell topology differs, so the per-zone
 *  controls apply unchanged. The `meshMethod` joins the mesh key (see
 *  data/meshConfig.ts `MeshConfigSubset`) — a snappy and a polyhedral mesh never
 *  share a key. */
export type MeshMethod = "snappy" | "polyhedral";

/** A refinement level expressed as a PERCENT of the Background (base) cell —
 *  level N = the cell is `baseCell / 2^N`, i.e. `100 / 2^N` % of the base:
 *  0→100%, 1→50%, 2→25%, 3→12.5%, 4→6.25%. Used by the Coarse/Medium/Fine preset
 *  quick-sets, the level→pct migration (a pre-free-% record's whole level becomes
 *  its %), and the "snapped to X%" readout note. The inverse of the
 *  {@link pctToLevel} snap, so a buildable step round-trips exactly. */
export function levelToPct(level: number): number {
  return 100 / 2 ** level;
}

/** Snap a FREE % of the Background cell to the nearest WHOLE buildable
 *  refinement level (0..MAX_REFINE_LEVEL). snappyHexMesh refines by whole levels
 *  only (base/2^N), so a free % picks the closest buildable step — THIS is the
 *  single seam the client estimate (meshCells / meshCellBreakdown), the mesh-key
 *  equality (zonesEqual), the "snapped to X%" readout note, and the solver
 *  (make_case.py `_refine_level`) all snap through, so the estimate + preview +
 *  solver can't drift. Snaps to the nearest whole level (Math.round, half-up)
 *  and clamps to 0..MAX_REFINE_LEVEL. */
export function pctToLevel(pct: number): number {
  if (!Number.isFinite(pct) || pct <= 0) return 0;
  // level = log2(100 / pct), snapped to the nearest whole level and clamped.
  const exact = Math.log2(100 / pct);
  return Math.max(0, Math.min(MAX_REFINE_LEVEL, Math.round(exact)));
}

/** Normalise a stored per-zone value to a FREE % of the Background cell (the
 *  value the current writer stores). A whole integer in 0..MAX_REFINE_LEVEL is
 *  a LEGACY level (a pre-free-% record, S7) → its buildable % via levelToPct
 *  (level 0 → 100% = the background cell, 1 → 50%, 2 → 25%, …); any other
 *  positive number is already a free % (clamped to 0..100); a legacy
 *  "coarse"/"medium"/"fine" name → its level's %; a negative number / missing /
 *  non-number → 50 (medium, the default). The one predicate the flat-shape +
 *  nested-S6 + legacy `meshRefinement` migrations share, so a pre-free-% record
 *  (a whole level N) re-hydrates to the SAME mesh (level N → its buildable %,
 *  no cell change). NOTE the deliberate read: a free % typed as a whole 1–4
 *  (1%/2%/3%/4% — implausibly fine, past the solver cap) is read as a legacy
 *  level 1–4 (50/25/12.5/6.25%); those are the only possible misreads, all
 *  toward a COARSER (safe) mesh. */
export function zoneValueToPct(x: unknown): number {
  if (typeof x === "number" && Number.isFinite(x)) {
    if (Number.isInteger(x) && x >= 0 && x <= MAX_REFINE_LEVEL) return levelToPct(x);
    if (x > 0) return Math.max(0, Math.min(100, x));
    return levelToPct(ZONE_REFINE_LEVEL.medium); // negative → the medium default (50%)
  }
  if (x === "coarse" || x === "medium" || x === "fine") return levelToPct(ZONE_REFINE_LEVEL[x]);
  return levelToPct(ZONE_REFINE_LEVEL.medium);
}

/** The turbulence model the (future) bake solves with. `kOmegaSST` is the
 *  default (matches the case_template's k-ω SST solver). */
export type TurbulenceModel = "kOmegaSST" | "kEpsilon";

/** The fluid the case represents: density ρ (kg/m³) + dynamic viscosity μ
 *  (Pa·s = kg/m/s). The kinematic viscosity ν = μ/ρ is DERIVED ({@link
 *  kinematicViscosity}) — displayed, never stored. Default is standard air.
 *  Honest scope (2026-11-07): the live solver still solves the case template's
 *  standard air (transportProperties `nu = 1.5e-5`, post-processing
 *  ρ = 1.225) — these values are recorded per object (they ride the portable
 *  `.wcc` like every other `BakeConfig` field) and DISPLAYED in the Viewer's
 *  Fluid-phase section; wiring them into the solve pipeline (make_case.py
 *  transportProperties + the forces' ρ) is the flagged follow-up. */
export interface FluidPhase {
  /** density ρ, kg/m³. */
  density: number;
  /** dynamic viscosity μ, Pa·s. */
  viscosity: number;
}

/** The two named fluid presets the SETUP Fluid-phase section offers (plus
 *  "Custom" — any values off a preset). Air matches the solver's standard air
 *  (ρ 1.225 kg/m³, μ 1.8e-5 Pa·s → ν ≈ 1.47e-5 m²/s, the template's 1.5e-5);
 *  water is the common contrast (Reynolds-heavy, dense). */
export const FLUID_PRESETS: Record<"air" | "water", FluidPhase> = {
  air: { density: 1.225, viscosity: 1.8e-5 },
  water: { density: 998, viscosity: 1.002e-3 },
};

export type FluidPreset = "air" | "water" | "custom";

/** Which named preset (if any) these values ARE — exact match on both fields,
 *  the same rule as the domain `presetOf` (dragging off a preset → "custom"). */
export function fluidPresetOf(fluid: FluidPhase): FluidPreset {
  for (const p of ["air", "water"] as const) {
    const ref = FLUID_PRESETS[p];
    if (fluid.density === ref.density && fluid.viscosity === ref.viscosity) return p;
  }
  return "custom";
}

/** The kinematic viscosity ν = μ/ρ (m²/s) — the quantity simpleFoam's
 *  transportProperties actually carries. NaN when ρ ≤ 0 (the UI ranges never
 *  allow it; the display falls back to "–"). */
export function kinematicViscosity(fluid: FluidPhase): number {
  return fluid.density > 0 ? fluid.viscosity / fluid.density : NaN;
}

/** 2-significant-figure exponential formatting shared by every fluid readout
 *  (μ, the derived ν, the custom tag — the presets differ by 2 orders of
 *  magnitude, so fixed decimals can't serve them): `1.80e-5`, `1.00e-3`.
 *  The `e+` is stripped so a positive exponent reads `e1`, not `e+1`. Lives
 *  here (not in the UI) because the Viewer's metrics rows, the SETUP ν
 *  readout, and the job-identity tag (`fluidLabel`) all format with it. */
export function fmtExp(v: number): string {
  return v.toExponential(2).replace("e+", "e");
}

/** The job-identity tag for a fluid phase — what the SOLVING job rows, the
 *  supersede warning and the gallery hover rows show: the preset NAME when the
 *  values match a preset (Air / Water), else the explicit ρ + μ. `undefined` /
 *  `null` (a record saved before the fluid identity existed) reads as Air —
 *  the solver's standard air, which is also how `comboKey` keys it. */
export function fluidLabel(fluid: FluidPhase | undefined | null): string {
  const f = fluid ?? FLUID_PRESETS.air;
  const preset = fluidPresetOf(f);
  if (preset !== "custom") return FLUID_PRESET_LABEL[preset];
  return `ρ ${f.density} · μ ${fmtExp(f.viscosity)}`;
}

/** The display name for each named fluid preset (the preset seg's buttons,
 *  the Viewer's metrics "preset" row, and `fluidLabel`). */
export const FLUID_PRESET_LABEL: Record<FluidPreset, string> = {
  air: "Air",
  water: "Water",
  custom: "Custom",
};

/** The single LENIENT fluid parse — the shared "valid fluid" predicate both
 *  lenient loaders use: BOTH fields must be finite numbers > 0, else the
 *  fluid is ABSENT (the config/record loads and keys as standard air — the
 *  solver's actual fluid — instead of rejecting the file). Used by
 *  `parseEmbeddedBakeConfig` here and `parseSolvedJob` in workbenchModel. */
export function parseFluid(v: unknown): FluidPhase | undefined {
  const f = v as { density?: unknown; viscosity?: unknown } | null;
  const ok = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x) && x > 0;
  return f !== null && typeof f === "object" && ok(f.density) && ok(f.viscosity)
    ? { density: f.density, viscosity: f.viscosity }
    : undefined;
}

/** A single sweepable quantity's sweep, per object (Workbench SETUP): off →
 *  the object's single BASE value is used; on → divide the range base →
 *  `end` into `steps` EQUAL parts, sweeping the `steps + 1` resulting values
 *  (first = base, last = `end`). The base slider above the toggle IS the
 *  start, so there is no separate start — `end` / `steps` are the only two
 *  controls. `end` is in the quantity's own units: m/s for wind speed,
 *  DEGREES for the other two — `sweepTheta.end` in θ (polar from +z, the UI
 *  display frame; the base θ is the object's `windElevation` through the
 *  `90 − el` conversion) and `sweepPhi.end` in φ (azimuth, = `windAzimuth`).
 *  For φ the range is circular — `end = 360` means "full circle back to 0°";
 *  speed and θ are plain linear ranges. */
export interface QuantitySweep {
  enabled: boolean;
  end: number;
  steps: number; // N equal parts of base → end → N+1 values (first base, last end)
}

/** The per-object bake configuration, persisted in the browser (keyed by
 *  objectId). All angles are degrees; wind follows the flowDirection convention
 *  (azimuth = the direction the wind blows TOWARD, 0 = +x; elevation + = up). */
export interface BakeConfig {
  objectId: string;
  /** the object orientation (which face is the ground). */
  flip: Flip;
  /** uniform scale applied to the object's own geometry (raw PLY units → metres;
   *  a millimetre PLY sets this to 0.001). Does NOT scale the domain offsets or
   *  float height — those are already world metres. */
  scale: number;
  /** whether the solve includes a ground plane. When false the object floats in
   *  free air and `floatHeight` is ignored ("no ground → no elevation"). */
  ground: boolean;
  /** elevation of the object's bottom above the ground (metres), only when
   *  `ground`; 0 = seated on the ground. */
  floatHeight: number;
  /** the domain box as six clearances from the placed object's faces. DERIVED —
   *  the source of truth is {@link BakeConfig.domainMult} (the six per-axis
   *  multipliers); the offsets are recomputed from them whenever the config is
   *  committed (the Setup page) and again at solve time (data/batchConfig.ts
   *  `bakeConfigForJob`). A freshly created config seeds this best-effort off
   *  the max dim (see {@link defaultBakeConfig}) — it is NOT read for solving,
   *  only re-derived. */
  domain: DomainOffsets;
  /** the six per-axis domain multipliers (the user's control) — see
   *  {@link DomainMultipliers}. Per object, never shared. */
  domainMult: DomainMultipliers;
  /** the six per-axis FIXED metre increments, added on top of each
   *  multiplier's clearance (clearance = `domainMult × own dim` + this): a
   *  constant gap no matter how big the object is. Same per-axis shape as
   *  {@link DomainMultipliers}; 0 everywhere by default. Per object, never
   *  shared. */
  domainInc: DomainMultipliers;
  /** freestream speed, m/s — the base value, and the START of the speed sweep
   *  when it's on. */
  windSpeed: number;
  windAzimuth: number; // φ — base; also the φ sweep's start
  windElevation: number; // θ is 90 − el — base; also the θ sweep's start
  /** the object's own per-quantity wind sweeps (Workbench SETUP) — each OFF
   *  runs the single base value above; each ON sweeps base → end in equal
   *  parts. Per object, never shared across a batch. */
  sweepSpeed: QuantitySweep;
  sweepTheta: QuantitySweep;
  sweepPhi: QuantitySweep;
  /** the three per-zone mesh controls (Phase 7 S7b — free-% model): a background
   *  base cell (m) + wake/surface as a FREE % of that base (0–100 — the user
   *  dials any value). One control per zone. Replaces the old single
   *  `elementSize` + `meshRefinement` AND the S6 nested `{size, refine}` shape
   *  (both migrated on load — see {@link coalesceBakeConfig}). A zone's cell =
   *  `baseCell / 2^pctToLevel(pct)` (the estimate + solver snap to the nearest
   *  buildable level). */
  meshZones: MeshZones;
  /** the meshing method (Phase 8B): `snappy` hex mesh or `polyhedral`
   *  (snappy + polyDualMesh). Joins the mesh key, so the two never collide. */
  meshMethod: MeshMethod;
  /** Near-wall (boundary-layer) refinement — ALWAYS on. The off option was
   *  removed 2026-11-12 ("assume it is on by default"); kept as an inert
   *  constant so the portable `.wcc` + the client/server mesh-key contract are
   *  unchanged. Coerced to `true` on every load (see {@link coalesceBakeConfig}). */
  boundaryLayer: boolean;
  /** the turbulence model the solve uses. */
  turbulenceModel: TurbulenceModel;
  /** the fluid the case represents (density + dynamic viscosity) — see
   *  {@link FluidPhase}; default standard air. */
  fluid: FluidPhase;
  /** solver iteration count. */
  iterations: number;
  /** epoch ms — when the config was last saved (the Setup tab + a future solver
   *  both read it). */
  updatedAt: number;
}

/** The mm-scale smell threshold (metres): an object whose RAW (un-scaled) max
 *  dim is at or above this is almost certainly a millimetre PLY read as metres —
 *  1000 m is 10× the largest sane pedestrian-scale object. Shared by the
 *  import-time auto-scale ({@link defaultScaleForMaxDim}) and the SETUP warning
 *  (`scaleSanityWarning` in data/meshEstimate.ts), so the two cutoffs can't
 *  drift: a fresh mm import defaults to Scale 0.001 (lands at metre size), and
 *  any object the user later scales up past the threshold re-surfaces the
 *  warning. */
export const MM_SNIFF_THRESHOLD_M = 1000;

/** The fresh-import default Scale for a PLY whose RAW max dim (in metres, read
 *  straight from the file, before any user scale) is `rawMaxDimM`: 0.001 for a
 *  millimetre PLY (raw ≥ {@link MM_SNIFF_THRESHOLD_M}, e.g. a 2 m sphere authored
 *  as a 2000-unit SolidWorks solid), else 1.0. This fires ONLY where there is no
 *  saved config to coalesce over — a stored scale always wins (see
 *  `coalesceBakeConfig`), so an existing object or a deliberate 1× is never
 *  second-guessed. A non-positive max dim yields 1.0 (the metre default). */
export function defaultScaleForMaxDim(rawMaxDimM: number): number {
  return rawMaxDimM >= MM_SNIFF_THRESHOLD_M ? 0.001 : 1;
}

/** The default config for an object with no saved one yet: no flip, grounded, a
 *  medium domain sized off the object, 10 m/s, wind toward +x at the horizon.
 *  Scale is auto-seeded for the object's units via {@link defaultScaleForMaxDim}
 *  — a millimetre PLY (raw max dim ≥ {@link MM_SNIFF_THRESHOLD_M}) lands at
 *  Scale 0.001 so it reads at metre size; a stored scale always wins (see
 *  `coalesceBakeConfig`). */
export function defaultBakeConfig(
  objectId: string,
  maxDimM: number,
  updatedAt: number
): BakeConfig {
  const scale = defaultScaleForMaxDim(maxDimM);
  return {
    objectId,
    flip: { ...IDENTITY_FLIP },
    scale,
    ground: true,
    floatHeight: 0,
    // `domain` is DERIVED from `domainMult`; this is a best-effort UNIFORM seed
    // off the max dim (7 = the 3× clearance span, 1 + 2·3). It matches the real
    // per-axis offsets only for a cubic object — for anything else it's
    // re-derived from `domainMult` before the config is ever committed or
    // solved (see the Workbench commit + `bakeConfigForJob`). Never read for
    // solving.
    domain: ratioOffsets(maxDimM, 7),
    domainMult: { ...DEFAULT_DOMAIN_MULT },
    domainInc: { ...ZERO_DOMAIN_INC },
    windSpeed: 10,
    windAzimuth: 0,
    windElevation: 0,
    // Speed + φ sweeps OFF (the base value runs alone), θ sweep ON: a fresh
    // object solves θ 90°→180° in 1 part (horizontal → straight down — the two
    // canonical approach angles) out of the box. end/steps are pre-seeded with
    // sensible ranges so the first run is meaningful: 10→15 m/s (1 part),
    // φ0→315° in 7 parts = the 8-direction circle.
    sweepSpeed: { enabled: false, end: 15, steps: 1 },
    sweepTheta: { enabled: true, end: 180, steps: 1 },
    sweepPhi: { enabled: false, end: 315, steps: 7 },
    // the per-zone seeds (Phase 7 S7b — free-% model): the background cell
    // seeds in METRES at the object's PLACED max dim ÷ 20 (`maxDimM × scale` — a
    // ~20-cell span across the object as displayed at the default Scale, so a mm
    // PLY at 0.001 seeds 2.1 m, not 2100 m); wake + surface seed at the "medium"
    // buildable step (50% of the base = one level finer).
    meshZones: {
      baseCell: defaultElementSizeForMaxDim(maxDimM * scale),
      wake: levelToPct(ZONE_REFINE_LEVEL.medium),
      surface: levelToPct(ZONE_REFINE_LEVEL.medium),
    },
    meshMethod: "snappy",
    boundaryLayer: true,
    turbulenceModel: "kOmegaSST",
    fluid: { ...FLUID_PRESETS.air },
    iterations: 500,
    updatedAt,
  };
}

/** Normalise a stored `meshZones` value of unknown provenance to the current
 *  flat free-% shape (Phase 7 S7b): accepts the flat shape (wake/surface a free
 *  %, OR a pre-free-% whole level 0–4, OR a legacy "coarse"/"medium"/"fine"
 *  name), the old S6 nested `{background/wake/surface: {size, refine}}` shape,
 *  or null/absent (→ null). Each zone's value is run through
 *  {@link zoneValueToPct} (a whole level → its buildable %; a free % passes
 *  through clamped; a name → its level's %; missing/odd → 50); the base cell
 *  must be a positive number or the value is rejected. Shared by
 *  {@link coalesceBakeConfig} and the embedded `.wcc` parser so a pre-free-%
 *  record (a whole level N) re-hydrates to the SAME mesh (level N → its
 *  buildable %, no cell change). */
function normalizeMeshZones(v: unknown): MeshZones | null {
  if (typeof v !== "object" || v === null) return null;
  const z = v as Record<string, unknown>;
  // flat shape (wake/surface a free %, a legacy whole level, or a legacy name)
  if (typeof z.baseCell === "number" && z.baseCell > 0) {
    return { baseCell: z.baseCell, wake: zoneValueToPct(z.wake), surface: zoneValueToPct(z.surface) };
  }
  // old S6 nested shape { background/wake/surface: { size, refine } }
  const zone = (x: unknown): Record<string, unknown> | null =>
    typeof x === "object" && x !== null ? (x as Record<string, unknown>) : null;
  const bg = zone(z.background);
  if (bg && typeof bg.size === "number" && (bg.size as number) > 0) {
    return {
      baseCell: bg.size as number,
      wake: zoneValueToPct(zone(z.wake)?.refine),
      surface: zoneValueToPct(zone(z.surface)?.refine),
    };
  }
  return null;
}

/** Merge a saved config over the defaults, so every field — including ones added
 *  to {@link BakeConfig} after the record was written — has a value. Saved fields
 *  win where present; a field missing from an older record (the four mesh/solver
 *  fields, pre-3C-S3, and the three wind-sweep fields, pre-per-object-Solving)
 *  falls back to the default rather than surfacing as `undefined` in the Setup
 *  controls. */
export function coalesceBakeConfig(
  saved: Partial<BakeConfig> | undefined,
  defaults: BakeConfig
): BakeConfig {
  const out = { ...defaults, ...saved } as BakeConfig;
  // Boundary layer is ALWAYS on (the off option was removed 2026-11-12). A
  // stored / legacy config may still carry `boundaryLayer: false`; force it
  // `true` here — the single chokepoint every config load goes through (the
  // Workbench `resolvedObjectConfig` + the `.wcc` parse both funnel here) — so
  // a stale false can't silently block a solve with no UI left to fix it.
  out.boundaryLayer = true;
  // The meshing method (8B) is coerced to a known value on load — a stored /
  // legacy record may carry an unknown method (or none); only "polyhedral" is a
  // recognised alternative, everything else falls back to "snappy". Same
  // chokepoint as the boundaryLayer force: every config load funnels here, so a
  // malformed value can't leak an unrecognised method into the mesh key.
  out.meshMethod = saved?.meshMethod === "polyhedral" ? "polyhedral" : "snappy";
  // Migrate a pre-S7b `meshZones` to the flat free-% shape: the old S6 nested
  // `{background/wake/surface:{size,refine}}`, a pre-free-% flat shape (whole
  // levels), or the legacy single `elementSize` + `meshRefinement` pair (pre-S6).
  // `saved` may still carry those legacy keys even though the type no longer
  // declares them.
  const s = saved as Record<string, unknown> | undefined;
  const nz = normalizeMeshZones(s?.meshZones);
  if (nz) {
    out.meshZones = nz;
  } else if (typeof s?.elementSize === "number" && (s.elementSize as number) > 0) {
    out.meshZones = {
      baseCell: s.elementSize as number,
      wake: levelToPct(ZONE_REFINE_LEVEL.medium),
      surface: zoneValueToPct(s.meshRefinement),
    };
  }
  return out;
}

/** Lenient parse of a portable `.wcc`'s embedded per-object config (the
 *  `EmbeddedObject.config` in data/workbenchModel.ts): the SENDER's placement
 *  setup, re-hydrated on a fresh machine so the imported mesh is placed the way
 *  the embedded solved fields were (View aligns; without it the receiver falls
 *  back to its own defaults — an mm PLY at Scale 1 would render 1000× too big).
 *  Field-BY-FIELD lenient, like every other file-body parse here: a missing or
 *  malformed field falls back to the default rather than rejecting the file;
 *  the composite fields (flip / the six-value groups / a sweep) are
 *  all-or-nothing, since a half one is meaningless. The entry must at least be
 *  an object — anything else yields null (the object is still imported, on
 *  defaults). */
export function parseEmbeddedBakeConfig(raw: unknown, objectId: string): BakeConfig | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const v = raw as Record<string, unknown>;
  const num = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x);
  // the six per-direction groups (DomainOffsets / DomainMultipliers — same shape)
  const six = (x: unknown): x is DomainOffsets =>
    typeof x === "object" && x !== null &&
      (["px", "nx", "py", "ny", "pz", "nz"] as const).every((k) => num((x as Record<string, unknown>)[k]));
  const sweep = (x: unknown): x is QuantitySweep =>
    typeof x === "object" && x !== null &&
      typeof (x as Record<string, unknown>).enabled === "boolean" &&
      num((x as Record<string, unknown>).end) && num((x as Record<string, unknown>).steps);

  const partial: Partial<BakeConfig> = {};
  const flip = v.flip as Record<string, unknown> | undefined;
  if (typeof flip === "object" && flip !== null && num(flip.x) && num(flip.y) && num(flip.z)) {
    partial.flip = { x: flip.x, y: flip.y, z: flip.z };
  }
  if (num(v.scale) && v.scale > 0) partial.scale = v.scale;
  if (typeof v.ground === "boolean") partial.ground = v.ground;
  if (num(v.floatHeight)) partial.floatHeight = v.floatHeight;
  if (six(v.domain)) partial.domain = { ...v.domain };
  if (six(v.domainMult)) partial.domainMult = { ...v.domainMult };
  if (six(v.domainInc)) partial.domainInc = { ...v.domainInc };
  if (num(v.windSpeed)) partial.windSpeed = v.windSpeed;
  if (num(v.windAzimuth)) partial.windAzimuth = v.windAzimuth;
  if (num(v.windElevation)) partial.windElevation = v.windElevation;
  if (sweep(v.sweepSpeed)) partial.sweepSpeed = { ...v.sweepSpeed };
  if (sweep(v.sweepTheta)) partial.sweepTheta = { ...v.sweepTheta };
  if (sweep(v.sweepPhi)) partial.sweepPhi = { ...v.sweepPhi };
  // per-zone mesh controls (S7b — Levels model): the flat shape (a number level,
  // or a legacy name), the old S6 nested `{background/wake/surface:{size,refine}}`
  // shape, or the legacy single `elementSize` + `meshRefinement` pair — normalised
  // via normalizeMeshZones (the same rule coalesceBakeConfig uses, so a pre-S7b
  // .wcc re-hydrates faithfully).
  const nz = normalizeMeshZones(v.meshZones);
  if (nz) {
    partial.meshZones = nz;
  } else if (num(v.elementSize) && v.elementSize > 0) {
    partial.meshZones = {
      baseCell: v.elementSize,
      wake: levelToPct(ZONE_REFINE_LEVEL.medium),
      surface: zoneValueToPct(v.meshRefinement),
    };
  }
  // boundaryLayer is no longer read from the file (the off option was removed
  // 2026-11-12) — coalesceBakeConfig below forces it true ("assume it is on").
  if (v.turbulenceModel === "kOmegaSST" || v.turbulenceModel === "kEpsilon") {
    partial.turbulenceModel = v.turbulenceModel;
  }
  // the meshing method (8B) — lenient like the rest: only a recognised value is
  // carried; anything else is absent and coalesceBakeConfig (below) defaults it
  // to "snappy".
  if (v.meshMethod === "snappy" || v.meshMethod === "polyhedral") {
    partial.meshMethod = v.meshMethod;
  }
  const fl = parseFluid(v.fluid);
  if (fl) partial.fluid = fl;
  if (num(v.iterations)) partial.iterations = v.iterations;
  const updatedAt = num(v.updatedAt) ? v.updatedAt : 0;
  // `domain` is DERIVED (re-derived from `domainMult` before commit/solve), so a
  // 0-span seed in the defaults is fine — the receiver never reads it raw.
  return coalesceBakeConfig(partial, defaultBakeConfig(objectId, 0, updatedAt));
}

/** A one-line reason this config can't be solved yet, or null when supported —
 *  the **client mirror** of `server/lib/makeArgs.js` `unsupportedReason` (Phase
 *  3B Stage 5). The Setup Solve handler blocks these before POSTing (the honest
 *  reason, never a silent clamp); the server's copy is the backstop
 *  (defense-in-depth). Keep the two byte-identical — a node test pins the reason
 *  against the server's golden string. (free-air and boundary-layer-off were
 *  restrictions too; both are now solvable — a ground-off object solves as a body
 *  in a uniform freestream, and the boundary layer is always on — so their
 *  branches are gone.) */
export function unsupportedSolveReason(config: BakeConfig): string | null {
  if (config.turbulenceModel !== "kOmegaSST") return "k-ε not solved yet (k-ω SST only)";
  return null;
}

/** The object's largest dimension (metres), from its (FOAM) bbox. */
export function objectMaxDim(bbox: BBox): number {
  return Math.max(
    bbox.max[0]! - bbox.min[0]!,
    bbox.max[1]! - bbox.min[1]!,
    bbox.max[2]! - bbox.min[2]!
  );
}

/** Scale a bbox uniformly by `s` (the object's own scale, applied before the
 *  flip / place / domain so everything downstream measures the real size). */
export function scaleBox(bbox: BBox, s: number): BBox {
  return {
    min: [bbox.min[0]! * s, bbox.min[1]! * s, bbox.min[2]! * s],
    max: [bbox.max[0]! * s, bbox.max[1]! * s, bbox.max[2]! * s],
  };
}

/** Scale a flat N*3 vertex-position array uniformly by `s` (a new array — the
 *  input is not mutated). Shared by the Viewer (main.ts) and the gallery
 *  thumbnail so the two scale an object's raw PLY units identically. */
export function scaleVertices(positions: Float32Array, s: number): Float32Array {
  const out = new Float32Array(positions.length);
  for (let i = 0; i < positions.length; i++) out[i] = positions[i]! * s;
  return out;
}

/** The six clearances a UNIFORM domain RATIO implies: the offset
 *  `(ratio − 1)/2 × maxDim` applied to the four horizontal + the top clearances
 *  (so the domain spans `ratio × maxDim` across the object), `nz = 0` when
 *  grounded (the floor is the ground) or the same offset when free. The legacy
 *  S/M/L presets are just named ratios (2/4/8); this is now only the fallback
 *  the `defaultBakeConfig` uses to seed `BakeConfig.domain` — the Workbench sizes
 *  its domain per object and per axis via {@link multiplierOffsets}. */
export function ratioOffsets(
  objectMaxDim: number,
  ratio: number,
  ground = true
): DomainOffsets {
  const offset = ((ratio - 1) / 2) * objectMaxDim;
  return { px: offset, nx: offset, py: offset, ny: offset, pz: offset, nz: ground ? 0 : offset };
}

/** The six metre clearances a set of per-axis MULTIPLIERS + fixed metre
 *  INCREMENTS implies, measured off the PLACED object's OWN size: each face's
 *  clearance = `N × the object's own dimension along that axis` (N = the axis's
 *  multiplier, +x/−x off the width, +y/−y off the depth, +z/−z off the height)
 *  **+ the axis's fixed increment (metres)** — a gap that stays constant no
 *  matter how big the object is. This is the per-object, per-axis replacement
 *  for `ratioOffsets` (a single shared ratio off the max dim): each axis sizes
 *  off its OWN dimension, and each of the six directions carries its own
 *  multiplier and its own increment. `nz` (the −z floor clearance) is `0` when
 *  grounded — the floor is the ground ({@link domainBox} then floors at z=0) —
 *  or `nz × height + inc.nz` when free. */
export function multiplierOffsets(
  placed: BBox,
  m: DomainMultipliers,
  inc: DomainMultipliers,
  ground = true
): DomainOffsets {
  const w = placed.max[0]! - placed.min[0]!;
  const d = placed.max[1]! - placed.min[1]!;
  const h = placed.max[2]! - placed.min[2]!;
  return {
    px: m.px * w + inc.px,
    nx: m.nx * w + inc.nx,
    py: m.py * d + inc.py,
    ny: m.ny * d + inc.ny,
    pz: m.pz * h + inc.pz,
    nz: ground ? 0 : m.nz * h + inc.nz,
  };
}

// ---- the flip: 90° quarter-turns about the FOAM axes ----
// One 90° right-hand turn about each + axis (cycling x→y→z→x), applied to a
// point:
//   about +x : (x, y, z) -> (x, -z, y)
//   about +y : (x, y, z) -> (z, y, -x)
//   about +z : (x, y, z) -> (-y, x, z)
const turnX = (p: Vec3): Vec3 => [p[0]!, -p[2]!, p[1]!];
const turnY = (p: Vec3): Vec3 => [p[2]!, p[1]!, -p[0]!];
const turnZ = (p: Vec3): Vec3 => [-p[1]!, p[0]!, p[2]!];
/** Apply `n` (mod 4) turns. */
function turns(f: (p: Vec3) => Vec3, p: Vec3, n: number): Vec3 {
  let q = p;
  const k = ((n % 4) + 4) % 4;
  for (let i = 0; i < k; i++) q = f(q);
  return q;
}

/** Rotate a point by `flip` (quarter-turns, composed x→y→z). */
export function applyFlip(p: Vec3, flip: Flip): Vec3 {
  return turns(turnZ, turns(turnY, turns(turnX, p, flip.x), flip.y), flip.z);
}

/** The centre of a bbox, per axis (0.5·(min+max)). */
const center = (b: BBox): Vec3 => [
  0.5 * (b.min[0]! + b.max[0]!),
  0.5 * (b.min[1]! + b.max[1]!),
  0.5 * (b.min[2]! + b.max[2]!),
];

/** The 8 corners of a bbox. */
function corners(bbox: BBox): Vec3[] {
  const out: Vec3[] = [];
  for (const x of [bbox.min[0]!, bbox.max[0]!])
    for (const y of [bbox.min[1]!, bbox.max[1]!])
      for (const z of [bbox.min[2]!, bbox.max[2]!]) out.push([x, y, z]);
  return out;
}

/** Rotate all 8 corners of `bbox` about its centre by `flip`; the not-yet
 *  re-seated corner bbox. Shared by `placeFlipped` and `bakeTransform` so the
 *  previewed mesh and the placed bbox can't drift apart. */
function orientedCorners(bbox: BBox, flip: Flip): { min: Vec3; max: Vec3 } {
  const c = center(bbox);
  const min: Vec3 = [Infinity, Infinity, Infinity];
  const max: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (const q of corners(bbox)) {
    const r = applyFlip([q[0]! - c[0]!, q[1]! - c[1]!, q[2]! - c[2]!], flip);
    for (let a = 0; a < 3; a++) {
      if (r[a]! < min[a]!) min[a] = r[a]!;
      if (r[a]! > max[a]!) max[a] = r[a]!;
    }
  }
  return { min, max };
}

/** The z translation that seats an oriented bbox: **grounded** → its base (min z)
 *  at `floatHeight`; **free-air** → its z-midpoint at the origin (z=0). Shared by
 *  `placeFlipped` (the placed bbox) and `bakeTransform` (the mesh's re-seat) so
 *  the two can't drift. */
function reseatDz(min: Vec3, max: Vec3, floatHeight: number, ground: boolean): number {
  return ground ? floatHeight - min[2]! : -(min[2]! + max[2]!) / 2;
}

/** Re-orient + place an object for a bake. Centred in x/y on the origin always;
 *  the z placement depends on the ground:
 *   - **grounded** → the object's min z is seated at `floatHeight`
 *     (0 = on the ground plane, >0 floating above it).
 *   - **free-air** (`ground` off) → the object's **z-midpoint sits at the origin**
 *     (z=0), so it's no longer measured from a ground plane; `floatHeight` is
 *     ignored ("no ground → no elevation").
 *  Returns the placed (FOAM) bbox. */
export function placeFlipped(
  bbox: BBox,
  flip: Flip,
  floatHeight = 0,
  ground = true
): BBox {
  const { min, max } = orientedCorners(bbox, flip);
  const rc = center({ min, max });
  const dz = reseatDz(min, max, floatHeight, ground);
  return {
    min: [min[0]! - rc[0]!, min[1]! - rc[1]!, min[2]! + dz],
    max: [max[0]! - rc[0]!, max[1]! - rc[1]!, max[2]! + dz],
  };
}

/** A re-orient + re-seat as a closed form a mesh applies per-vertex: rotate the
 *  point about the original bbox centre by `flip`, then translate by `offset`.
 *  `offset` comes from the same oriented corner bbox `placeFlipped` re-seats, so
 *  the 8 original corners map exactly onto `placeFlipped`'s corners — the Setup
 *  preview's mesh lines up with the placed bbox by construction. */
export interface FlipTransform {
  /** the rotation axis: the original bbox centre. */
  center: Vec3;
  flip: Flip;
  /** the re-seat translation, applied after the rotation. */
  offset: Vec3;
}

export function bakeTransform(
  bbox: BBox,
  flip: Flip,
  floatHeight = 0,
  ground = true
): FlipTransform {
  const { min, max } = orientedCorners(bbox, flip);
  const rc = center({ min, max });
  // the same z re-seat as `placeFlipped` (via `reseatDz`), so the mesh +
  // placed bbox can't drift.
  const dz = reseatDz(min, max, floatHeight, ground);
  const offset: Vec3 = [-rc[0]!, -rc[1]!, dz];
  return { center: center(bbox), flip, offset };
}

/** Apply a {@link bakeTransform} to one point (rotate about the centre, then
 *  re-seat). The Setup preview maps every PLY vertex through this. */
export function transformForBake(v: Vec3, t: FlipTransform): Vec3 {
  const r = applyFlip(
    [v[0]! - t.center[0]!, v[1]! - t.center[1]!, v[2]! - t.center[2]!],
    t.flip
  );
  return [r[0]! + t.offset[0]!, r[1]! + t.offset[1]!, r[2]! + t.offset[2]!];
}

/** Apply a {@link bakeTransform} to a flat N*3 array of THREE-space vertex
 *  positions, returning the transformed positions (still THREE-space). The
 *  round-trip through FOAM lets the Viewer apply a flip to a `parseBuildingPly`
 *  mesh — whose vertices are already FOAM→three remapped — using the same pure
 *  transform the Setup preview uses, so the two can't disagree. */
export function transformThreeVertices(
  positions: Float32Array,
  t: FlipTransform
): Float32Array {
  const out = new Float32Array(positions.length);
  for (let i = 0; i < positions.length; i += 3) {
    const foam = threeToFoam([positions[i]!, positions[i + 1]!, positions[i + 2]!]);
    const placed = transformForBake(foam, t);
    const th = foamToThree(placed);
    out[i] = th[0]!;
    out[i + 1] = th[1]!;
    out[i + 2] = th[2]!;
  }
  return out;
}

/** The domain box for a placed object: the object's placed bbox expanded by
 *  `offsets`. When `ground` the floor is the ground plane (z=0) — `nz` is
 *  ignored; with the ground off the floor is a clearance `nz` below the object's
 *  bottom (a full box around a free-floating object). */
export function domainBox(placed: BBox, offsets: DomainOffsets, ground: boolean): BBox {
  return {
    min: [
      placed.min[0]! - offsets.nx,
      placed.min[1]! - offsets.ny,
      ground ? 0 : placed.min[2]! - offsets.nz,
    ],
    max: [
      placed.max[0]! + offsets.px,
      placed.max[1]! + offsets.py,
      placed.max[2]! + offsets.pz,
    ],
  };
}
