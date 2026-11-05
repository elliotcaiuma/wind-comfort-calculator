// The Workbench project model (Phase 5 — .claude/PHASE-5-WORKBENCH.md §4/§9).
// A workbench is the ANSYS-Workbench-style project: one named, loadable unit
// (saved as a `.wcc` JSON file, the `.wbpj` analogue) holding a FLAT batch —
// `objectIds` (refs into the global IndexedDB object library — never bytes).
// The CONDITIONS are not in the file: every object carries its own wind /
// sweep / mesh / solver setup on its `BakeConfig` (data/bakeConfig.ts, in the
// `bakeConfigStore`), global to the object across workbenches — the Sync section
// (ui/workbench.ts) copies fields between objects when the user wants them
// shared. A `.wcc` saved before that move carries a legacy `conditions` block;
// it is simply dropped on load (lenient, no version bump). The UI treats a
// project as immutable state: every edit returns a new object; the scene layer
// persists the result to the `workbenches` registry (data/workbenchStore.ts) on
// each replacement.
//
// Pure (no DOM, no IndexedDB, no crypto) — node-tested; ids are supplied by
// the caller (the scene uses crypto.randomUUID()) so the functions stay
// deterministic.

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
  setupDone: boolean;
}

export function newWorkbench(): WorkbenchProject {
  return { version: 2, name: "", objectIds: [], setupDone: false };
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

const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const isStr = (v: unknown): v is string => typeof v === "string";

/** Parse + validate a `.wcc` body (unknown object / from JSON.parse). Strict
 *  on the known fields (version / name / objectIds / setupDone); lenient on
 *  unknown extra fields (forward compatibility) — in particular a legacy
 *  `conditions` block from a file saved under the old shared-conditions
 *  scheme is dropped, NOT migrated (no real `.wcc` files are in the wild):
 *  wind / sweeps / mesh / model / iterations live on each object's own
 *  BakeConfig now, so a pre-move file's shared values are lost and each object
 *  falls back to its own saved config (defaults if never edited). A v1
 *  file (the removed named-groups schema) is rejected — there are no real
 *  users, the archive registry is local IndexedDB, so no migration. `null` =
 *  not a valid project — the caller reports "not a workbench file" and does
 *  not register it. */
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
  return {
    version: 2,
    name: json.name,
    objectIds: [...json.objectIds],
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
