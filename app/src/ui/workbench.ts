// The Workbench page (Phase 5 — see .claude/PHASE-5-WORKBENCH.md for the v2
// build and .claude/WORKBENCH-REQUIREMENTS.md, the spec this page is being
// reshaped to). Overview = three big rectangles in a row joined by arrows —
// `1 · OBJECTS → 2 · SETUP → 3 · SOLVING` — each showing a brief summary;
// clicking one opens its full-screen detail (← Back returns):
//   objects  → upload (.ply, group-ply-name naming) + manage (rename / delete)
//   setup    → 3D preview + EVERY setting per object, on the selected object's
//              own BakeConfig (global to the object, shared across workbenches):
//              Object setting (flip / scale / reset) + Domain (ground /
//              elevation / grid / preset / the six per-axis multipliers — each
//              N × the object's own dimension along that axis) + Mesh
//              (refinement) + Solving (the three wind
//              quantities — speed / θ / φ — each with its own independent
//              sweep, + the turbulence model + the iteration count). The
//              object switcher is a <select>. Under the per-object sections a
//              shared Sync section: tick which settings to copy from the
//              selected object to every other object in the workbench.
//   solving  → the run (SOLVING-REQUIREMENTS.md): an object <select> + Solve /
//              Solve all + the batch summary line + ONE big convergence plot
//              (the selected or running job) + one row per job of the
//              selected object (queued / running + progress / done ✓ + Cd /
//              failed). Jobs queue client-side over the one-active-job
//              server (ui/workbenchQueue.ts) and stream over the SSE contract
//              (solve/contract.ts). Finished jobs persist into the .wcc.
// A workbench is ONE flat batch — a named .wcc project of `objectIds` (refs
// into the global object library). The .wcc stores NO conditions: every
// object's wind / sweep / mesh / solver setup lives on its own BakeConfig
// (data/bakeConfig.ts, in the bakeConfigStore).
//
// The page is an internal view router over `#page-workbench`:
//   overview → header (name + save state + New/Save/archive) + the three
//              rectangles (a walkthrough — cardGates badges + locks) + arrows
//   object   → full-screen object grid (multi-file .ply upload, rename/delete)
//   conditions → 3D preview (ui/preview.ts) + the per-object sections + Sync
//   solve → the run engine + job rows + the big convergence plot (S2 of the
//              SOLVING build; the viewer hand-off completes it)
// The header (back / name / save state / New / Save / archive) stays mounted
// across views.
//
// Scene (DOM + IndexedDB + File System Access API): fact-checked on :5174, not
// node-tested — the page logic is carved into pure seams (data/workbenchModel.
// ts, data/batchConfig.ts, ui/pages.ts; the batch queue is ui/workbenchQueue.
// ts; the SSE contract is solve/contract.ts); data/workbenchStore.ts is the
// IndexedDB adapter.
import {
  cleanName,
  defaultName,
  MAX_NAME_LEN,
  type UploadedObject,
} from "../data/objectModel";
import { makeLabelledRow, makeSegGroup, makeTglRow } from "./row";
import {
  logScaleMap,
  makeNumberBox,
  type FreeEntry,
  type NumberBoxOpts,
} from "./editableValue";
import {
  type BakeConfig,
  type DomainMultipliers,
  type DomainOffsets,
  type DomainPreset,
  type MeshRefinement,
  type MeshMethod,
  type MeshZones,
  type QuantitySweep,
  type TurbulenceModel,
  FLUID_PRESETS,
  ZONE_REFINE_LEVEL,
  MAX_REFINE_LEVEL,
  backgroundPresetSizes,
  backgroundPresetOf,
  fluidLabel,
  fluidPresetOf,
  fmtExp,
  levelToPct,
  pctToLevel,
  kinematicViscosity,
  coalesceBakeConfig,
  defaultBakeConfig,
  multiplierOffsets,
  bakeTransform,
  placeFlipped,
  scaleBox,
  objectMaxDim,
  IDENTITY_FLIP,
  DOMAIN_PRESET_FACTOR,
  presetOf,
  transformThreeVertices,
  unsupportedSolveReason,
} from "../data/bakeConfig";
import { thetaDeg } from "../data/cases";
import {
  meshCellBreakdown,
  type MeshEstimateInput,
  MAX_MESH_CELLS,
  scaleSanityWarning,
  triangleSurfaceArea,
} from "../data/meshEstimate";
import { objectStore } from "../data/objectStore";
import { bakeConfigStore } from "../data/bakeConfigStore";
import {
  type CardGate,
  type SolvedJob,
  type WorkbenchProject,
  addObjects,
  addResults,
  cardGates,
  comboKey,
  isDefaultProject,
  markSetupDone,
  newWorkbench,
  projectToJSON,
  projectToFile,
  parseFileBody,
  latestDoneKey,
  removeResults,
  removeObject,
  renameWorkbench,
  sanitizeProject,
  busyJobText,
  type EmbeddedField,
  type EmbeddedObject,
} from "../data/workbenchModel";
import {
  projectOfRecord,
  workbenchStore,
  type WorkbenchRecord,
} from "../data/workbenchStore";
import {
  applySyncFields,
  batchJobs,
  bakeConfigForJob,
  comboCount,
  dropNames,
  sweepOf,
  withSweep,
  type JobSpec,
  type SweepKey,
  type SyncKey,
} from "../data/batchConfig";
import { plyBytesToBase64, base64ToBytes } from "../data/plyBase64";
import { formatBytes, formatMetres } from "../data/format";
import type * as THREE from "three";
import {
  TERMINATED_ERROR,
  type BusyJob,
  type JobErrorBody,
  type MeshResult,
  type SolveEvent,
  type SolveEventName,
} from "../solve/contract";
import {
  clearEmbeddedFields,
  forgetEmbeddedField,
  forgetWorkbenchFields,
  getEmbeddedField,
  rememberWorkbenchFields,
  restoreWorkbenchFields,
  setEmbeddedField,
  type EmbeddedFieldEntry,
} from "../solve/embeddedFields";
import { classifySolveFailure } from "../solve/failure";
import {
  applySolveEvent,
  initialSolveState,
  isTerminalPhase,
  type SolveUiState,
} from "../solve/uiState";
import {
  advance,
  applyEvent,
  batchSummary,
  bindJob,
  enqueue,
  initialQueue,
  isActiveTerminal,
  lockedObjectIds,
  type QueueState,
} from "./workbenchQueue";
import { renderConvergence } from "./solveProgress";
import { parseBuildingPly, type BuildingMesh } from "../viewer/building";
import {
  meshBuildConfig,
  meshConfigOf,
  meshMatchesConfig,
  objectAndDomainEqual,
  type MeshConfigSubset,
} from "../data/meshConfig";
import { meshStore, type MeshRecord } from "../data/meshStore";
import { type BBox } from "../viewer/geometry";
import { renderObjectThumb } from "../viewer/thumb";
import { makePreview, type MeshLayer, type PreviewConditions } from "./preview";

// ── SECTION: module helpers — pure prelude (baseWind / meshSurfaceArea / refineSnapNote / configStampsOf) ──

/** The object's OWN base wind, shaped for the preview's conditions input —
 *  the per-object Solving values (global to the object across workbenches).
 *  One owner for the shape so the preview's wind can't drift from the config. */
function baseWind(cfg: BakeConfig): PreviewConditions {
  return {
    windSpeed: cfg.windSpeed,
    windAzimuth: cfg.windAzimuth,
    windElevation: cfg.windElevation,
  };
}

/** A parsed PLY's own triangle area (file units, pre-scale) — the estimate's
 *  shell term. Both the SETUP Mesh readout (its `baseSA`) and the per-job
 *  pre-solve estimate (`rawSaMemo`) read it off the same geometry; the caller
 *  disposes the mesh after. `parseBuildingPly` throws on a vertex-less
 *  buffer, so a parsed mesh always has positions — 0 is only the type's
 *  honest "no positions" value. */
function meshSurfaceArea(bm: BuildingMesh): number {
  const geo = bm.mesh.geometry as THREE.BufferGeometry;
  const posArr = geo.attributes.position
    ? (geo.attributes.position.array as ArrayLike<number>)
    : null;
  const idxArr = geo.index ? (geo.index.array as ArrayLike<number>) : null;
  return posArr ? triangleSurfaceArea(posArr, idxArr) : 0;
}

/** The "snapped to X%" note for a free-% config — one clause per zone whose
 *  chosen % is NOT itself a buildable step (100/50/25/12.5/6.25%), so the user
 *  sees the gap between the % they dialed and the level snappy will actually
 *  build (honest-claims: the readout shows the ACTUAL cell and flags when it
 *  differs from the ask). Empty string when both zones sit exactly on a
 *  buildable step (the common case — no misleading note). */
function refineSnapNote(zones: MeshZones): string {
  const note: string[] = [];
  for (const [name, pct] of [["wake", zones.wake], ["surface", zones.surface]] as const) {
    const built = levelToPct(pctToLevel(pct));
    if (built !== pct) note.push(`${name} ${pct}%→${built}%`);
  }
  return note.length ? ` — ${note.join(" · ")}` : "";
}

/** In-memory cache of embedded field bytes, keyed by the 16-hex result key.
 *  The key IS the field's content identity (it hashes the full solve config),
 *  so a cached entry is always the right field — re-saving the same workbench
 *  reuses it instead of re-fetching ~10 MB of npz per result. Persists across
 *  workbench switches (harmless: a different workbench has different keys). */
const FIELD_EMBED_CACHE = new Map<string, EmbeddedField>();

/** The File System Access API pickers are Chromium-only and not in the TS
 *  lib.dom — declare the two used here (createWritable IS in lib.dom; the
 *  permission methods are declared separately below). */
interface FileSystemPickers {
  showSaveFilePicker?(opts?: { suggestedName?: string }): Promise<FileSystemFileHandle>;
  showOpenFilePicker?(opts?: {
    types?: { description: string; accept: Record<string, string[]> }[];
  }): Promise<FileSystemFileHandle[]>;
}
const pickers = window as Window & FileSystemPickers;

/** The File System Access API permission surface is not in this TS lib's
 *  FileSystemFileHandle — the handle IS in lib.dom, these two methods are
 *  Chromium extras (MDN: the grant lapses on reload; requestPermission needs
 *  transient user activation). */
interface FSPermissionHandle extends FileSystemFileHandle {
  queryPermission(desc?: { mode?: "readwrite" }): Promise<PermissionState>;
  requestPermission(desc?: { mode?: "readwrite" }): Promise<PermissionState>;
}

/** One workbench in the in-memory working copy: the validated project + its
 *  registry identity (null until the first persist registers it). `dirty` is
 *  the header's "not saved" flag for edits the slim-project comparison can't
 *  see: the per-object **BakeConfig** (scale / domain / mesh / wind / sweeps /
 *  …) lives in its own store, not in `projectToJSON`, yet the portable `.wcc`
 *  EMBEDS each object's config — so committing a slider or a Sync changes what
 *  a Save would write without moving the slim body. Set on those commits,
 *  cleared on Save and on open/new. Project-level edits (name / objects /
 *  results / setupDone) already flip the header via the `fileSnapshot ===
 *  projectToJSON` comparison, so they don't need the flag. `configStamps` is
 *  the STAMPED half of the same rule: each object's `BakeConfig.updatedAt` at
 *  the last Save (self-seeded on load), compared against the live store — an
 *  object shared with another workbench that commits its config there shows
 *  "not saved" here WITHOUT a page reload (the flag is per-active-workbench,
 *  the store is global). */
interface Active {
  project: WorkbenchProject;
  record: Omit<WorkbenchRecord, "name" | "savedAt" | "projectJSON"> | null;
  dirty: boolean;
  /** objectId → BakeConfig.updatedAt at the last Save (or at the load that
   *  seeded it) — undefined until the first check runs on a saved workbench. */
  configStamps?: Record<string, number>;
}

/** objectId → the live store's BakeConfig.updatedAt (absent = no saved config,
 *  nothing for a stamp to go stale against). */
async function configStampsOf(project: WorkbenchProject): Promise<Record<string, number>> {
  const stamps: Record<string, number> = {};
  for (const id of project.objectIds) {
    const cfg = await bakeConfigStore.get(id);
    if (cfg) stamps[id] = cfg.updatedAt;
  }
  return stamps;
}

export interface WorkbenchCallbacks {
  /** The global object library changed (upload / rename / delete) — the
   *  gallery + the Viewer's object-mode block resync from this. */
  onObjectsChanged?: () => void;
  /** "View" on a done job row — open the solved result in the Viewer. */
  onViewResult?: (objectId: string, key: string) => void;
}

/** One solved object the Viewer can switch to: its id + display name + the
 *  NEWEST done result key to load — the solved-mode top-bar's object dropdown
 *  (the key is "" only for the keyless fallback main.ts appends for the viewed
 *  object when the active workbench changed underneath). */
export interface SolvedObjectRef {
  id: string;
  name: string;
  key: string;
}

/** The outcome of importing a portable `.wcc` into the local stores — the
 *  shared core behind the Workbench tab's Open-file flow and the Gallery's
 *  Upload-workbench button. A CORRUPT file fails before any store write
 *  (every payload is decoded first), so those stores are untouched; a late
 *  IDB failure (the object import or the archive save throwing mid-way) can
 *  leave the already-imported objects in the library — `reason` says where it
 *  stopped and is an honest one-liner for the caller's status line. */
export type WccImportResult =
  | {
      ok: true;
      /** The archive record id (a re-import of the same file finds its record
       *  by the slim project body — one record per file). */
      id: string;
      /** The parsed project, sanitized against the post-import object library. */
      project: WorkbenchProject;
      /** The slim project body — the record's `fileSnapshot` + `projectJSON`. */
      json: string;
      fileHandle: FileSystemFileHandle | undefined;
      /** Objects the file's payloads newly imported into the local library. */
      imported: number;
    }
  | { ok: false; reason: string };

/** The owning workbench's picker data for a solved view: its solved objects
 *  (the top-bar object dropdown) + the viewed object's finished jobs (the
 *  Speed/φ/θ cascade). */
export interface SolvedView {
  objects: SolvedObjectRef[];
  results: SolvedJob[];
}

/** Which workbench view `select` lands on: `"object"` (Object detail — the
 *  default) or `"solve"` (SOLVING — the Viewer's solved-view Re-solve button). */
export type WorkbenchLanding = "object" | "solve";

export interface WorkbenchHandle {
  refresh: () => Promise<void>;
  /** The Viewer's object-mode hand-off: select the object and land on the named
   *  workbench view (default `"object"` — Object detail). If the object lives in
   *  an archived (not currently open) workbench, that workbench is loaded first. */
  select: (objectId: string, landing?: WorkbenchLanding) => void;
  /** A .wcc picked from disk (File System Access, `<input>` fallback) — or
   *  null when the user cancelled. Shared by the Workbench tab's Open-file
   *  flow and the Gallery's Upload-workbench button. */
  pickFile: () => Promise<{ text: string; handle?: FileSystemFileHandle } | null>;
  /** Import a portable `.wcc` into the local stores (objects + configs +
   *  fields + the archive record) WITHOUT switching the active workbench or
   *  touching a running batch — the Gallery's Upload button. */
  importWorkbench: (text: string, handle?: FileSystemFileHandle) => Promise<WccImportResult>;
  /** Load a workbench record by id into the Workbench tab — the gallery
   *  workbench card's Open (the archive Load path). False when the record is
   *  gone from the archive. */
  openById: (id: string) => Promise<boolean>;
  /** One object's finished-job records (the project's `results` list, done
   *  and failed alike) — the Viewer's solved-mode top-bar selectors cascade
   *  over `solvedVariations(...)` of this. Empty while no workbench is open;
   *  the records survive the View swap because they live in the project, not
   *  in the solve queue. */
  results: (objectId: string) => SolvedJob[];
  /** The active workbench's objects that have a solved result, with each one's
   *  NEWEST done result key — the Viewer's solved-mode object dropdown
   *  (switch object → its solved field). Project order; objects with no done
   *  result are omitted; empty while no workbench is open. */
  solvedObjects: () => SolvedObjectRef[];
  /** Re-read the in-memory object list from the object store. The sync
   *  snapshot is refreshed by the Workbench tab's `refresh()` (and the .wcc
   *  import path) — a direct Gallery → Viewer jump touches neither, so
   *  `solvedObjectsOf`'s name lookup (`?? id`) would label every solved
   *  object with its RAW id. `viewSolvedResult` awaits this before rendering
   *  the solved top bar. */
  ensureObjects: () => Promise<void>;
  /** The workbench that OWNS a solved result (scanned by resultKey) — the
   *  Viewer's solved-mode pickers must offer the owner's solved objects and
   *  combos, not the ACTIVE workbench's, when the result was opened from
   *  another workbench's gallery card. ALSO re-serves the owner's embedded
   *  fields into the active map (a workbench switch clears it), so the field
   *  loads on a machine whose server cache never staged it. Null when no
   *  archived workbench carries the key (the Viewer then falls back to the
   *  active workbench's pickers). */
  solvedViewFor: (
    objectId: string,
    key: string
  ) => Promise<SolvedView | null>;
}


/** The four views the page routes between. `overview` is the card home; the
 *  rest are full-screen details reached by clicking a card (← Back returns). */
type View = "overview" | "object" | "conditions" | "solve";

// ── SECTION: makeWorkbench — the page: one big closure (header + 4 views + all handlers) ──

export function makeWorkbench(
  container: HTMLElement,
  cbs: WorkbenchCallbacks = {}
): WorkbenchHandle {
  const wb = document.createElement("div");
  wb.className = "wb";

  // ── SECTION: header — ← Back | name + save state | New / Save / archive (persistent across views) ──
  // Left: the workbench name as display text (double-click → inline rename,
  // the gallery pattern) with the save state beside it — "saved" (green) when
  // the project matches the last file write, "not saved" (red) otherwise.
  // Right: the three actions, Save between New and the archive button.
  const header = document.createElement("div");
  header.className = "wb-header";

  const backBtn = document.createElement("button");
  backBtn.type = "button";
  backBtn.className = "reset-view wb-back";
  backBtn.textContent = "← Back to workbench";
  backBtn.addEventListener("click", () => navTo("overview"));

  const nameEl = document.createElement("span");
  nameEl.className = "wb-name";
  nameEl.title = "double-click to rename";
  nameEl.addEventListener("dblclick", startHeaderRename);
  const stateEl = document.createElement("span");
  stateEl.className = "wb-savestate";

  // The run chip (SOLVING-REQUIREMENTS §4.16): visible from ANY view while a
  // batch is in flight — the run keeps going in the background (the queue
  // lives at page level, not in a view's DOM). Progress bar + "Solving N of
  // M · <object>"; clicking it continues — back to the SOLVING view.
  const runChip = document.createElement("button");
  runChip.type = "button";
  runChip.className = "reset-view wb-runchip";
  runChip.hidden = true;
  const runChipBar = document.createElement("span");
  runChipBar.className = "wb-runchip-bar";
  const runChipFill = document.createElement("span");
  runChipFill.className = "wb-runchip-fill";
  runChipBar.appendChild(runChipFill);
  const runChipText = document.createElement("span");
  runChipText.className = "wb-runchip-text";
  runChip.append(runChipBar, runChipText);
  runChip.addEventListener("click", () => navTo("solve"));

  const archiveWrap = document.createElement("div");
  archiveWrap.className = "wb-archivewrap";
  const archiveBtn = actionBtn("⊞ Workbench archive");
  archiveBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    archiveOpen = !archiveOpen;
    renderArchive();
  });
  const newBtn = actionBtn("＋ New");
  newBtn.classList.add("wb-new"); // margin-left:auto pushes the actions to the right
  newBtn.addEventListener("click", newWorkbenchFlow);
  const saveBtn = actionBtn("⤓ Save");
  saveBtn.addEventListener("click", () => void saveFlow());
  const archivePanelHost = document.createElement("div");
  archivePanelHost.className = "wb-archive";
  archiveWrap.append(archiveBtn, archivePanelHost);

  header.append(backBtn, nameEl, stateEl, runChip, newBtn, saveBtn, archiveWrap);

  const status = document.createElement("p");
  status.className = "wb-status";

  wb.append(header, status);

  /** The header's name + save state, re-synced on every render. "Saved"
   *  (green) means the current workbench matches what the last Save wrote to
   *  its file: the slim project still equals `record.fileSnapshot` AND nothing
   *  is `dirty` (a per-object config commit / Sync since the last Save — the
   *  edits that don't move the slim body but DO change the embedded `.wcc`)
   *  AND no embedded config has gone stale (`configStale` — a shared object
   *  committed in ANOTHER workbench since this file's Save). A fresh
   *  workbench, or any edit since the last Save, shows "not saved" (red). */
  // ── SECTION: header sync — save state / run chip / rename / resetSolveRun + checkConfigStale ──
  function syncHeader(): void {
    const a = active;
    nameEl.textContent = a?.project.name || "(untitled)";
    const saved =
      a !== null && !a.dirty && !configStale && a.record?.fileSnapshot === projectToJSON(a.project);
    stateEl.textContent = saved ? "saved" : "not saved";
    stateEl.classList.toggle("ok", saved);
    syncRunChip();
  }

  /** The header's run chip: a batch stays trackable from any view while it
   *  runs (SOLVING-REQUIREMENTS §4.16) — progress bar + "Solving N of M".
   *  N counts settled jobs (done + failed); the bar ADDITIONALLY fills with
   *  the running job's own iteration fraction (so it moves during a solve,
   *  not just when jobs settle), and slides indeterminate while meshing —
   *  the mesh stage has no iteration total. The chip hides when the queue
   *  drains. */
  function syncRunChip(): void {
    runChip.hidden = !runInProgress();
    if (runChip.hidden) return;
    const s = batchSummary(queue);
    const total = s.done + s.failed + s.running + queue.pending.length;
    const settled = s.done + s.failed;
    const id = queue.activeJobId;
    const st = id ? queue.results.get(id) : undefined;
    const meshing = st !== undefined && isMeshing(st);
    runChipFill.classList.toggle("meshing", meshing);
    if (meshing) {
      runChipFill.style.width = ""; // the .meshing class owns the width (the slide)
    } else {
      const inFlight = st && st.phase === "running" && st.iters > 0 ? st.iter / st.iters : 0;
      const frac = total > 0 ? Math.min(1, (settled + inFlight) / total) : 0;
      runChipFill.style.width = `${frac * 100}%`;
    }
    const cur = queue.activeSpec?.objectName;
    runChipText.textContent = cur ? `Solving ${settled} of ${total} · ${cur}…` : `Solving ${settled} of ${total}`;
    runChip.title = "the run continues in the background — click to continue in SOLVING";
  }

  /** Drop the in-memory run state when the active workbench changes. A run
   *  belongs to the workbench that started it; its in-flight server job keeps
   *  running, but this UI does not re-attach to it (SOLVING-REQUIREMENTS §6.20). */
  function resetSolveRun(): void {
    for (const w of terminalWaiters.values()) w(); // unstick the batch loop
    terminalWaiters.clear();
    // Embedded fields (~10 MB each) belong to the workbench that opened their
    // file — a switch to another workbench must not serve them to it. (A file
    // open re-registers its own fields AFTER this, and a file workbench's
    // archive Load restores them from the session registry, so the clear is
    // safe in both paths.)
    clearEmbeddedFields();
    // The save-time field cache holds base64 bytes (~15 MB per field) gathered
    // for THIS workbench's results — a switch abandons them, and holding them
    // across a long session of switches would leak (a shared key's bytes are
    // simply re-fetched if the other workbench needs them on its save).
    FIELD_EMBED_CACHE.clear();
    setQueue(initialQueue());
    solveSelId = null;
    plotJobId = null;
    plotCombo = null;
    plotRecord = null;
    plotCanvas = null;
    pngBtn = null;
    liveFill = null;
    liveStatus = null;
    liveBadge = null;
    syncRunChip();
  }

  /** Inline rename of the workbench name (the gallery-rename pattern): swap
   *  the name for a text box; Enter/blur commits (trimmed, capped), Escape or
   *  an empty field reverts. */
  function startHeaderRename(): void {
    const a = active;
    if (!a) return;
    const input = document.createElement("input");
    input.type = "text";
    input.className = "gallery-rename-input";
    input.value = a.project.name;
    input.maxLength = MAX_NAME_LEN;
    let settled = false;
    const commit = (save: boolean): void => {
      if (settled) return;
      settled = true;
      input.replaceWith(nameEl);
      const next = save ? cleanName(input.value) : null;
      if (next !== null && next !== a.project.name) {
        a.project = renameWorkbench(a.project, next);
        persistThenRender(); // render() → syncHeader() shows the new name
      } else {
        syncHeader();
      }
    };
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") commit(true);
      else if (e.key === "Escape") commit(false);
    });
    input.addEventListener("blur", () => commit(true));
    nameEl.replaceWith(input);
    input.focus();
    input.select();
  }

  // ── SECTION: view bodies — the four persistent pages (overview / object / conditions / solve) ──
  const overviewBody = document.createElement("div");
  overviewBody.className = "wb-view";
  const objectBody = document.createElement("div");
  objectBody.className = "wb-view wb-objdetail";
  const condBody = document.createElement("div");
  condBody.className = "wb-view wb-conditions";
  const solveBody = document.createElement("div");
  solveBody.className = "wb-view wb-solve";
  const viewBodies: Record<View, HTMLElement> = {
    overview: overviewBody,
    object: objectBody,
    conditions: condBody,
    solve: solveBody,
  };
  wb.append(overviewBody, objectBody, condBody, solveBody);
  container.appendChild(wb);

  // ── SECTION: state — page state, active workbench, mesh-status caches ──
  let objects: UploadedObject[] = [];
  let active: Active | null = null;
  let view: View = "overview";
  let selectedId: string | null = null; // the highlighted / previewed object
  let wantScroll: string | null = null; // one-shot: scroll that object into view
  let pendingSelect: string | null = null; // select() before the first refresh
  let pendingLanding: WorkbenchLanding = "object"; // its landing view
  let archiveOpen = false;
  // The stamped half of the save-state rule: true while any object's LIVE
  // BakeConfig is newer than the stamp the last Save (or load) recorded —
  // reachable without a reload when a shared object is committed in another
  // workbench. Async (reads the config store), so it settles after the render
  // that kicked it off and re-syncs the header then.
  let configStale = false;
  let stampSeq = 0; // race token — a new check voids a stale one in flight
  /** Settle `configStale` for the active workbench, then re-sync the header if
   *  it moved. Kicked off (fire-and-forget) from every render. A workbench
   *  whose slim body or dirty flag already reads "not saved" needs no stamp
   *  check (the header is red regardless); a saved one SELF-SEEDS its stamps
   *  on the first check (the load IS the baseline — so a config-only edit made
   *  before a reload is caught on the NEXT edit, not lost), then compares the
   *  live configs against them. */
  async function checkConfigStale(): Promise<void> {
    const a = active;
    const seq = ++stampSeq;
    if (!a || !a.record) {
      configStale = false;
      return;
    }
    if (a.dirty || a.record.fileSnapshot !== projectToJSON(a.project)) {
      configStale = false; // already "not saved" — the stamps are moot
      return;
    }
    const stamps = a.configStamps ?? (a.configStamps = await configStampsOf(a.project));
    if (seq !== stampSeq || active !== a) return; // superseded mid-read
    configStale = false;
    for (const id of a.project.objectIds) {
      const cfg = await bakeConfigStore.get(id);
      if (seq !== stampSeq || active !== a) return;
      const stamp = stamps[id];
      if (stamp !== undefined && cfg && cfg.updatedAt > stamp) {
        configStale = true;
        break;
      }
    }
    syncHeader();
  }

  // ── SECTION: solve queue state — batch queue, per-job UI state, S4 locks (setQueue / applySolveLock / display gating) ──
  //      (.claude/SOLVING-REQUIREMENTS.md). The queue + the event stream live
  //      HERE (page level, not in the DOM), so a run keeps going when you leave
  //      the SOLVING view or the Workbench page — the state is intact when you
  //      come back (§4.16). Finished jobs persist into the workbench (§6). ----
  let queue: QueueState = initialQueue();
  // Every queue mutation goes through setQueue so the S4 per-object lock and
  // the Sync gate re-apply on the SAME tick the queue changes (a lock computed
  // from the queue must never lag the queue by a render).
  function setQueue(next: QueueState): void {
    queue = next;
    applySolveLock();
    updateSyncEnabled();
  }
  /** The S4 per-object solve lock: while the SELECTED object has a job active
   *  or queued, its whole SETUP per-object section is disabled — a queued job
   *  re-resolves the object's config at job START, so an edit mid-run would
   *  change what the job solves. The lock releases the moment all the
   *  object's jobs are terminal ("back to normal"). It is the ONE owner of
   *  the per-object section's run-disabled state (UI-GUIDE §4): locking
   *  disables every control; unlocking does the syncConditions-style blanket
   *  re-enable and hands back to the section's own per-control owners
   *  (syncPerObject — ground off → height / −z) so the two can't fight. */
  function applySolveLock(): void {
    const a = active;
    const id = a ? previewSelectedId() : null;
    const locked = id !== null && lockedObjectIds(queue).has(id);
    const controls = perObjHost.querySelectorAll<
      HTMLInputElement | HTMLButtonElement | HTMLSelectElement
    >("input, button, select");
    if (locked) {
      controls.forEach((el) => {
        el.disabled = true;
      });
    } else {
      controls.forEach((el) => {
        el.disabled = false;
      });
      // The blanket re-enable just cleared the section's OWN per-control
      // disabled states — hand each back to its owner (syncConditions'
      // pattern): ground off → height / −z; a build in flight → the Build
      // Mesh button; no matching mesh → the three display toggles (B4).
      syncPerObject?.();
      renderMeshProgress();
      setMeshDisplayGating(lastMeshGating.meshOk, lastMeshGating.surfaceOk);
    }
  }
  let solveSelId: string | null = null; // the SOLVING dropdown's object
  // the "Skip solved" toggle — a SESSION setting (the Grid-toggle precedent:
  // resets on reload, not persisted, not in the .wcc). When on, a run silently
  // drops jobs whose combo already has a DONE result instead of warning.
  let skipSolved = false;
  // The objectId of an in-flight "Build Mesh" (a mesh-only server job, NOT part
  // of the solve queue) — the SETUP Mesh section disables its button + shows
  // the indeterminate bar while non-null. The server allows one job at a time,
  // so a concurrent solve would 409 honestly; this only gates the build button.
  let meshBuilding: string | null = null;
  // The jobId of that in-flight build, once the POST has been accepted (null
  // until then, and again at its terminal state). Mesh-only jobs never enter
  // `queue.specs` (only solves do), so `busyJobInfo` can't name the build from
  // the queue — this id is what lets a 409 recognize THIS workbench's own
  // in-flight Build Mesh instead of misreporting it as a foreign job.
  let meshJobId: string | null = null;
  // The Mesh section's build-status UI handles (Phase 7 S3) — assigned by the
  // per-object section build (which rebuilds on object switch) and read by the
  // build flow + refreshPreview, so the status/surface stay in sync across a
  // commit (which re-runs refreshPreview WITHOUT rebuilding the section).
  let meshStatusEl: HTMLElement | null = null; // "not built" → "building…" → "N cells · …"
  let meshBuildBtn: HTMLButtonElement | null = null; // the "Build Mesh" button
  let meshBuildAllBtn: HTMLButtonElement | null = null; // the "Build all mesh" button
  let meshProgressBar: HTMLElement | null = null; // the indeterminate `.solve-progress` bar
  let meshProgressFillEl: HTMLElement | null = null; // the bar's fill (determinate width vs slide)
  let meshProgLabelEl: HTMLElement | null = null; // the named sub-step under the bar
  let meshBatchLineEl: HTMLElement | null = null; // "building mesh N of M · name" / "built N meshes"
  // The "Build all mesh" batch: the remaining object ids (already-matching
  // objects are dropped at start) + the index of the one being built. Module-level
  // so it survives an object switch (the section rebuild re-renders the line).
  let meshBatch: { pending: string[]; index: number } | null = null;
  // The completion/stop line ("built N meshes" / "all objects already have a
  // matching mesh" / "solver busy — build all mesh stopped") — held separately
  // from `meshBatch` so it survives an object switch (the section rebuild calls
  // renderMeshBatchLine, which re-renders this instead of clearing).
  let meshBatchDone: string | null = null;
  // Mesh-invalidation warning (Phase 7 S7c): a built mesh whose object the user
  // just changed — scale / flip / ground / float / the six domain knobs — is now
  // physically wrong (wrong size, orientation, or region). Warn ONCE per mesh,
  // PER OBJECT (`warnedMeshKey` — a single shared key would let one object's
  // warning suppress another's), and, on confirm, delete it so no stale mesh
  // lingers. A fresh Build Mesh re-arms that object (`delete`). `meshObjDomMatch`
  // tracks the object/domain match per object across renders so the warning fires
  // on the MATCH→MISMATCH transition — not for a mesh that was ALREADY stale when
  // the workbench loaded (a first render has no prior → `?? false` → no spurious warn).
  const meshObjDomMatch = new Map<string, boolean>();
  const warnedMeshKey = new Map<string, string>();
  let plotJobId: string | null = null; // the job the big plot is bound to
  let plotCombo: string | null = null; // the clicked row's combo (routes a
  // stored-only row to its record's series — SOLVING-REQUIREMENTS §3.9a)
  let plotRecord: SolvedJob | null = null; // the stored record a plot shows
  const terminalWaiters = new Map<string, () => void>(); // jobId → resolve
  // The EXACT config each job was POSTed with (runOne's `jobCfg`) — the
  // solve's `done` mesh must be stored under `builtFor = meshConfigOf(jobCfg)`
  // (the config the mesh was actually built for), not the object's CURRENT
  // config (S4c: a finished solve's mesh shows in SETUP + the next solve
  // reuses it). Keyed by jobId, cleared on terminal.
  const jobConfigs = new Map<string, BakeConfig>();
  // live-update handles, set by renderSolve for the active row
  let plotCanvas: HTMLCanvasElement | null = null; // the big plot's canvas
  let pngBtn: HTMLButtonElement | null = null; // the "⤓ Save convergence plot" export (re-enabled
  let liveFill: HTMLDivElement | null = null; // live as the plot draws)
  let liveStatus: HTMLElement | null = null; // the row's status line
  let liveBadge: HTMLElement | null = null; // the row's status badge

  // ── SECTION: SETUP scaffolding — 3D preview host + the object <select> picker ──
  // (the restored Setup page, .claude/WORKBENCH-REQUIREMENTS.md §4–§5)
  const previewWrap = document.createElement("div");
  previewWrap.className = "wb-previewwrap";
  const panel = document.createElement("div");
  panel.className = "wb-configpanel";
  condBody.append(previewWrap, panel);
  const preview = makePreview(previewWrap);

  // The preview's ground-grid on/off (UI-GUIDE §3b toggle) — session display
  // state, NOT part of the BakeConfig or the .wcc (it's a view setting, like the
  // Viewer's ground-plane overlay): on by default, resets on reload. The row is
  // created once here (so the toggle survives an object switch, which rebuilds
  // the per-object sections) but APPENDED at the top of the Domain section's
  // body in buildPerObjectSection.
  const { row: gridRow, tgl: gridTgl } = makeTglRow("Grid");
  gridTgl.classList.add("active"); // the grid starts on
  let gridOn = true;
  gridTgl.addEventListener("click", () => {
    gridOn = !gridOn;
    gridTgl.classList.toggle("active", gridOn);
    preview.setGrid(gridOn);
  });

  // The three MESH DISPLAY toggles (Phase 7 S7b) — independent on/off switches,
  // one per wireframe layer, in the Sync-tab self-labelled style (makeTglRow,
  // UI-GUIDE §3b). Surface = the BUILT refined wall mesh (shown only when one
  // exists); Wake = the refined wake-box lattice; Background = the base lattice
  // (both client-side). The layers no longer compete — each keeps its own flag
  // (the old one-of-N "Mesh display" seg is gone). Session display state like
  // Grid: created once here (so they survive an object switch, which rebuilds
  // the per-object sections) but APPENDED into the Mesh section's body in
  // buildPerObjectSection. All start OFF (the preview is clean until a layer is
  // opted in) and are DISABLED until a built mesh exists for the selected object
  // matching its current setup (B4) — `setMeshDisplayGating` flips that, called
  // from renderMeshStatus on every status refresh.
  type MeshDisplayEntry = { layer: MeshLayer; tgl: HTMLButtonElement; on: boolean };
  const meshDisplayEntries: MeshDisplayEntry[] = [];
  const meshDisplayRows: HTMLElement[] = [];
  const MESH_DISPLAY_LABELS: Record<MeshLayer, string> = {
    surface: "Surface",
    wake: "Wake",
    background: "Background",
  };
  for (const layer of ["surface", "wake", "background"] as MeshLayer[]) {
    const { row, tgl } = makeTglRow(MESH_DISPLAY_LABELS[layer]);
    tgl.disabled = true; // gated until a built + matching mesh exists (B4)
    const entry: MeshDisplayEntry = { layer, tgl, on: false };
    tgl.addEventListener("click", () => {
      if (tgl.disabled) return;
      entry.on = !entry.on;
      tgl.classList.toggle("active", entry.on);
      preview.setMeshLayer(layer, entry.on);
    });
    meshDisplayEntries.push(entry);
    meshDisplayRows.push(row);
  }
  // Flip the three display toggles enabled/disabled at once (B4): `meshOk` = a
  // built mesh exists for the selected object and still matches its current
  // setup. Surface ADDITIONALLY needs its surface PLY to have ACTUALLY loaded
  // (`surfaceOk`) — the staged artifact can 404 (cleared while the IndexedDB
  // record persists), and gating Surface on the mesh-match alone would leave an
  // enabled toggle that silently no-ops. Wake + Background are client-side
  // lattices (no fetch), so only the mesh-match is required.
  // The last gating applied — remembered so applySolveLock's unlock blanket
  // re-enable can restore it (its state is async: meshStore.get + the surface
  // fetch settle after the section build). Starts false — a section that has
  // never rendered its status keeps its built-in disabled:true.
  let lastMeshGating = { meshOk: false, surfaceOk: false };
  function setMeshDisplayGating(meshOk: boolean, surfaceOk: boolean): void {
    lastMeshGating = { meshOk, surfaceOk };
    for (const e of meshDisplayEntries) {
      e.tgl.disabled = e.layer === "surface" ? !(meshOk && surfaceOk) : !meshOk;
    }
  }

  // The object switcher is a `<select>` dropdown (the viewer's case/velocity
  // picker, same shared skin) — the one-of-N choice that picks which object the
  // per-object settings + preview target. The option set changes as objects are
  // added / removed, so it's rebuilt in syncConditions (syncObjectSelect), not
  // static.
  const objectRow = makeLabelledRow("Object");
  const objectSel = document.createElement("select");
  objectRow.slot.appendChild(objectSel);
  panel.appendChild(objectRow.row);

  // the per-object settings (flip / scale / ground + elevation) — rebuilt for
  // whichever object is selected; edits go to the object's OWN BakeConfig
  // (global to the object, shared across workbenches) and persist on commit.
  const perObjHost = document.createElement("div");
  perObjHost.className = "wb-perobj";
  panel.appendChild(perObjHost);

  // One sweep sub-group (built PER OBJECT inside buildPerObjectSection): a
  // toggle row (always visible) + an End / step-count
  // block (`sub`) that shows only while the toggle is on. The sweep STARTS at
  // the base value (the slider directly above this sub-group), so only End +
  // "Number of steps" are needed here — the range base → end is divided into
  // N equal parts (N+1 values, first base, last end). `range` tuples are
  // [min,max,step].
  interface SliderRow {
    row: HTMLElement;
    slider: HTMLInputElement;
    box: { input: HTMLInputElement; set: (v: number) => void; current: () => number | null };
    // slider raw position ↔ the config value. Identity for a linear slider;
    // the log Scale slider maps a 0..steps position across its value decades
    // so a raw thumb position isn't mistaken for the value (and vice versa).
    toValue: (raw: number) => number;
    toRaw: (value: number) => number;
  }
  interface SweepGroup {
    key: SweepKey;
    toggle: HTMLButtonElement;
    toggleRow: HTMLElement;
    end: SliderRow;
    steps: SliderRow; // the "Number of steps" row (integer, no unit)
    sub: HTMLElement; // the End / step-count block — hidden while the sweep is off
  }
  const sweepGroup = (
    key: SweepKey,
    unit: string,
    decimals: number,
    end: [number, number, number],
    steps: [number, number, number],
    endOpts: { log?: boolean; steps?: number; freeEntry?: FreeEntry } = {}
  ): SweepGroup => {
    const label = key === "theta" ? "θ" : key === "phi" ? "φ" : "speed";
    // SELF-LABELLED (UI-GUIDE §3b): the button's own text names the quantity
    // ("Sweep speed" / "Sweep θ" / "Sweep φ"), so there is no left label — the
    // full-width `.tgl` button is the row's only child (the same full-width
    // skin the Viewer's Display-overlay toggles use).
    const { row: toggleRow, tgl: toggle } = makeTglRow(`Sweep ${label}`);
    const e = sliderRow("End", end[0], end[1], end[2], unit, decimals, endOpts);
    const stepsRow = sliderRow("Number of steps", steps[0], steps[1], steps[2], "", 0);
    stepsRow.row.title = "the range from the value above to End, divided into this many equal parts (parts + 1 values)";
    const sub = document.createElement("div");
    sub.className = "wb-sweepsub";
    sub.append(e.row, stepsRow.row);
    return { key, toggle, toggleRow, end: e, steps: stepsRow, sub };
  };
  objectSel.addEventListener("change", () => {
    selectedId = objectSel.value || null;
    syncObjectSelect();
    updateSyncEnabled(); // the Sync SOURCE object changed
    ensurePerObjectSection();
    void refreshPreview();
  });

  // ── SECTION: Sync section — copy selected settings from the active object to every other (shared, under the per-object sections) ──
  // Every setting is per-object (each object's own BakeConfig — global to the
  // object, shared across workbenches). Sync copies the SELECTED fields — one
  // toggle per group — from the currently selected object to every OTHER
  // object in this workbench. Built once at panel level, NOT inside the
  // per-object host (which is rebuilt on every object switch and would lose
  // the active-toggle state).
  // The sweep items carry the quantity's BASE value AND its sweep ("+ sweep"
  // — the base is the sweep's start, so they sync as one; applySyncFields).
  // Grouped into four categories (Placement / Mesh / Wind / Solver) so the
  // eleven toggles read as the SETUP sections they copy from, not one flat
  // list. The category is display-only — the keys + applySyncFields contract
  // are unchanged (a category header is a sub-label, not a SyncKey).
  const syncCategories: { name: string; items: { key: SyncKey; label: string }[] }[] = [
    {
      name: "Placement",
      items: [
        { key: "scale", label: "Scale" },
        { key: "domain", label: "Domain (preset + 6× + inc)" },
      ],
    },
    {
      name: "Mesh",
      items: [
        { key: "meshBackground", label: "Background size" },
        { key: "meshWake", label: "Wake %" },
        { key: "meshSurface", label: "Surface %" },
      ],
    },
    {
      name: "Wind",
      items: [
        { key: "sweepSpeed", label: "Wind speed + sweep" },
        { key: "sweepTheta", label: "θ + sweep" },
        { key: "sweepPhi", label: "φ + sweep" },
      ],
    },
    {
      name: "Solver",
      items: [
        { key: "model", label: "Model" },
        { key: "fluid", label: "Fluid phase" },
        { key: "iterations", label: "Iterations" },
      ],
    },
  ];
  const syncGroup = collapsible("Sync", "wb-sync-section");
  const syncHost = document.createElement("div");
  syncHost.className = "wb-sync";
  // Toggle BUTTONS — the shared `.tgl` self-labelled full-width skin
  // (`makeTglRow`, UI-GUIDE §3b — the same rows as Ground / the sweep
  // toggles). The user rejected checkboxes; the design system has none.
  const syncChecks = new Map<SyncKey, HTMLButtonElement>();
  for (const cat of syncCategories) {
    const head = document.createElement("div");
    head.className = "wb-synccat";
    head.textContent = cat.name;
    syncHost.appendChild(head);
    for (const item of cat.items) {
      const { row, tgl } = makeTglRow(item.label);
      tgl.addEventListener("click", () => {
        tgl.classList.toggle("active");
        updateSyncEnabled();
      });
      syncHost.appendChild(row);
      syncChecks.set(item.key, tgl);
    }
  }
  const SYNC_BTN_TITLE =
    "copy the selected settings from the selected object to every other object in this workbench";
  const syncBtnRow = document.createElement("div");
  syncBtnRow.className = "wb-syncbtn";
  const syncBtn = actionBtn("Sync");
  syncBtn.title = SYNC_BTN_TITLE;
  syncBtnRow.appendChild(syncBtn);
  syncHost.appendChild(syncBtnRow);
  syncGroup.body.appendChild(syncHost);
  panel.appendChild(syncGroup.det);

  /** Enable the Sync controls only when there's a selected object AND at least
   *  one other object to copy to AND no TARGET object is under the S4 solve
   *  lock (sync rewrites every object other than the source — while any of
   *  those is solving/queued a sync would edit a locked object); re-applied
   *  by syncConditions after its blanket re-enable + by setQueue on every
   *  queue change (one owner per control's disabled state — UI-GUIDE §4). */
  function updateSyncEnabled(): void {
    const a = active;
    const sel = a ? previewSelectedId() : null;
    const others = a ? a.project.objectIds.filter((id) => id !== sel) : [];
    const lockedTarget = [...lockedObjectIds(queue)].some((id) => id !== sel);
    const disabled = !sel || others.length === 0 || lockedTarget;
    for (const tgl of syncChecks.values()) tgl.disabled = disabled;
    syncBtn.disabled = disabled;
    syncBtn.title = lockedTarget
      ? "an object is solving or queued — sync is disabled until its run finishes"
      : SYNC_BTN_TITLE;
  }

  syncBtn.addEventListener("click", () => {
    void (async () => {
      const a = active;
      const srcId = a ? previewSelectedId() : null;
      if (!a || !srcId) return;
      const srcObj = objects.find((o) => o.id === srcId);
      const keys = [...syncChecks.entries()]
        .filter(([, tgl]) => tgl.classList.contains("active"))
        .map(([key]) => key);
      if (!srcObj || keys.length === 0) return;
      // the source is read from the store (the section's in-memory config
      // commits on every edit, so the two agree — the store read is the one
      // place that can't be mid-drag). An unreadable source PLY rejects the
      // load — report it honestly instead of failing the click silently.
      let src: BakeConfig;
      try {
        src = (await resolvedObjectConfig(srcObj)).config;
      } catch {
        setStatus("source is unreadable — nothing synced");
        return;
      }
      const targets = a.project.objectIds
        .filter((id) => id !== srcId)
        .map((id) => objects.find((o) => o.id === id))
        .filter((o): o is UploadedObject => Boolean(o));
      if (targets.length === 0) return;
      let n = 0;
      for (const t of targets) {
        try {
          const { config: dst, bbox } = await resolvedObjectConfig(t);
          const next = applySyncFields(dst, src, keys);
          // keep the saved record self-consistent: re-derive the stored domain
          // from the (possibly new) multipliers/scale against THIS object's own
          // placed size (the per-object commit's rule, applied to every synced
          // record — nothing reads the stored domain for solving, but a saved
          // config should never disagree with its domainMult).
          next.domain = multiplierOffsets(
            placeFlipped(scaleBox(bbox, next.scale), next.flip, next.floatHeight, next.ground),
            next.domainMult,
            next.domainInc,
            next.ground
          );
          next.updatedAt = Date.now();
          await bakeConfigStore.save(next);
          n++;
        } catch {
          // an unreadable PLY can't be synced — reported honestly below
        }
      }
      // A sync rewrites the target objects' BakeConfigs — a config-only edit the
      // slim-project comparison can't see, but the portable .wcc embeds those
      // configs, so the header must flip to "not saved".
      if (n > 0) a.dirty = true;
      await refresh();
      setStatus(
        `synced to ${n} object${n === 1 ? "" : "s"}${
          n < targets.length ? ` (${targets.length - n} skipped — unreadable)` : ""
        }`
      );
    })();
  });

  const previewSelectedId = (): string | null => {
    const a = active;
    if (!a) return null;
    if (selectedId && a.project.objectIds.includes(selectedId)) return selectedId;
    return a.project.objectIds[0] ?? null;
  };

  /** The build-status line for a BUILT mesh: the ACTUAL snapped cell count +
   *  quality + per-zone cell sizes + method (the measured counterpart to the
   *  predicted `base/wake/surface` + `~N cells` readouts above — the plan's
   *  "N cells · max skewness X · base/wake/surface a/b/c m · method" line).
   *  Honest: `max skewness` only when checkMesh reported it. */
  // ── SECTION: mesh status + build flow — renderMeshStatus / rewind / preview / object + condition sync ──
  function fmtBuiltMesh(mesh: MeshResult): string {
    const parts = [`${mesh.cells.toLocaleString("en-US")} cells`];
    if (mesh.max_skewness !== undefined) parts.push(`max skewness ${mesh.max_skewness.toFixed(2)}`);
    parts.push(
      `base/wake/surface ${formatMetres(mesh.base)}/${formatMetres(mesh.wake)}/${formatMetres(mesh.surface)} m`
    );
    parts.push(mesh.method);
    return parts.join(" · ");
  }

  /** Re-render the Mesh section's build-status line from the stored mesh +
   *  the in-flight build flag: "building…" while building, "N cells · …" when a
   *  stored mesh still matches `cfg` (`meshMatchesConfig` — a wind/sweep/fluid
   *  edit is invisible here), else "not built". Appends an honest hint when the mesh
   *  matches but its surface PLY is missing (the staged artifact 404s while the
   *  IndexedDB record persists). Idempotent per settled surface state (called
   *  from the section build AND refreshPreview — whichever runs last reflects
   *  the surface the scene actually holds). */
  async function renderMeshStatus(id: string, cfg: BakeConfig): Promise<void> {
    if (!meshStatusEl) return;
    let ok = false;
    if (meshBuilding === id) {
      meshStatusEl.textContent = "building…";
    } else {
      const built = await meshStore.get(id);
      const cur = meshConfigOf(cfg);
      // the ONE mesh-match seam (item 53) — SOLVING's gate + this status share
      // it, so "built here" and "solvable there" can't drift
      ok = meshMatchesConfig(built?.builtFor, cfg);
      const surfaceOk = preview.hasSurfaceMesh();
      meshStatusEl.textContent = ok
        ? `${fmtBuiltMesh(built!.mesh)}${
            surfaceOk ? "" : " · surface preview missing (rebuild the mesh)"
          }`
        : "not built";
      // Invalidation warning (Phase 7 S7c): the built mesh's object / domain
      // (scale · flip · ground · float · the six domain knobs) stopped matching
      // — the user just changed the object size / flip / background domain, so
      // the mesh is now physically wrong. Fire ONCE per mesh, per object
      // (`warnedMeshKey`) on the MATCH→MISMATCH transition (`meshObjDomMatch`):
      //   • confirm → DELETE the mesh so none lingers ("no mesh is generated");
      //   • cancel → the user keeps the mesh — REWIND the object's config to the
      //     state the mesh was built for, so object + mesh agree again.
      // A cell-% change does NOT fire this — `objectAndDomainEqual`
      // ignores the meshing knobs, so that just reads "not built" (re-mesh the
      // same region).
      const objDomMatch = built ? objectAndDomainEqual(built.builtFor, cur) : false;
      const wasObjDomMatch = meshObjDomMatch.get(id) ?? false;
      if (built && wasObjDomMatch && !objDomMatch && warnedMeshKey.get(id) !== built.meshKey) {
        warnedMeshKey.set(id, built.meshKey);
        const builtFor = built.builtFor;
        if (
          window.confirm(
            "The object size / flip / domain changed — the built mesh no longer matches it.\nDelete the mesh?\n\nCancel keeps the mesh and reverts the object to the setup it was built with."
          )
        ) {
          await meshStore.remove(id);
          preview.setSurfaceMesh(null); // clear the now-stale surface wireframe
          if (meshStatusEl) meshStatusEl.textContent = "not built";
        } else {
          // Keep the mesh → rewind the object to `builtFor`. Deferred to a
          // microtask so the re-render it triggers doesn't interleave with this
          // render pass (which is itself mid-render).
          queueMicrotask(() => void rewindObjectToBuilt(id, builtFor));
        }
      }
      meshObjDomMatch.set(id, objDomMatch);
    }
    // Gate the three mesh-display toggles (B4): Surface needs the mesh to match
    // AND its surface PLY to have loaded (it can 404 while the record persists);
    // Wake + Background are client-side lattices and need only the match. While
    // building (ok stays false) they stay disabled; the status line is
    // independent of which layers the toggles show.
    setMeshDisplayGating(ok, preview.hasSurfaceMesh());
  }

  /** The user kept a stale mesh (declined the invalidation delete) — rewind the
   *  object's BakeConfig to the state the mesh was built for (`builtFor`), so the
   *  object and its mesh agree again. Applies only the mesh-relevant fields (the
   *  MeshConfigSubset — object placement + the meshing knobs); the field-only
   *  settings (wind / sweep / fluid / iterations / turbulenceModel) are untouched.
   *  Re-derives `domain` off the rewound placement (the same re-derivation a
   *  commit does), then persists + refreshes (the re-render re-reads the rewound
   *  config, so the sliders + preview reflect it). */
  async function rewindObjectToBuilt(id: string, builtFor: MeshConfigSubset): Promise<void> {
    const obj = objects.find((o) => o.id === id);
    if (!obj) return; // the object is gone — nothing to rewind
    const { config: cfg, bbox } = await resolvedObjectConfig(obj);
    cfg.scale = builtFor.scale;
    cfg.flip = { ...builtFor.flip };
    cfg.ground = builtFor.ground;
    cfg.floatHeight = builtFor.floatHeight;
    cfg.domainMult = { ...builtFor.domainMult };
    cfg.domainInc = { ...builtFor.domainInc };
    cfg.meshZones = { ...builtFor.meshZones };
    cfg.boundaryLayer = builtFor.boundaryLayer;
    cfg.domain = multiplierOffsets(
      placeFlipped(scaleBox(bbox, cfg.scale), cfg.flip, cfg.floatHeight, cfg.ground),
      cfg.domainMult,
      cfg.domainInc,
      cfg.ground
    );
    cfg.updatedAt = Date.now();
    if (active) active.dirty = true; // the .wcc embeds the config → header "not saved"
    await bakeConfigStore.save(cfg);
    void refresh(); // re-render: the sliders + preview reflect the rewound setup
  }

  /** Show the indeterminate bar + disable the button while any build is in
   *  flight (meshBuilding !== null), regardless of which object owns it — and
   *  while ANY solve is in flight (runInProgress, any object): the server's
   *  single slot would just 409 the build, so the button says so up front
   *  instead of the user learning from a busy report. Re-applied on every
   *  queue mutation (setQueue → applySolveLock's owner hand-back) and on every
   *  section rebuild. */
  function renderMeshProgress(): void {
    if (meshProgressBar) meshProgressBar.hidden = meshBuilding === null;
    if (meshBuildBtn) meshBuildBtn.disabled = meshBuilding !== null || runInProgress();
    if (meshBuildAllBtn) meshBuildAllBtn.disabled = meshBuilding !== null || runInProgress();
  }

  /** Drive the mesh-build bar between its indeterminate slide and a determinate
   *  stage fraction. `p` = a `progress` event's `{ label, progress }` — the bar
   *  steps to the named sub-step; `null` = back to the indeterminate slide (a new
   *  build, or the build finished — no progress events yet / none to show). */
  function syncMeshBar(p: { label: string; progress: number } | null): void {
    if (!meshProgressFillEl) return;
    if (p) {
      meshProgressFillEl.classList.remove("meshing");
      meshProgressFillEl.style.width = `${Math.round(p.progress * 100)}%`;
      if (meshProgLabelEl) {
        meshProgLabelEl.textContent = `meshing: ${p.label}`;
        meshProgLabelEl.hidden = false;
      }
    } else {
      meshProgressFillEl.classList.add("meshing");
      meshProgressFillEl.style.width = "";
      if (meshProgLabelEl) meshProgLabelEl.hidden = true;
    }
  }

  /** Release the mesh-build slot (the server allows one job) and, if a "Build all
   *  mesh" batch is live, advance it to the next object. Every path that frees the
   *  slot — terminal (done/failed), give-up, or an early return (cap gate /
   *  replace-cancel / 409 / fetch throw) — funnels through here, so a batch can
   *  never stall on a failed or skipped object. */
  function releaseMeshBuild(): void {
    meshBuilding = null;
    meshJobId = null;
    renderMeshProgress();
    syncMeshBar(null);
    if (meshBatch) {
      meshBatch.index += 1;
      buildNextInBatch();
    }
  }

  /** Re-render the batch line under the build buttons: "building mesh N of M ·
   *  <name>" while a batch is live; empty + hidden when none. The section rebuilds
   *  on object switch, so this re-applies to keep the line visible. */
  function renderMeshBatchLine(): void {
    if (!meshBatchLineEl) return;
    const b = meshBatch;
    if (b) {
      meshBatchLineEl.hidden = false;
      if (b.index < b.pending.length) {
        const id = b.pending[b.index];
        const name = objects.find((x) => x.id === id)?.name ?? id;
        meshBatchLineEl.textContent = `building mesh ${b.index + 1} of ${b.pending.length} · ${name}`;
      }
      return;
    }
    // No live batch — re-show the held completion/stop line (it survives an
    // object switch, unlike the direct write it used to be).
    if (meshBatchDone) {
      meshBatchLineEl.hidden = false;
      meshBatchLineEl.textContent = meshBatchDone;
      return;
    }
    meshBatchLineEl.textContent = "";
    meshBatchLineEl.hidden = true;
  }

  /** Advance the batch to the next pending object and build it. When the list is
   *  exhausted, clear the batch and report the honest count. */
  function buildNextInBatch(): void {
    const b = meshBatch;
    if (!b) return;
    if (b.index >= b.pending.length) {
      const n = b.pending.length;
      meshBatch = null;
      meshBatchDone = `built ${n} mesh${n === 1 ? "" : "es"}`;
      renderMeshBatchLine();
      renderMeshProgress();
      return;
    }
    const id = b.pending[b.index];
    if (!id) return;
    renderMeshBatchLine();
    void buildMeshFor(id);
  }

  /** Start a "Build all mesh" batch: resolve every object, drop the ones whose
   *  stored mesh already matches their setup (the §50 matching-key no-op rule),
   *  and build the rest one at a time (the server allows one job). A batch
   *  survives an object switch — the section rebuild re-renders the line from
   *  `meshBatch`. */
  async function startBuildAll(): Promise<void> {
    if (meshBuilding) return; // one build at a time (the button is disabled)
    const a = active;
    if (!a) return;
    meshBatchDone = null; // a fresh batch clears any prior completion line
    const pending: string[] = [];
    for (const id of a.project.objectIds) {
      const obj = objects.find((x) => x.id === id);
      if (!obj) continue;
      const r = await resolvedObjectConfig(obj).catch(() => null);
      if (!r) continue;
      const built = await meshStore.get(id).catch(() => undefined);
      if (built && meshMatchesConfig(built.builtFor, r.config)) continue; // already matching — skip
      pending.push(id);
    }
    if (pending.length === 0) {
      meshBatchDone = "all objects already have a matching mesh";
      renderMeshBatchLine();
      return;
    }
    meshBatch = { pending, index: 0 };
    renderMeshBatchLine();
    buildNextInBatch();
  }

  /** The solver slot is held (S4 busy-report) — describe WHO holds it
   *  (`busyJobText` — the one seam the solve-row failure uses too) and offer
   *  to TERMINATE it right here, then RE-RUN this object's build: the user's
   *  original intent. The Terminate targets the busy job's OWN id (any job, not
   *  just this workbench's — the row button can't reach a foreign job). */
  function renderMeshBusy(b: BusyJob, id: string): void {
    const el = meshStatusEl;
    if (!el) return;
    const { name, inWorkbench } = busyJobInfo(b.jobId);
    const label = document.createElement("span");
    label.textContent = `solver busy — ${busyJobText(b, name, inWorkbench)}`;
    const term = actionBtn("Terminate it");
    term.classList.add("wb-jobterm");
    term.title = "stop the busy job (no data of it is saved) so this mesh can build";
    term.addEventListener("click", async () => {
      if (
        !window.confirm(
          "Terminate the busy job so this mesh can build?\n\nThe busy job's progress is discarded and NO data of it is saved."
        )
      )
        return;
      term.disabled = true;
      const r = await fetch(`/api/jobs/${b.jobId}/terminate`, { method: "POST" }).catch(
        () => null
      );
      // 200 = killed (its failed event frees the slot); 409 = it finished on
      // its own in the meantime — either way the slot is (nearly) free, so
      // give the kill a beat, then retry the build. Anything else: honest
      // error + re-enable.
      if (r && (r.status === 200 || r.status === 409)) {
        await new Promise((s) => setTimeout(s, 1000));
        void buildMeshFor(id);
      } else {
        term.disabled = false;
        el.textContent = "could not terminate the busy job — try again";
      }
    });
    el.replaceChildren(label, term);
  }

  /** Run a mesh-only build for the given object (the SETUP "Build Mesh" button
   *  is `buildMeshFor(selectedId)`; "Build all mesh" calls it per object in a
   *  serialized batch). Resolves the object's config + PLY + bbox fresh (not the
   *  selected section's), gates on the cell cap, POSTs {ply, config, mode:"mesh"},
   *  then streams via openMeshStream. The S4 replace-confirm warns only when the
   *  object already has a DIFFERENT mesh. */
  async function buildMeshFor(id: string): Promise<void> {
    if (meshBuilding) return; // one build at a time (the button is disabled)
    const obj = objects.find((x) => x.id === id);
    if (!obj) return;
    let cfg: BakeConfig;
    let bbox: BBox;
    try {
      const r = await resolvedObjectConfig(obj);
      cfg = r.config;
      bbox = r.bbox;
    } catch {
      return;
    }
    meshBuilding = id;
    renderMeshProgress();
    syncMeshBar(null); // back to the indeterminate slide for a fresh build
    if (sectionFor === id) void renderMeshStatus(id, cfg); // → "building…"
    // The mesh-only config: `domain` re-derived from the per-axis multipliers
    // (meshBuildConfig mirrors bakeConfigForJob's re-derivation, so the mesh
    // domain can't drift from the solved one).
    const buildCfg = meshBuildConfig(cfg, bbox);
    const est = jobMeshEstimate(id, buildCfg, bbox, obj.ply);
    if (est !== null && est > MAX_MESH_CELLS) {
      if (sectionFor === id && meshStatusEl)
        meshStatusEl.textContent = `estimated mesh ~${est.toLocaleString("en-US")} cells exceeds the solver cap ${MAX_MESH_CELLS.toLocaleString("en-US")} — enlarge the Background cell size, shrink the Domain, or reduce the Scale`;
      releaseMeshBuild();
      return;
    }
    // S4: a build REPLACES the stored mesh for this object (meshStore is keyed
    // by objectId, so a save is an upsert). Warn before the replace — but only
    // when the new mesh is DIFFERENT: the setup changed since the last build
    // (meshConfigOf(buildCfg) no longer matches the stored builtFor). An
    // idempotent rebuild of the SAME setup yields an identical mesh, so it is
    // a no-op and gets no warning.
    const prior = await meshStore.get(id);
    // A live "Build all mesh" batch skips the per-object replace-confirm — the
    // button is already explicit consent to rebuild every non-matching object,
    // and a blocking modal would stall the serialized batch on user input.
    if (prior && !meshMatchesConfig(prior.builtFor, buildCfg) && !meshBatch) {
      const keep = !window.confirm(
        `A mesh is already built for this object (${fmtBuiltMesh(prior.mesh)}).\nBuilding a new mesh replaces it.\n\nOK = build the new mesh (replaces the stored one)\nCancel = keep the current mesh`
      );
      if (keep) {
        if (sectionFor === id) void renderMeshStatus(id, cfg); // back to the stored-mesh readout
        releaseMeshBuild();
        return;
      }
    }
    try {
      const res = await fetch("/api/jobs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ply: plyBytesToBase64(obj.ply), config: buildCfg, mode: "mesh" }),
      });
      if (!res.ok) {
        const j = (await res.json().catch(() => null)) as JobErrorBody | null;
        if (res.status === 409 && j?.active) {
          // A busy slot stops a batch cold (every remaining object would also
          // 409) — surface the busy report for the SELECTED object, else note it
          // on the line, and stop. The user resolves the busy job first.
          if (sectionFor === id) renderMeshBusy(j.active, id);
          else {
            meshBatchDone = "solver busy — build all mesh stopped";
            renderMeshBatchLine();
          }
          meshBatch = null;
          releaseMeshBuild();
        } else if (sectionFor === id && meshStatusEl) {
          meshStatusEl.textContent = j?.error ?? `server error ${res.status}`;
          releaseMeshBuild();
        } else {
          releaseMeshBuild();
        }
        return;
      }
      const { jobId } = (await res.json()) as { jobId: string };
      meshJobId = jobId; // the busy-report can now name THIS build (busyJobInfo)
      openMeshStream(jobId, buildCfg, id);
    } catch (e) {
      if (sectionFor === id && meshStatusEl)
        meshStatusEl.textContent = (e as Error).message || "build failed";
      releaseMeshBuild();
    }
  }

  /** Stream a mesh-only job to a terminal state (the SAME SSE contract a solve
   *  speaks, reduced over applySolveEvent — `done` carries mesh + surface). On
   *  done: persist the record + set the surface wireframe; on failed: show the
   *  classified failure. Terminal + give-up + every early return release the
   *  build slot (and advance a live batch) via releaseMeshBuild. */
  function openMeshStream(jobId: string, buildCfg: BakeConfig, targetId: string): void {
    let st = initialSolveState();
    const finish = (): void => {
      if (st.phase === "done" && st.mesh && st.surface) {
        const record: MeshRecord = {
          objectId: targetId,
          meshKey: st.mesh.key,
          builtFor: meshConfigOf(buildCfg),
          mesh: st.mesh,
          surface: st.surface,
          builtAt: Date.now(),
        };
        void meshStore.save(record).then(async () => {
          warnedMeshKey.delete(targetId); // a fresh mesh re-arms that object's warning
          // the SOLVING gate (item 53) sees the new mesh LIVE: a matching build
          // just landed, so the object is solvable again — re-render the tab if
          // the user is on it (no visit needed to unlock Solve).
          if (view === "solve") void renderSolve();
          if (sectionFor !== targetId) return; // the user switched objects mid-build
          // Show the surface ONLY if the just-built mesh still matches the
          // target's CURRENT setup — a setup change mid-build must not leave a
          // stale surface on screen. Then re-derive the status + gating AFTER the
          // surface is settled (renderMeshStatus reads hasSurfaceMesh, so the
          // order matters). If the setup changed mid-build the config no longer
          // matches → "not built".
          const target = objects.find((x) => x.id === targetId);
          const r = target ? await resolvedObjectConfig(target) : null;
          const stillMatches = r ? meshMatchesConfig(record.builtFor, r.config) : false;
          if (stillMatches) await showBuiltSurface(record.surface);
          else preview.setSurfaceMesh(null);
          if (r) await renderMeshStatus(targetId, r.config);
        });
      } else if (sectionFor === targetId) {
        const cls = classifySolveFailure(st.stage, st.error);
        if (meshStatusEl) meshStatusEl.textContent = cls.summary;
      }
      releaseMeshBuild();
    };
    openJobStream(jobId, {
      onEvent: (name, payload) => {
        st = applySolveEvent(st, { name, payload } as SolveEvent);
        if (name === "progress") syncMeshBar(st.meshProgress);
        return isTerminalPhase(st.phase);
      },
      onTerminal: finish,
      onGiveUp: (error) => {
        if (sectionFor === targetId && meshStatusEl) meshStatusEl.textContent = error;
        releaseMeshBuild();
      },
    });
  }

  /** Fetch a built surface PLY and set the refined-surface wireframe. Returns
   *  whether the surface actually loaded — a 404 / empty / malformed PLY (the
   *  staged artifact can be cleared while the IndexedDB record persists) clears
   *  the surface and reports `false`, so the caller can gate the Surface toggle
   *  and show an honest "rebuild" hint instead of a silent no-op. Shared by
   *  refreshPreview (on commit) and the build-done handler, so the two can't drift.
   *
   *  The fetch RETRIES briefly (2026-11-13): the server stages the PLY
   *  synchronously BEFORE emitting `done`, but it writes it to the NTFS bind
   *  mount from the foam container while the browser fetches it from the viewer
   *  container's Vite — the just-written file can still 404 there for a moment
   *  (cross-container visibility lag). A genuine miss (the cache was cleared)
   *  404s for the WHOLE budget, so the honest "rebuild" hint still shows — a
   *  few seconds later. Without the retry the first build of a session could
   *  land "surface preview missing" on a file that is right there. */
  async function showBuiltSurface(surfacePath: string): Promise<boolean> {
    const ATTEMPTS = 5,
      DELAY_MS = 600;
    let bytes: ArrayBuffer | null = null;
    for (let i = 0; i < ATTEMPTS; i++) {
      try {
        const res = await fetch(surfacePath, { cache: "no-store" });
        if (res.ok) {
          const b = await res.arrayBuffer();
          if (b.byteLength > 0) {
            bytes = b;
            break;
          }
        }
      } catch {
        /* a network hiccup — the retry below covers it */
      }
      if (i < ATTEMPTS - 1) await new Promise((s) => setTimeout(s, DELAY_MS));
    }
    if (!bytes) {
      preview.setSurfaceMesh(null); // honest: nothing to show
      return false;
    }
    try {
      preview.setSurfaceMesh(bytes);
      return true;
    } catch {
      preview.setSurfaceMesh(null); // a malformed PLY — honest: nothing to show
      return false;
    }
  }

  async function refreshPreview(): Promise<void> {
    const id = previewSelectedId();
    if (!id) {
      preview.clear();
      return;
    }
    const obj = objects.find((o) => o.id === id);
    if (!obj) {
      preview.clear();
      return;
    }
    const { config } = await resolvedObjectConfig(obj);
    // the preview shows the object's OWN base wind (its BakeConfig — the
    // per-object setup, global to the object across workbenches).
    await preview.load(id, config, baseWind(config));
    // Re-set the built-surface wireframe if this object has a built mesh whose
    // config still matches (preview.load cleared any surface; a mismatch leaves
    // it cleared — honest, the built mesh no longer matches the setup).
    const built = await meshStore.get(id);
    if (built && meshMatchesConfig(built.builtFor, config)) {
      await showBuiltSurface(built.surface);
    }
    // Keep the build-status line in step with the surface: a commit re-runs this
    // WITHOUT rebuilding the section, so the status is re-derived here too.
    await renderMeshStatus(id, config);
  }

  /** Rebuild the object `<select>` from the current batch — one option per
   *  object, the selected one marked. The change listener re-points `selectedId`
   *  and refreshes the preview. */
  function syncObjectSelect(): void {
    objectSel.replaceChildren();
    const a = active;
    if (!a) return;
    const sel = previewSelectedId();
    for (const id of a.project.objectIds) {
      const o = objects.find((x) => x.id === id);
      if (!o) continue;
      const opt = document.createElement("option");
      opt.value = o.id;
      opt.textContent = o.name;
      if (id === sel) opt.selected = true;
      objectSel.appendChild(opt);
    }
  }

  const setSweepGroup = (g: SweepGroup, s: QuantitySweep): void => {
    // through toRaw: the speed End is a LOG slider (0.1–100) — a raw value
    // (e.g. 15) would be read as a raw POSITION (15/600 ≈ 0.11 m/s). toRaw is
    // the identity for the linear θ/φ End sliders, so this is safe for all
    // three. box.set keeps the value EXACT (a freeEntry end past the track,
    // e.g. 300, shows 300 while the thumb parks at 100).
    g.end.slider.value = String(g.end.toRaw(s.end));
    g.end.box.set(s.end);
    g.steps.slider.value = String(s.steps);
    g.steps.box.set(s.steps);
  };

  function syncConditions(): void {
    const a = active;
    if (!a) {
      objectSel.replaceChildren();
      objectSel.disabled = true;
      panel.querySelectorAll<HTMLInputElement | HTMLButtonElement>("input, button").forEach((el) => {
        el.disabled = true;
      });
      return;
    }
    objectSel.disabled = false;
    // blanket re-enable of EVERYTHING, then the per-section owners re-apply
    // their own disabled state (one owner per control — UI-GUIDE §4):
    panel.querySelectorAll<HTMLInputElement | HTMLButtonElement>("input, button").forEach((el) => {
      el.disabled = false;
    });
    updateSyncEnabled();
    syncPerObject?.(); // the per-object section's own disabled state (ground off → height, −z)
    applySolveLock(); // re-apply the S4 run lock the blanket re-enable just cleared

    syncObjectSelect();
    ensurePerObjectSection();
    void refreshPreview();
  }

  // ── SECTION: persistence — the §4.2 layer-3 rule: every edit rewrites the record ──
  function ensureRecord(): NonNullable<Active["record"]> {
    if (!active) active = { project: newWorkbench(), record: null, dirty: false };
    if (!active.record)
      active.record = { id: crypto.randomUUID(), source: "internal" };
    return active.record;
  }

  async function persist(): Promise<void> {
    if (!active) return;
    const rec = ensureRecord(); // a freshly-created workbench has no record until its first edit
    const r: WorkbenchRecord = {
      id: rec.id,
      name: active.project.name,
      savedAt: Date.now(),
      source: rec.source,
      fileHandle: rec.fileHandle,
      fileSnapshot: rec.fileSnapshot,
      projectJSON: projectToJSON(active.project),
    };
    await workbenchStore.save(r);
  }

  function persistThenRender(): void {
    ensureRecord();
    void persist().then(render);
  }

  const requireActive = (): Active => {
    if (!active) throw new Error("workbench not loaded");
    return active;
  };

  const ids = (): string[] => objects.map((o) => o.id);

  const recordOf = (r: WorkbenchRecord): Active["record"] => ({
    id: r.id,
    source: r.source,
    fileHandle: r.fileHandle,
    fileSnapshot: r.fileSnapshot,
  });

  /** Adopt a project as the active working copy: sanitize stale ids, reset the
   *  view + open/selected state, close the archive. Adopting is a fresh
   *  baseline — the `dirty` flag clears (the opened/loaded state is what the
   *  header's "saved" comparison then measures against). */
  function adopt(p: WorkbenchProject, record: Active["record"]): void {
    active = { project: sanitizeProject(p, ids()), record, dirty: false };
    selectedId = null;
    archiveOpen = false;
    view = "overview";
  }

  async function refresh(): Promise<void> {
    objects = await objectStore.list();
    const records = await workbenchStore.list();
    const rec = active?.record;
    // Re-adopting from the archive must not drop the header's dirty flag — a
    // config commit calls refresh() right after it set dirty, and the archive's
    // slim copy carries no config, so the flag only survives if we carry it.
    const wasDirty = active?.dirty ?? false;
    if (active && rec) {
      const kept = records.find((r) => r.id === rec.id);
      if (kept) {
        const p = projectOfRecord(kept) ?? newWorkbench();
        active = { project: sanitizeProject(p, ids()), record: recordOf(kept), dirty: wasDirty };
      } else {
        active = { ...active, record: null };
      }
    }
    if (!active) {
      const latest = [...records].sort((a, b) => b.savedAt - a.savedAt)[0];
      if (latest) adopt(projectOfRecord(latest) ?? newWorkbench(), recordOf(latest));
      else active = { project: newWorkbench(), record: null, dirty: false };
    }
    if (pendingSelect) {
      const want = pendingSelect;
      const landing = pendingLanding;
      pendingSelect = null;
      pendingLanding = "object";
      void resolveSelect(want, landing);
    }
    render();
  }

  async function newWorkbenchFlow(): Promise<void> {
    if (!active) await refresh();
    const a = requireActive();
    // Guard: leaving a workbench that has real work in it (not the untouched
    // default) with no saved .wcc file yet — warn that the progress is not
    // saved (it stays in the archive, but no file exists on disk). `a.dirty`
    // + `configStale` cover the config-only edits the slim comparison can't
    // see (own-workbench commits / a shared object committed elsewhere).
    const unsaved =
      a.dirty || configStale || a.record?.fileSnapshot !== projectToJSON(a.project);
    if (!isDefaultProject(a.project) && unsaved) {
      const label = a.project.name || "(untitled)";
      if (
        !window.confirm(
          `"${label}" has progress that is not saved yet (no .wcc file).\nStart a new workbench anyway? It will stay in the workbench archive.`
        )
      )
        return;
    }
    resetSolveRun(); // a new workbench has no run
    active = { project: newWorkbench(), record: null, dirty: false };
    selectedId = null;
    view = "overview";
    await persist(); // register it in the archive at once (§3.14)
    render();
  }

  // ── SECTION: object flows — new workbench / delete / rename / thumbnails ──
  async function deleteObjectFlow(o: UploadedObject): Promise<void> {
    if (!window.confirm(`Delete object "${o.name}"? It is removed from this workbench.`))
      return;
    await objectStore.remove(o.id);
    await bakeConfigStore.remove(o.id);
    if (!active) await refresh();
    const a = requireActive();
    a.project = removeObject(a.project, o.id);
    await persist();
    await refresh();
    cbs.onObjectsChanged?.();
  }

  function renameObjectFlow(o: UploadedObject, host: HTMLElement): void {
    inlineRename(host, o.name, (name) => {
      if (name) {
        void objectStore
          .rename(o.id, name)
          .then(() => refresh())
          .then(() => cbs.onObjectsChanged?.());
      } else {
        render();
      }
    });
  }

  function inlineRename(
    host: HTMLElement,
    value: string,
    onCommit: (name: string | null) => void
  ): void {
    const input = document.createElement("input");
    input.type = "text";
    input.maxLength = MAX_NAME_LEN;
    input.className = "gallery-rename-input";
    input.value = value;
    host.replaceChildren(input);
    input.focus();
    input.select();
    let done = false;
    const commit = (): void => {
      if (done) return;
      done = true;
      const name = cleanName(input.value);
      onCommit(name && name !== value ? name : null);
    };
    input.addEventListener("change", commit);
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") (e.target as HTMLInputElement).blur();
      if (e.key === "Escape") {
        done = true;
        onCommit(null);
      }
    });
    input.addEventListener("click", (e) => e.stopPropagation());
  }

  const thumbCache = new Map<string, string>();
  async function thumbFor(o: UploadedObject): Promise<string> {
    let cfg: BakeConfig | undefined;
    try {
      cfg = await bakeConfigStore.get(o.id);
    } catch {
      return "";
    }
    const key = cfg ? `${o.id}@${cfg.updatedAt}` : o.id;
    const cached = thumbCache.get(key);
    if (cached) return cached;
    let url: string;
    try {
      const bm = parseBuildingPly(o.ply);
      const pos = bm.mesh.geometry.getAttribute("position") as
        | { array: Float32Array }
        | undefined;
      if (pos && cfg) {
        const t = bakeTransform(bm.bbox, cfg.flip);
        pos.array.set(transformThreeVertices(pos.array, t));
      }
      url = renderObjectThumb(bm.mesh);
      disposeMesh(bm);
    } catch {
      url = "";
    }
    if (url) thumbCache.set(key, url);
    return url;
  }

  // ── SECTION: SETUP per-object sections — buildPerObjectSection: Object setting / Domain / Mesh / Fluid / Solving ──
  // The flip / scale / ground + elevation controls for the SELECTED object.
  // They edit the object's OWN BakeConfig — global to the object, shared across
  // workbenches — so a change here shows up wherever the object is used. Live
  // edits push the in-memory config to the preview from its stored vertices
  // (no re-parse, no re-fit); a COMMIT (flip / ground click, slider release)
  // persists to bakeConfigStore and resyncs through refresh() (whose
  // refreshPreview re-loads + refits).
  let sectionFor: string | null = null; // object id the current section was built for
  // "Fix in SETUP" asked for a section open, but the per-object section may not
  // be BUILT yet (it is lazy + async — rendered after an IDB read), so the
  // handler can't just set `details.open`. The build consumes this one-shot
  // intent when it renders (applied only for the object it was set for).
  let pendingOpen: { objectId: string; section: string } | null = null;
  // The per-object section's own disabled-state owner (ground off → height
  // disabled) — syncConditions re-applies it AFTER its blanket re-enable, so the
  // two can't fight over the same controls (UI-GUIDE §4: state set in one place).
  let syncPerObject: (() => void) | null = null;

  function ensurePerObjectSection(): void {
    const id = active ? previewSelectedId() : null;
    if (id === sectionFor) return;
    sectionFor = id;
    void buildPerObjectSection();
  }

  async function buildPerObjectSection(): Promise<void> {
    const a = active;
    const id = a ? previewSelectedId() : null;
    if (!a || !id) {
      perObjHost.replaceChildren();
      syncPerObject = null;
      return;
    }
    const o = objects.find((x) => x.id === id);
    if (!o) return;
    // Non-null alias for the closures below (the Build Mesh button → buildMeshFor):
    // TS narrows `id` in THIS scope via the guards above, but the nested closures
    // read it at their declared (nullable) type — the alias carries the narrowing in.
    const objectId = id;
    let bm: BuildingMesh;
    try {
      bm = parseBuildingPly(o.ply);
    } catch {
      return; // unreadable mesh — the preview's honest failure covers it
    }
    const bbox = bm.bbox;
    const maxDim = objectMaxDim(bbox);
    // The PLY's own triangle area (file units, pre-scale) — the estimate's
    // shell term; syncMeshEstimate scales it by cfg.scale².
    const baseSA = meshSurfaceArea(bm);
    disposeMesh(bm); // only the pure bbox + area outlive the parse
    const saved = await bakeConfigStore.get(o.id);
    if (sectionFor !== id) return; // a newer selection superseded this build
    // Preserve the user's open/closed choice per section across an object
    // switch — the per-object section is rebuilt from scratch on every
    // selection, so without this an expanded section would snap back to its
    // default (viewer parity — renderMetricsPanel's priorOpen).
    const priorOpen = new Map<string, boolean>();
    for (const d of perObjHost.querySelectorAll<HTMLDetailsElement>("details.metrics-section")) {
      const did = d.dataset.id;
      if (did) priorOpen.set(did, d.open);
    }
    // "Fix in SETUP" pre-open, requested before this build existed (the
    // handler couldn't open a detail that wasn't rendered yet).
    if (pendingOpen && pendingOpen.objectId === id) {
      priorOpen.set(pendingOpen.section, true);
      pendingOpen = null;
    }
    perObjHost.replaceChildren();
    // `let`: the sweep toggles replace the whole config via `withSweep`
    // (immutable update) — the closures below read the current binding.
    let cfg: BakeConfig = coalesceBakeConfig(saved, defaultBakeConfig(o.id, maxDim, Date.now()));

    const commit = (): void => {
      // Re-derive the stored `domain` from the per-axis multipliers so the
      // saved record is never inconsistent with `domainMult` (the default seed
      // is uniform off the max dim; the real offsets are per-axis). Nothing
      // reads the stored `domain` for solving — `bakeConfigForJob` re-derives —
      // but a persisted config should be self-consistent.
      cfg.domain = multiplierOffsets(
        placeFlipped(scaleBox(bbox, cfg.scale), cfg.flip, cfg.floatHeight, cfg.ground),
        cfg.domainMult,
        cfg.domainInc,
        cfg.ground
      );
      cfg.updatedAt = Date.now();
      // A per-object commit rewrites this object's BakeConfig — a config-only
      // edit the slim-project comparison can't see, but the portable .wcc
      // embeds the config, so the header flips to "not saved" (preserved across
      // the refresh() that follows the store write).
      if (active) active.dirty = true;
      void bakeConfigStore.save(cfg).then(() => refresh());
    };
    const live = (): void => {
      // The mesh + domain box come from the config; the wind arrow from the
      // object's OWN base wind (the preview's conditions input, not the
      // config — the Solving sliders push it here so the arrow follows the
      // per-object setup while dragging).
      preview.setConfig(cfg);
      preview.setConditions(baseWind(cfg));
    };

    // The object's own orientation + size — ONE "Object setting" section: the
    // flip row (which face sits on the ground) + the scale slider + the live
    // size readout. (Was two sections — "Ground face (flip)" + "Scale" — merged
    // because they're one thing: how the object is placed in its domain, and
    // Reset restores both at once.)
    // ── § Object setting — flip face + scale slider + live size readout ──
    const objectGroup = collapsible("Object setting", "perobj-object", priorOpen);
    perObjHost.appendChild(objectGroup.det);
    const flipRow = document.createElement("div");
    flipRow.className = "wb-fliprow";
    (["x", "y", "z"] as const).forEach((axis) => {
      const b = actionBtn(`Flip ${axis.toUpperCase()}`);
      b.addEventListener("click", () => {
        cfg.flip = { ...cfg.flip, [axis]: (cfg.flip[axis] + 1) % 2 };
        syncFlip();
        live();
        commit();
      });
      flipRow.appendChild(b);
    });
    // LOG slider: 0.001–1000 is six decades, and a linear one parks a mm-scale
    // object at the far left where 1% of the track = ×10 — the thumb can't reach
    // a sane value (it sticks at 0.001 or jumps to 10), so the mesh estimate +
    // preview appear frozen / wrongly sized. Log spaces each decade equally.
    const scale = sliderRow("Scale", 0.001, 1000, 0.001, " ×", 3, { log: true });
    const resetBtn = actionBtn("Reset");
    resetBtn.title = "reset the flip AND the scale to their defaults (identity flip, 1×)";
    resetBtn.addEventListener("click", () => {
      cfg.flip = { ...IDENTITY_FLIP };
      cfg.scale = 1; // the default scale — the raw PLY units are metres
      scale.slider.value = String(scale.toRaw(1)); // log position of 1×
      scale.box.set(1);
      syncFlip(); // the "flip none" state + the size readout
      live();
      commit();
    });
    flipRow.appendChild(resetBtn);
    const flipState = document.createElement("span");
    flipState.className = "wb-flipstate";
    flipRow.appendChild(flipState);
    // A metre value for the readouts (cell sizes + object size) — the shared
    // data/format.ts seam (two decimals to 0.01 m, then 3-sig-fig scientific,
    // so a sub-cm cell reads "4.00e-3" not "0.00").
    const fmtM = formatMetres;
    const dimReadout = document.createElement("div");
    dimReadout.className = "wb-flipstate";
    // The scale-sanity warning (a ≥1000 m object is almost certainly a
    // mm-PLY at Scale 1.0 — the 2026-11-06 divergence's cause; the mesh is
    // size-agnostic, so this is the ONLY pre-solve signal for it).
    const scaleWarn = document.createElement("div");
    scaleWarn.className = "wb-scalewarn";
    objectGroup.body.append(flipRow, scale.row, dimReadout, scaleWarn);

    // The scale / height / domain rows all share one shape: seed slider + box
    // from the cfg, live-preview on drag, commit on release / box entry.
    // (syncDims refreshes the object-size readout — a no-op for the domain
    // multipliers, which don't change the object's own size.)
    const wireCfgSlider = (
      r: SliderRow,
      get: () => number,
      set: (v: number) => void,
      livePreview = true
    ): void => {
      r.slider.value = String(r.toRaw(get()));
      r.box.set(get()); // a range input reports a stale value until touched — sync the box
      r.slider.addEventListener("input", () => {
        // The box's AUTHORITATIVE value: identical to `toValue(slider.value)`
        // for a drag, but a typed entry outside the track (a `freeEntry` box —
        // e.g. Speed at 300 m/s on a 0.1–100 track) stays exact instead of
        // being re-read as the parked thumb (100).
        const v = r.box.current();
        if (v == null) return;
        set(v);
        r.box.set(get());
        // solver-only knobs (iterations) skip the live re-render — nothing on
        // the preview changes, and the mesh rebuild is the expensive part.
        if (livePreview) live();
        syncDims();
      });
      r.slider.addEventListener("change", commit);
      r.box.input.addEventListener("change", commit);
    };

    // ── § Domain — ground / elevation / grid / S-M-L presets / the six per-axis multipliers ──
    const domainGroup = collapsible("Domain", "perobj-domain", priorOpen);
    perObjHost.appendChild(domainGroup.det);
    // Ground & Elevation live at the top of the domain section (no separate
    // tab): the ground decides the floor (the −z clearance below), and the
    // elevation seats the object on it — both shape the domain.
    const { row: groundRow, tgl: groundTgl } = makeTglRow("Ground");
    domainGroup.body.appendChild(groundRow);
    const height = sliderRow("Elevation", 0, maxDim * 10, maxDim / 10 || 1, " m", 2);
    domainGroup.body.appendChild(height.row);
    // The Grid toggle (created once at panel level, above) sits below them —
    // a view setting for the preview, grouped with the domain shape it frames.
    domainGroup.body.appendChild(gridRow);
    // paired per axis (+x −x, +y −y, +z −z) — the user reads a clearance pair
    // as one axis, not all six positive faces then all six negative
    const domainAxes: (keyof DomainMultipliers)[] = ["px", "nx", "py", "ny", "pz", "nz"];
    const domainRows: Partial<Record<keyof DomainMultipliers, SliderRow>> = {};
    // The three size presets (S/M/L — the old domain-preset trio, rebased onto
    // the per-axis multipliers): Small 2×, Medium 4×, Large 8× the object's
    // OWN dimension on EVERY face — the object becomes ½ / ¼ / ⅛ of the domain
    // (standard CFD sizing). Applying one sets all six multipliers. The −z
    // (floor) multiplier is included: while grounded the floor IS the ground
    // (multiplierOffsets forces the nz OFFSET to 0, whatever is stored), and
    // flipping ground off later keeps the floor at the preset's clearance. The
    // highlight tracks which preset the six current values match — dragging any
    // slider off it deactivates the group (custom) via syncPreset.
    const { row: presetRow, slot: presetSlot } = makeLabelledRow("Preset");
    const { seg: presetSeg, btns: presetBtns } = makeSegGroup<DomainPreset>(
      [
        ["small", "Small"],
        ["medium", "Medium"],
        ["large", "Large"],
      ],
      (v) => {
        const f = DOMAIN_PRESET_FACTOR[v];
        cfg.domainMult = { px: f, nx: f, py: f, ny: f, pz: f, nz: f };
        for (const axis of domainAxes) {
          domainRows[axis]!.slider.value = String(f);
          domainRows[axis]!.box.set(f);
        }
        syncDims(); // → syncPreset (the highlight) + the size readout
        live();
        commit();
      }
    );
    presetSlot.appendChild(presetSeg);
    domainGroup.body.appendChild(presetRow);
    // The six per-axis clearances, each N × the object's OWN dimension along
    // that axis (+x/−x off the width, +y/−y off the depth, +z/−z off the
    // height) PLUS a fixed metre increment — a constant gap that doesn't grow
    // with the object: clearance = N × own-dim + inc (metres). Both stored per
    // object (each keeps its own six + six — never shared across the batch).
    // Dragging live-redraws the domain box; release (or box entry) commits to
    // bakeConfigStore. The −z (floor) clearance + increment are the ground
    // while grounded, so both rows are disabled then. Multiplier min 0.5× — a
    // 0× clearance puts the domain face on the object face (un-meshable);
    // increments are 0–200 m (0 = pure multiplier, no fixed gap).
    const domainSpec: Record<keyof DomainMultipliers, { label: string; dim: string }> = {
      px: { label: "+x", dim: "width" },
      py: { label: "+y", dim: "depth" },
      pz: { label: "+z", dim: "height" },
      nx: { label: "−x", dim: "width" },
      ny: { label: "−y", dim: "depth" },
      nz: { label: "−z", dim: "height" },
    };
    let nzSlider: HTMLInputElement | null = null;
    let nzBox: HTMLInputElement | null = null;
    let nzIncSlider: HTMLInputElement | null = null;
    let nzIncBox: HTMLInputElement | null = null;
    for (const axis of domainAxes) {
      const { label, dim } = domainSpec[axis]!;
      const r = sliderRow(label, 0.5, 20, 0.5, "×", 1);
      r.row.title = `${label} clearance = N × the object's ${dim} (+ the inc below)`;
      domainGroup.body.appendChild(r.row);
      domainRows[axis] = r;
      const inc = sliderRow(`${label} inc`, 0, 200, 1, " m", 0);
      inc.row.title = `${label} fixed increment — adds N m on top of the ×-clearance; a constant gap whatever the object size`;
      domainGroup.body.appendChild(inc.row);
      if (axis === "nz") {
        nzSlider = r.slider;
        nzBox = r.box.input;
        nzIncSlider = inc.slider;
        nzIncBox = inc.box.input;
      }
      wireCfgSlider(r, () => cfg.domainMult[axis], (v) => {
        cfg.domainMult = { ...cfg.domainMult, [axis]: v };
      });
      wireCfgSlider(inc, () => cfg.domainInc[axis], (v) => {
        cfg.domainInc = { ...cfg.domainInc, [axis]: v };
      });
    }

    function syncFlip(): void {
      const f = cfg.flip;
      const axes = [f.x && "X", f.y && "Y", f.z && "Z"].filter(Boolean).join(" ") || "none";
      flipState.textContent = `flip ${axes}`;
      syncDims();
    }
    function syncDims(): void {
      const placed = placeFlipped(
        scaleBox(bbox, cfg.scale),
        cfg.flip,
        cfg.floatHeight,
        cfg.ground
      );
      const w = placed.max[0]! - placed.min[0]!;
      const d = placed.max[1]! - placed.min[1]!;
      const h = placed.max[2]! - placed.min[2]!;
      dimReadout.textContent = `size ${fmtM(w)} × ${fmtM(d)} × ${fmtM(h)} m`;
      scaleWarn.textContent = scaleSanityWarning(Math.max(w, d, h)) ?? "";
      syncPreset();
      syncMeshEstimate(); // scale / flip / ground / elevation all change the estimate
    }
    // Which domain preset (if any) the six multipliers currently match — all
    // six equal the factor, else the group shows no active button (custom).
    // Called from syncDims, the one path every per-object edit flows through.
    function syncPreset(): void {
      const match = presetOf(cfg.domainMult);
      presetBtns.forEach((b, v) => b.classList.toggle("active", v === match));
    }
    function syncGround(): void {
      groundTgl.classList.toggle("active", cfg.ground);
      const off = !cfg.ground;
      height.slider.disabled = off;
      height.box.input.disabled = off;
      if (off) {
        cfg.floatHeight = 0;
        height.slider.value = "0";
        height.box.set(0);
      }
      // the −z (floor) domain clearance + its increment are the ground while
      // grounded — disable both then (mirrors the Elevation rule, inverted:
      // elevation needs a ground, the floor clearance doesn't).
      if (nzSlider) nzSlider.disabled = cfg.ground;
      if (nzBox) nzBox.disabled = cfg.ground;
      if (nzIncSlider) nzIncSlider.disabled = cfg.ground;
      if (nzIncBox) nzIncBox.disabled = cfg.ground;
      syncDims();
    }

    wireCfgSlider(scale, () => cfg.scale, (v) => {
      cfg.scale = v;
    });
    wireCfgSlider(height, () => cfg.floatHeight, (v) => {
      cfg.floatHeight = v;
    });
    groundTgl.addEventListener("click", () => {
      cfg.ground = !cfg.ground;
      syncGround();
      live();
      commit();
    });

    // ── § Mesh zones — Background base cell (log slider + Coarse/Med/Fine presets) + Wake/Surface levels (S7) ──
    // Three independent zones, ONE control per zone: the Background is a base
    // cell SIZE (m — the blockMesh base lattice), and the Wake + Surface are
    // REFINEMENT levels relative to it (coarse/medium/fine = 1×/2×/4×,
    // ZONE_REFINE_LEVEL). A zone's meshed cell = baseCell / 2^level — direct,
    // no redundant size+refine pair (the S6 complaint), no snap ambiguity, no
    // background-refine cascade. The object's OWN bake
    // settings (its BakeConfig, global to the object across workbenches),
    // committed on change (no live preview — the mesh display doesn't change).
    const meshGroup = collapsible("Mesh", "perobj-mesh", priorOpen);
    perObjHost.appendChild(meshGroup.det);
    const refineOpts: [MeshRefinement, string][] = [
      ["coarse", "Coarse"],
      ["medium", "Medium"],
      ["fine", "Fine"],
    ];
    // Meshing method (8B) — Snappy hex ⇄ Polyhedral, the FIRST control in the
    // Mesh section (it changes the whole cell topology, so it reads before the
    // per-zone cells). On change: commit; the mesh key carries `meshMethod`, so a
    // built mesh under the other method drops to "not built" via the existing
    // meshMatchesConfig gate.
    const methodOpts: [MeshMethod, string][] = [
      ["snappy", "Snappy hex"],
      ["polyhedral", "Polyhedral"],
    ];
    const { row: methodRow, slot: methodSlot } = makeLabelledRow("method");
    const { seg: methodSeg, btns: methodBtns } = makeSegGroup<MeshMethod>(methodOpts, (v) => {
      cfg.meshMethod = v;
      syncMethod();
      commit();
    });
    methodSeg.classList.add("refine-seg");
    methodSlot.appendChild(methodSeg);
    meshGroup.body.appendChild(methodRow);
    const methodHint = document.createElement("div");
    methodHint.className = "wb-methodhint";
    methodHint.textContent =
      "Polyhedral converts the hex cells to polyhedra (polyDualMesh) — a different cell topology at a similar cell count.";
    meshGroup.body.appendChild(methodHint);
    function syncMethod(): void {
      methodBtns.forEach((b, k) => b.classList.toggle("active", k === cfg.meshMethod));
    }
    syncMethod();
    // Background — the base cell (m), the one absolute size. No refine (it IS
    // the coarsest cell everything else refines relative to). 8A adds a
    // Coarse/Medium/Fine quick-set (maxDim/10, /20, /40 — the coarsest lever on
    // the cell count) synced to the log slider via backgroundPresetOf.
    const bgHeader = document.createElement("div");
    bgHeader.className = "wb-meshzone";
    bgHeader.textContent = "Background";
    meshGroup.body.appendChild(bgHeader);
    const bgSizeRow = sliderRow("cell size", 0.05, 50, 1, " m", 2, { log: true });
    wireCfgSlider(bgSizeRow, () => cfg.meshZones.baseCell, (v) => {
      cfg.meshZones.baseCell = v;
      syncMeshEstimate(); // re-derives the per-zone cells + total off the new base
    }, false);

    // The Coarse/Medium/Fine preset seg (8A) — sets the ABSOLUTE base cell to
    // maxDim/divisor (placed max dim × scale). `syncBgPreset` highlights the
    // preset whose size == the dialed baseCell (none = custom); dragging the
    // log slider off a preset clears it, and picking one snaps the slider.
    const { row: bgPresetRow, slot: bgPresetSlot } = makeLabelledRow("preset");
    const { seg: bgPresetSeg, btns: bgPresetBtns } = makeSegGroup<MeshRefinement>(refineOpts, (v) => {
      const baseCell = backgroundPresetSizes(maxDim * cfg.scale)[v];
      cfg.meshZones.baseCell = baseCell;
      bgSizeRow.slider.value = String(bgSizeRow.toRaw(baseCell));
      bgSizeRow.box.set(baseCell);
      syncBgPreset();
      syncMeshEstimate();
      commit();
    });
    bgPresetSeg.classList.add("refine-seg");
    bgPresetSlot.appendChild(bgPresetSeg);
    // Appended BEFORE the slider row (which is declared above): the preset row
    // sits ABOVE the cell-size slider, matching the Wake/Surface zones whose
    // preset seg is above the % slider. The appends — not the declarations —
    // set the DOM order.
    meshGroup.body.appendChild(bgPresetRow);
    meshGroup.body.appendChild(bgSizeRow.row);
    function syncBgPreset(): void {
      const p = backgroundPresetOf(cfg.meshZones.baseCell, maxDim * cfg.scale);
      bgPresetBtns.forEach((b, k) => b.classList.toggle("active", k === p));
    }
    bgSizeRow.slider.addEventListener("input", syncBgPreset);
    syncBgPreset();

    // The per-zone refine slider (S7b) — a FREE % of the Background cell. The
    // user dials ANY value: the slider's RAW position IS the % (6.25–100, step
    // 0.25 — the range spans the buildable steps exactly, 6.25% = level
    // MAX_REFINE_LEVEL the finest snappy can build, 100% = the background cell).
    // The number box is free too (any %, clamped 6.25–100, no snap — so typing
    // "30" means 30%). The ESTIMATE + SOLVER snap the chosen % to the nearest
    // buildable level via pctToLevel; the "snapped to X%" note in
    // A FREE % slider (6.25–100) — the same `sliderRow` scaffold as every other
    // row, with a verbatim-% box (the `format` opt: no fixed decimals, clamp-only
    // — the box shows the % the user dials, not a fixed-decimal or snapped value;
    // the snapped buildable step is the readout's job). The bespoke part is its
    // wiring at the call site (LIVE on `input`, not `wireCfgSlider`'s flow).
    function pctSliderRow(initialPct: number): SliderRow {
      const r = sliderRow("cell %", levelToPct(MAX_REFINE_LEVEL), 100, 0.25, "%", 0, {
        format: (pct) => String(pct), // e.g. "30" / "12.5"
      });
      // `sliderRow` doesn't seed the value — the range input reports its min
      // until touched, so set it and sync the box to the seeded %.
      r.slider.value = String(initialPct);
      r.box.set(initialPct);
      return r;
    }

    // Wake / Surface — a FREE % of the background base cell (the cell they
    // build = baseCell / 2^pctToLevel(pct) — the % snapped to the nearest
    // buildable level), two controls: the Coarse/Medium/Fine PRESETS (the
    // buildable steps 100/50/25%, preset-synced) + the FREE % slider (6.25–100,
    // finer than "Fine"). The computed cell + any "snapped to X%" note are shown
    // in the `meshPlanReadout` below — no redundant inline readout.
    const mkRefineZone = (
      headerText: string,
      getPct: () => number,
      setPct: (v: number) => void,
      isWake: boolean
    ): void => {
      const header = document.createElement("div");
      header.className = "wb-meshzone";
      header.textContent = headerText;
      meshGroup.body.appendChild(header);

      // The FREE % slider row (6.25–100, as % of the Background cell). Built
      // FIRST so `applyPct` below can snap its thumb to the dialed value — a
      // Coarse/Medium/Fine preset pick (or a box edit) moves the slider to that
      // %, and a drag keeps the box in step. House pattern (wireCfgSlider): LIVE
      // on `input` (the readouts track the drag without rebuilding), commit on
      // `change` (release) — commit() → refresh() re-runs refreshPreview WITHOUT
      // rebuilding this section, so the thumb must be moved here, not rely on a
      // rebuild to re-seed it.
      const { row: pctRow, slider: pctSlider, box: pctBox } = pctSliderRow(getPct());

      // The shell + per-zone cells + total are %-dependent — re-derive on every
      // % change (seg preset OR slider). The MODEL stores the free %; the
      // estimate/solver snap it (pctToLevel) — no snap here, so the readout can
      // show the "snapped to X%" note off the stored %. The slider thumb + box
      // are set to the dialed % so a preset / box pick and a drag all agree.
      const applyPct = (pct: number): void => {
        setPct(pct);
        pctSlider.value = String(pct); // snap the thumb to the dialed % (a no-op on a drag)
        pctBox.set(pct); // keep the box in step (drag OR preset OR box edit)
        syncRefine(); // keep the preset highlight in step (seg or slider)
        syncMeshEstimate();
      };

      // The refine row: the Coarse/Medium/Fine presets as a seg (the buildable
      // steps 100/50/25%). `refine-seg` makes the three preset buttons share the
      // slot's width equally (flex:1) so all three always fit — the old
      // intrinsic-width seg clipped "Fine" once the row was narrow (the equal
      // split keeps it robust at any panel width). A preset pick is a discrete
      // click → applyPct (snaps the slider) + commit immediately.
      const { row: refineRow, slot: refineSlot } = makeLabelledRow("refine");
      const { seg, btns } = makeSegGroup<MeshRefinement>(refineOpts, (v) => {
        applyPct(levelToPct(ZONE_REFINE_LEVEL[v])); // the preset's buildable step
        commit();
      });
      seg.classList.add("refine-seg");
      refineSlot.appendChild(seg);
      meshGroup.body.appendChild(refineRow);

      pctSlider.addEventListener("input", () => applyPct(Number(pctSlider.value)));
      pctSlider.addEventListener("change", commit);
      // A % TYPED into the box commits through the box's own `change` (the house
      // wireCfgSlider pattern — the slider's `change` only fires on a thumb
      // release, not a box edit). Without this a typed value updates the model
      // (the box dispatches `input` → applyPct) but is never persisted.
      pctBox.input.addEventListener("change", commit);
      meshGroup.body.appendChild(pctRow);

      // Preset-sync highlight: the seg marks the preset whose buildable step ==
      // the level the current % snaps to (none when the % snaps past "fine",
      // i.e. to level 3/4).
      function syncRefine(): void {
        const lvl = pctToLevel(getPct());
        btns.forEach((b, k) => b.classList.toggle("active", ZONE_REFINE_LEVEL[k] === lvl));
      }
      syncRefine();

      if (isWake) {
        // The "Wake region" box toggle (B5) — show the predicted near-building
        // refinement REGION as an amber Box3Helper (a PREDICTION, so it is NOT
        // gated on a built mesh — unlike the three wireframe toggles). Lives in
        // the per-object Wake zone, off by default.
        const { row: wakeRegionRow, tgl: wakeRegionTgl } = makeTglRow("Wake region");
        wakeRegionTgl.addEventListener("click", () => {
          const on = !wakeRegionTgl.classList.contains("active");
          wakeRegionTgl.classList.toggle("active", on);
          preview.setWakeRegionBox(on);
        });
        meshGroup.body.appendChild(wakeRegionRow);
      }
    };
    mkRefineZone("Wake", () => cfg.meshZones.wake, (v) => { cfg.meshZones.wake = v; }, true);
    mkRefineZone("Surface", () => cfg.meshZones.surface, (v) => { cfg.meshZones.surface = v; }, false);
    // (The boundary-layer toggle was removed 2026-11-12 — it is always on.)
    // The predicted per-zone cell sizes (Phase 6 B1) — base / wake / surface
    // cell sizes (m) from the SAME breakdown as the total below, so they can't
    // drift. Always shown (the three mesh-display toggles, panel-level, choose
    // which wireframe layers the 3D preview draws — this readout is independent).
    const meshPlanReadout = document.createElement("div");
    meshPlanReadout.className = "wb-meshplan";
    // The pre-solve mesh estimate (~N cells) + the per-zone cell sizes — mirrors
    // make_case.py's recipe (meshEstimate.ts, calibrated against a real medium
    // solve). The total is the number the server's MAX_CELLS guard refuses;
    // over the cap it turns red here and runOne refuses the job before POSTing.
    const estReadout = document.createElement("div");
    estReadout.className = "wb-estcells";
    function syncMeshEstimate(): void {
      const placed = placeFlipped(
        scaleBox(bbox, cfg.scale),
        cfg.flip,
        cfg.floatHeight,
        cfg.ground
      );
      const off = multiplierOffsets(placed, cfg.domainMult, cfg.domainInc, cfg.ground);
      const b = meshCellBreakdown(
        meshEstimateArgs(placed, off, baseSA * cfg.scale * cfg.scale, cfg.meshZones)
      );
      estReadout.textContent =
        `~${b.total.toLocaleString("en-US")} cells` +
        (b.total > MAX_MESH_CELLS
          ? ` — over the ${MAX_MESH_CELLS.toLocaleString("en-US")}-cell solver cap`
          : "");
      estReadout.classList.toggle("over", b.total > MAX_MESH_CELLS);
      // background → wake → surface (the zone order — matches the three
      // controllers above and the built-mesh status readout). The wake/surface
      // values are the MESHED cells (base / 2^pctToLevel(pct) — the free %
      // snapped to the nearest buildable level); a % off that grid appends a
      // "snapped to X%" note (honest-claims: show the cell that will ACTUALLY
      // be built, never a cell snappy can't build).
      meshPlanReadout.textContent =
        `background ${fmtM(b.baseCell)} m · wake ${fmtM(b.wakeCell)} m · surface ${fmtM(b.surfaceCell)} m`
        + refineSnapNote(cfg.meshZones);
      meshPlanReadout.title = "";
    }
    // ── § Build Mesh — the button + SSE mesh stream + S4 replace-confirm ──
    // A first-class, user-controlled meshing step: a mesh-only server job
    // (mode:"mesh") with an indeterminate progress bar (meshing has no iter
    // total), then the ACTUAL snapped cell count + quality + method, and the
    // refined surface wireframe in the preview. A build REPLACES the stored
    // mesh (S4) and warns when it replaces a DIFFERENT one; a matching built
    // mesh is reused by SOLVING (the server's --mesh-from skips snappyHexMesh),
    // so building is only needed when the setup changed.
    const meshStatus = document.createElement("div");
    meshStatus.className = "wb-meshstatus";
    const meshProgress = document.createElement("div");
    meshProgress.className = "solve-progress";
    const meshProgressFill = document.createElement("div");
    meshProgressFill.className = "solve-progress-fill meshing";
    meshProgress.appendChild(meshProgressFill);
    meshProgress.hidden = true;
    const meshProgLabel = document.createElement("div");
    meshProgLabel.className = "wb-meshprog-label";
    meshProgLabel.hidden = true;
    const buildBtn = actionBtn("Build Mesh");
    buildBtn.title = "run a mesh-only job and show the actual refined surface";
    buildBtn.addEventListener("click", () => void buildMeshFor(objectId));
    const buildAllBtn = actionBtn("Build all mesh");
    buildAllBtn.title =
      "build the mesh for every object in this workbench, one at a time (matching objects are skipped)";
    buildAllBtn.addEventListener("click", () => void startBuildAll());
    const meshBatchLine = document.createElement("div");
    meshBatchLine.className = "wb-meshbatch-line";
    meshBatchLine.hidden = true;
    // Publish the handles to the module-level slots (refreshPreview + the build
    // flow read them across a commit, which does NOT rebuild this section).
    meshStatusEl = meshStatus;
    meshBuildBtn = buildBtn;
    meshBuildAllBtn = buildAllBtn;
    meshProgressBar = meshProgress;
    meshProgressFillEl = meshProgressFill;
    meshProgLabelEl = meshProgLabel;
    meshBatchLineEl = meshBatchLine;
    renderMeshProgress();
    renderMeshBatchLine(); // re-draw a live batch's "N of M" line on switch
    // The display toggles are re-appended (created once at mount) with their
    // previous object's state — reset the remembered gating to the built-in
    // gated state so a queue-driven applySolveLock in the gap before this
    // object's async renderMeshStatus settles re-applies GATED, not the
    // previous object's enablement.
    lastMeshGating = { meshOk: false, surfaceOk: false };
    void renderMeshStatus(id, cfg);

    meshGroup.body.append(
      ...meshDisplayRows, // the three independent mesh-display toggles (Surface/Wake/Background)
      meshPlanReadout,
      estReadout,
      meshStatus,
      meshProgress,
      meshProgLabel,
      buildBtn,
      buildAllBtn,
      meshBatchLine
    );

    // ── § Fluid phase — Air/Water preset + custom ρ/μ (the solver still solves standard air — see CLAUDE.md) ──
    // The fluid the case represents — density ρ + dynamic viscosity μ, set by
    // preset (Air / Water / Custom) or by the two sliders. ν = μ/ρ is DERIVED
    // (display-only). Honest scope: the live solver still solves the case
    // template's standard air — the values are RECORDED per object (they ride
    // the portable .wcc like every BakeConfig field) and DISPLAYED in the
    // Viewer's "Fluid phase" section; solver wiring is the flagged follow-up.
    const fluidGroup = collapsible("Fluid phase", "perobj-fluid", priorOpen);
    perObjHost.appendChild(fluidGroup.det);
    const { row: fluidPresetRow, slot: fluidPresetSlot } = makeLabelledRow("Preset");
    // Two presets, like the domain S/M/L quick-set: dragging the sliders off a
    // preset deactivates the group (the off-preset state, shown as "Custom" in
    // the Viewer) — there is no "Custom" button because it could never become
    // active (clicking it would change nothing).
    const { seg: fluidPresetSeg, btns: fluidPresetBtns } = makeSegGroup<"air" | "water">(
      [
        ["air", "Air"],
        ["water", "Water"],
      ],
      (v) => {
        cfg.fluid = { ...FLUID_PRESETS[v] };
        // push the preset's values into the slider rows (the same refresh the
        // domain S/M/L preset does) — without it a later drag would commit the
        // STALE slider value over the preset.
        fluidDensity.slider.value = String(cfg.fluid.density);
        fluidDensity.box.set(cfg.fluid.density);
        fluidVisc.slider.value = String(cfg.fluid.viscosity);
        fluidVisc.box.set(cfg.fluid.viscosity);
        syncFluid();
        commit();
      }
    );
    fluidPresetSlot.appendChild(fluidPresetSeg);
    const fluidDensity = sliderRow("Density ρ", 0.001, 2000, 0.001, " kg/m³", 3);
    const fluidVisc = sliderRow("Viscosity μ", 0.000001, 0.01, 0.000001, " Pa·s", 6);
    const fluidNu = document.createElement("div");
    fluidNu.className = "wb-fluidnu";
    const fluidHint = document.createElement("div");
    fluidHint.className = "wb-fluidhint";
    fluidHint.textContent =
      "recorded per object (rides the .wcc) + shown in the Viewer. The live solver currently solves standard air — a non-air value is the record for now.";
    fluidGroup.body.append(fluidPresetRow, fluidDensity.row, fluidVisc.row, fluidNu, fluidHint);

    function syncFluid(): void {
      // the preset highlight tracks what the values ARE (dragging off a preset
      // → Custom), the same rule as the domain S/M/L highlight.
      fluidPresetBtns.forEach((b, k) =>
        b.classList.toggle("active", k === fluidPresetOf(cfg.fluid))
      );
      const nu = kinematicViscosity(cfg.fluid);
      fluidNu.textContent = `ν (derived) = μ/ρ = ${Number.isNaN(nu) ? "–" : fmtExp(nu)} m²/s`;
    }
    // no live preview — nothing the preview draws depends on the fluid
    wireCfgSlider(fluidDensity, () => cfg.fluid.density, (v) => {
      cfg.fluid = { ...cfg.fluid, density: v };
      syncFluid();
    }, false);
    wireCfgSlider(fluidVisc, () => cfg.fluid.viscosity, (v) => {
      cfg.fluid = { ...cfg.fluid, viscosity: v };
      syncFluid();
    }, false);
    syncFluid();

    // ── § Solving — the three wind-quantity sweeps (speed / θ / φ) + turbulence model + iterations ──
    // The three wind quantities — speed / θ / φ — each with its OWN base slider
    // + its own independent sweep, plus the turbulence model + the iteration
    // count. All on the object's OWN BakeConfig (the base sliders are the
    // sweeps' starts). θ shows the UI's polar frame (0 = straight down, 90 =
    // horizontal) and stores `windElevation = 90 − θ` (thetaDeg is its own
    // inverse). The three sweeps + model + iterations were the old shared
    // batch conditions — now every object solves under its own.
    const solvingGroup = collapsible("Solving", "perobj-solving", priorOpen);
    perObjHost.appendChild(solvingGroup.det);
    // Speed: any value > 0 — a LOG slider (the Scale precedent, 0.001–1000)
    // with a 0.1–100 m/s track; the number box is freeEntry (strict > 0): a
    // typed entry is valid for ANY value > 0 (a typed 300 m/s stores 300, the
    // thumb parks at the 100 end; a typed 0.05 stores 0.05, the thumb parks at
    // the 0.1 end), while a typed 0 is INVALID and reverts to the current
    // value — 0 m/s would divide by zero in the Cp normalisation
    // (p − p_ref) / (0.5·ρ·u_ref²).
    const speed = sliderRow("Speed", 0.1, 100, 0.1, " m/s", 1, {
      log: true,
      steps: 600,
      freeEntry: { min: 0, exclusive: true },
    });
    const theta = sliderRow("θ", 0, 180, 1, "°", 0);
    const phi = sliderRow("φ", 0, 360, 1, "°", 0);
    // End shares the base's log 0.1–100 track — a sweep can end anywhere the
    // base can start, and like the base it's freeEntry (a typed 300 m/s end
    // stores 300; the thumb parks at 100). The steps row stays linear 1–100.
    const oSpeedSweep = sweepGroup("speed", " m/s", 1, [0.1, 100, 0.1], [1, 100, 1], {
      log: true,
      steps: 600,
      freeEntry: { min: 0, exclusive: true },
    });
    const oThetaSweep = sweepGroup("theta", "°", 0, [0, 180, 1], [1, 180, 1]);
    const oPhiSweep = sweepGroup("phi", "°", 0, [0, 360, 1], [1, 360, 1]);
    oPhiSweep.end.row.title = "360 wraps to 0° (full circle)";
    const { row: modelRow, slot: modelSlot } = makeLabelledRow("Model");
    const { seg: modelSeg, btns: modelBtns } = makeSegGroup<TurbulenceModel>(
      [
        ["kOmegaSST", "k-ω SST"],
        ["kEpsilon", "k-ε"],
      ],
      (v) => {
        cfg.turbulenceModel = v;
        modelBtns.forEach((b, k) => b.classList.toggle("active", k === v));
        commit();
      }
    );
    modelSlot.appendChild(modelSeg);
    modelBtns.forEach((b, v) => b.classList.toggle("active", v === cfg.turbulenceModel));
    const iter = sliderRow("Iterations", 100, 3000, 100, "", 0);
    solvingGroup.body.append(
      speed.row,
      oSpeedSweep.toggleRow,
      oSpeedSweep.sub,
      theta.row,
      oThetaSweep.toggleRow,
      oThetaSweep.sub,
      phi.row,
      oPhiSweep.toggleRow,
      oPhiSweep.sub,
      modelRow,
      iter.row
    );
    wireCfgSlider(speed, () => cfg.windSpeed, (v) => {
      cfg.windSpeed = v;
    });
    wireCfgSlider(theta, () => thetaDeg(cfg.windElevation), (v) => {
      cfg.windElevation = thetaDeg(v);
    });
    wireCfgSlider(phi, () => cfg.windAzimuth, (v) => {
      cfg.windAzimuth = v;
    });
    // iterations never change what the preview draws — no live re-render
    wireCfgSlider(iter, () => cfg.iterations, (v) => {
      cfg.iterations = v;
    }, false);
    // The three sweeps: toggle flips `enabled` (shows/hides the End/steps
    // block), the block's sliders edit `end` / `steps` — all on THIS object's
    // config via the immutable `withSweep` (rebinding `cfg`).
    const oSweeps = [oSpeedSweep, oThetaSweep, oPhiSweep];
    const syncSweeps = (): void => {
      for (const g of oSweeps) {
        const s = sweepOf(cfg, g.key);
        g.sub.style.display = s.enabled ? "" : "none";
        g.toggle.classList.toggle("active", s.enabled);
        setSweepGroup(g, s);
      }
    };
    for (const g of oSweeps) {
      g.toggle.addEventListener("click", () => {
        cfg = withSweep(cfg, g.key, { enabled: !sweepOf(cfg, g.key).enabled });
        syncSweeps();
        live();
        commit();
      });
      wireCfgSlider(g.end, () => sweepOf(cfg, g.key).end, (v) => {
        cfg = withSweep(cfg, g.key, { end: v });
      });
      wireCfgSlider(g.steps, () => sweepOf(cfg, g.key).steps, (v) => {
        cfg = withSweep(cfg, g.key, { steps: v });
      });
    }
    syncSweeps();

    syncFlip();
    syncGround();
    syncPerObject = syncGround; // syncConditions re-applies this after its blanket re-enable
    // A section built while its object already has a live/queued job must
    // start locked (the queue changed before the section existed, so no
    // setQueue fired for it).
    applySolveLock();
  }

  // ── SECTION: upload — multi-file .ply drop → group-ply-name naming → batch add ──
  async function submitUpload(baseField: HTMLInputElement, files: File[]): Promise<void> {
    if (files.length === 0) return;
    // The group name is optional: a blank field names the objects from the PLY
    // file names (their stems) instead of falling back to "Object".
    const names = dropNames(
      baseField.value,
      files.map((f) => defaultName(f.name)),
      objects.map((o) => o.name)
    );
    const newIds: string[] = [];
    const rejected: string[] = [];
    for (let i = 0; i < files.length; i++) {
      const file = files[i]!;
      try {
        parseBuildingPly(await file.arrayBuffer());
      } catch {
        rejected.push(file.name);
        continue;
      }
      const id = crypto.randomUUID();
      await objectStore.add({
        id,
        name: names[i]!,
        ply: await file.arrayBuffer(),
        createdAt: Date.now(),
      });
      newIds.push(id);
    }
    if (!active) await refresh();
    const a = requireActive();
    a.project = addObjects(a.project, newIds);
    await persist();
    await refresh();
    cbs.onObjectsChanged?.();
    setStatus(
      rejected.length
        ? `rejected ${rejected.join(", ")} (not a valid PLY)`
        : `added ${newIds.length} object${newIds.length > 1 ? "s" : ""}`
    );
  }

  // ── SECTION: select — the Viewer's object-mode Simulate hand-off (§12) ──
  function applySelect(objectId: string, landing: WorkbenchLanding = "object"): void {
    if (!requireActive().project.objectIds.includes(objectId)) return;
    selectedId = objectId;
    wantScroll = objectId;
    view = landing;
    // landing on SOLVING: the run row's dropdown selects the object too, so
    // the hand-off lands on it (renderSolve's mesh gate still owns the
    // solvable fallback if its mesh went stale)
    if (landing === "solve") solveSelId = objectId;
    render();
  }

  async function resolveSelect(objectId: string, landing: WorkbenchLanding = "object"): Promise<void> {
    if (requireActive().project.objectIds.includes(objectId)) {
      applySelect(objectId, landing);
      return;
    }
    const records = await workbenchStore.list();
    for (const r of records) {
      if (active?.record?.id === r.id) continue;
      const p = projectOfRecord(r);
      if (p?.objectIds.includes(objectId)) {
        await loadFlow(r);
        applySelect(objectId, landing);
        return;
      }
    }
    const o = objects.find((x) => x.id === objectId);
    setStatus(o ? `"${o.name}" is not in this workbench` : "object not found");
  }

  // ── SECTION: view routing — navTo / setView / render (the internal router) ──
  /** User navigation between the three views (an overview card or the Back
   *  button): clears the transient status line ("added 1 object") first, so the
   *  previous action's feedback doesn't linger on the view you land on. The
   *  load/save/open messages are set from the header/archive (not here) and are
   *  relative to their own render, so they're unaffected. */
  function navTo(v: View): void {
    status.textContent = "";
    setView(v);
  }

  function setView(v: View): void {
    view = v;
    for (const k of Object.keys(viewBodies) as View[])
      viewBodies[k].style.display = k === v ? "" : "none";
    backBtn.style.display = v === "overview" ? "none" : "";
    if (v === "conditions") {
      preview.resume();
      syncConditions();
      // the walkthrough step is done the moment SETUP is opened (even with all
      // defaults) — persisted so a reload doesn't re-lock SOLVING
      const a = active;
      if (a && !a.project.setupDone) {
        a.project = markSetupDone(a.project);
        persistThenRender();
      }
    } else {
      preview.pause();
      if (v === "object") renderObjectDetail();
      else if (v === "solve") void renderSolve();
      else renderOverview();
    }
  }

  function render(): void {
    setView(view);
    renderArchive();
    syncHeader();
    void checkConfigStale(); // async stamp settle re-syncs the header if it moved
  }

  // ── SECTION: OVERVIEW page — the three-rectangle walkthrough (OBJECTS → SETUP → SOLVING) ──
  function renderOverview(): void {
    overviewBody.replaceChildren();
    const a = active;
    if (!a) {
      overviewBody.appendChild(hint("loading…"));
      newBtn.classList.remove("wb-newpulse");
      return;
    }
    const n = a.project.objectIds.length;
    newBtn.classList.toggle("wb-newpulse", a.record === null && n === 0);
    const g = cardGates(n, a.project.setupDone); // the walkthrough: objects → setup → solving
    const flow = document.createElement("div");
    flow.className = "wb-flow";
    flow.appendChild(
      cardBlock("1", "OBJECTS", `${n} object${n === 1 ? "" : "s"}`, "upload · rename · delete", () =>
        navTo("object")
      , g.objects)
    );
    flow.appendChild(arrow());
    // The sweep line + job count are PER-OBJECT (each object's own BakeConfig):
    // the batch runs the SUM of each object's own speed × θ × φ combinations,
    // so resolving them needs each object's config — rendered asynchronously
    // ("…" first, then filled in).
    // Card 2 = "sweep: off" (no quantity swept on any object) / "sweep: on"
    // (at least one object sweeps something) on the main line, and the
    // per-quantity OBJECT counts on the small sub line (the same small text
    // as card 1's "upload · rename · delete"). The JOB count stays on card 3.
    const sweepLine = n === 0 ? "sweep: off" : "sweep: …";
    const jobLine = n === 0 ? "0 jobs" : "… jobs";
    flow.appendChild(
      cardBlock("2", "SETUP", sweepLine, n === 0 ? "" : "…", () => navTo("conditions"), g.setup)
    );
    flow.appendChild(arrow());
    flow.appendChild(
      cardBlock(
        "3",
        "SOLVING",
        jobLine, // the count only — no "n × m =" formula
        "model · run · convergence per object",
        () => navTo("solve"),
        g.solving
      )
    );
    overviewBody.appendChild(flow);
    if (n === 0) return;
    const token = a.project.objectIds.join(" "); // stale-render guard for the async fill
    void (async () => {
      const objs = a.project.objectIds
        .map((id) => objects.find((o) => o.id === id))
        .filter((o): o is UploadedObject => Boolean(o));
      const cfgs = await Promise.all(
        objs.map(async (o) => {
          try {
            return (await resolvedObjectConfig(o)).config;
          } catch {
            return null; // an unreadable PLY contributes 0 jobs + no sweeps
          }
        })
      );
      if (active !== a || a.project.objectIds.join(" ") !== token) return; // superseded
      const jobs = cfgs.reduce((sum, c) => sum + (c ? comboCount(c) : 0), 0);
      // card 2's small sub line: the per-quantity object counts
      // ("speed: 1 object · θ: 0 objects · φ: 1 object") — each object counts
      // if ITS OWN sweep for that quantity is on.
      const sweepQtys: { key: SweepKey; label: string }[] = [
        { key: "speed", label: "speed" },
        { key: "theta", label: "θ" },
        { key: "phi", label: "φ" },
      ];
      const sweepCounts = sweepQtys.map(({ key, label }) => {
        const c = cfgs.filter((cfg) => cfg && sweepOf(cfg, key).enabled).length;
        return { c, text: `${label}: ${c} object${c === 1 ? "" : "s"}` };
      });
      const metas = flow.querySelectorAll(".wb-cardmeta");
      const cardSubs = flow.querySelectorAll(".wb-cardsub");
      metas[1]!.textContent = sweepCounts.some(({ c }) => c > 0) ? "sweep: on" : "sweep: off";
      // card 2's sub is the 2nd `.wb-cardsub` (card 1's is the static
      // "upload · rename · delete"); it exists because we render "…" first
      cardSubs[1]!.textContent = sweepCounts.map(({ text }) => text).join(" · ");
      metas[2]!.textContent = `${jobs} job${jobs === 1 ? "" : "s"}`;
    })();
  }

  function arrow(): HTMLElement {
    const a = document.createElement("div");
    a.className = "wb-arrow";
    a.textContent = "→";
    return a;
  }

  // ── SECTION: OBJECTS page — the full-screen grid of object cards ──
  function renderObjectDetail(): void {
    objectBody.replaceChildren();
    const addRow = document.createElement("div");
    addRow.className = "wb-addrow wb-objadd";
    const baseField = document.createElement("input");
    baseField.type = "text";
    baseField.maxLength = MAX_NAME_LEN;
    baseField.className = "upload-name wb-basefield";
    baseField.placeholder = "group name (optional — blank = the file names)";
    const picker = document.createElement("input");
    picker.type = "file";
    picker.accept = ".ply";
    picker.multiple = true;
    picker.className = "upload-file";
    picker.addEventListener("change", () => {
      const files = Array.from(picker.files ?? []);
      picker.value = "";
      void submitUpload(baseField, files);
    });
    addRow.append(baseField, picker);
    objectBody.appendChild(addRow);

    const a = active;
    if (!a) {
      objectBody.appendChild(hint("loading…"));
      return;
    }
    const liveIds = a.project.objectIds.filter((id) => objects.some((o) => o.id === id));
    if (liveIds.length === 0) {
      objectBody.appendChild(hint("drop .ply files above to add objects"));
      return;
    }
    const grid = document.createElement("div");
    grid.className = "wb-objgrid";
    for (const id of a.project.objectIds) {
      const o = objects.find((x) => x.id === id);
      if (o) grid.appendChild(objectCard(o));
    }
    objectBody.appendChild(grid);
    wantScroll = null;
  }

  function objectCard(o: UploadedObject): HTMLElement {
    const card = document.createElement("div");
    card.className = "wb-objcard" + (selectedId === o.id ? " selected" : "");
    card.dataset.objectId = o.id;

    const thumb = document.createElement("img");
    thumb.className = "wb-thumb wb-thumb-lg";
    thumb.alt = o.name;
    thumb.style.visibility = "hidden";
    void thumbFor(o).then((url) => {
      if (url) {
        thumb.src = url;
        thumb.style.visibility = "visible";
      }
    });

    const line = document.createElement("div");
    line.className = "wb-objline";
    const nameHost = document.createElement("span");
    nameHost.className = "wb-objname";
    nameHost.textContent = o.name;
    nameHost.title = "double-click to rename";
    nameHost.addEventListener("dblclick", () => renameObjectFlow(o, nameHost));
    const acts = document.createElement("span");
    acts.className = "wb-objacts";
    const del = iconBtn("✕", `delete ${o.name}`);
    del.addEventListener("click", () => void deleteObjectFlow(o));
    acts.append(del);
    line.append(nameHost, acts);

    card.append(thumb, line);
    if (wantScroll === o.id) {
      setTimeout(() => card.scrollIntoView({ block: "center" }), 0);
    }
    return card;
  }

  // ── SECTION: SOLVING page — row models, badges, status text, the big plot (SOLVING-REQUIREMENTS.md) ──
  // The run engine: the pure queue (ui/workbenchQueue) serializes the batch
  // over the one-active-job server. runOne POSTs the next job and opens its
  // SSE stream; the stream's events fold into the queue + the job's
  // SolveUiState. A failed job (server error, unsupported config, lost
  // stream) vacates the slot and the batch moves on (§4.14). The scene owns
  // the network; the queue never changes across a mock/real solver swap.

  /** The SOLVING dropdown's object — the selected one, or the first object. */
  function solveSelectedId(): string | null {
    const a = active;
    if (!a) return null;
    if (solveSelId && a.project.objectIds.includes(solveSelId)) return solveSelId;
    return a.project.objectIds[0] ?? null;
  }

  /** True while a run is in flight — Solve / Solve all are disabled then
   *  (the server allows one active job anyway; §4.13). */
  function runInProgress(): boolean {
    return queue.pending.length > 0 || (queue.activeSpec !== null && !isActiveTerminal(queue));
  }

  /** The mesh-side stage — the solver hasn't started iterating, so there's no
   *  iteration total yet: the progress fills slide instead of sitting at 0%
   *  (row + header chip). "reusing" (a cached-mesh copy, Phase 7 S4) is
   *  mesh-side too — also no iteration total. One test, used by all three
   *  progress surfaces. */
  function isMeshing(st: SolveUiState): boolean {
    return st.phase === "running" && (st.stage === "meshing" || st.stage === "reusing");
  }

  /** The jobId bound to a combo (a live run's row), or null. */
  function jobIdForCombo(k: string): string | null {
    for (const [jobId, s] of queue.specs) if (comboKey(s) === k) return jobId;
    return null;
  }

  /** True while a job for this combo is still in flight — pending (unbound),
   *  bound with no state yet, or bound/active with a non-terminal phase. A
   *  result deleted now would just be RESURRECTED by `persistSolvedJob`'s
   *  completion upsert, so the row's Delete hides for as long as this holds.
   *  A TERMINAL job (done/failed — incl. the run's last job, which keeps its
   *  slot) is over: it can't write the record back, so it doesn't block. */
  function comboInFlight(k: string): boolean {
    for (const s of queue.pending) if (comboKey(s) === k) return true;
    for (const [jobId, s] of queue.specs) {
      if (comboKey(s) !== k) continue;
      const st = queue.results.get(jobId);
      if (!st || !isTerminalPhase(st.phase)) return true;
    }
    return false;
  }

  /** One SOLVING row: a job of the selected object — a live (this run) state
   *  and/or the object's stored record for the same combo. */
  interface SolveRowModel {
    key: string;
    spec: JobSpec; // the label: object · speed · θ · φ · fluid
    live: SolveUiState | null; // this run's state (null for stored-only rows)
    active: boolean; // the running slot — the row is highlighted
    record: SolvedJob | null; // the stored finished job (the View source)
  }

  /** The selected object's job rows, newest activity first: the active job,
   *  its queued jobs, the run's other finished jobs, then stored records from
   *  earlier runs (a live row supersedes the stored record of the same combo). */
  function solveRows(a: Active): SolveRowModel[] {
    const sel = solveSelectedId();
    if (!sel) return [];
    const rows: SolveRowModel[] = [];
    const seen = new Set<string>();
    const recordFor = (k: string) =>
      a.project.results.find((r) => comboKey(r) === k) ?? null;
    const push = (spec: JobSpec, live: SolveUiState | null, active: boolean): void => {
      const k = comboKey(spec);
      if (seen.has(k)) return;
      seen.add(k);
      rows.push({ key: k, spec, live, active, record: recordFor(k) });
    };
    if (queue.activeSpec && queue.activeSpec.objectId === sel) {
      push(
        queue.activeSpec,
        queue.activeJobId ? queue.results.get(queue.activeJobId) ?? null : null,
        true
      );
    }
    for (const s of queue.pending) if (s.objectId === sel) push(s, null, false);
    for (const [jobId, s] of queue.specs)
      if (s.objectId === sel && jobId !== queue.activeJobId)
        push(s, queue.results.get(jobId) ?? null, false);
    for (const r of a.project.results
      .filter((x) => x.objectId === sel)
      .sort((x, y) => x.at - y.at)) {
      const k = comboKey(r);
      if (seen.has(k)) continue;
      seen.add(k);
      rows.push({
        key: k,
        spec: {
          objectId: r.objectId,
          objectName: objects.find((o) => o.id === r.objectId)?.name ?? r.objectId,
          speed: r.speed,
          thetaDeg: r.thetaDeg,
          phiDeg: r.phiDeg,
          fluid: r.fluid,
        },
        live: null,
        active: false,
        record: r,
      });
    }
    return rows;
  }

  /** The badge for a LIVE job, from its SolveUiState alone — shared by the
   *  row render and the per-event `updateSolveLive` (so the badge flips
   *  starting → running → done without a full re-render). */
  function liveBadgeText(st: SolveUiState, active: boolean): { text: string; cls: string } {
    switch (st.phase) {
      case "running":
        return { text: "running", cls: "running" };
      case "done":
        return { text: "done ✓", cls: "done" };
      case "failed":
        // a user-terminated job reads "terminated", not "failed" (the status
        // line carries the classifier's "terminated by user" + its hint)
        return st.error === TERMINATED_ERROR
          ? { text: "terminated", cls: "terminated" }
          : { text: "failed", cls: "failed" };
      default:
        return { text: active ? "starting" : "queued", cls: "idle" };
    }
  }

  function rowBadge(m: SolveRowModel): { text: string; cls: string } {
    if (m.live) return liveBadgeText(m.live, m.active);
    if (m.record)
      return m.record.status === "done"
        ? { text: "done ✓", cls: "done" }
        : { text: "failed", cls: "failed" };
    return { text: "queued", cls: "queued" };
  }

  const cdText = (cd: number | null): string => (cd !== null ? ` · Cd ${cd.toFixed(3)}` : "");

  /** The stage word the status line shows — the raw value is the SSE contract
   *  ("reusing"), the label says what is happening ("reusing mesh"). */
  const stageLabel = (stage: string | null): string =>
    stage === "reusing" ? "reusing mesh" : (stage ?? "starting");

  /** The status line for a LIVE job, from its SolveUiState alone — shared by
   *  the row render and the per-event `updateSolveLive`. */
  function liveStatusText(st: SolveUiState, active: boolean): string {
    switch (st.phase) {
      case "running":
        return `${stageLabel(st.stage)} — iter ${st.iter}/${st.iters}${cdText(st.cd)}`;
      case "done":
        return `done${cdText(st.cd)}`;
      case "failed":
        // classified, not raw — "exited on signal 8 (Floating point
        // exception)" becomes an actionable line (failure.ts §8)
        return classifySolveFailure(st.stage, st.error).summary;
      default:
        return active ? "waiting for the solver" : "queued";
    }
  }

  function rowStatusText(m: SolveRowModel): string {
    if (m.live) return liveStatusText(m.live, m.active);
    if (m.record)
      return m.record.status === "done"
        ? `done${cdText(m.record.cd)}`
        : classifySolveFailure(m.record.stage ?? null, m.record.error).summary;
    return "queued";
  }

  function solveRowEl(m: SolveRowModel): HTMLElement {
    const row = document.createElement("div");
    row.className = "wb-solverow" + (m.active ? " active" : "");
    row.title = "click to show this job's convergence";

    const head = document.createElement("div");
    head.className = "wb-jobhead";
    const name = document.createElement("span");
    name.className = "wb-jobname";
    name.textContent = `${m.spec.objectName} · ${m.spec.speed} m/s · θ ${m.spec.thetaDeg}° · φ ${m.spec.phiDeg}° · ${fluidLabel(m.spec.fluid)}`;
    const badge = document.createElement("span");
    const { text, cls } = rowBadge(m);
    badge.className = `wb-jobbadge ${cls}`;
    badge.textContent = text;
    head.append(name, badge);
    row.appendChild(head);

    // The row's action row (View + Delete) — ONE horizontal row at the
    // BOTTOM of the job row (appended last, under the status line): View in
    // the bottom-LEFT corner, Delete in the bottom-RIGHT corner (`.wb-jobdel`'s
    // `margin-left: auto` pushes it to the far end — so a Delete-only row,
    // a failed stored result with no View, still lands Delete right)
    // (user, 2026-11-14). Appended to the job row only when it holds a
    // button — an empty flex row would still earn the column's 0.35rem
    // gap on each side.
    const endActs = document.createElement("div");
    endActs.className = "wb-jobacts";

    // The row's Delete (2026-11-14): drop this combo's stored result(s) from
    // the workbench. A `window.confirm` popup guards it first — deleting is
    // the user's call, never a misclick. Shown whenever a stored record
    // exists and NO job for the same combo is still in flight (queued or
    // live — `comboInFlight`): a running/queued job is Terminate's territory,
    // and its own completion upsert (`persistSolvedJob`) would resurrect a
    // deleted result, contradicting the "can't be undone" warning.
    if (m.record && !comboInFlight(m.key)) {
      const del = actionBtn("Delete");
      del.classList.add("wb-jobdel");
      del.title = "delete this job's stored result from the workbench";
      del.addEventListener("click", (e) => {
        e.stopPropagation(); // not a plot selection
        if (
          !window.confirm(
            `Delete this result?\n\n${m.spec.objectName} · ${m.spec.speed} m/s · θ ${m.spec.thetaDeg}° · φ ${m.spec.phiDeg}° · ${fluidLabel(m.spec.fluid)}\n\nThe stored result (and its convergence history) is removed from this workbench — it leaves SOLVING and the Gallery, and the next .wcc save no longer embeds its field. A copy of the field stays in this machine's local cache (deleting here can't reach it). This can't be undone.`
          )
        )
          return;
        del.disabled = true; // the re-render replaces the row
        const a = active; // the row rendered from it, so it's set — TS just can't see that
        if (!a) return;
        a.project = removeResults(a.project, m.key);
        // The result's field bytes are session state it owned — release them
        // too, so a deleted result doesn't hold ~10–30 MB resident (and a
        // file-workbench re-open can't re-serve the stale entry).
        forgetEmbeddedField(m.key);
        FIELD_EMBED_CACHE.delete(m.key);
        persistThenRender();
      });
      endActs.appendChild(del);
    }

    const st = document.createElement("div");
    const failed = m.live ? m.live.phase === "failed" : m.record?.status === "failed";
    // a user-terminated row keeps the failed ACTIONABLE block (hint + Re-run)
    // but not the alarm red — an intentional stop, like its amber badge
    const terminated = m.live?.error === TERMINATED_ERROR;
    st.className = "wb-jobstatus" + (failed && !terminated ? " fail" : "");
    st.textContent = rowStatusText(m);
    row.appendChild(st);

    // A FAILED job (live, or restored from the workbench after a reload) gets
    // the actionable treatment (SOLVING §8): the status line above is the
    // classifier's summary, here come its hint, the raw log (when the summary
    // compressed something away), and the two escapes — Re-run as-is (it
    // re-resolves the CURRENT setup, so a SETUP fix is picked up) or jump to
    // SETUP with this object's Mesh section open.
    if (failed) {
      const err = m.live ? (m.live.error ?? null) : (m.record?.error ?? null);
      const cls = classifySolveFailure(
        m.live ? (m.live.stage ?? null) : (m.record?.stage ?? null),
        err
      );
      const hint = document.createElement("div");
      hint.className = "wb-jobhint";
      hint.textContent = cls.hint;
      row.appendChild(hint);
      if (err && err !== cls.summary) {
        const log = document.createElement("details");
        log.className = "wb-joblog";
        const sum = document.createElement("summary");
        sum.textContent = "raw log";
        const pre = document.createElement("pre");
        pre.textContent = err;
        log.append(sum, pre);
        row.appendChild(log);
      }
      const acts = document.createElement("div");
      acts.className = "wb-jobacts";
      const rerun = actionBtn("Re-run");
      rerun.title = "run this job again, with its CURRENT setup";
      rerun.disabled = runInProgress();
      rerun.addEventListener("click", (e) => {
        e.stopPropagation(); // not a plot selection
        // an explicit Re-run is intent to replace — it never honors Skip solved
        void runSpecsList([m.spec], false);
      });
      const fix = actionBtn("Fix in SETUP");
      fix.title = "open SETUP on this object, Mesh section open";
      fix.addEventListener("click", (e) => {
        e.stopPropagation();
        selectedId = m.spec.objectId;
        // the rebuild carries priorOpen across — pre-opening it now means the
        // estimate readout is visible the moment SETUP lands. When the section
        // isn't built yet (first SETUP visit after a reload), there is no
        // detail to open — record the intent and let the lazy build apply it.
        const meshDet = perObjHost.querySelector<HTMLDetailsElement>('details[data-id="perobj-mesh"]');
        if (meshDet) meshDet.open = true;
        else pendingOpen = { objectId: m.spec.objectId, section: "perobj-mesh" };
        setView("conditions");
        syncObjectSelect();
        ensurePerObjectSection();
        void refreshPreview();
      });
      acts.append(rerun, fix);
      row.appendChild(acts);
    }

    // The ACTIVE (running-slot) row keeps live handles so `updateSolveLive`
    // can drive its badge / status / progress bar on every SSE event — from
    // the "starting" phase onward (before the first `iter` event lands).
    if (m.active) {
      liveBadge = badge;
      liveStatus = st;
      if (m.live) {
        const bar = document.createElement("div");
        bar.className = "solve-progress";
        const fill = document.createElement("div");
        const meshing = isMeshing(m.live);
        if (meshing) {
          fill.className = "solve-progress-fill meshing"; // the slide (no total)
        } else {
          fill.className = "solve-progress-fill";
          fill.style.width =
            m.live.iters > 0 ? `${Math.min(100, (m.live.iter / m.live.iters) * 100)}%` : "0%";
        }
        bar.appendChild(fill);
        row.appendChild(bar);
        liveFill = fill;
      }
      // The user's Terminate (S4c) — per job, on the row that owns the
      // server's one active slot (queue.activeJobId; an unbound active slot
      // hasn't POSTed yet, so it has nothing to kill). The server kills the
      // whole process tree and fails the job with the golden string — the row
      // then updates through the NORMAL `failed` event path (the "terminated"
      // badge, the hint, and no .wcc record: persistSolvedJob skips it).
      // only while the job is still live — a terminal active row (the last job
      // keeps its slot for the rows + end status) has nothing left to kill
      if (queue.activeJobId && m.live && !isTerminalPhase(m.live.phase)) {
        const term = actionBtn("Terminate");
        term.classList.add("wb-jobterm");
        term.title = "stop this job — all progress is discarded, no data is saved";
        term.addEventListener("click", (e) => {
          e.stopPropagation(); // not a plot selection
          if (
            !window.confirm(
              "Terminate this solve?\n\nAll progress is discarded and NO data is saved — no result, no cached mesh. Re-run starts the job over from scratch."
            )
          )
            return;
          term.disabled = true; // the failed event re-renders the row
          void fetch(`/api/jobs/${queue.activeJobId}/terminate`, { method: "POST" }).catch(
            () => {} // a dead server just never sends the failed event; the
            // stream's give-up path fails the row honestly
          );
        });
        row.appendChild(term);
      }
    }
    // the done row's View (open that job's actual solved field) — the key
    // pins the exact config that was solved (§5.18). A FAILED live job whose
    // combo has a stored done keeps that View too (§7.4: the failed re-solve
    // kept the stored result, so it stays reachable without a reload).
    const key = m.live?.key ?? m.record?.resultKey ?? null;
    const viewDone = m.live
      ? m.live.phase === "done" ||
        (m.live.phase === "failed" && m.record?.status === "done")
      : m.record?.status === "done";
    if (key && viewDone) {
      const v = actionBtn("View");
      v.classList.add("wb-jobview");
      v.title = "open this job's solved field in the Viewer";
      v.addEventListener("click", (e) => {
        e.stopPropagation(); // not a plot selection
        cbs.onViewResult?.(m.spec.objectId, key);
      });
      // View lands LEFT of Delete (Delete's `margin-left: auto` takes the
      // right end) — the destructive action stays last
      endActs.prepend(v);
    }
    // the bottom action row (View bottom-left, Delete bottom-right) —
    // appended last iff it holds a button
    if (endActs.childElementCount > 0) row.appendChild(endActs);

    row.addEventListener("click", () => {
      // the clicked row's combo routes plotJobState: a live job for it (this
      // run), else — after a reload / workbench switch, when no live job
      // exists — its stored record's persisted series (SOLVING §3.9a)
      plotCombo = m.key;
      plotJobId = jobIdForCombo(m.key);
      void renderSolve();
    });
    return row;
  }

  /** The honest batch line (§3.10): this run's counts while/after a run, the
   *  stored state when idle. */
  function solveSummaryText(a: Active): string {
    if (queue.pending.length > 0 || queue.specs.size > 0) {
      const s = batchSummary(queue);
      const total = s.done + s.failed + s.running + queue.pending.length;
      const inFlight = queue.activeSpec !== null && !isActiveTerminal(queue);
      return (
        `${s.done} of ${total} done · ${s.failed} failed` +
        (inFlight && queue.activeSpec ? ` · running ${queue.activeSpec.objectName}…` : "")
      );
    }
    const done = a.project.results.filter((r) => r.status === "done").length;
    const failed = a.project.results.filter((r) => r.status === "failed").length;
    return a.project.results.length === 0
      ? "no finished jobs yet"
      : `${done} done · ${failed} failed`;
  }

  /** A stored record as a plot-ready state (SOLVING-REQUIREMENTS §3.9a):
   *  after a reload / workbench switch the in-memory points are gone, so the
   *  plot draws the record's persisted `series` instead. `iters` = the last
   *  stored iter — only the plot + PNG read this state (they plot points,
   *  they do not draw a progress bar from it). */
  function stateFromRecord(rec: SolvedJob): SolveUiState {
    const last = rec.series?.[rec.series.length - 1];
    return {
      phase: rec.status,
      iters: last?.iter ?? 0,
      iter: last?.iter ?? 0,
      stage: null,
      points: rec.series ?? [],
      cd: rec.cd,
      error: rec.error,
      key: rec.resultKey ?? undefined,
      meshProgress: null, // a stored record has no live mesh sub-step
    };
  }

  /** Which job the big plot shows — validate/choose `plotJobId`, then its
   *  SolveUiState. A LIVE job (this run's queue) wins for an EMPTY selection:
   *  the running job is the default, a row click picks another job of the
   *  run. An explicit click on a row whose combo has NO live job goes to the
   *  stored path — the generic live fallbacks are guarded by `!plotCombo`,
   *  so after a run finishes in-session the clicked stored row's persisted
   *  `series` is drawn, not the run's terminal job. Otherwise, when the
   *  selected object has NO live job at all (a reload / workbench switch
   *  cleared the in-memory points), a stored record with a persisted `series`
   *  draws its convergence (SOLVING-REQUIREMENTS §3.9a) — the clicked row's
   *  combo, else the object's newest finished one. Null → the canvas shows
   *  "no data yet". A click on a stored row whose combo never iterated (no
   *  series) shows the phase-specific empty label ("no convergence data
   *  recorded for this result" / "(job failed)") rather than falling back to
   *  another job's plot. */
  function plotJobState(): SolveUiState | null {
    const sel = solveSelectedId();
    if (plotJobId) {
      const s = queue.specs.get(plotJobId);
      if (!s || s.objectId !== sel) plotJobId = null;
    }
    if (!plotJobId && plotCombo) {
      plotJobId = jobIdForCombo(plotCombo); // the clicked row's live job, if any
    }
    // The generic live fallbacks only fill an EMPTY selection — an explicit
    // row click (plotCombo set) whose combo has no live job must fall to the
    // stored-record path below, not be hijacked by the run's terminal job
    // (which keeps its active slot after the batch drains, §4 drainQueue).
    if (!plotJobId && !plotCombo && queue.activeJobId) {
      const s = queue.specs.get(queue.activeJobId);
      if (s && s.objectId === sel) plotJobId = queue.activeJobId;
    }
    if (!plotJobId && !plotCombo && sel) {
      for (const [jobId, s] of queue.specs)
        if (s.objectId === sel) {
          plotJobId = jobId;
          break;
        }
    }
    if (plotJobId) {
      plotRecord = null; // the plot shows live data
      return queue.results.get(plotJobId) ?? null;
    }
    // no live job for this object — a stored record (SOLVING §3.9a): the
    // clicked row's combo first (an explicit click gets even a no-series
    // record — its plot honestly shows the phase-specific "no convergence
    // data recorded for this result" rather than the generic "no data yet"),
    // else the newest one WITH a persisted series (the no-click fallback never
    // shows an empty plot over a no-data record).
    const a = active;
    if (a && sel) {
      const rec = plotCombo
        ? a.project.results.find((r) => r.objectId === sel && comboKey(r) === plotCombo)
        : a.project.results
            .filter((r) => r.objectId === sel && (r.series?.length ?? 0) > 0)
            .sort((x, y) => y.at - x.at)[0];
      if (rec) {
        plotRecord = rec;
        return stateFromRecord(rec);
      }
    }
    plotRecord = null;
    return null;
  }

  // ── § renderSolve — the run row (object select + Solve / Solve all / Skip) + the big plot + job rows ──
  // Race token: renderSolve is ASYNC (the mesh gate below does IDB reads + PLY
  // parses), so two overlapping renders must not interleave on the DOM — a
  // newer render voids a stale one in flight.
  let solveRenderGen = 0;

  async function renderSolve(): Promise<void> {
    const gen = ++solveRenderGen;
    const a = active;
    const ids = a?.project.objectIds ?? [];
    // The mesh gate (SOLVING-REQUIREMENTS item 53): an object is SOLVABLE only
    // while it has a built mesh that still matches its current setup — the
    // SAME seam SETUP's "not built" status uses (`meshMatchesConfig`), so the
    // two can't drift. No mesh, or a stale mesh (a Background/Wake/Surface/
    // Domain/Scale edit invalidated it), → the object is NOT in the dropdown
    // and no Solve can reach it. The client offers only objects whose stored
    // mesh matches, so a UI solve is the server's `--mesh-from` reuse (the
    // server re-meshes itself only if its own cache volume lost the key — the
    // backstop the user never sees). The PLY parse only happens for objects
    // that HAVE a mesh record.
    const flags =
      ids.length > 0
        ? await Promise.all(
            ids.map(async (id) => {
              const o = objects.find((x) => x.id === id);
              const built = o ? await meshStore.get(id).catch(() => undefined) : undefined;
              if (!o || !built) return false;
              try {
                return meshMatchesConfig(built.builtFor, (await resolvedObjectConfig(o)).config);
              } catch {
                return false; // unreadable PLY — a solve couldn't read it either
              }
            })
          )
        : null;
    if (gen !== solveRenderGen) return; // a newer render owns the DOM now

    solveBody.replaceChildren();
    plotCanvas = null;
    pngBtn = null;
    liveFill = null;
    liveStatus = null;
    liveBadge = null;
    if (!a) {
      solveBody.appendChild(hint("loading…"));
      return;
    }
    if (ids.length === 0) {
      solveBody.appendChild(hint("no objects — add some in OBJECTS first"));
      return;
    }
    // past both guards: `a` is non-null and `ids` non-empty, so `flags` is the
    // computed array — no nullability left to assert
    const solvable = new Set(ids.filter((_, i) => flags?.[i] ?? false));

    // the run row: the object <select> (SETUP's shared skin) + Solve / Solve all
    const bar = document.createElement("div");
    bar.className = "wb-runrow";
    const selEl = document.createElement("select");
    if (solvable.size === 0) {
      // the locked state (item 53): nothing is solvable — the select carries
      // no options, the controls below disable, the note says where to go. The
      // selection is kept as-is so the object's PAST rows/results stay shown.
      selEl.disabled = true;
      const none = document.createElement("option");
      none.textContent = "— no object has a matching mesh —";
      selEl.appendChild(none);
    } else {
      // the selection follows the gate: a now-excluded selection (its mesh was
      // deleted or went stale) falls back to the first solvable object
      const sel0 = solveSelectedId();
      if (!sel0 || !solvable.has(sel0))
        solveSelId = ids.find((id) => solvable.has(id)) ?? null;
      const sel = solveSelectedId();
      for (const id of ids) {
        if (!solvable.has(id)) continue; // the gate: only solvable objects
        const o = objects.find((x) => x.id === id);
        if (!o) continue;
        const opt = document.createElement("option");
        opt.value = o.id;
        opt.textContent = o.name;
        if (id === sel) opt.selected = true;
        selEl.appendChild(opt);
      }
    }
    selEl.addEventListener("change", () => {
      solveSelId = selEl.value || null;
      plotJobId = null; // the plot follows the new selection's jobs
      plotCombo = null;
      plotRecord = null;
      void renderSolve();
    });
    const solveBtn = actionBtn("Solve individual");
    solveBtn.title = "run the selected object's jobs (its full speed × θ × φ sweep)";
    // "Skip solved" — a state toggle (the .tgl skin, UI-GUIDE §3b) in the run
    // row: when on, a run keeps the stored value of any already-solved combo
    // instead of warning (SOLVING §4.15). Session-only — resets on reload.
    const skipBtn = document.createElement("button");
    skipBtn.type = "button";
    // the inline width is the .wb-runrow .tgl descendant rule (index.html), not
    // a class on the button — so the class list is just the shared .tgl skin.
    skipBtn.className = "tgl" + (skipSolved ? " active" : "");
    skipBtn.textContent = "Skip solved";
    skipBtn.title =
      "on: keep the stored value of already-solved jobs and run only the rest (no warning); off: ask before re-solving";
    skipBtn.addEventListener("click", () => {
      skipSolved = !skipSolved;
      skipBtn.classList.toggle("active", skipSolved);
    });
    const solveAllBtn = actionBtn("Solve all objects");
    solveAllBtn.title = "run every object's jobs in this workbench";
    // the mesh gate (item 53): Solve needs a selected object that is solvable;
    // Solve-all needs at least one solvable object (it runs the solvable ones).
    const busy = runInProgress();
    const noneSolvable = solvable.size === 0;
    const selNow = solveSelectedId();
    solveBtn.disabled = busy || noneSolvable || !solvable.has(selNow ?? "");
    solveAllBtn.disabled = busy || noneSolvable;
    // save the currently shown plot as a PNG — the canvas is DPR-scaled, so
    // the export is sharp. Disabled while the plot has no data ("no data
    // yet" is not worth a file). (⤓ prefix, as the original "⤓ PNG" label.)
    pngBtn = actionBtn("⤓ Save convergence plot");
    pngBtn.title = "save this plot as a PNG image";
    const pngSt = plotJobState();
    pngBtn.disabled = pngSt === null || pngSt.points.length === 0;
    pngBtn.addEventListener("click", () => {
      const st = plotJobState();
      if (!plotCanvas || !st || st.points.length === 0) return;
      const labelOf = (name: string, sp: number, th: number, ph: number) =>
        `convergence-${name}-${sp}m-θ${th}-φ${ph}`;
      const spec = plotJobId ? queue.specs.get(plotJobId) : undefined;
      const rec = plotRecord;
      // a stored-row plot (§3.9a) has no live spec — the label from the record
      const base = spec
        ? labelOf(spec.objectName, spec.speed, spec.thetaDeg, spec.phiDeg)
        : rec
          ? labelOf(
              objects.find((o) => o.id === rec.objectId)?.name ?? rec.objectId,
              rec.speed,
              rec.thetaDeg,
              rec.phiDeg
            )
          : "convergence";
      plotCanvas.toBlob((b) => {
        if (!b) return;
        const url = URL.createObjectURL(b);
        const l = document.createElement("a");
        l.href = url;
        l.download = `${base}.png`;
        l.click();
        URL.revokeObjectURL(url);
      });
    });
    solveBtn.addEventListener("click", () => void startRunFor([solveSelectedId() ?? ""]));
    solveAllBtn.addEventListener("click", () =>
      // the gate: only the solvable ids — excluded objects can't start a solve
      void startRunFor(ids.filter((id) => solvable.has(id)))
    );
    bar.append(selEl, solveBtn, solveAllBtn, skipBtn, pngBtn);
    solveBody.appendChild(bar);
    if (noneSolvable) {
      // the honest note (item 53): say what's missing and where to fix it. The
      // object's PAST rows/results below stay visible (nothing is deleted).
      solveBody.appendChild(
        hint(
          "no object is solvable — build (or rebuild) a mesh in SETUP first: an object appears here only while its built mesh matches its setup"
        )
      );
    }

    const summary = document.createElement("p");
    summary.className = "wb-summary";
    summary.textContent = solveSummaryText(a);
    solveBody.appendChild(summary);

    // one big convergence plot — the selected (or running) job's residuals
    plotCanvas = document.createElement("canvas");
    plotCanvas.className = "wb-jobcanvas wb-bigplot";
    solveBody.appendChild(plotCanvas);
    renderConvergence(plotCanvas, plotJobState() ?? initialSolveState());

    const rows = solveRows(a);
    if (rows.length === 0) solveBody.appendChild(hint("no jobs yet — press Solve"));
    for (const m of rows) solveBody.appendChild(solveRowEl(m));
  }

  /** The light update on each non-terminal SSE event (no DOM rebuild): the
   *  header chip (any view) + the running row's progress + status, and the
   *  plot when it shows that job. */
  function updateSolveLive(): void {
    syncRunChip();
    if (view !== "solve") return;
    const id = queue.activeJobId;
    const st = id ? queue.results.get(id) : undefined;
    if (!st) return;
    if (liveBadge) {
      const b = liveBadgeText(st, true);
      liveBadge.textContent = b.text;
      liveBadge.className = `wb-jobbadge ${b.cls}`;
    }
    if (liveStatus) {
      liveStatus.textContent = liveStatusText(st, true);
      liveStatus.classList.toggle("fail", st.phase === "failed");
    }
    if (liveFill) {
      // meshing has no iteration total — the fill slides instead of sitting
      // at 0% (the .meshing class owns the width, so clear the inline one)
      const meshing = isMeshing(st);
      liveFill.classList.toggle("meshing", meshing);
      if (meshing) liveFill.style.width = "";
      else if (st.iters > 0)
        liveFill.style.width = `${Math.min(100, (st.iter / st.iters) * 100)}%`;
    }
    if (plotCanvas && plotJobId === id) {
      renderConvergence(plotCanvas, st);
      // the plot was empty at render (button disabled) — re-enable the export
      // as soon as the plotted job draws its first point
      if (pngBtn) pngBtn.disabled = st.points.length === 0;
    }
  }

  // ── SECTION: solve run — startRunFor → runSpecsList → drainQueue (batch orchestration) + per-job mesh estimate ──
  /** Expand `ids` into their job specs (each object's own sweeps) and run them. */
  async function startRunFor(ids: string[]): Promise<void> {
    const a = active;
    if (!a || runInProgress()) return;
    const specs: JobSpec[] = [];
    for (const id of ids) {
      const o = objects.find((x) => x.id === id);
      if (!o) continue;
      let cfg: BakeConfig;
      try {
        cfg = (await resolvedObjectConfig(o)).config;
      } catch {
        continue; // an unreadable PLY contributes no jobs (the overview card agrees)
      }
      specs.push(...batchJobs([{ id: o.id, name: o.name, cfg }]));
    }
    if (specs.length === 0) {
      setStatus("no solvable objects");
      return;
    }
    await runSpecsList(specs, skipSolved);
  }

  /** Enqueue + run a list of specs to completion — the run tail, shared by
   *  Solve / Solve all (via startRunFor) and a single failed row's Re-run.
   *  `skip` mirrors the "Skip solved" toggle: when true, a job whose combo
   *  (object, speed, θ, φ, fluid) already has a DONE result is DROPPED
   *  silently (keep the stored value, run the rest) instead of warning.
   *  Otherwise the supersede path warns before running (§4.15; a Re-run of a
   *  failed job that kept a stored done hits the same warning, which is
   *  right: that re-run would replace the value) — which is why Re-run passes
   *  `skip=false`: an explicit re-run is intent to replace, not to skip. The
   *  combo identity is speed/θ/φ + the fluid phase: mesh / domain / iteration
   *  differences are irrelevant, but a different ρ/μ is a different combo (a
   *  water solve of a solved wind gets no warning — it replaces nothing) (and
   *  a stored FAILED record is not a solved value — a retry of a failed job
   *  asks nothing). With the warning on: OK = run everything (replace the
   *  listed values); Cancel = keep the listed values, run the rest. */
  async function runSpecsList(specs: JobSpec[], skip: boolean): Promise<void> {
    const a = active;
    if (!a || runInProgress()) return;
    const isSupersede = (sp: JobSpec) =>
      a.project.results.some((r) => r.status === "done" && comboKey(r) === comboKey(sp));
    let runSpecs = specs;
    const supersede = specs.filter(isSupersede);
    if (supersede.length > 0) {
      const list = supersede
        .map(
          (sp) =>
            `  ${sp.objectName} · ${sp.speed} m/s · θ ${sp.thetaDeg}° · φ ${sp.phiDeg}° · ${fluidLabel(sp.fluid)}`
        )
        .join("\n");
      // Keep the stored value (drop the superseded jobs from this run)? Skip mode
      // never warns — it keeps them and runs only the rest. Warning mode asks:
      // OK = replace (run everything); Cancel = keep the stored values (drop the
      // superseded), run the rest. `skip ||` short-circuits, so confirm() is only
      // called when the toggle is off.
      const keepStored =
        skip ||
        !window.confirm(
          `These jobs already have a solved value — re-solving replaces it:\n${list}\n\nOK = run everything (a finished re-solve replaces the listed values; a failed one keeps them)\nCancel = keep the listed values, run the rest`
        );
      if (keepStored) {
        runSpecs = specs.filter((sp) => !isSupersede(sp));
        if (runSpecs.length === 0) {
          if (skip)
            setStatus(
              `all ${specs.length} job(s) already solved — skipped (turn off "Skip solved" to re-run)`
            );
          return;
        }
      }
    }
    plotJobId = null; // a fresh run — the plot follows the first job
    plotCombo = null;
    plotRecord = null;
    // A run owns its OWN queue: start from an empty one so the chip + summary
    // counts reflect THIS run's jobs, not jobs accumulated from earlier runs
    // this session (those already persist in project.results and still show as
    // stored rows). runInProgress() above guarantees no run is in flight, so
    // nothing live is lost — every prior job is terminal + persisted.
    setQueue(enqueue(initialQueue(), runSpecs));
    void renderSolve();
    syncRunChip(); // the header chip appears the moment the run starts
    await drainQueue();
    void renderSolve();
    syncHeader();
  }

  /** Take specs into the active slot one at a time until the queue drains —
   *  the batch loop. Each run seeds a FRESH queue (runSpecsList resets it
   *  before enqueueing), so the active slot is empty on entry and the loop
   *  simply walks `pending` to exhaustion. The drained signal is an EMPTY
   *  `pending`, not "advance left the active spec alone": `advance` only
   *  swaps the active spec when it consumes a pending one, so an empty
   *  pending after the in-flight guard means exactly "nothing left to run"
   *  (the last terminal job keeps its slot for the rows + end status). */
  async function drainQueue(): Promise<void> {
    for (;;) {
      if (queue.activeSpec !== null && !isActiveTerminal(queue)) return; // in flight
      if (queue.pending.length === 0) return; // drained (the terminal job keeps its slot)
      setQueue(advance(queue));
      await runOne(queue.activeSpec!);
    }
  }

  /** The placed-box → estimate input, shared by the SETUP Mesh readout (the
   *  total + the per-zone cell sizes) and the pre-solve cap block (SOLVING §8)
   *  so the numbers can't drift: per-axis domain span = the placed dim + that
   *  face's two clearances. */
  function meshEstimateArgs(
    placed: BBox,
    domain: DomainOffsets,
    surfaceArea: number,
    zones: MeshZones
  ): MeshEstimateInput {
    const w = placed.max[0]! - placed.min[0]!;
    const d = placed.max[1]! - placed.min[1]!;
    const h = placed.max[2]! - placed.min[2]!;
    return {
      dims: [w, d, h],
      domain: [
        w + domain.px + domain.nx,
        d + domain.py + domain.ny,
        h + domain.pz + domain.nz,
      ],
      surfaceArea,
      zones,
    };
  }

  function meshCellsFor(
    placed: BBox,
    domain: DomainOffsets,
    surfaceArea: number,
    zones: MeshZones
  ): number {
    return meshCellBreakdown(meshEstimateArgs(placed, domain, surfaceArea, zones)).total;
  }

  /** Raw PLY area per object id (file units) — a 16-job sweep parses the
   *  mesh once, not once per job. */
  const rawSaMemo = new Map<string, number>();

  /** The pre-solve cell estimate for a job — the number the SETUP Mesh
   *  readout shows and the cap block tests. `null` = the mesh couldn't be
   *  parsed (the server's MAX_CELLS guard is then the decider). `bbox` is the
   *  UN-scaled PLY bbox (resolvedObjectConfig's contract) — the dims are
   *  placed exactly as bakeConfigForJob places them, so the estimate and the
   *  solved case can't drift. */
  function jobMeshEstimate(
    objectId: string,
    cfg: BakeConfig,
    bbox: BBox,
    plyBuf: ArrayBuffer
  ): number | null {
    let raw = rawSaMemo.get(objectId);
    if (raw === undefined) {
      let bm: BuildingMesh;
      try {
        bm = parseBuildingPly(plyBuf);
      } catch {
        return null;
      }
      raw = meshSurfaceArea(bm);
      disposeMesh(bm);
      rawSaMemo.set(objectId, raw);
    }
    // PLACED dims — the raw bbox is in the PLY's own units (mm for a
    // mm-scale file); the domain offsets in cfg.domain are metres off the
    // placed box, so the dims must be placed the same way bakeConfigForJob
    // places them, or a 42 m tower at Scale 0.001 estimates as 42 km.
    const placed = placeFlipped(
      scaleBox(bbox, cfg.scale),
      cfg.flip,
      cfg.floatHeight,
      cfg.ground
    );
    return meshCellsFor(placed, cfg.domain, raw * cfg.scale * cfg.scale, cfg.meshZones);
  }

  /** Run one spec end-to-end: resolve the object, POST it, stream it to a
   *  terminal state. Every failure path vacates the slot via `failLocal`, so
   *  a failed job never stops the batch (§4.14). */
  // ── SECTION: runOne — one job end-to-end: POST + SSE + terminal persistence + the job/solve streams ──
  /** What a 409's busy job is, from THIS workbench's view (S4 busy-report):
   *  its object's name + whether it's THIS workbench's (so the Terminate
   *  affordance beside this text — or its SOLVING row, for solves — reaches
   *  it). Two ways a job is "ours": a solve spec in the queue, or this
   *  workbench's own in-flight SETUP Build Mesh (mesh-only jobs never enter
   *  the queue — `meshJobId` is what lets a 409 recognize one). A job another
   *  workbench/session started has no spec or build here — the client can't
   *  name it, and the honest hint is the wait. */
  function busyJobInfo(jobId: string): { name: string | null; inWorkbench: boolean } {
    if (jobId === meshJobId && meshBuilding) {
      const o = objects.find((x) => x.id === meshBuilding);
      return { name: o?.name ?? null, inWorkbench: true };
    }
    const spec = queue.specs.get(jobId);
    if (!spec) return { name: null, inWorkbench: false };
    const o = objects.find((x) => x.id === spec.objectId);
    return { name: o?.name ?? null, inWorkbench: true };
  }

  async function runOne(spec: JobSpec): Promise<void> {
    // the dropdown follows the run — each object's jobs start on it (§2.6)
    solveSelId = spec.objectId;
    void renderSolve();
    const obj = objects.find((o) => o.id === spec.objectId);
    if (!obj) {
      failLocal(spec, "object not found");
      return;
    }
    let cfg: BakeConfig;
    let bbox: BBox;
    let plyB64: string;
    let plyBuf: ArrayBuffer;
    try {
      const r = await resolvedObjectConfig(obj);
      cfg = r.config;
      bbox = r.bbox;
      const stored = await objectStore.get(obj.id);
      if (!stored) throw new Error("object not found");
      plyBuf = stored.ply;
      plyB64 = plyBytesToBase64(stored.ply);
    } catch (e) {
      failLocal(spec, (e as Error).message || "object unreadable");
      return;
    }
    // the mesh-gate backstop (item 53): the dropdown only OFFERS solvable
    // objects, but the render→click window can race a mesh delete (S4
    // invalidation) or a config edit — re-check the SAME predicate that gated
    // the object instead of letting the server decide mid-queue.
    if (!meshMatchesConfig((await meshStore.get(obj.id).catch(() => undefined))?.builtFor, cfg)) {
      failLocal(spec, "no matching mesh — build (or rebuild) it in SETUP first");
      return;
    }
    // the job's exact config — its own sweep point folded into its own setup
    const jobCfg = bakeConfigForJob(spec, cfg, bbox);
    const reason = unsupportedSolveReason(jobCfg);
    if (reason) {
      failLocal(spec, reason); // honest block, never a silent clamp
      return;
    }
    // Pre-solve cap block (SOLVING §8): the SAME estimate the SETUP Mesh
    // readout shows — refuse here, in seconds, rather than after minutes of
    // meshing (the server's MAX_CELLS guard stays as the backstop). A null
    // estimate (unreadable mesh) passes — the server decides.
    const est = jobMeshEstimate(obj.id, jobCfg, bbox, plyBuf);
    if (est !== null && est > MAX_MESH_CELLS) {
      failLocal(
        spec,
        `estimated mesh ~${est.toLocaleString("en-US")} cells exceeds the solver cap ${MAX_MESH_CELLS.toLocaleString("en-US")} — enlarge the Background cell size, shrink the Domain, or reduce the Scale in SETUP`
      );
      return;
    }
    try {
      const res = await fetch("/api/jobs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ply: plyB64, config: jobCfg }),
      });
      if (!res.ok) {
        const j = (await res.json().catch(() => null)) as JobErrorBody | null;
        if (res.status === 409 && j?.active) {
          // S4 busy-report: name the slot holder (the SAME seam the SETUP mesh
          // status uses) + the unblock hint for THIS workbench.
          const { name, inWorkbench } = busyJobInfo(j.active.jobId);
          failLocal(
            spec,
            `a job is already running — ${busyJobText(j.active, name, inWorkbench)}`
          );
        } else {
          failLocal(spec, j?.error ?? `server error ${res.status}`);
        }
        return;
      }
      const { jobId } = (await res.json()) as { jobId: string };
      jobConfigs.set(jobId, jobCfg); // the mesh record's builtFor keys off this
      setQueue(bindJob(queue, jobId));
      void renderSolve();
      openSolveStream(jobId); // the server starts the solve on first connection
      await waitTerminal(jobId);
    } catch (e) {
      // the POST itself failed (server down / network) — the slot still holds
      // this spec; vacate it honestly and let the batch move on.
      if (!isActiveTerminal(queue)) failLocal(spec, (e as Error).message || "network error");
    }
  }

  /** Vacate the slot with a client-side failed job (no server job exists for
   *  it — a local jobId). Binds the spec so the row keeps its label. */
  function failLocal(spec: JobSpec, error: string): void {
    const id = `local-${Math.random().toString(36).slice(2, 10)}`;
    setQueue(
      applyEvent(bindJob(queue, id), id, {
        name: "failed",
        payload: { jobId: id, stage: "client", error },
      })
    );
    onJobTerminal(id);
  }

  function waitTerminal(jobId: string): Promise<void> {
    return new Promise((resolve) => terminalWaiters.set(jobId, resolve));
  }

  /** A job reached done/failed: persist its record into the workbench (SOLVING
   *  §6), resolve the batch loop, then re-render. */
  function onJobTerminal(jobId: string): void {
    const w = terminalWaiters.get(jobId);
    if (w) {
      terminalWaiters.delete(jobId);
      w();
    }
    void persistSolvedMesh(jobId); // S4c: a finished solve's mesh → meshStore
    persistSolvedJob(jobId);
    jobConfigs.delete(jobId); // the mesh record's builtFor is stored — drop the copy
    void renderSolve();
    syncHeader(); // + the run chip
  }

  /** Record a finished job in the workbench (SOLVING-REQUIREMENTS.md §6): build
   *  a `SolvedJob` from the job's spec + terminal state and supersede-or-append
   *  it to `project.results`. A SUCCESSFUL re-solve of the same combo (object,
   *  speed, θ, φ, fluid) replaces the old record in place; a failed re-solve
   *  keeps a stored
   *  done record (a crash is not a value — §7.4, enforced in `addResults`);
   *  `resultKey` pins the EXACT config that was solved (the cache key hashes
   *  it), so a row's View still opens the right field if the object's setup
   *  changes later. Persisted through the same `persist()` path as every other
   *  edit. */
  function persistSolvedJob(jobId: string): void {
    if (!active) return;
    const spec = queue.specs.get(jobId);
    const st = queue.results.get(jobId);
    if (!spec || !st) return; // unbound local ids without a spec — nothing to store
    if (st.phase !== "done" && st.phase !== "failed") return; // not terminal
    // A user-terminated solve saves NOTHING (S4c): no .wcc record — the row
    // shows "terminated" for the rest of the session and is gone after a
    // reload (it never persisted; the server staged no field either).
    if (st.phase === "failed" && st.error === TERMINATED_ERROR) return;
    const rec: SolvedJob = {
      objectId: spec.objectId,
      speed: spec.speed,
      thetaDeg: spec.thetaDeg,
      phiDeg: spec.phiDeg,
      status: st.phase === "done" ? "done" : "failed",
      cd: st.cd ?? null,
      resultKey: st.key ?? null,
      error: st.error ?? null,
      at: Date.now(),
      // the plot's data — a finished job keeps its convergence plottable
      // after a reload / workbench switch (SOLVING-REQUIREMENTS §3.9a); a job
      // that never iterated (pre-solve failure) has no points → field absent
      ...(st.points.length > 0 ? { series: st.points } : {}),
      // the stage a failed job died in — a reloaded row re-classifies the
      // same as the live one (failure.ts's stage-wide mesh bucket needs it)
      ...(st.phase === "failed" && st.stage ? { stage: st.stage } : {}),
      // the job's fluid (part of its combo identity) — a water solve keeps
      // its own row beside the same wind's air solve
      ...(spec.fluid ? { fluid: spec.fluid } : {}),
    };
    active.project = addResults(active.project, [rec]);
    void persist();
  }

  /** S4c: a finished SOLVE built a real mesh — its `done` event carries the
   *  stats + staged surface PLY, the same payload the Build Mesh flow saves.
   *  Upsert it into meshStore so a mesh born from a solve (not a Build Mesh
   *  click) shows in SETUP's Mesh section — the status line, the
   *  Surface/Wake/Background toggles, the wireframe in the 3D preview — and
   *  the NEXT solve of the same config REUSES it (skipping meshing — the
   *  "reusing" stage). `builtFor` is the job's OWN config (jobConfigs), not
   *  the object's current one, so SETUP's meshMatchesConfig test is exact: a
   *  wind/sweep/fluid edit stays invisible ("built"), a mesh-knob edit reads
   *  "not built". No replace-confirm on this path — the solve just finished
   *  WITH this mesh, so it is authoritative for its config. */
  async function persistSolvedMesh(jobId: string): Promise<void> {
    const spec = queue.specs.get(jobId);
    const st = queue.results.get(jobId);
    const jobCfg = jobConfigs.get(jobId);
    if (!spec || !st || !jobCfg) return;
    if (st.phase !== "done" || !st.mesh || !st.surface) return;
    const record: MeshRecord = {
      objectId: spec.objectId,
      meshKey: st.mesh.key,
      builtFor: meshConfigOf(jobCfg),
      mesh: st.mesh,
      surface: st.surface,
      builtAt: Date.now(),
    };
    try {
      await meshStore.save(record);
    } catch {
      return; // IDB unavailable — the mesh still shows in the Viewer; SETUP
      // honestly reads "not built" until the next build or solve
    }
    warnedMeshKey.delete(spec.objectId); // fresh mesh matches — re-arm the S7c warning
    // If this object's SETUP section is live on screen, show the surface +
    // refresh the status line now. The common case (the user watching from
    // the SOLVING tab) needs nothing — the next SETUP visit re-reads meshStore
    // in the section build + refreshPreview.
    if (
      meshStatusEl &&
      view === "conditions" &&
      previewSelectedId() === spec.objectId
    ) {
      await showBuiltSurface(record.surface);
      await renderMeshStatus(spec.objectId, jobCfg);
    }
  }

  /** Open a job's SSE stream (the ONE seam to a solver — the contract in
   *  solve/contract.ts). The shared EventSource scaffolding — the five-event
   *  listener loop, the JSON.parse guard, the `errCount` retry budget, and the
   *  CLOSED-vs-CONNECTING `onerror` split — so the solve and mesh-only build
   *  streams can't drift (they differ only in the reducer + terminal/give-up
   *  side effects, passed in as `h`). Terminal event → close + `onTerminal`.
   *  HTTP errors (readyState CLOSED — e.g. the server restarted and lost the
   *  job) fail honestly; a transient network blip auto-retries and the server
   *  replays its event buffer, so a long solve survives a dropped connection.
   *  The retry budget resets on every successful (re)connect: the server keeps
   *  SOLVING while the client is blind and re-sends the full history, so a
   *  stalled connection must not fail a job the server still owns (observed
   *  2026-11-05: a ~2 min stall during a 3000-iter solve gave up at 15
   *  retries while mpirun ran on; the meshing stage is minutes long and
   *  eventless, so no event was coming to reset the counter). */
  function openJobStream(
    jobId: string,
    h: {
      /** Reduce one event; return true when the job reached a terminal state
       *  (done/failed) — the stream closes and `onTerminal` fires. */
      onEvent: (name: SolveEventName, payload: unknown) => boolean;
      /** A terminal event arrived. */
      onTerminal: () => void;
      /** The stream closed (or the retry budget ran out) before a terminal
       *  event — the job is dead client-side. */
      onGiveUp: (error: string) => void;
    }
  ): EventSource {
    const es = new EventSource(`/api/jobs/${jobId}/events`);
    let errCount = 0;
    for (const name of ["start", "stage", "iter", "done", "failed"] as const) {
      es.addEventListener(name, (e) => {
        let payload: unknown;
        try {
          payload = JSON.parse((e as MessageEvent).data);
        } catch {
          return;
        }
        errCount = 0;
        if (h.onEvent(name, payload)) {
          es.close();
          h.onTerminal();
        }
      });
    }
    es.onopen = () => {
      errCount = 0; // (re)connected — the server has the job and will replay
    };
    es.onerror = () => {
      if (es.readyState === EventSource.CLOSED) {
        es.close();
        h.onGiveUp("event stream closed — the solver lost this job");
        return;
      }
      // CONNECTING: EventSource is retrying (~3 s between attempts). The
      // server keeps solving and buffers the whole event history, so ride out
      // long stalls — a 3000-iter solve runs 1.5 h+, and a laptop can sleep
      // for minutes. Give up only after ~10 min of total unreachability; a
      // genuinely dead container answers nothing, and if it comes back having
      // lost the job the CLOSED path above fails it at once.
      if (++errCount >= 200) {
        es.close();
        h.onGiveUp("lost connection to the solver");
      }
    };
    return es;
  }

  function openSolveStream(jobId: string): void {
    openJobStream(jobId, {
      onEvent: (name, payload) => {
        setQueue(applyEvent(queue, jobId, { name, payload } as SolveEvent));
        const st = queue.results.get(jobId);
        if (st && isTerminalPhase(st.phase)) return true;
        updateSolveLive();
        return false;
      },
      onTerminal: () => onJobTerminal(jobId),
      onGiveUp: (error) => {
        if (queue.activeJobId === jobId && !isActiveTerminal(queue)) {
          setQueue(
            applyEvent(queue, jobId, {
              name: "failed",
              // stage "client" (as in failLocal): the CLIENT decided this job
              // failed — the stream closed or the retry budget ran out. A
              // reloaded row re-classifies to the honest `other` fallback off
              // the error text; "stream" would be a fourth stage value
              // outside the record's meshing/reusing/solving/client list.
              payload: { jobId, stage: "client", error },
            })
          );
          onJobTerminal(jobId);
        }
      },
    });
  }

  // ── SECTION: archive slide-out + open-by-id (§4.3) ──
  function renderArchive(): void {
    if (!archiveOpen) {
      archivePanelHost.hidden = true;
      archivePanelHost.replaceChildren();
      return;
    }
    archivePanelHost.hidden = false;
    archivePanelHost.replaceChildren();

    // The panel-level Save moved to the header (⤓ Save, between New and the
    // archive button); only the file-open action stays here.
    const actions = document.createElement("div");
    actions.className = "wb-archacts";
    const openBtn = actionBtn("⤒ Open file…");
    openBtn.addEventListener("click", () => void openFileFlow());
    actions.append(openBtn);
    archivePanelHost.appendChild(actions);

    void workbenchStore
      .list()
      .then((records) => {
        records.sort((a, b) => b.savedAt - a.savedAt);
        for (const r of records) {
          const p = projectOfRecord(r);
          const row = document.createElement("div");
          row.className = "wb-archrow";
          const nm = document.createElement("div");
          nm.className = "wb-archname";
          nm.textContent = r.name || "(untitled)";
          const meta = document.createElement("div");
          meta.className = "wb-archmeta";
          const objs = p?.objectIds.length ?? 0;
          meta.textContent = `${objs} object${objs === 1 ? "" : "s"} · ${new Date(
            r.savedAt
          ).toLocaleDateString()} · ${r.source === "file" ? "file" : "internal"}${
            r.id === active?.record?.id ? " · open" : ""
          }`;
          const acts = document.createElement("div");
          acts.className = "wb-archacts";
          const load = actionBtn("Load");
          load.addEventListener("click", () => void loadFlow(r));
          const save = actionBtn("Save");
          save.addEventListener("click", () => void saveRecord(r));
          const del = actionBtn("Delete");
          del.addEventListener("click", () =>
            void (async () => {
              if (!window.confirm(`Delete workbench "${r.name || "(untitled)"}" from the archive? Its objects stay in the library.`))
                return;
              await workbenchStore.remove(r.id);
              forgetWorkbenchFields(r.id); // its remembered fields are gone with it
              if (active?.record?.id === r.id) active.record = null;
              archiveOpen = false;
              render();
            })()
          );
          acts.append(load, save, del);
          row.append(nm, meta, acts);
          archivePanelHost.appendChild(row);
        }
        if (records.length === 0)
          archivePanelHost.appendChild(hint("no workbenches in the archive yet"));
      })
      .catch(() => archivePanelHost.appendChild(hint("archive unavailable")));
  }

  async function loadFlow(r: WorkbenchRecord): Promise<void> {
    if (active?.record?.id !== r.id) {
      resetSolveRun(); // a run belongs to the workbench it started in
      // A file workbench's embedded fields live only in the session registry
      // (the slim IDB copy has no bytes) — re-serve them after the switch
      // cleared the active map, so its done rows' View keeps working.
      if (r.source === "file") restoreWorkbenchFields(r.id);
    }
    adopt(projectOfRecord(r) ?? newWorkbench(), recordOf(r));
    await persist();
    render();
    setStatus(`loaded "${r.name || "(untitled)"}"`);
  }

  /** The gallery workbench card's Open: resolve the record by id and run the
   *  archive Load path. The caller (main.ts) also switches the page — loading
   *  here only moves the workbench. */
  async function openById(id: string): Promise<boolean> {
    if (!active) await refresh(); // first visit: the library list must be loaded
    // or loadFlow's adopt would sanitize the project's objectIds against []
    const r = (await workbenchStore.list()).find((x) => x.id === id);
    if (!r) {
      setStatus("workbench not found in the archive");
      return false;
    }
    await loadFlow(r);
    return true;
  }

  async function saveRecord(r: WorkbenchRecord): Promise<void> {
    if (active?.record?.id === r.id) {
      // The open row: save the live working copy in place, so the name
      // write-back and the "saved" snapshot land on the record the header is
      // reading (no adopt/restore dance that could leave it stale).
      await saveFlow();
    } else {
      const prev = active;
      adopt(projectOfRecord(r) ?? newWorkbench(), recordOf(r));
      try {
        await saveFlow();
      } finally {
        active = prev;
      }
    }
    archiveOpen = false;
    render();
  }

  // ── SECTION: .wcc file flows — save / open / import / adopt (the portable format, embedded fields) ──
  const WCC_TYPES = [{ description: "Workbench", accept: { "application/json": [".wcc"] } }];

  /** A .wcc picked from disk (File System Access picker, `<input>` fallback) —
   *  or null when the user cancelled. The SHARED picker: the Workbench tab's
   *  Open-file flow and the Gallery's Upload-workbench button both route
   *  through it, so the accept types + fallback can't drift (.wcc is JSON). */
  function pickWorkbenchFile(): Promise<{ text: string; handle?: FileSystemFileHandle } | null> {
    const showOpen = pickers.showOpenFilePicker; // a const keeps the narrowing in the IIFE
    if (showOpen) {
      return (async () => {
        try {
          const [h] = await showOpen({ types: WCC_TYPES });
          if (!h) return null;
          return { text: await (await h.getFile()).text(), handle: h };
        } catch {
          return null; // the user cancelled the picker
        }
      })();
    }
    return new Promise((resolve) => {
      const input = document.createElement("input");
      input.type = "file";
      input.accept = ".wcc,.json,application/json";
      input.addEventListener("change", () => {
        const f = input.files?.[0];
        if (f) void f.text().then((t) => resolve({ text: t }));
        else resolve(null);
      });
      input.addEventListener("cancel", () => resolve(null));
      input.click();
    });
  }

  async function openFileFlow(): Promise<void> {
    const f = await pickWorkbenchFile();
    if (f) await adoptOpen(f.text, f.handle);
  }

  /** Import a portable `.wcc` into the LOCAL stores WITHOUT switching the
   *  active workbench or touching a running batch — the Gallery's
   *  Upload-workbench button (GALLERY-REQUIREMENTS §27–28). Same core as
   *  {@link adoptOpen}: parse + decode-all + import the file's objects
   *  id-preservingly (local wins) + seed the sender's configs + register the
   *  embedded fields + write the archive record. Re-importing the same file
   *  dedupes on the slim project body (one record per file, fresh fileHandle).
   *  A hard failure returns `{ ok: false, reason }` — an honest one-liner for
   *  the caller's status line — and leaves every store untouched. */
  async function importWorkbenchFile(
    text: string,
    handle?: FileSystemFileHandle
  ): Promise<WccImportResult> {
    const parsed = parseFileBody(text);
    if (!parsed) return { ok: false, reason: "not a workbench file (.wcc)" };
    const { project, objects: embObjects, fields: embFields } = parsed;
    // Decode EVERY embedded object payload BEFORE any write — an atob throw
    // must fail the import with an honest reason, not adopt a half-imported
    // project. The IDB writes run OUTSIDE this guard: an archive failure is an
    // archive problem, not a corrupt file, and must not be misreported as one.
    let decoded: { id: string; name: string; ply: ArrayBuffer; config?: BakeConfig }[];
    try {
      decoded = Object.entries(embObjects).map(([id, emb]) => ({
        id,
        name: emb.name,
        ply: base64ToBytes(emb.ply).buffer as ArrayBuffer, // fresh buffer — the decode owns its bytes
        config: emb.config,
      }));
    } catch {
      return {
        ok: false,
        reason: "workbench file is corrupt — an embedded object failed to decode",
      };
    }
    // Decode the embedded FIELDS before any store write too — a corrupt field
    // must not orphan already-imported objects (decode-ALL-before-any-write).
    let registered: Array<[string, EmbeddedFieldEntry]>;
    try {
      registered = Object.entries(embFields).map(([key, f]) => [
        key,
        { sidecar: f.sidecar, npz: base64ToBytes(f.npz) },
      ]);
    } catch {
      return {
        ok: false,
        reason: "workbench file is corrupt — an embedded field failed to decode",
      };
    }
    // Import the file's embedded objects into the LOCAL library id-preservingly
    // — a fresh machine has none of them, so without this the project's
    // objectIds (and their results) would be sanitised away. A local object
    // with the same id wins (the user's own PLY/name is authoritative); only
    // MISSING objects are imported. Each imported object also SEEDS the
    // sender's placement config (only when the receiver has none yet — local
    // wins), so View places the mesh the way the embedded fields were solved.
    objects = await objectStore.list(); // the library may have grown since mount
    let imported = 0;
    try {
      for (const d of decoded) {
        if (!(await objectStore.get(d.id))) {
          await objectStore.add({ id: d.id, name: d.name, ply: d.ply, createdAt: Date.now() });
          if (d.config && !(await bakeConfigStore.get(d.id))) await bakeConfigStore.save(d.config);
          imported++;
        }
      }
    } catch {
      return {
        ok: false,
        reason: "could not import the file's objects into the archive",
      };
    }
    if (imported > 0) objects = await objectStore.list(); // ids() + sanitize now see them
    // The file name IS the project name (§2.7): a solved-but-never-renamed
    // workbench (blank name) would otherwise land as a blank-titled gallery
    // card — the file's stem is the saveFlow fallback, then the dated name.
    const fileStem = handle ? cleanName(handle.name.replace(/\.wcc$/i, "")) : null;
    const name = cleanName(project.name) ?? fileStem ?? fallbackName();
    const proj = name !== project.name ? renameWorkbench(project, name) : project;
    const json = projectToJSON(sanitizeProject(proj, ids()));
    const dup = (await workbenchStore.list()).find(
      (r) => r.source === "file" && r.projectJSON === json
    );
    const id = dup?.id ?? crypto.randomUUID();
    const fileHandle = handle ?? dup?.fileHandle;
    // The payloads decoded cleanly — now the runtime registration: the active
    // embedded-fields map (so View works on a machine whose server cache never
    // staged them) + the per-workbench session registry (survives a switch).
    for (const [key, entry] of registered) setEmbeddedField(key, entry);
    // The slim IDB copy carries no bytes, so a later archive Load of this
    // workbench must re-serve them from the session registry after the switch
    // that cleared the active map.
    rememberWorkbenchFields(id, registered);
    // The record goes straight to the archive store — NOT via persist(), which
    // rewrites the ACTIVE workbench's record (the import must not switch it).
    // The file just read IS the current content — the record starts "saved".
    await workbenchStore.save({
      id,
      name,
      savedAt: Date.now(),
      source: "file",
      fileHandle,
      fileSnapshot: json,
      projectJSON: json,
    });
    return {
      ok: true,
      id,
      project: sanitizeProject(proj, ids()),
      json,
      fileHandle,
      imported,
    };
  }

  async function adoptOpen(text: string, handle?: FileSystemFileHandle): Promise<void> {
    const res = await importWorkbenchFile(text, handle);
    if (!res.ok) {
      setStatus(res.reason + "; not opened");
      return;
    }
    if (active?.record?.id !== res.id) {
      resetSolveRun(); // opening a file switches workbench
      // resetSolveRun cleared the prior workbench's fields from the active map
      // — re-serve THIS file's from the session registry (the import
      // remembered them).
      restoreWorkbenchFields(res.id);
    }
    adopt(res.project, {
      id: res.id,
      source: "file",
      fileHandle: res.fileHandle,
      fileSnapshot: res.json, // the file just read IS the current content — "saved"
    });
    // A failed archive write must not strand the UI on the previous workbench:
    // the project IS adopted in memory, the next edit's persist retries, and the
    // status line says the record didn't land rather than staying silent.
    let persistWarn = "";
    try {
      await persist();
    } catch (e) {
      persistWarn = ` — could not save to the archive (${(e as Error).name})`;
    }
    render();
    setStatus(
      `opened "${res.project.name || "(untitled)"}" from file` +
        (res.imported > 0 ? ` — imported ${res.imported} object(s)` : "") +
        persistWarn
    );
  }

  function fallbackName(): string {
    const d = new Date();
    const pad = (n: number): string => String(n).padStart(2, "0");
    return `Workbench-${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  }

  /** Gather the payloads to embed in the portable `.wcc`: each object's PLY +
   *  its OWN placement config (from the object library / bakeConfigStore — the
   *  receiver's View must place the mesh the way the fields were solved) +
   *  each result's solved field. Field bytes are tried in source order: the
   *  FILE's own bytes (the embedded-fields map, when this workbench was opened
   *  from a portable file) → `FIELD_EMBED_CACHE` → the local server cache
   *  (fetched once and cached). The first source matters on a receiving
   *  machine with no local cache: without it a re-save would drop the fields
   *  the file itself carries. A field in NO source is reported in `missing` —
   *  the save proceeds without it and the status line says so, rather than
   *  silently dropping the result. */
  async function gatherEmbedded(project: WorkbenchProject): Promise<{
    objects: Record<string, EmbeddedObject>;
    fields: Record<string, EmbeddedField>;
    missing: string[];
  }> {
    const objects: Record<string, EmbeddedObject> = {};
    for (const id of project.objectIds) {
      const obj = await objectStore.get(id);
      if (!obj) continue;
      const emb: EmbeddedObject = { name: obj.name, ply: plyBytesToBase64(obj.ply) };
      const cfg = await bakeConfigStore.get(id);
      if (cfg) emb.config = cfg;
      objects[id] = emb;
    }
    const fields: Record<string, EmbeddedField> = {};
    const missing: string[] = [];
    const keys = [
      ...new Set(project.results.map((r) => r.resultKey).filter((k): k is string => k !== null)),
    ];
    for (const key of keys) {
      // The file's own bytes are authoritative when present — a re-save on a
      // machine that OPENED this workbench from a file (no local cache) must
      // round-trip the fields, not drop them. (The map's npz buffers are
      // decode-fresh — base64ToBytes owns the whole buffer.)
      const embedded = getEmbeddedField(key);
      if (embedded) {
        fields[key] = { npz: plyBytesToBase64(embedded.npz.buffer as ArrayBuffer), sidecar: embedded.sidecar };
        continue;
      }
      const cached = FIELD_EMBED_CACHE.get(key);
      if (cached) {
        fields[key] = cached;
        continue;
      }
      try {
        const [npzRes, sidecarRes] = await Promise.all([
          fetch(`cache/${key}.npz`),
          fetch(`cache/${key}.json`),
        ]);
        if (npzRes.ok && sidecarRes.ok) {
          const entry: EmbeddedField = {
            npz: plyBytesToBase64(await npzRes.arrayBuffer()),
            sidecar: await sidecarRes.text(),
          };
          fields[key] = entry;
          FIELD_EMBED_CACHE.set(key, entry);
        } else {
          missing.push(key);
        }
      } catch {
        missing.push(key);
      }
    }
    return { objects, fields, missing };
  }

  async function saveFlow(): Promise<void> {
    if (!active) await refresh();
    const a = requireActive();
    const rec = ensureRecord();
    // The file name IS the project name (§2.7): a still-blank name gets the
    // `Workbench-<date>` file name and is written back into the project, so
    // the header, the archive and the file all agree.
    const name = cleanName(a.project.name) ?? fallbackName();
    if (name !== a.project.name) a.project = renameWorkbench(a.project, name);
    // The FILE body embeds the objects' PLY + the solved fields so another user
    // who opens it sees the same workbench (their machine has neither the
    // IndexedDB objects nor the server cache). The bytes live ONLY in the file —
    // `fileSnapshot` (the saved-state) stays the SLIM project body, so the
    // header's "saved" comparison and the IDB working copy never carry them.
    const { objects: embObjects, fields: embFields, missing } = await gatherEmbedded(a.project);
    // `slim` is the saved-state snapshot + IDB working copy; `file` is what hits
    // disk (both computed once in the seam). The Blob is built ONCE — every
    // write path shares it, and its `size` is the true UTF-8 BYTE count for
    // the status line (a string's .length would under-report CJK names).
    const { file: body, slim } = projectToFile(a.project, embObjects, embFields);
    const fileBlob = new Blob([body], { type: "application/json" });
    const blob = () => fileBlob;
    // A successful write (file, permission-denied download, or plain download)
    // leaves the on-screen workbench matching a file on disk → "saved". The
    // dirty flag clears with it: the just-written file embeds the current
    // configs, so a config-only edit is no longer unsaved. The stamps record
    // exactly WHICH configs the file embedded, so a later commit to a shared
    // object in ANOTHER workbench flips this header back to "not saved"
    // without a reload (the flag is per-workbench, the store is global).
    const stamps = await configStampsOf(a.project);
    const markSaved = (): void => {
      rec.fileSnapshot = slim;
      a.dirty = false;
      a.configStamps = stamps;
      configStale = false;
    };

    const writeHandle = async (h: FileSystemFileHandle): Promise<void> => {
      const w = await h.createWritable();
      await w.write(blob());
      await w.close();
    };

    // Every successful write — file, permission-denied download, or plain
    // download — falls through to the shared persist + render below, so the
    // archive's working copy and the header's save state can't lag the file
    // that just hit disk.
    let denied = false;
    if (rec.fileHandle) {
      const h = rec.fileHandle as FSPermissionHandle;
      let perm: PermissionState;
      try {
        perm = await h.queryPermission({ mode: "readwrite" });
        if (perm === "prompt") perm = await h.requestPermission({ mode: "readwrite" });
      } catch {
        perm = "denied";
      }
      if (perm !== "granted") {
        denied = true;
        downloadBlob(`${name}.wcc`, blob);
      } else {
        await writeHandle(h);
      }
      markSaved();
    } else if (pickers.showSaveFilePicker) {
      try {
        const h = await pickers.showSaveFilePicker({ suggestedName: `${name}.wcc` });
        rec.fileHandle = h;
        await writeHandle(h);
        markSaved();
      } catch {
        return; // the user cancelled the picker — nothing written, nothing saved
      }
    } else {
      downloadBlob(`${name}.wcc`, blob);
      markSaved();
    }
    await persist();
    render(); // re-syncs the header's save state (and the archive, if open)
    if (denied) {
      setStatus("file permission denied — using download instead");
    } else {
      setStatus(
        `saved ${name}.wcc (${formatBytes(fileBlob.size)})` +
          (missing.length > 0
            ? ` — ${missing.length} result field(s) unavailable, not embedded`
            : "")
      );
    }
  }

  function downloadBlob(fileName: string, blob: () => Blob): void {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob());
    a.download = fileName;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
  }

  // ── SECTION: small UI builders — hint / collapsible / buttons / sliderRow / cardBlock ──
  const setStatus = (msg: string): void => {
    status.textContent = msg;
  };
  function hint(msg: string): HTMLElement {
    const p = document.createElement("p");
    p.className = "wb-hint";
    p.textContent = msg;
    return p;
  }
  // A collapsible group — the viewer tab's `<details class="metrics-section">`
  // + `<summary>` (the disclosure arrow the user clicks to expand/collapse),
  // reused here so the SETUP panel's logical sections behave identically.
  // `body` holds the group's controls. `priorOpen` (per-object rebuilds)
  // restores the user's open/closed choice; otherwise the group starts
  // collapsed (viewer parity — every section opens on demand).
  function collapsible(
    title: string,
    id: string,
    priorOpen?: Map<string, boolean>
  ): { det: HTMLDetailsElement; body: HTMLElement } {
    const det = document.createElement("details");
    det.className = "metrics-section";
    det.dataset.id = id;
    det.open = priorOpen?.get(id) ?? false;
    const sum = document.createElement("summary");
    sum.textContent = title;
    const body = document.createElement("div");
    body.className = "display-panel"; // the viewer-tab's metrics-section body layout
    det.append(sum, body);
    return { det, body };
  }
  function actionBtn(label: string): HTMLButtonElement {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "reset-view";
    b.textContent = label;
    return b;
  }
  function iconBtn(label: string, title: string): HTMLButtonElement {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "wb-iconbtn";
    b.textContent = label;
    b.title = title;
    return b;
  }
  // Adaptive decimals for a value that spans orders of magnitude (the log
  // Scale box): 3 places at mm, 2 around 1×, 1 at tens, whole at 100+.
  const logScaleFormat = (v: number): string =>
    v >= 100 ? String(Math.round(v)) : v >= 10 ? v.toFixed(1) : v >= 1 ? v.toFixed(2) : v.toFixed(3);
  function sliderRow(
    label: string,
    min: number,
    max: number,
    step: number,
    unit: string,
    decimals: number,
    opts: { log?: boolean; steps?: number; freeEntry?: FreeEntry; format?: (v: number) => string } = {}
  ): SliderRow {
    const { row, slot } = makeLabelledRow(label);
    const slider = document.createElement("input");
    slider.type = "range";
    let toValue: (raw: number) => number = (r) => r;
    let toRaw: (value: number) => number = (v) => v;
    let boxOpts: NumberBoxOpts = { unit, decimals };
    if (opts.log) {
      // A log slider: the range input is a raw 0..steps position; the ACTUAL
      // value spans [min, max] log-linearly. min/max/step below are the VALUE
      // range (for clamping) — the raw input's own min/max/step are 0..steps.
      const steps = opts.steps ?? 600;
      const m = logScaleMap(min, max, steps);
      toValue = m.toValue;
      toRaw = m.toRaw;
      slider.min = "0";
      slider.max = String(steps);
      slider.step = "1";
      boxOpts = {
        unit,
        rawToValue: toValue,
        valueToRaw: toRaw,
        valueMin: min,
        valueMax: max,
        valueStep: 0, // clamp only — no linear snap over orders of magnitude
        format: logScaleFormat,
        // freeEntry: a TYPED value is validated by the floor rule only (the
        // track is just where the thumb parks); a miss reverts. Speed: any
        // m/s > 0 (strict) — see the call site.
        freeEntry: opts.freeEntry,
      };
    } else {
      slider.min = String(min);
      slider.max = String(max);
      slider.step = String(step);
      if (opts.format) {
        // A free-value slider (the Wake/Surface cell-%): the box shows the dialed
        // value VERBATIM via `format` — no fixed decimals, clamped to [min, max]
        // only (valueStep 0). The whole-level snap is the readout's job, never the
        // box's — so a typed 30 stays 30 even though it builds at the nearest step.
        boxOpts = { unit, valueMin: min, valueMax: max, valueStep: 0, format: opts.format };
      }
    }
    slot.appendChild(slider);
    const box = makeNumberBox(slot, slider, boxOpts);
    return { row, slider, box, toValue, toRaw };
  }
  function cardBlock(
    num: string,
    title: string,
    meta: string,
    sub: string,
    onClick: () => void,
    gate: CardGate
  ): HTMLElement {
    const el = document.createElement("button");
    el.type = "button";
    el.className = "wb-card";
    if (!gate.enabled) {
      el.disabled = true; // locked until the previous step is done — the guard,
      el.title = gate.hint ?? ""; // the click handler is the backstop
    }
    el.addEventListener("click", onClick);
    // top-left step badge: red dot + hint = step incomplete, green dot = done
    const badge = document.createElement("div");
    badge.className = "wb-badge" + (gate.done ? " ok" : "");
    const dot = document.createElement("span");
    dot.className = "wb-dot";
    badge.appendChild(dot);
    if (gate.hint) {
      const hintEl = document.createElement("span");
      hintEl.className = "wb-hint";
      hintEl.textContent = gate.hint;
      badge.appendChild(hintEl);
    }
    el.appendChild(badge);
    const head = document.createElement("div");
    head.className = "wb-cardhead";
    const numEl = document.createElement("span");
    numEl.className = "wb-cardnum";
    numEl.textContent = num;
    const titleEl = document.createElement("span");
    titleEl.className = "wb-cardtitle";
    titleEl.textContent = title;
    head.append(numEl, titleEl);
    const metaEl = document.createElement("div");
    metaEl.className = "wb-cardmeta";
    metaEl.textContent = meta;
    const subEl = document.createElement("div");
    subEl.className = "wb-cardsub";
    subEl.textContent = sub;
    // an empty meta/sub is skipped (a card may carry only its title line)
    el.append(head, ...(meta ? [metaEl] : []), ...(sub ? [subEl] : []));
    return el;
  }

  // ── SECTION: handle — the WorkbenchHandle return object ──
  return {
    refresh,
    select(objectId: string, landing: WorkbenchLanding = "object"): void {
      if (!active) {
        pendingSelect = objectId;
        pendingLanding = landing;
        return;
      }
      void resolveSelect(objectId, landing);
    },
    pickFile: pickWorkbenchFile,
    importWorkbench: importWorkbenchFile,
    openById,
    results(objectId: string): SolvedJob[] {
      return active?.project.results.filter((r) => r.objectId === objectId) ?? [];
    },
    solvedObjects(): SolvedObjectRef[] {
      return active ? solvedObjectsOf(active.project) : [];
    },
    // the Viewer's object-dropdown name source: the snapshot refreshes on the
    // Workbench tab's refresh() and the .wcc import path, so a Gallery →
    // Viewer jump re-reads it here — the `?? id` fallback then only fires for
    // a truly missing object, not for a not-yet-loaded list.
    async ensureObjects(): Promise<void> {
      objects = await objectStore.list();
    },
    async solvedViewFor(objectId: string, key: string): Promise<SolvedView | null> {
      for (const r of await workbenchStore.list()) {
        const p = projectOfRecord(r);
        if (!p || !p.results.some((x) => x.resultKey === key)) continue;
        // A workbench switch (or a fresh session) clears the active
        // embedded-fields map — re-serve the OWNER's registered bytes before
        // the Viewer's load, so the field resolves on a machine whose server
        // cache never staged it (the registry outlives the switch).
        restoreWorkbenchFields(r.id);
        return {
          objects: solvedObjectsOf(p),
          results: p.results.filter((x) => x.objectId === objectId),
        };
      }
      return null;
    },
  };

  /** A project's solved objects for the Viewer's object dropdown — the
   *  active-workbench method and `solvedViewFor` share it so the two picker
   *  sources can't drift. */
  function solvedObjectsOf(p: WorkbenchProject): SolvedObjectRef[] {
    const out: SolvedObjectRef[] = [];
    for (const id of p.objectIds) {
      const key = latestDoneKey(p.results.filter((r) => r.objectId === id));
      if (!key) continue;
      out.push({ id, name: objects.find((o) => o.id === id)?.name ?? id, key });
    }
    return out;
  }
}

// ── SECTION: module tail — disposeMesh / resolvedObjectConfig (post-page helpers) ──

/** Dispose a parsed building mesh (geometry + material) after its thumbnail is
 *  rendered. Structural types so this module needn't import three.js just to
 *  dispose. */
function disposeMesh(bm: BuildingMesh): void {
  bm.mesh.geometry.dispose();
  const mats = Array.isArray(bm.mesh.material) ? bm.mesh.material : [bm.mesh.material];
  mats.forEach((m) => m.dispose());
}

/** Resolve an object's effective pre-bake config: parse its PLY for the bbox
 *  max dim, then coalesce its saved `BakeConfig` (if any) over the default. The
 *  preview (refreshPreview) needs exactly this — and the solve path will reuse
 *  it when SOLVING is re-wired — so the default/coalesce rules can't drift.
 *  Throws on an unreadable PLY (callers that tolerate that wrap the call). */
async function resolvedObjectConfig(obj: UploadedObject): Promise<{
  config: BakeConfig;
  maxDim: number;
  bbox: BBox;
}> {
  const bm = parseBuildingPly(obj.ply);
  const bbox = bm.bbox;
  const maxDim = objectMaxDim(bbox);
  disposeMesh(bm);
  const saved = await bakeConfigStore.get(obj.id);
  return {
    config: coalesceBakeConfig(saved, defaultBakeConfig(obj.id, maxDim, Date.now())),
    maxDim,
    bbox, // the UN-scaled PLY bbox — the domain re-derivation's input
  };
}
