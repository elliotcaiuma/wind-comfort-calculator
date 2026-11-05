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
//              (refinement + boundary layer) + Solving (the three wind
//              quantities — speed / θ / φ — each with its own independent
//              sweep, + the turbulence model + the iteration count). The
//              object switcher is a <select>. Under the per-object sections a
//              shared Sync section: tick which settings to copy from the
//              selected object to every other object in the workbench.
//   solving  → scaffold for now (a blank placeholder): the run + a convergence
//              plot per object come in the next step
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
//   solve → the placeholder (scaffolding — not wired yet)
// The header (back / name / save state / New / Save / archive) stays mounted
// across views.
//
// Scene (DOM + IndexedDB + File System Access API): fact-checked on :5174, not
// node-tested — the page logic is carved into pure seams (data/workbenchModel.
// ts, data/batchConfig.ts, ui/pages.ts; the solve queue is ui/workbenchQueue.
// ts, re-wired in the next step); data/workbenchStore.ts is the IndexedDB
// adapter.
import {
  cleanName,
  defaultName,
  MAX_NAME_LEN,
  type UploadedObject,
} from "../data/objectModel";
import { makeLabelledRow, makeSegGroup, makeTglRow } from "./row";
import { makeNumberBox } from "./editableValue";
import {
  type BakeConfig,
  type DomainMultipliers,
  type DomainPreset,
  type MeshRefinement,
  type QuantitySweep,
  type TurbulenceModel,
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
} from "../data/bakeConfig";
import { thetaDeg } from "../data/cases";
import { objectStore } from "../data/objectStore";
import { bakeConfigStore } from "../data/bakeConfigStore";
import {
  type CardGate,
  type WorkbenchProject,
  addObjects,
  cardGates,
  isDefaultProject,
  markSetupDone,
  newWorkbench,
  projectFromJSON,
  projectToJSON,
  removeObject,
  renameWorkbench,
  sanitizeProject,
} from "../data/workbenchModel";
import {
  projectOfRecord,
  workbenchStore,
  type WorkbenchRecord,
} from "../data/workbenchStore";
import {
  applySyncFields,
  comboCount,
  dropNames,
  sweepOf,
  withSweep,
  type SweepKey,
  type SyncKey,
} from "../data/batchConfig";
import { parseBuildingPly, type BuildingMesh } from "../viewer/building";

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
import { type BBox } from "../viewer/geometry";
import { renderObjectThumb } from "../viewer/thumb";
import { makePreview, type PreviewConditions } from "./preview";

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
 *  registry identity (null until the first persist registers it). */
interface Active {
  project: WorkbenchProject;
  record: Omit<WorkbenchRecord, "name" | "savedAt" | "projectJSON"> | null;
}

export interface WorkbenchCallbacks {
  /** The global object library changed (upload / rename / delete) — the
   *  gallery + the Viewer's object-mode block resync from this. */
  onObjectsChanged?: () => void;
  /** "View" on a done job row — open the solved result in the Viewer. */
  onViewResult?: (objectId: string, key: string) => void;
}

export interface WorkbenchHandle {
  refresh: () => Promise<void>;
  /** The Viewer's object-mode Simulate: land on the object in the Object detail. */
  select: (objectId: string) => void;
}

/** The four views the page routes between. `overview` is the card home; the
 *  rest are full-screen details reached by clicking a card (← Back returns). */
type View = "overview" | "object" | "conditions" | "solve";

export function makeWorkbench(
  container: HTMLElement,
  cbs: WorkbenchCallbacks = {}
): WorkbenchHandle {
  const wb = document.createElement("div");
  wb.className = "wb";

  // ---- header (persistent across views): ← Back | name + save state | ＋ New | ⤓ Save | ⊞ archive ----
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

  header.append(backBtn, nameEl, stateEl, newBtn, saveBtn, archiveWrap);

  const status = document.createElement("p");
  status.className = "wb-status";

  wb.append(header, status);

  /** The header's name + save state, re-synced on every render. "Saved"
   *  (green) means the current project matches what the last Save wrote to its
   *  file (record.fileSnapshot); a fresh workbench, or any edit since the last
   *  Save, shows "not saved" (red). */
  function syncHeader(): void {
    const a = active;
    nameEl.textContent = a?.project.name || "(untitled)";
    const saved = a !== null && a.record?.fileSnapshot === projectToJSON(a.project);
    stateEl.textContent = saved ? "saved" : "not saved";
    stateEl.classList.toggle("ok", saved);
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

  // ---- the four view bodies (persistent; only the active one is shown) ----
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

  // ---- state ----
  let objects: UploadedObject[] = [];
  let active: Active | null = null;
  let view: View = "overview";
  let selectedId: string | null = null; // the highlighted / previewed object
  let wantScroll: string | null = null; // one-shot: scroll that object into view
  let pendingSelect: string | null = null; // select() before the first refresh
  let archiveOpen = false;

  // ---- Setup detail: the 3D preview + the per-object settings + the shared
  //      batch conditions (the restored Setup page, .claude/WORKBENCH-
  //      REQUIREMENTS.md §4–§5) ----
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
    box: { input: HTMLInputElement; set: (v: number) => void };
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
    steps: [number, number, number]
  ): SweepGroup => {
    const label = key === "theta" ? "θ" : key === "phi" ? "φ" : "speed";
    // SELF-LABELLED (UI-GUIDE §3b): the button's own text names the quantity
    // ("Sweep speed" / "Sweep θ" / "Sweep φ"), so there is no left label — the
    // full-width `.tgl` button is the row's only child (the same full-width
    // skin the Viewer's Display-overlay toggles use).
    const { row: toggleRow, tgl: toggle } = makeTglRow(`Sweep ${label}`);
    const e = sliderRow("End", end[0], end[1], end[2], unit, decimals);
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

  // ---- the Sync section (shared, under the per-object sections) ----
  // Every setting is per-object (each object's own BakeConfig — global to the
  // object, shared across workbenches). Sync copies the SELECTED fields — one
  // toggle per group — from the currently selected object to every OTHER
  // object in this workbench. Built once at panel level, NOT inside the
  // per-object host (which is rebuilt on every object switch and would lose
  // the active-toggle state).
  // The sweep items carry the quantity's BASE value AND its sweep ("+ sweep"
  // — the base is the sweep's start, so they sync as one; applySyncFields).
  const syncItems: { key: SyncKey; label: string }[] = [
    { key: "scale", label: "Scale" },
    { key: "domain", label: "Domain (preset + 6× + inc)" },
    { key: "refinement", label: "Mesh refinement" },
    { key: "boundary", label: "Boundary layer" },
    { key: "sweepSpeed", label: "Wind speed + sweep" },
    { key: "sweepTheta", label: "θ + sweep" },
    { key: "sweepPhi", label: "φ + sweep" },
    { key: "model", label: "Model" },
    { key: "iterations", label: "Iterations" },
  ];
  const syncGroup = collapsible("Sync", "wb-sync-section");
  const syncHost = document.createElement("div");
  syncHost.className = "wb-sync";
  // Toggle BUTTONS — the shared `.tgl` self-labelled full-width skin
  // (`makeTglRow`, UI-GUIDE §3b — the same rows as Ground / the sweep
  // toggles). The user rejected checkboxes; the design system has none.
  const syncChecks = new Map<SyncKey, HTMLButtonElement>();
  for (const item of syncItems) {
    const { row, tgl } = makeTglRow(item.label);
    tgl.addEventListener("click", () => {
      tgl.classList.toggle("active");
      updateSyncEnabled();
    });
    syncHost.appendChild(row);
    syncChecks.set(item.key, tgl);
  }
  const syncBtnRow = document.createElement("div");
  syncBtnRow.className = "wb-syncbtn";
  const syncBtn = actionBtn("Sync");
  syncBtn.title =
    "copy the selected settings from the selected object to every other object in this workbench";
  syncBtnRow.appendChild(syncBtn);
  syncHost.appendChild(syncBtnRow);
  syncGroup.body.appendChild(syncHost);
  panel.appendChild(syncGroup.det);

  /** Enable the Sync controls only when there's a selected object AND at least
   *  one other object to copy to; re-applied by syncConditions after its
   *  blanket re-enable (one owner per control's disabled state — UI-GUIDE §4). */
  function updateSyncEnabled(): void {
    const a = active;
    const sel = a ? previewSelectedId() : null;
    const others = a ? a.project.objectIds.filter((id) => id !== sel) : [];
    const disabled = !sel || others.length === 0;
    for (const tgl of syncChecks.values()) tgl.disabled = disabled;
    syncBtn.disabled = disabled;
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
    g.end.slider.value = String(s.end);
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

    syncObjectSelect();
    ensurePerObjectSection();
    void refreshPreview();
  }

  // ---- persistence (the §4.2 layer-3 rule: every edit rewrites the record) ----
  function ensureRecord(): NonNullable<Active["record"]> {
    if (!active) active = { project: newWorkbench(), record: null };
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
   *  view + open/selected state, close the archive. */
  function adopt(p: WorkbenchProject, record: Active["record"]): void {
    active = { project: sanitizeProject(p, ids()), record };
    selectedId = null;
    archiveOpen = false;
    view = "overview";
  }

  async function refresh(): Promise<void> {
    objects = await objectStore.list();
    const records = await workbenchStore.list();
    const rec = active?.record;
    if (active && rec) {
      const kept = records.find((r) => r.id === rec.id);
      if (kept) {
        const p = projectOfRecord(kept) ?? newWorkbench();
        active = { project: sanitizeProject(p, ids()), record: recordOf(kept) };
      } else {
        active = { ...active, record: null };
      }
    }
    if (!active) {
      const latest = [...records].sort((a, b) => b.savedAt - a.savedAt)[0];
      if (latest) adopt(projectOfRecord(latest) ?? newWorkbench(), recordOf(latest));
      else active = { project: newWorkbench(), record: null };
    }
    if (pendingSelect) {
      const want = pendingSelect;
      pendingSelect = null;
      void resolveSelect(want);
    }
    render();
  }

  async function newWorkbenchFlow(): Promise<void> {
    if (!active) await refresh();
    const a = requireActive();
    // Guard: leaving a workbench that has real work in it (not the untouched
    // default) with no saved .wcc file yet — warn that the progress is not
    // saved (it stays in the archive, but no file exists on disk).
    const unsaved = a.record?.fileSnapshot !== projectToJSON(a.project);
    if (!isDefaultProject(a.project) && unsaved) {
      const label = a.project.name || "(untitled)";
      if (
        !window.confirm(
          `"${label}" has progress that is not saved yet (no .wcc file).\nStart a new workbench anyway? It will stay in the workbench archive.`
        )
      )
        return;
    }
    active = { project: newWorkbench(), record: null };
    selectedId = null;
    view = "overview";
    await persist(); // register it in the archive at once (§3.14)
    render();
  }

  // ---- object flows ----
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

  // ---- the per-object settings (the restored Setup-page controls) ----
  // The flip / scale / ground + elevation controls for the SELECTED object.
  // They edit the object's OWN BakeConfig — global to the object, shared across
  // workbenches — so a change here shows up wherever the object is used. Live
  // edits push the in-memory config to the preview from its stored vertices
  // (no re-parse, no re-fit); a COMMIT (flip / ground click, slider release)
  // persists to bakeConfigStore and resyncs through refresh() (whose
  // refreshPreview re-loads + refits).
  let sectionFor: string | null = null; // object id the current section was built for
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
    let bm: BuildingMesh;
    try {
      bm = parseBuildingPly(o.ply);
    } catch {
      return; // unreadable mesh — the preview's honest failure covers it
    }
    const bbox = bm.bbox;
    const maxDim = objectMaxDim(bbox);
    disposeMesh(bm); // only the pure bbox outlives the parse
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
    const scale = sliderRow("Scale", 0.001, 1000, 0.001, " ×", 3);
    const resetBtn = actionBtn("Reset");
    resetBtn.title = "reset the flip AND the scale to their defaults (identity flip, 1×)";
    resetBtn.addEventListener("click", () => {
      cfg.flip = { ...IDENTITY_FLIP };
      cfg.scale = 1; // the default scale — the raw PLY units are metres
      scale.slider.value = "1";
      scale.box.set(1);
      syncFlip(); // the "flip none" state + the size readout
      live();
      commit();
    });
    flipRow.appendChild(resetBtn);
    const flipState = document.createElement("span");
    flipState.className = "wb-flipstate";
    flipRow.appendChild(flipState);
    const fmtM = (v: number): string =>
      v >= 100 ? `${Math.round(v)}` : v >= 10 ? `${v.toFixed(1)}` : `${v.toFixed(2)}`;
    const dimReadout = document.createElement("div");
    dimReadout.className = "wb-flipstate";
    objectGroup.body.append(flipRow, scale.row, dimReadout);

    // The scale / height / domain rows all share one shape: seed slider + box
    // from the cfg, live-preview on drag, commit on release / box entry.
    // (syncDims refreshes the object-size readout — a no-op for the domain
    // multipliers, which don't change the object's own size.)
    const wireCfgSlider = (
      r: { slider: HTMLInputElement; box: { input: HTMLInputElement; set: (v: number) => void } },
      get: () => number,
      set: (v: number) => void,
      livePreview = true
    ): void => {
      r.slider.value = String(get());
      r.box.set(get()); // a range input reports a stale value until touched — sync the box
      r.slider.addEventListener("input", () => {
        set(Number(r.slider.value));
        r.box.set(get());
        // solver-only knobs (iterations) skip the live re-render — nothing on
        // the preview changes, and the mesh rebuild is the expensive part.
        if (livePreview) live();
        syncDims();
      });
      r.slider.addEventListener("change", commit);
      r.box.input.addEventListener("change", commit);
    };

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
      syncPreset();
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

    // ---- Mesh (per object) ----
    // Refinement + boundary layer — the object's OWN bake settings (its
    // BakeConfig, global to the object across workbenches), committed on
    // change (no live preview — the mesh display doesn't change).
    const meshGroup = collapsible("Mesh", "perobj-mesh", priorOpen);
    perObjHost.appendChild(meshGroup.det);
    const { row: refineRow, slot: refineSlot } = makeLabelledRow("Refinement");
    const { seg: refineSeg, btns: refineBtns } = makeSegGroup<MeshRefinement>(
      [
        ["coarse", "Coarse"],
        ["medium", "Medium"],
        ["fine", "Fine"],
      ],
      (v) => {
        cfg.meshRefinement = v;
        refineBtns.forEach((b, k) => b.classList.toggle("active", k === v));
        commit();
      }
    );
    refineSlot.appendChild(refineSeg);
    refineBtns.forEach((b, v) => b.classList.toggle("active", v === cfg.meshRefinement));
    const { row: blRow, tgl: blTgl } = makeTglRow("Boundary layer");
    blTgl.classList.toggle("active", cfg.boundaryLayer);
    blTgl.addEventListener("click", () => {
      cfg.boundaryLayer = !cfg.boundaryLayer;
      blTgl.classList.toggle("active", cfg.boundaryLayer);
      commit();
    });
    meshGroup.body.append(refineRow, blRow);

    // ---- Solving (per object) ----
    // The three wind quantities — speed / θ / φ — each with its OWN base slider
    // + its own independent sweep, plus the turbulence model + the iteration
    // count. All on the object's OWN BakeConfig (the base sliders are the
    // sweeps' starts). θ shows the UI's polar frame (0 = straight down, 90 =
    // horizontal) and stores `windElevation = 90 − θ` (thetaDeg is its own
    // inverse). The three sweeps + model + iterations were the old shared
    // batch conditions — now every object solves under its own.
    const solvingGroup = collapsible("Solving", "perobj-solving", priorOpen);
    perObjHost.appendChild(solvingGroup.det);
    const speed = sliderRow("Speed", 1, 30, 0.5, " m/s", 1);
    const theta = sliderRow("θ", 0, 180, 1, "°", 0);
    const phi = sliderRow("φ", 0, 360, 1, "°", 0);
    const oSpeedSweep = sweepGroup("speed", " m/s", 1, [1, 30, 0.5], [1, 100, 1]);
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
  }

  // ---- add objects (multi-file drop; the flat batch, group-ply-name naming) ----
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

  // ---- select (the Viewer's object-mode Simulate, §12) ----
  function applySelect(objectId: string): void {
    if (!requireActive().project.objectIds.includes(objectId)) return;
    selectedId = objectId;
    wantScroll = objectId;
    view = "object";
    render();
  }

  async function resolveSelect(objectId: string): Promise<void> {
    if (requireActive().project.objectIds.includes(objectId)) {
      applySelect(objectId);
      return;
    }
    const records = await workbenchStore.list();
    for (const r of records) {
      if (active?.record?.id === r.id) continue;
      const p = projectOfRecord(r);
      if (p?.objectIds.includes(objectId)) {
        await loadFlow(r);
        applySelect(objectId);
        return;
      }
    }
    const o = objects.find((x) => x.id === objectId);
    setStatus(o ? `"${o.name}" is not in this workbench` : "object not found");
  }

  // ---- view routing ----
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
      else if (v === "solve") renderSolve();
      else renderOverview();
    }
  }

  function render(): void {
    setView(view);
    renderArchive();
    syncHeader();
  }

  // ---- overview: three big rectangles joined by arrows (OBJECTS → SETUP → SOLVING) ----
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

  // ---- object detail ----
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

  // ---- solve detail (scaffold — the run + per-object convergence come next) ----
  function renderSolve(): void {
    solveBody.replaceChildren();
    if (!active) {
      solveBody.appendChild(hint("loading…"));
      return;
    }
    solveBody.appendChild(
      hint("SOLVING — model choice + the run, with a convergence plot for each object. (wired in the next step)")
    );
  }

  // ---- the archive slide-out (§4.3) ----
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
    adopt(projectOfRecord(r) ?? newWorkbench(), recordOf(r));
    await persist();
    render();
    setStatus(`loaded "${r.name || "(untitled)"}"`);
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

  // ---- the .wcc file flows (§4.3) ----
  const WCC_TYPES = [{ description: "Workbench", accept: { "application/json": [".wcc"] } }];

  async function openFileFlow(): Promise<void> {
    let text: string | null = null;
    let handle: FileSystemFileHandle | undefined;
    if (pickers.showOpenFilePicker) {
      try {
        const [h] = await pickers.showOpenFilePicker({ types: WCC_TYPES });
        if (h) {
          handle = h;
          text = await (await h.getFile()).text();
        }
      } catch {
        return;
      }
    } else {
      const input = document.createElement("input");
      input.type = "file";
      input.accept = ".wcc,.json,application/json";
      input.addEventListener("change", () => {
        const f = input.files?.[0];
        if (f) void f.text().then((t) => adoptOpen(t));
      });
      input.click();
      return;
    }
    if (text === null) return;
    await adoptOpen(text, handle);
  }

  async function adoptOpen(text: string, handle?: FileSystemFileHandle): Promise<void> {
    const p = projectFromJSON(text);
    if (!p) {
      setStatus("not a workbench file (.wcc)");
      return;
    }
    const json = projectToJSON(sanitizeProject(p, ids()));
    const dup = (await workbenchStore.list()).find(
      (r) => r.source === "file" && r.projectJSON === json
    );
    adopt(p, {
      id: dup?.id ?? crypto.randomUUID(),
      source: "file",
      fileHandle: handle ?? dup?.fileHandle,
      // the file just read IS the current content — the workbench starts "saved"
      fileSnapshot: json,
    });
    await persist();
    render();
    setStatus(`opened "${p.name || "(untitled)"}" from file`);
  }

  function fallbackName(): string {
    const d = new Date();
    const pad = (n: number): string => String(n).padStart(2, "0");
    return `Workbench-${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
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
    const body = projectToJSON(a.project);
    const blob = () => new Blob([body], { type: "application/json" });
    // A successful write (file, permission-denied download, or plain download)
    // leaves the on-screen workbench matching a file on disk → "saved".
    const markSaved = (): void => {
      rec.fileSnapshot = body;
    };

    const writeHandle = async (h: FileSystemFileHandle): Promise<void> => {
      const w = await h.createWritable();
      await w.write(blob());
      await w.close();
    };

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
        setStatus("file permission denied — using download instead");
        downloadBlob(`${name}.wcc`, blob);
        markSaved();
        return;
      }
      await writeHandle(h);
      markSaved();
    } else if (pickers.showSaveFilePicker) {
      try {
        const h = await pickers.showSaveFilePicker({ suggestedName: `${name}.wcc` });
        rec.fileHandle = h;
        await writeHandle(h);
        markSaved();
      } catch {
        return;
      }
    } else {
      downloadBlob(`${name}.wcc`, blob);
      markSaved();
    }
    await persist();
    render(); // re-syncs the header's save state (and the archive, if open)
    setStatus(`saved ${name}.wcc`);
  }

  function downloadBlob(fileName: string, blob: () => Blob): void {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob());
    a.download = fileName;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
  }

  // ---- small builders ----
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
  function sliderRow(
    label: string,
    min: number,
    max: number,
    step: number,
    unit: string,
    decimals: number
  ): SliderRow {
    const { row, slot } = makeLabelledRow(label);
    const slider = document.createElement("input");
    slider.type = "range";
    slider.min = String(min);
    slider.max = String(max);
    slider.step = String(step);
    slot.appendChild(slider);
    const box = makeNumberBox(slot, slider, { unit, decimals });
    return { row, slider, box };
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

  // ---- handle ----
  return {
    refresh,
    select(objectId: string): void {
      if (!active) {
        pendingSelect = objectId;
        return;
      }
      void resolveSelect(objectId);
    },
  };
}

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
