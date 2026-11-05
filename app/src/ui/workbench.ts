// The Workbench page (Phase 5 — see .claude/PHASE-5-WORKBENCH.md for the v2
// build and .claude/WORKBENCH-REQUIREMENTS.md, the spec this page is being
// reshaped to). Overview = three big rectangles in a row joined by arrows —
// `1 · OBJECTS → 2 · SETUP → 3 · SOLVING` — each showing a brief summary;
// clicking one opens its full-screen detail (← Back returns):
//   objects  → upload (.ply, group-ply-name naming) + manage (rename / delete)
//   setup    → 3D preview + the per-object settings on the selected object
//              (flip / scale / ground + elevation + the six per-axis domain
//              multipliers — each N × the object's own dimension along that
//              axis, on the object's own BakeConfig) + the shared batch
//              conditions: a Mesh section (refinement + boundary layer) above
//              a Solving section (the three wind quantities — speed / θ / φ —
//              each with its own independent sweep, + the turbulence model +
//              the iteration count). The object switcher is a <select>.
//   solving  → scaffold for now (a blank placeholder): model choice + the run
//              + a convergence plot per object come in the next step
// A workbench is ONE flat batch — a named .wcc project of `objectIds` (refs
// into the global object library) + one shared `BatchConditions`.
//
// The page is an internal view router over `#page-workbench`:
//   overview → header (name + save state + New/Save/archive) + the three
//              rectangles (a walkthrough — cardGates badges + locks) + arrows
//   object   → full-screen object grid (multi-file .ply upload, rename/delete)
//   conditions → 3D preview (ui/preview.ts) + per-object + shared controls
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
  setConditions,
} from "../data/workbenchModel";
import {
  projectOfRecord,
  workbenchStore,
  type WorkbenchRecord,
} from "../data/workbenchStore";
import {
  comboCount,
  dropNames,
  phiValues,
  speedValues,
  sweepOf,
  thetaValues,
  withSweep,
  type BatchConditions,
  type QuantitySweep,
  type SweepKey,
} from "../data/batchConfig";
import { parseBuildingPly, type BuildingMesh } from "../viewer/building";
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

  // The three wind quantities, each with a BASE value (the value when its sweep
  // is OFF, and the START when it's ON) + an independent sweep (toggle + end +
  // number of equal steps). All live under the SOLVING section — the old
  // separate Wind section is gone (the wind is merged into its sweep). Speed
  // is m/s; θ (polar) and φ (azimuth) are degrees.
  const speedRow = sliderRow("Speed", 1, 30, 0.5, " m/s", 1);
  speedRow.row.title = "wind speed — the base value, and the START of the speed sweep when it's on";
  const thetaRow = sliderRow("θ", 0, 180, 1, "°", 0);
  thetaRow.row.title = "polar angle from straight up — 90° is horizontal; the base value and the START of the θ sweep";
  const phiRow = sliderRow("φ", 0, 359, 1, "°", 0);
  phiRow.row.title = "azimuth — the base value and the START of the φ sweep";
  // One sweep sub-group: a toggle row (always visible) + an End / step-count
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
  const speedSweep = sweepGroup("speed", " m/s", 1, [1, 30, 0.5], [1, 100, 1]);
  const thetaSweep = sweepGroup("theta", "°", 0, [0, 180, 1], [1, 180, 1]);
  const phiSweep = sweepGroup("phi", "°", 0, [0, 360, 1], [1, 360, 1]);
  phiSweep.end.row.title = "360 wraps to 0° (full circle)";
  const { row: refineRow, slot: refineSlot } = makeLabelledRow("Refinement");
  const { seg: refineSeg, btns: refineBtns } = makeSegGroup<MeshRefinement>(
    [
      ["coarse", "Coarse"],
      ["medium", "Medium"],
      ["fine", "Fine"],
    ],
    (v) => mutateCond({ meshRefinement: v }, true)
  );
  refineSlot.appendChild(refineSeg);
  const { row: blRow, tgl: blTgl } = makeTglRow("Boundary layer");
  const { row: modelRow, slot: modelSlot } = makeLabelledRow("Model");
  const { seg: modelSeg, btns: modelBtns } = makeSegGroup<TurbulenceModel>(
    [
      ["kOmegaSST", "k-ω SST"],
      ["kEpsilon", "k-ε"],
    ],
    (v) => mutateCond({ turbulenceModel: v }, true)
  );
  modelSlot.appendChild(modelSeg);
  const iterRow = sliderRow("Iterations", 100, 3000, 100, "", 0);
  // The shared batch conditions, grouped into collapsible sections (the
  // viewer-tab <details> UI). Mesh = refinement + boundary layer; Solving = the
  // three base wind values + their independent sweeps + the turbulence model +
  // the iteration count (the old separate Wind section is gone — its quantities
  // are merged into their sweeps). Mesh sits ABOVE Solving. The object switcher
  // + the per-object groups above stay always visible (the selector); only these
  // + the per-object settings fold.
  const meshGroup = collapsible("Mesh", "cond-mesh");
  meshGroup.body.append(refineRow, blRow);
  const solvingGroup = collapsible("Solving", "cond-solving");
  solvingGroup.body.append(
    speedRow.row,
    speedSweep.toggleRow,
    speedSweep.sub,
    thetaRow.row,
    thetaSweep.toggleRow,
    thetaSweep.sub,
    phiRow.row,
    phiSweep.toggleRow,
    phiSweep.sub,
    modelRow,
    iterRow.row
  );
  panel.append(meshGroup.det, solvingGroup.det);

  // ---- the shared-condition mutators (flat — no group) ----
  function mutateCond(patch: Partial<BatchConditions>, persistNow: boolean): void {
    const a = active;
    if (!a) return;
    a.project = setConditions(a.project, { ...a.project.conditions, ...patch });
    if (persistNow) persistThenRender();
  }
  function mutateQuantitySweep(
    key: SweepKey,
    patch: Partial<QuantitySweep>,
    persistNow: boolean
  ): void {
    const a = active;
    if (!a) return;
    a.project = setConditions(a.project, withSweep(a.project.conditions, key, patch));
    syncSweepRows();
    if (persistNow) persistThenRender();
  }

  /** Push the current shared conditions into the preview (lightweight — the
   *  mesh isn't re-parsed; only the domain box + wind arrow rebuild). */
  function previewConditionsLive(): void {
    const a = active;
    if (!a) return;
    preview.setConditions(previewConditions(a.project.conditions));
  }

  function wireSlider(
    r: SliderRow,
    write: (v: number) => void,
    livePreview: boolean
  ): void {
    r.slider.addEventListener("input", () => {
      write(Number(r.slider.value));
      if (livePreview) previewConditionsLive();
    });
    const onCommit = (): void => {
      if (active) persistThenRender();
    };
    r.slider.addEventListener("change", onCommit);
    r.box.input.addEventListener("change", onCommit);
  }
  wireSlider(speedRow, (v) => mutateCond({ windSpeed: v }, false), false);
  wireSlider(thetaRow, (v) => mutateCond({ windTheta: v }, false), true);
  wireSlider(phiRow, (v) => mutateCond({ basePhi: v }, false), true);
  wireSlider(iterRow, (v) => mutateCond({ iterations: v }, false), false);
  for (const g of [speedSweep, thetaSweep, phiSweep]) {
    g.toggle.addEventListener("click", () => {
      const a = active;
      if (!a) return;
      const c = a.project.conditions;
      const on = sweepOf(c, g.key).enabled;
      mutateQuantitySweep(g.key, { enabled: !on }, true);
      previewConditionsLive();
    });
    wireSlider(g.end, (v) => mutateQuantitySweep(g.key, { end: v }, false), true);
    wireSlider(g.steps, (v) => mutateQuantitySweep(g.key, { steps: v }, false), true);
  }
  objectSel.addEventListener("change", () => {
    selectedId = objectSel.value || null;
    syncObjectSelect();
    ensurePerObjectSection();
    void refreshPreview();
  });
  blTgl.addEventListener("click", () => {
    const a = active;
    if (!a) return;
    mutateCond({ boundaryLayer: !a.project.conditions.boundaryLayer }, true);
  });

  /** Show/hide each sweep's End / step-count block + toggle its on-state, from
   *  the three independent `enabled` flags. */
  function syncSweepRows(): void {
    const c = active?.project.conditions;
    const on: Record<SweepKey, boolean> = c
      ? { speed: sweepOf(c, "speed").enabled, theta: sweepOf(c, "theta").enabled, phi: sweepOf(c, "phi").enabled }
      : { speed: false, theta: false, phi: false };
    for (const g of [speedSweep, thetaSweep, phiSweep]) {
      g.sub.style.display = on[g.key] ? "" : "none";
      g.toggle.classList.toggle("active", on[g.key]);
    }
  }

  /** The preview's wind/direction/domain, folded from the shared conditions (the
   *  preview shows each quantity's FIRST combination — the base value when that
   *  sweep is off, else the smallest of its swept values). */
  function previewConditions(c: BatchConditions): PreviewConditions {
    return {
      windSpeed: speedValues(c)[0]!,
      windAzimuth: phiValues(c)[0]!,
      windElevation: thetaDeg(thetaValues(c)[0]!),
    };
  }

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
    await preview.load(id, config, previewConditions(requireActive().project.conditions));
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
    const c = a?.project.conditions;
    if (!a || !c) {
      objectSel.replaceChildren();
      objectSel.disabled = true;
      panel.querySelectorAll<HTMLInputElement | HTMLButtonElement>("input, button").forEach((el) => {
        el.disabled = true;
      });
      syncSweepRows();
      return;
    }
    objectSel.disabled = false;
    panel.querySelectorAll<HTMLInputElement | HTMLButtonElement>("input, button").forEach((el) => {
      el.disabled = false;
    });
    syncPerObject?.(); // re-apply the per-object section's own disabled state (ground off → height)
    speedRow.slider.value = String(c.windSpeed);
    speedRow.box.set(c.windSpeed);
    thetaRow.slider.value = String(c.windTheta);
    thetaRow.box.set(c.windTheta);
    phiRow.slider.value = String(c.basePhi);
    phiRow.box.set(c.basePhi);
    setSweepGroup(speedSweep, c.sweepSpeed);
    setSweepGroup(thetaSweep, c.sweepTheta);
    setSweepGroup(phiSweep, c.sweepPhi);
    iterRow.slider.value = String(c.iterations);
    iterRow.box.set(c.iterations);
    refineBtns.forEach((b, v) => b.classList.toggle("active", v === c.meshRefinement));
    modelBtns.forEach((b, v) => b.classList.toggle("active", v === c.turbulenceModel));
    blTgl.classList.toggle("active", c.boundaryLayer);
    syncSweepRows();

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
    const cfg: BakeConfig = coalesceBakeConfig(saved, defaultBakeConfig(o.id, maxDim, Date.now()));

    const commit = (): void => {
      // Re-derive the stored `domain` from the per-axis multipliers so the
      // saved record is never inconsistent with `domainMult` (the default seed
      // is uniform off the max dim; the real offsets are per-axis). Nothing
      // reads the stored `domain` for solving — `bakeConfigForJob` re-derives —
      // but a persisted config should be self-consistent.
      cfg.domain = multiplierOffsets(
        placeFlipped(scaleBox(bbox, cfg.scale), cfg.flip, cfg.floatHeight, cfg.ground),
        cfg.domainMult,
        cfg.ground
      );
      cfg.updatedAt = Date.now();
      void bakeConfigStore.save(cfg).then(() => refresh());
    };
    const live = (): void => {
      preview.setConfig(cfg);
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
      set: (v: number) => void
    ): void => {
      r.slider.value = String(get());
      r.box.set(get()); // a range input reports a stale value until touched — sync the box
      r.slider.addEventListener("input", () => {
        set(Number(r.slider.value));
        r.box.set(get());
        live();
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
    const domainAxes: (keyof DomainMultipliers)[] = ["px", "py", "pz", "nx", "ny", "nz"];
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
    // height). Stored per object (each object keeps its own six values — never
    // shared across the batch). Dragging live-redraws the domain box; release
    // (or box entry) commits to bakeConfigStore. The −z (floor) clearance is
    // the ground while grounded, so that slider is disabled then. Min 0.5× —
    // a 0× clearance puts the domain face on the object face (un-meshable).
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
    for (const axis of domainAxes) {
      const { label, dim } = domainSpec[axis]!;
      const r = sliderRow(label, 0.5, 20, 0.5, "×", 1);
      r.row.title = `${label} clearance = N × the object's ${dim}`;
      domainGroup.body.appendChild(r.row);
      domainRows[axis] = r;
      if (axis === "nz") {
        nzSlider = r.slider;
        nzBox = r.box.input;
      }
      wireCfgSlider(r, () => cfg.domainMult[axis], (v) => {
        cfg.domainMult = { ...cfg.domainMult, [axis]: v };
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
      // the −z (floor) domain clearance is the ground while grounded — disable
      // it then (mirrors the Elevation rule, inverted: elevation needs a ground,
      // the floor clearance doesn't).
      if (nzSlider) nzSlider.disabled = cfg.ground;
      if (nzBox) nzBox.disabled = cfg.ground;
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
    const c = a.project.conditions;
    const n = a.project.objectIds.length;
    const m = comboCount(c); // the speed × θ × φ combinations (1 when nothing swept)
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
    const onSweeps = [
      c.sweepSpeed.enabled && "speed",
      c.sweepTheta.enabled && "θ",
      c.sweepPhi.enabled && "φ",
    ]
      .filter(Boolean)
      .join(" + ");
    const sweepLine = onSweeps ? `sweep: ${onSweeps}` : "sweep off";
    flow.appendChild(
      cardBlock("2", "SETUP", sweepLine, "", () => navTo("conditions"), g.setup)
    );
    flow.appendChild(arrow());
    flow.appendChild(
      cardBlock(
        "3",
        "SOLVING",
        `${n * m} job${n * m === 1 ? "" : "s"}`, // the count only — no "n × m =" formula
        "model · run · convergence per object",
        () => navTo("solve"),
        g.solving
      )
    );
    overviewBody.appendChild(flow);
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
async function resolvedObjectConfig(
  obj: UploadedObject
): Promise<{ config: BakeConfig; maxDim: number }> {
  const bm = parseBuildingPly(obj.ply);
  const maxDim = objectMaxDim(bm.bbox);
  disposeMesh(bm);
  const saved = await bakeConfigStore.get(obj.id);
  return {
    config: coalesceBakeConfig(saved, defaultBakeConfig(obj.id, maxDim, Date.now())),
    maxDim,
  };
}
