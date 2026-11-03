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
import { type DomainPreset, type MeshRefinement, type TurbulenceModel } from "./bakeConfig";
import { type BatchConditions, type SweepConfig } from "./batchConfig";

/** The project — what a `.wcc` file stores. `name` is edited directly in the
 *  top-left header (no "first group" rule since v2 dropped named groups). */
export interface WorkbenchProject {
  version: 2;
  name: string;
  objectIds: string[];
  conditions: BatchConditions;
}

/** The doc §6 defaults for a freshly created workbench. */
export function defaultConditions(): BatchConditions {
  return {
    windSpeed: 10,
    windTheta: 90,
    basePhi: 0,
    sweep: { enabled: false, startDeg: 0, endDeg: 315, stepDeg: 45 },
    domainPreset: "large",
    meshRefinement: "medium",
    boundaryLayer: true,
    turbulenceModel: "kOmegaSST",
    iterations: 500,
  };
}

export function newWorkbench(): WorkbenchProject {
  return { version: 2, name: "", objectIds: [], conditions: defaultConditions() };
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

/** Drop an object from the batch — called when the object is deleted from the
 *  global library (its config record cascades there, not here). */
export function removeObject(p: WorkbenchProject, objectId: string): WorkbenchProject {
  if (!p.objectIds.includes(objectId)) return p;
  return { ...p, objectIds: p.objectIds.filter((id) => id !== objectId) };
}

/** Drop object ids that no longer exist in the global library — the stale-id
 *  cleanup run when a project is loaded (file or registry). */
export function sanitizeProject(
  p: WorkbenchProject,
  existingIds: Iterable<string>
): WorkbenchProject {
  const ids = new Set(existingIds);
  const next = p.objectIds.filter((id) => ids.has(id));
  return next.length === p.objectIds.length ? p : { ...p, objectIds: next };
}

export function setConditions(
  p: WorkbenchProject,
  conditions: BatchConditions
): WorkbenchProject {
  return { ...p, conditions };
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

/** The §6 row table, as a load-time range guard: a value outside the control
 *  range is a corrupt/foreign file, not a preference to clamp. */
function isValidConditions(v: unknown): v is BatchConditions {
  if (!isObj(v)) return false;
  return (
    inRange(v.windSpeed as number, 1, 30) &&
    inRange(v.windTheta as number, 0, 180) &&
    inRange(v.basePhi as number, 0, 359) &&
    isValidSweep(v.sweep) &&
    inSet(v.domainPreset, PRESETS) &&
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
      domainPreset: json.conditions.domainPreset as DomainPreset,
      meshRefinement: json.conditions.meshRefinement as MeshRefinement,
      boundaryLayer: json.conditions.boundaryLayer,
      turbulenceModel: json.conditions.turbulenceModel as TurbulenceModel,
      iterations: json.conditions.iterations,
    },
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
