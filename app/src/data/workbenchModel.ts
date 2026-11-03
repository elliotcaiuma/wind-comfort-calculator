// The Workbench project model (Phase 5 — .claude/PHASE-5-WORKBENCH.md §4/§9).
// A workbench is the ANSYS-Workbench-style project: one named, loadable unit
// (saved as a `.wcc` JSON file, the `.wbpj` analogue) holding a list of named
// GROUPS. A group is the batch: objectIds (refs into the global IndexedDB
// object library — never bytes) + one shared `BatchConditions` (wind / sweep /
// mesh / solver). The UI treats a project as immutable state: every edit
// returns a new object; the scene layer persists the result to the
// `workbenches` registry (data/workbenchStore.ts, W2) on each replacement.
//
// Pure (no DOM, no IndexedDB, no crypto) — node-tested; ids are supplied by
// the caller (the scene uses crypto.randomUUID()) so the functions stay
// deterministic.
import { type DomainPreset, type MeshRefinement, type TurbulenceModel } from "./bakeConfig";
import { type BatchConditions, type SweepConfig } from "./batchConfig";

/** One named group — a batch: its objects (by id) + its shared conditions. */
export interface Group {
  id: string;
  name: string;
  objectIds: string[];
  conditions: BatchConditions;
}

/** The project — what a `.wcc` file stores. `name` = the first group's name
 *  (the §2 rule); `""` until the first group exists. */
export interface WorkbenchProject {
  version: 1;
  name: string;
  groups: Group[];
}

/** The doc §6 defaults for a freshly created group. */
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

export function newGroup(name: string, id: string): Group {
  return { id, name, objectIds: [], conditions: defaultConditions() };
}

export function newWorkbench(): WorkbenchProject {
  return { version: 1, name: "", groups: [] };
}

/** The §2 naming rule: the workbench name follows the FIRST group's name
 *  (empty when there are no groups — the header offers a fallback). */
export function workbenchName(groups: Group[]): string {
  return groups[0]?.name ?? "";
}

function withGroup(
  p: WorkbenchProject,
  groupId: string,
  fn: (g: Group) => Group
): WorkbenchProject {
  const i = p.groups.findIndex((g) => g.id === groupId);
  if (i < 0) return p;
  const groups = p.groups.slice();
  groups[i] = fn(groups[i]!);
  return { ...p, name: workbenchName(groups), groups };
}

/** Rename a group; when it is the FIRST group the workbench renames too. */
export function renameGroup(
  p: WorkbenchProject,
  groupId: string,
  name: string
): WorkbenchProject {
  return withGroup(p, groupId, (g) => ({ ...g, name }));
}

export function addGroup(p: WorkbenchProject, group: Group): WorkbenchProject {
  return { ...p, name: workbenchName([...p.groups, group]), groups: [...p.groups, group] };
}

export function removeGroup(p: WorkbenchProject, groupId: string): WorkbenchProject {
  const groups = p.groups.filter((g) => g.id !== groupId);
  return groups.length === p.groups.length
    ? p
    : { ...p, name: workbenchName(groups), groups };
}

/** Append object ids to one group, de-duplicating (first position wins). */
export function addObjectsToGroup(
  p: WorkbenchProject,
  groupId: string,
  objectIds: string[]
): WorkbenchProject {
  if (objectIds.length === 0) return p;
  return withGroup(p, groupId, (g) => ({
    ...g,
    objectIds: [...g.objectIds, ...objectIds.filter((id) => !g.objectIds.includes(id))],
  }));
}

/** Drop an object from EVERY group — called when the object is deleted from
 *  the global library (its config record cascades there, not here). */
export function removeObjectEverywhere(
  p: WorkbenchProject,
  objectId: string
): WorkbenchProject {
  const groups = p.groups.map((g) =>
    g.objectIds.includes(objectId)
      ? { ...g, objectIds: g.objectIds.filter((id) => id !== objectId) }
      : g
  );
  return groups.some((g, i) => g !== p.groups[i]) ? { ...p, groups } : p;
}

/** Drop object ids that no longer exist in the global library — the stale-id
 *  cleanup run when a project is loaded (file or registry). */
export function sanitizeProject(
  p: WorkbenchProject,
  existingIds: Iterable<string>
): WorkbenchProject {
  const ids = new Set(existingIds);
  const groups = p.groups.map((g) =>
    g.objectIds.some((id) => !ids.has(id))
      ? { ...g, objectIds: g.objectIds.filter((id) => ids.has(id)) }
      : g
  );
  return groups.some((g, i) => g !== p.groups[i]) ? { ...p, groups } : p;
}

export function setConditions(
  p: WorkbenchProject,
  groupId: string,
  conditions: BatchConditions
): WorkbenchProject {
  return withGroup(p, groupId, (g) => ({ ...g, conditions }));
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
 *  fields (forward compatibility). `null` = not a valid project — the caller
 *  reports "not a workbench file" and does not register it. */
export function validateProject(json: unknown): WorkbenchProject | null {
  if (!isObj(json) || json.version !== 1 || !isStr(json.name) || !Array.isArray(json.groups)) {
    return null;
  }
  const groups: Group[] = [];
  for (const raw of json.groups) {
    if (
      !isObj(raw) ||
      !isStr(raw.id) ||
      !isStr(raw.name) ||
      !Array.isArray(raw.objectIds) ||
      !raw.objectIds.every(isStr) ||
      !isValidConditions(raw.conditions)
    )
      return null;
    groups.push({
      id: raw.id,
      name: raw.name,
      objectIds: [...raw.objectIds],
      conditions: {
        windSpeed: raw.conditions.windSpeed,
        windTheta: raw.conditions.windTheta,
        basePhi: raw.conditions.basePhi,
        sweep: { ...raw.conditions.sweep },
        domainPreset: raw.conditions.domainPreset as DomainPreset,
        meshRefinement: raw.conditions.meshRefinement as MeshRefinement,
        boundaryLayer: raw.conditions.boundaryLayer,
        turbulenceModel: raw.conditions.turbulenceModel as TurbulenceModel,
        iterations: raw.conditions.iterations,
      },
    });
  }
  return { version: 1, name: json.name, groups };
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
