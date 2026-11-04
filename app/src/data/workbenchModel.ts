// The Workbench project model (Phase 5 — .claude/PHASE-5-WORKBENCH.md §4/§9).
// A workbench is the ANSYS-Workbench-style project: one named, loadable unit
// (saved as a `.wcc` JSON file, the `.wbpj` analogue) holding a FLAT batch —
// `objectIds` (refs into the global IndexedDB object library — never bytes) +
// one shared `BatchConditions` (wind / sweep / mesh / solver). The UI treats a
// project as immutable state: every edit returns a new object; the scene layer
// persists the result to the `workbenches` registry (data/workbenchStore.ts) on
// each replacement.
//
// Pure (no DOM, no IndexedDB, no crypto) — node-tested; ids are supplied by
// the caller (the scene uses crypto.randomUUID()) so the functions stay
// deterministic.
import { type MeshRefinement, type TurbulenceModel } from "./bakeConfig";
import { type BatchConditions, type QuantitySweep } from "./batchConfig";

/** The project — what a `.wcc` file stores. `name` is user-editable in the
 *  header (double-click → inline rename); a fresh workbench's name stays
 *  empty until it is renamed, and the save flow falls back to a
 *  `Workbench-<date>` file name when it is still blank. `setupDone` is the
 *  walkthrough flag: the user has opened the SETUP detail at least once
 *  (unlocks SOLVING); it round-trips through the file so a reload doesn't
 *  re-lock the step. */
export interface WorkbenchProject {
  version: 2;
  name: string;
  objectIds: string[];
  conditions: BatchConditions;
  setupDone: boolean;
}

/** The doc §6 defaults for a freshly created workbench. The three sweeps start
 *  OFF; each carries a sensible range so toggling one on (without touching its
 *  start/end/step) gives a reasonable sweep — speed 5–15 step 5, θ 45–135
 *  step 45, φ the full circle 0–315 step 45. */
export function defaultConditions(): BatchConditions {
  return {
    windSpeed: 10,
    windTheta: 90,
    basePhi: 0,
    sweepSpeed: { enabled: false, start: 5, end: 15, step: 5 },
    sweepTheta: { enabled: false, start: 45, end: 135, step: 45 },
    sweepPhi: { enabled: false, start: 0, end: 315, step: 45 },
    meshRefinement: "medium",
    boundaryLayer: true,
    turbulenceModel: "kOmegaSST",
    iterations: 500,
  };
}

export function newWorkbench(): WorkbenchProject {
  return { version: 2, name: "", objectIds: [], conditions: defaultConditions(), setupDone: false };
}

/** Whether a project still equals a fresh default one (`name` ignored) — the
 *  "is this the untouched default workbench?" test the New-workbench guard
 *  uses: a workbench that only has a name has no progress worth warning
 *  about, so it passes silently. */
export function isDefaultProject(p: WorkbenchProject): boolean {
  const strip = (x: WorkbenchProject): string => projectToJSON({ ...x, name: "" });
  return strip(p) === strip(newWorkbench());
}

export function renameWorkbench(p: WorkbenchProject, name: string): WorkbenchProject {
  return { ...p, name };
}

/** Append object ids to the batch, de-duplicating (first position wins). */
export function addObjects(p: WorkbenchProject, objectIds: string[]): WorkbenchProject {
  if (objectIds.length === 0) return p;
  const next = [...p.objectIds, ...objectIds.filter((id) => !p.objectIds.includes(id))];
  return next.length === p.objectIds.length ? p : { ...p, objectIds: next };
}

/** An EMPTY batch means the walkthrough starts over — the SETUP-opened flag is
 *  cleared so SOLVING locks again (the overview cards are "back to the original
 *  state"; re-uploading requires re-opening SETUP). */
function clearSetupDoneWhenEmpty(p: WorkbenchProject): WorkbenchProject {
  return p.objectIds.length === 0 && p.setupDone ? { ...p, setupDone: false } : p;
}

/** Drop an object from the batch — called when the object is deleted from the
 *  global library (its config record cascades there, not here). */
export function removeObject(p: WorkbenchProject, objectId: string): WorkbenchProject {
  if (!p.objectIds.includes(objectId)) return p;
  return clearSetupDoneWhenEmpty({
    ...p,
    objectIds: p.objectIds.filter((id) => id !== objectId),
  });
}

/** Drop object ids that no longer exist in the global library — the stale-id
 *  cleanup run when a project is loaded (file or registry). */
export function sanitizeProject(
  p: WorkbenchProject,
  existingIds: Iterable<string>
): WorkbenchProject {
  const ids = new Set(existingIds);
  const next = p.objectIds.filter((id) => ids.has(id));
  return next.length === p.objectIds.length ? p : clearSetupDoneWhenEmpty({ ...p, objectIds: next });
}

export function setConditions(
  p: WorkbenchProject,
  conditions: BatchConditions
): WorkbenchProject {
  return { ...p, conditions };
}

/** Mark the walkthrough step done — the user opened the SETUP detail. Idempotent
 *  (returns the same object when already set). */
export function markSetupDone(p: WorkbenchProject): WorkbenchProject {
  return p.setupDone ? p : { ...p, setupDone: true };
}

// ---- overview step-gating (the three rectangles are a walkthrough) ----

/** One overview card's gate state: clickable (`enabled`), badge colour
 *  (`done` → green dot, else red), and the red-state hint text. */
export interface CardGate {
  /** the card is clickable — cards 2 & 3 stay locked until the previous step */
  enabled: boolean;
  /** the step is complete — the top-left badge dot is green */
  done: boolean;
  /** the red-state hint ("no object loaded" / "open SETUP first") — null when done */
  hint: string | null;
}

/** The walkthrough: upload objects → open SETUP → solve. Card 1 (OBJECTS) is
 *  ALWAYS clickable — that's where the upload happens — and goes green once an
 *  object exists. Card 2 (SETUP) unlocks (and greens) on the first object.
 *  Card 3 (SOLVING) unlocks (and greens) once SETUP has been opened
 *  (`setupDone`). Removing the last object resets the walkthrough
 *  (`removeObject` clears `setupDone`), so the cards are back to the original
 *  state: all three red, 2 & 3 locked. */
export function cardGates(nObjects: number, setupDone: boolean): {
  objects: CardGate;
  setup: CardGate;
  solving: CardGate;
} {
  const hasObjects = nObjects > 0;
  return {
    objects: {
      enabled: true,
      done: hasObjects,
      hint: hasObjects ? null : "no object loaded",
    },
    setup: {
      enabled: hasObjects,
      done: hasObjects,
      hint: hasObjects ? null : "no object loaded",
    },
    solving: {
      enabled: hasObjects && setupDone,
      done: hasObjects && setupDone,
      hint: !hasObjects ? "no object loaded" : setupDone ? null : "no setup is configured",
    },
  };
}

// ---- .wcc JSON (the file body) ----

const REFINEMENTS: readonly string[] = ["coarse", "medium", "fine"];
const MODELS: readonly string[] = ["kOmegaSST", "kEpsilon"];

const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const isStr = (v: unknown): v is string => typeof v === "string";
// inRange on a non-number is always false (NaN comparisons), so the `as number`
// casts double as the type guard.
const inRange = (v: number, lo: number, hi: number): boolean => v >= lo && v <= hi;
const inSet = (v: unknown, set: readonly string[]): v is string =>
  typeof v === "string" && set.includes(v);

// Per-quantity sweep control ranges — the §6 row table as a load-time guard
// (a value outside the control range is a corrupt/foreign file, not a
// preference to clamp). `lo`/`hi` bound start & end; `stepLo`/`stepHi` the step.
type SweepRange = { lo: number; hi: number; stepLo: number; stepHi: number };
const SWEEP_RANGES: Record<"speed" | "theta" | "phi", SweepRange> = {
  speed: { lo: 1, hi: 30, stepLo: 0.5, stepHi: 30 }, // m/s (the Speed slider)
  theta: { lo: 0, hi: 180, stepLo: 1, stepHi: 180 }, // polar, degrees
  phi: { lo: 0, hi: 360, stepLo: 1, stepHi: 180 }, // azimuth, degrees (360 wraps to 0)
};

/** Validate + rebuild one quantity sweep against its control range. */
function validSweep(v: unknown, r: SweepRange): QuantitySweep | null {
  if (
    !isObj(v) ||
    typeof v.enabled !== "boolean" ||
    !inRange(v.start as number, r.lo, r.hi) ||
    !inRange(v.end as number, r.lo, r.hi) ||
    !inRange(v.step as number, r.stepLo, r.stepHi)
  )
    return null;
  return { enabled: v.enabled, start: v.start as number, end: v.end as number, step: v.step as number };
}

/** The three quantity sweeps, with soft migration: a file carrying the new
 *  `sweepSpeed` / `sweepTheta` / `sweepPhi` (all three) is validated strictly; a
 *  file still carrying the OLD single `sweep` (the pre-change φ-only SweepConfig)
 *  is mapped onto `sweepPhi` with the other two defaulting off — so a workbench
 *  saved before the 3-quantity split keeps loading with its φ sweep intact (no
 *  version bump, no data loss). Neither present → all default off. (A hand-edited
 *  file carrying only SOME of the three new fields is treated as "none present" —
 *  all default off — since the app always writes all three together.) */
function parseSweeps(v: unknown): {
  sweepSpeed: QuantitySweep;
  sweepTheta: QuantitySweep;
  sweepPhi: QuantitySweep;
} | null {
  if (!isObj(v)) return null;
  const def = defaultConditions();
  if (isObj(v.sweepSpeed) && isObj(v.sweepTheta) && isObj(v.sweepPhi)) {
    const ss = validSweep(v.sweepSpeed, SWEEP_RANGES.speed);
    const st = validSweep(v.sweepTheta, SWEEP_RANGES.theta);
    const sp = validSweep(v.sweepPhi, SWEEP_RANGES.phi);
    if (!ss || !st || !sp) return null;
    return { sweepSpeed: ss, sweepTheta: st, sweepPhi: sp };
  }
  if (isObj(v.sweep)) {
    const s = v.sweep;
    if (
      typeof s.enabled !== "boolean" ||
      !inRange(s.startDeg as number, 0, 360) ||
      !inRange(s.endDeg as number, 0, 360) ||
      !inRange(s.stepDeg as number, 1, 180)
    )
      return null;
    return {
      sweepSpeed: def.sweepSpeed,
      sweepTheta: def.sweepTheta,
      sweepPhi: {
        enabled: s.enabled,
        start: s.startDeg as number,
        end: s.endDeg as number,
        step: s.stepDeg as number,
      },
    };
  }
  return { sweepSpeed: def.sweepSpeed, sweepTheta: def.sweepTheta, sweepPhi: def.sweepPhi };
}

/** Validate + rebuild the shared conditions block. Strict on known fields
 *  (shape, enums, control ranges); the three sweeps go through {@link
 *  parseSweeps} (new fields validated, legacy `sweep` migrated). The domain is
 *  not a shared field (each object carries its own `domainMult`), so there's
 *  nothing else to check — a legacy `domainRatio` / `domainPreset` a file
 *  carries is an unknown extra, ignored (older files keep loading). */
function parseConditions(v: unknown): BatchConditions | null {
  if (!isObj(v)) return null;
  if (
    !inRange(v.windSpeed as number, 1, 30) ||
    !inRange(v.windTheta as number, 0, 180) ||
    !inRange(v.basePhi as number, 0, 359) ||
    !inSet(v.meshRefinement, REFINEMENTS) ||
    typeof v.boundaryLayer !== "boolean" ||
    !inSet(v.turbulenceModel, MODELS) ||
    !inRange(v.iterations as number, 100, 3000)
  )
    return null;
  const sweeps = parseSweeps(v);
  if (!sweeps) return null;
  return {
    windSpeed: v.windSpeed as number,
    windTheta: v.windTheta as number,
    basePhi: v.basePhi as number,
    ...sweeps,
    meshRefinement: v.meshRefinement as MeshRefinement,
    boundaryLayer: v.boundaryLayer,
    turbulenceModel: v.turbulenceModel as TurbulenceModel,
    iterations: v.iterations as number,
  };
}

/** Parse + validate a `.wcc` body (unknown object / from JSON.parse). Strict
 *  on known fields (shape, enums, control ranges); lenient on unknown extra
 *  fields (forward compatibility). A v1 file (the now-removed named-groups
 *  schema) is rejected — there are no real users, the archive registry is local
 *  IndexedDB, so no migration. `null` = not a valid project — the caller
 *  reports "not a workbench file" and does not register it. */
export function validateProject(json: unknown): WorkbenchProject | null {
  if (
    !isObj(json) ||
    json.version !== 2 ||
    !isStr(json.name) ||
    !Array.isArray(json.objectIds) ||
    !json.objectIds.every(isStr)
  ) {
    return null;
  }
  const conditions = parseConditions(json.conditions);
  if (!conditions) return null;
  return {
    version: 2,
    name: json.name,
    objectIds: [...json.objectIds],
    conditions,
    // lenient: a file saved before the walkthrough flag existed (or a hand-
    // edited one) loads with the step locked — one SETUP visit re-unlocks it.
    setupDone: typeof json.setupDone === "boolean" ? json.setupDone : false,
  };
}

export function projectToJSON(p: WorkbenchProject): string {
  return JSON.stringify(p, null, 2);
}

export function projectFromJSON(text: string): WorkbenchProject | null {
  try {
    return validateProject(JSON.parse(text));
  } catch {
    return null;
  }
}
