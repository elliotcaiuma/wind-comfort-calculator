// The Workbench project model (Phase 5 — .claude/PHASE-5-WORKBENCH.md §4/§9).
// A workbench is the ANSYS-Workbench-style project: one named, loadable unit
// (saved as a `.wcc` JSON file, the `.wbpj` analogue) holding a FLAT batch —
// `objectIds` (refs into the global IndexedDB object library — never bytes).
// The CONDITIONS are not in the file: every object carries its own wind /
// sweep / mesh / solver setup on its `BakeConfig` (data/bakeConfig.ts, in the
// `bakeConfigStore`), global to the object across workbenches — the Sync section
// (ui/workbench.ts) copies fields between objects when the user wants them
// shared. A `.wcc` saved before that move carries a legacy `conditions` block;
// it is simply dropped on load (lenient, no version bump). The `results` list
// (.claude/SOLVING-REQUIREMENTS.md §6) — one record per FINISHED solve job —
// is what the SOLVING tab persists so its job list survives a reload; it is a
// new field, so files saved before it existed load as `[]` (lenient, no
// version bump). The UI treats a
// project as immutable state: every edit returns a new object; the scene layer
// persists the result to the `workbenches` registry (data/workbenchStore.ts) on
// each replacement.
//
// Pure (no DOM, no IndexedDB, no crypto) — node-tested; ids are supplied by
// the caller (the scene uses crypto.randomUUID()) so the functions stay
// deterministic. (The `solve/contract` import is types + the EQ_KEYS const —
// the stored `series` field keeps the plot's exact data unit.)

import { EQ_KEYS, type BusyJob, type SolvePoint } from "../solve/contract";
import {
  FLUID_PRESETS,
  parseEmbeddedBakeConfig,
  parseFluid,
  type BakeConfig,
  type FluidPhase,
} from "./bakeConfig";

/** One FINISHED solve job, stored so the SOLVING tab's job list survives a
 *  reload (.claude/SOLVING-REQUIREMENTS.md §6). It carries a `JobSpec`'s
 *  IDENTITY fields (objectId, speed, θ, φ — data/batchConfig.ts, minus the
 *  display-only `objectName`, which is re-derived from the object on load) +
 *  the job's outcome: `cd` is the final drag
 *  coefficient (done jobs); `resultKey` is the 16-hex cache key from the
 *  `done` SSE event — it pins the EXACT config that was solved (the key
 *  hashes the full config), so a row's View opens the right field even if
 *  the object's setup changed afterwards; null when the conversion never
 *  ran. `error` carries the failed job's text. `at` is the finish
 *  timestamp (the scene stamps `Date.now()`). `series` is the job's
 *  convergence points (the plot's data) — stored so the SOLVING tab can
 *  redraw a finished job's convergence after a reload / workbench switch
 *  (SOLVING-REQUIREMENTS.md §3.9a); it is absent when the job never iterated
 *  (a pre-solve / client-blocked failure) or the record predates the field
 *  (loads leniently, no version bump). */
export interface SolvedJob {
  objectId: string;
  speed: number; // m/s
  thetaDeg: number; // polar from +z
  phiDeg: number; // azimuth
  status: "done" | "failed";
  cd: number | null;
  resultKey: string | null;
  error: string | null;
  at: number;
  series?: SolvePoint[];
  /** The stage a FAILED job died in ("meshing" / "reusing" / "solving" /
   *  "client") — persisted so a reloaded failed row classifies the same as the
   *  live one (failure.ts's stage-wide mesh bucket needs it). Absent for done
   *  jobs; user-terminated jobs are never persisted at all (no data saved). */
  stage?: string;
  /** The job's fluid phase (ρ/μ) — PART OF THE COMBO IDENTITY (a water solve
   *  is a different job than the same wind in air, so it supersedes nothing
   *  and gets its own row / result). Absent on records saved before the fluid
   *  identity existed — they load without it and key as standard air, which is
   *  what they actually are (the solver still solves standard air; see the
   *  FluidPhase note in bakeConfig.ts). */
  fluid?: FluidPhase;
}

/** The project — what a `.wcc` file stores. `name` is user-editable in the
 *  header (double-click → inline rename); a fresh workbench's name stays
 *  empty until it is renamed, and the save flow falls back to a
 *  `Workbench-<date>` file name when it is still blank. `setupDone` is the
 *  walkthrough flag: the user has opened the SETUP detail at least once
 *  (unlocks SOLVING); it round-trips through the file so a reload doesn't
 *  re-lock the step. `results` is the finished-jobs list (§6 above). */
export interface WorkbenchProject {
  version: 2;
  name: string;
  objectIds: string[];
  setupDone: boolean;
  results: SolvedJob[];
}

export function newWorkbench(): WorkbenchProject {
  return { version: 2, name: "", objectIds: [], setupDone: false, results: [] };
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
 *  global library (its config record cascades there, not here). Its finished
 *  jobs go with it (§6: "removing an object removes its records"). */
export function removeObject(p: WorkbenchProject, objectId: string): WorkbenchProject {
  if (!p.objectIds.includes(objectId)) return p;
  return clearSetupDoneWhenEmpty({
    ...p,
    objectIds: p.objectIds.filter((id) => id !== objectId),
    results: p.results.filter((r) => r.objectId !== objectId),
  });
}

/** Drop object ids that no longer exist in the global library — the stale-id
 *  cleanup run when a project is loaded (file or registry). Their finished
 *  jobs go with them. */
export function sanitizeProject(
  p: WorkbenchProject,
  existingIds: Iterable<string>
): WorkbenchProject {
  const ids = new Set(existingIds);
  const objectIds = p.objectIds.filter((id) => ids.has(id));
  const results = p.results.filter((r) => ids.has(r.objectId));
  if (objectIds.length === p.objectIds.length && results.length === p.results.length) return p;
  return clearSetupDoneWhenEmpty({ ...p, objectIds, results });
}

/** A solved job's combo identity — objectId + speed + θ + φ + the FLUID PHASE
 *  (ρ/μ) (SOLVING-REQUIREMENTS.md §4.15: mesh refinement, domain size and
 *  iteration count are irrelevant; a different fluid IS a different combo — a
 *  water solve of the same wind gets its own row and supersedes nothing).
 *  The SINGLE builder for the supersede key: `addResults` replaces in place by
 *  it, and the scene's row merge / re-solve warning key off the same one (a
 *  JobSpec carries the same fields, so it keys the same way). The speed/θ/φ
 *  values come from the sweeps' 3-decimal-rounded lists (data/batchConfig.ts),
 *  so the string key is stable across saves; a record with NO fluid field (pre-
 *  fluid files) keys as standard air — the fluid it actually had. */
export function comboKey(r: {
  objectId: string;
  speed: number;
  thetaDeg: number;
  phiDeg: number;
  fluid?: FluidPhase;
}): string {
  const f = r.fluid ?? FLUID_PRESETS.air;
  return `${r.objectId}|${r.speed}|${r.thetaDeg}|${r.phiDeg}|${f.density}|${f.viscosity}`;
}

/** Record finished solve jobs on the project — the SOLVING tab persists each
 *  finished job here (SOLVING-REQUIREMENTS.md §6). A record for the same
 *  (objectId, speed, θ, φ) is SUPERSEDED in place by a SUCCESSFUL re-solve
 *  (one row per combo); new records append, in the given order. Within one
 *  call, records that share a key are last-wins. Like the other edits here, a
 *  no-op (every record is the same reference already stored, or a failed
 *  re-solve of a stored done) returns `p` unchanged.
 *
 *  A FAILED re-solve KEEPS a stored DONE record (SOLVING-REQUIREMENTS §7.4,
 *  decided 2026-11-06): a crash is not a *value* — an intermittent solver FPE
 *  must not wipe the stored Cd + result key. A failed record still replaces a
 *  stored FAILED one (the newest failure text wins), and a first solve with no
 *  record is recorded whatever its status. */
export function addResults(p: WorkbenchProject, records: SolvedJob[]): WorkbenchProject {
  if (records.length === 0) return p;
  const next = [...p.results];
  const idx = new Map(p.results.map((r, i) => [comboKey(r), i] as const));
  let changed = false;
  for (const r of records) {
    const i = idx.get(comboKey(r));
    if (i === undefined) {
      idx.set(comboKey(r), next.length);
      next.push(r);
      changed = true;
    } else if (next[i]!.status === "done" && r.status === "failed") {
      continue; // a failed re-solve keeps the stored done result (§7.4)
    } else if (next[i] !== r) {
      next[i] = r;
      changed = true;
    }
  }
  return changed ? { ...p, results: next } : p;
}

/** Drop the stored results for one combo (the SOLVING row's Delete,
 *  2026-11-14): every record whose `comboKey` equals `key` is removed —
 *  normally exactly one, since `addResults` upserts per combo. Idempotent:
 *  returns the same object when nothing matched (the pattern `markSetupDone`
 *  sets). The row's convergence series lives IN the record, so deleting the
 *  result deletes the plottable history too — the row itself disappears from
 *  `solveRows` once no live job for the combo remains. */
export function removeResults(p: WorkbenchProject, key: string): WorkbenchProject {
  const next = p.results.filter((r) => comboKey(r) !== key);
  return next.length === p.results.length ? p : { ...p, results: next };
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
 *  users, the archive registry is local IndexedDB, so no migration. `results`
 *  is lenient the same way the flag is: a file saved before the field existed
 *  loads with an empty list, and malformed individual records are dropped
 *  rather than rejecting the whole file. `null` = not a valid project — the
 *  caller reports "not a workbench file" and does not register it. */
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
    // lenient: no field / non-array → []; malformed records dropped.
    results: Array.isArray(json.results)
      ? json.results.map(parseSolvedJob).filter((r): r is SolvedJob => r !== null)
      : [],
  };
}

/** One stored finished job, parsed leniently — a malformed record (wrong
 *  types, unknown status) returns null and is dropped by the caller, never
 *  rejects the file (the same lenient-load stance as the rest of the
 *  schema). The `series` field is optional and parsed the same way: a
 *  missing field loads as absent, malformed points are dropped. */
function parseSolvedJob(v: unknown): SolvedJob | null {
  if (
    !isObj(v) ||
    typeof v.objectId !== "string" ||
    typeof v.speed !== "number" ||
    typeof v.thetaDeg !== "number" ||
    typeof v.phiDeg !== "number" ||
    (v.status !== "done" && v.status !== "failed")
  ) {
    return null;
  }
  const series = parseSeries(v.series);
  // lenient (the shared parseFluid — same stance as the BakeConfig's embedded
  // fluid): a malformed fluid (non-finite / ≤ 0) drops to ABSENT — the record
  // loads and keys as standard air, it never rejects the file.
  const fluid = parseFluid(v.fluid);
  return {
    objectId: v.objectId,
    speed: v.speed,
    thetaDeg: v.thetaDeg,
    phiDeg: v.phiDeg,
    status: v.status,
    cd: typeof v.cd === "number" ? v.cd : null,
    resultKey: typeof v.resultKey === "string" ? v.resultKey : null,
    error: typeof v.error === "string" ? v.error : null,
    at: typeof v.at === "number" ? v.at : 0,
    ...(series !== undefined ? { series } : {}),
    ...(typeof v.stage === "string" && v.stage !== "" ? { stage: v.stage } : {}),
    ...(fluid !== undefined ? { fluid } : {}),
  };
}

/** The stored `series` field, parsed leniently — one convergence point per
 *  entry; malformed points (wrong types) are dropped, and an empty result is
 *  treated as absent (a record with `series: []` serializes back without the
 *  field, byte-identical to one that never had it). */
function parseSeries(v: unknown): SolvePoint[] | undefined {
  if (!Array.isArray(v)) return undefined;
  const pts = v
    .map(parseSolvedPoint)
    .filter((x): x is SolvePoint => x !== null);
  return pts.length > 0 ? pts : undefined;
}

/** One stored convergence point — `iter` a finite number, `residuals` the
 *  (subset of the) known equations at finite values. Unknown residual keys
 *  are dropped (the plot's data unit is the contract's EQ_KEYS); a point
 *  left with NO residual is dataless and drops as well. */
function parseSolvedPoint(v: unknown): SolvePoint | null {
  if (!isObj(v) || typeof v.iter !== "number" || !Number.isFinite(v.iter) || !isObj(v.residuals))
    return null;
  const residuals: Partial<Record<(typeof EQ_KEYS)[number], number>> = {};
  for (const k of EQ_KEYS) {
    const x = v.residuals[k];
    if (typeof x === "number" && Number.isFinite(x)) residuals[k] = x;
  }
  if (Object.keys(residuals).length === 0) return null;
  const pt: SolvePoint = { iter: v.iter, residuals };
  if (typeof v.cd === "number" && Number.isFinite(v.cd)) pt.cd = v.cd;
  return pt;
}

export function projectToJSON(p: WorkbenchProject): string {
  // An EMPTY results list is omitted from the body (omitted, not blanked): a
  // project that has never finished a job serializes byte-identical to a
  // pre-results file, so the header's saved-state (which compares the last
  // file snapshot to the current body) doesn't flip "saved" → "not saved"
  // for workbenches whose content never changed.
  return JSON.stringify(p.results.length === 0 ? { ...p, results: undefined } : p, null, 2);
}

export function projectFromJSON(text: string): WorkbenchProject | null {
  try {
    return validateProject(JSON.parse(text));
  } catch {
    return null;
  }
}

// ---- portable .wcc (embedded objects + solved fields) ----
//
// A `.wcc` opened on ANOTHER machine has no local IndexedDB objects (the
// objectIds are refs into a per-browser library) and no local server cache (the
// resultKeys 404). To make the file portable — "another user who loads the same
// file sees the workbench, the job rows, and working View buttons" — the FILE
// BODY embeds each object's PLY bytes + each result's solved field. The bytes
// live ONLY in the file body: the IDB working copy (`projectJSON`) and the
// header's saved-state (`fileSnapshot`) stay the slim `projectToJSON` output, so
// editing never re-serialises ~10 MB of base64 to IndexedDB.

/** One embedded object in a portable `.wcc` — the PLY bytes (base64) so another
 *  user gets the building, not just an id ref into a local IndexedDB. `name` is
 *  the display name at save time (re-used when the import is id-preserving).
 *  `config` is the sender's OWN placement setup (scale / flip / ground /
 *  elevation / …) so the receiver places the mesh the way the embedded solved
 *  fields were — optional: a file without configs still opens, the receiver
 *  just falls back to its own defaults (see `parseEmbeddedBakeConfig`). */
export interface EmbeddedObject {
  name: string;
  ply: string; // base64
  config?: BakeConfig;
}

/** One embedded solved field in a portable `.wcc` — the npz (base64) + the
 *  sidecar `.json` TEXT, so another user's View opens the exact solved field
 *  without the local server's cache. Keyed by the 16-hex result key. */
export interface EmbeddedField {
  npz: string; // base64
  sidecar: string; // the <key>.json text
}

/** The newest FINISHED (done) job's result key, or null when the object has no
 *  done result to load — the solved-mode top bar's object switcher loads this
 *  field when the user picks that object. `done` jobs that never converted
 *  (`resultKey === null`) don't count. */
export function latestDoneKey(jobs: SolvedJob[]): string | null {
  let best: SolvedJob | null = null;
  for (const j of jobs) {
    if (j.status !== "done" || j.resultKey === null) continue;
    if (!best || j.at > best.at) best = j;
  }
  return best?.resultKey ?? null;
}

/** Build the portable file body: the project's JSON fields (exactly what
 *  `projectToJSON` writes) plus the embedded payloads — TOGETHER with the slim
 *  body itself, which the scene stores as `fileSnapshot` (the saved-state
 *  comparison + the IDB working copy). Returning both computes the slim
 *  serialisation ONCE instead of the scene re-serialising the project (the
 *  file body is derived from it, not a second stringify). An EMPTY map is
 *  omitted (a save with nothing to embed is byte-identical to the slim body —
 *  so old files, the save-state comparison, and the IDB projectJSON are all
 *  unaffected). The scene layer supplies the base64 bytes. */
export function projectToFile(
  p: WorkbenchProject,
  objects: Record<string, EmbeddedObject>,
  fields: Record<string, EmbeddedField>
): { file: string; slim: string } {
  const slim = projectToJSON(p);
  const body: Record<string, unknown> = JSON.parse(slim);
  if (Object.keys(objects).length > 0) body.objects = objects;
  if (Object.keys(fields).length > 0) body.fields = fields;
  return { file: JSON.stringify(body, null, 2), slim };
}

/** Parse a portable `.wcc` body: the validated slim project + the embedded
 *  object / field maps. `validateProject` ignores the extra `objects`/`fields`
 *  fields (they are lenient, like any unknown field), so the project parse is
 *  unchanged; the maps are parsed leniently too — a missing or malformed map
 *  yields `{}` (nothing embedded), a malformed individual entry is dropped, and
 *  a non-project body still rejects (null) exactly as before. */
export function parseFileBody(text: string): {
  project: WorkbenchProject;
  objects: Record<string, EmbeddedObject>;
  fields: Record<string, EmbeddedField>;
} | null {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return null;
  }
  const project = validateProject(json);
  if (!project) return null;
  const rec = json as Record<string, unknown>;
  return {
    project,
    objects: parseEmbeddedObjects(rec.objects),
    fields: parseEmbeddedFields(rec.fields),
  };
}

function parseEmbeddedObjects(v: unknown): Record<string, EmbeddedObject> {
  if (!isObj(v)) return {};
  const out: Record<string, EmbeddedObject> = {};
  for (const [id, val] of Object.entries(v)) {
    if (!isObj(val) || !isStr(val.name) || !isStr(val.ply)) continue;
    const emb: EmbeddedObject = { name: val.name, ply: val.ply };
    // lenient: a bad config degrades to the receiver's defaults (or, all-malformed,
    // to absent) — it never rejects the object.
    const config = parseEmbeddedBakeConfig(val.config, id);
    if (config) emb.config = config;
    out[id] = emb;
  }
  return out;
}

function parseEmbeddedFields(v: unknown): Record<string, EmbeddedField> {
  if (!isObj(v)) return {};
  const out: Record<string, EmbeddedField> = {};
  for (const [key, val] of Object.entries(v)) {
    if (isObj(val) && isStr(val.npz) && isStr(val.sidecar)) out[key] = { npz: val.npz, sidecar: val.sidecar };
  }
  return out;
}

/** The one-line identity of the job holding the solver's single slot (Phase 7
 *  S4 busy-report) — the SETUP mesh status and the solve-row failure both
 *  describe the busy job through THIS string, so the two places can't drift.
 *  `objectName` is null when the busy job isn't this workbench's (the client
 *  can't name a job it doesn't know); `inWorkbench` picks the unblock hint —
 *  a job this workbench started (its Terminate affordance is a button beside
 *  this text in SETUP, or the job's own SOLVING row for solves — deliberately
 *  no location, since a SETUP mesh build has NO SOLVING row) vs the honest
 *  "it isn't yours, wait" note. */
export function busyJobText(b: BusyJob, objectName: string | null, inWorkbench: boolean): string {
  const what =
    b.mode === "mesh"
      ? `a mesh build${objectName ? ` for ${objectName}` : ""}`
      : `a solve${objectName ? ` for ${objectName}` : ""}`;
  const stageWord =
    b.stage === "meshing"
      ? "building a mesh"
      : b.stage === "reusing"
        ? "reusing a cached mesh"
        : "solving";
  const since = new Date(b.created).toLocaleTimeString("en-GB", { hour12: false });
  const hint = inWorkbench
    ? " — terminate it, or wait for it to finish"
    : " — it isn't in this workbench, so wait for it to finish";
  return `${what} (${stageWord}, since ${since})${hint}`;
}
