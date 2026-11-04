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
import {
  DOMAIN_FACTOR,
  type DomainPreset,
  type MeshRefinement,
  type TurbulenceModel,
} from "./bakeConfig";
import { type BatchConditions, type SweepConfig } from "./batchConfig";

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

/** The doc §6 defaults for a freshly created workbench. */
export function defaultConditions(): BatchConditions {
  return {
    windSpeed: 10,
    windTheta: 90,
    basePhi: 0,
    sweep: { enabled: false, startDeg: 0, endDeg: 315, stepDeg: 45 },
    domainRatio: 8, // the old "large" preset factor — the domain is 8× the object size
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

const PRESETS: readonly string[] = ["small", "medium", "large"];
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

function isValidSweep(v: unknown): v is SweepConfig {
  return (
    isObj(v) &&
    typeof v.enabled === "boolean" &&
    inRange(v.startDeg as number, 0, 359) &&
    inRange(v.endDeg as number, 1, 360) &&
    inRange(v.stepDeg as number, 1, 180)
  );
}

/** The shared domain ratio a conditions object carries — the `domainRatio`
 *  number when present (in the 1–50 control range), else the LEGACY
 *  `domainPreset` migrated to its factor (small/medium/large → 2/4/8). `null`
 *  when neither is valid. Files saved before the ratio replaced the preset
 *  keep loading without a version bump (no migration of anything else is
 *  needed — the rest of the v2 schema is unchanged). */
function conditionsDomainRatio(v: { domainRatio?: unknown; domainPreset?: unknown }): number | null {
  if (typeof v.domainRatio === "number" && inRange(v.domainRatio, 1, 50)) return v.domainRatio;
  if (inSet(v.domainPreset, PRESETS)) return DOMAIN_FACTOR[v.domainPreset as DomainPreset];
  return null;
}

/** The §6 row table, as a load-time range guard: a value outside the control
 *  range is a corrupt/foreign file, not a preference to clamp. */
function isValidConditions(v: unknown): v is BatchConditions {
  if (!isObj(v)) return false;
  return (
    inRange(v.windSpeed as number, 1, 30) &&
    inRange(v.windTheta as number, 0, 180) &&
    inRange(v.basePhi as number, 0, 359) &&
    isValidSweep(v.sweep) &&
    conditionsDomainRatio(v) !== null &&
    inSet(v.meshRefinement, REFINEMENTS) &&
    typeof v.boundaryLayer === "boolean" &&
    inSet(v.turbulenceModel, MODELS) &&
    inRange(v.iterations as number, 100, 3000)
  );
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
    !json.objectIds.every(isStr) ||
    !isValidConditions(json.conditions)
  ) {
    return null;
  }
  return {
    version: 2,
    name: json.name,
    objectIds: [...json.objectIds],
    conditions: {
      windSpeed: json.conditions.windSpeed,
      windTheta: json.conditions.windTheta,
      basePhi: json.conditions.basePhi,
      sweep: { ...json.conditions.sweep },
      // non-null — isValidConditions (above) already required it; a legacy
      // domainPreset file is migrated to its factor here, at load.
      domainRatio: conditionsDomainRatio(json.conditions)!,
      meshRefinement: json.conditions.meshRefinement as MeshRefinement,
      boundaryLayer: json.conditions.boundaryLayer,
      turbulenceModel: json.conditions.turbulenceModel as TurbulenceModel,
      iterations: json.conditions.iterations,
    },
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
