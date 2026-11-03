// The Workbench page (Phase 5 redesign — see .claude/PHASE-5-WORKBENCH.md and
// the redesign plan .claude/plans/before-moving-on-i-stateless-nygaard.md): a
// card-based overview (Object / Conditions / Solve) that expands to full-screen
// details with a ← Back button. A workbench is ONE flat batch — a named .wcc
// project of `objectIds` (refs into the global object library) + one shared
// `BatchConditions` (wind / sweep / mesh / solver) — queued over the one-active-job
// server (§10). Named groups were dropped (the user asked for a flat batch).
//
// The page is an internal view router over `#page-workbench`:
//   overview → header (name + archive + New) + three clickable brief cards
//   object → full-screen object grid (multi-file .ply upload, rename/delete,
//            per-object flip/scale/ground)
//   conditions → 3D preview (ui/preview.ts) + the shared condition controls
//   solve → Run batch + per-job rows with live convergence (SSE)
// The header (back / name / archive / New) stays mounted across views.
//
// Scene (DOM + IndexedDB + File System Access API + EventSource): fact-checked
// on :5174, not node-tested — the page logic is carved into pure seams
// (data/workbenchModel.ts, data/batchConfig.ts, ui/workbenchQueue.ts,
// ui/pages.ts, solve/*); data/workbenchStore.ts is the IndexedDB adapter.
import { cleanName, MAX_NAME_LEN, type UploadedObject } from "../data/objectModel";
import { makeLabelledRow, makeSegGroup } from "./row";
import { makeNumberBox } from "./editableValue";
import {
  type BakeConfig,
  type DomainPreset,
  type MeshRefinement,
  type TurbulenceModel,
  coalesceBakeConfig,
  defaultBakeConfig,
  bakeTransform,
  placeFlipped,
  seatHeight,
  scaleBox,
  objectMaxDim,
  IDENTITY_FLIP,
  transformThreeVertices,
  unsupportedSolveReason,
} from "../data/bakeConfig";
import { thetaDeg } from "../data/cases";
import { objectStore } from "../data/objectStore";
import { bakeConfigStore } from "../data/bakeConfigStore";
import { plyBytesToBase64 } from "../data/plyBase64";
import {
  type WorkbenchProject,
  addObjects,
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
  anglesFor,
  batchJobs,
  bakeConfigForJob,
  groupNames,
  nextGroupStart,
  type BatchConditions,
  type JobSpec,
  type ObjectBakeFields,
  type SweepConfig,
} from "../data/batchConfig";
import { parseBuildingPly, type BuildingMesh } from "../viewer/building";
import { renderObjectThumb } from "../viewer/thumb";
import { makePreview, type PreviewConditions } from "./preview";
import {
  initialQueue,
  enqueue,
  advance,
  bindJob,
  applyEvent,
  isActiveTerminal,
  batchSummary,
} from "./workbenchQueue";
import { initialSolveState, isTerminalPhase, type SolveUiState } from "../solve/uiState";
import { type SolveEvent } from "../solve/contract";
import { renderConvergence } from "./solveProgress";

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

/** One batch job's display row: its spec (label + POST source) + its solve
 *  state, kept in batch order and updated live from the queue reducer. */
interface Row {
  spec: JobSpec;
  state: SolveUiState;
}

export function makeWorkbench(
  container: HTMLElement,
  cbs: WorkbenchCallbacks = {}
): WorkbenchHandle {
  const wb = document.createElement("div");
  wb.className = "wb";

  // ---- header (persistent across views): ← Back | name input | archive | New ----
  const header = document.createElement("div");
  header.className = "wb-header";

  const backBtn = document.createElement("button");
  backBtn.type = "button";
  backBtn.className = "reset-view wb-back";
  backBtn.textContent = "← Back to workbench";
  backBtn.addEventListener("click", () => setView("overview"));

  const nameInput = document.createElement("input");
  nameInput.type = "text";
  nameInput.maxLength = MAX_NAME_LEN;
  nameInput.className = "gallery-rename-input wb-nameinput";
  nameInput.title = "workbench name";

  const archiveWrap = document.createElement("div");
  archiveWrap.className = "wb-archivewrap";
  const archiveBtn = actionBtn("⊞ Workbench archive");
  archiveBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    archiveOpen = !archiveOpen;
    renderArchive();
  });
  const newBtn = actionBtn("＋ New");
  newBtn.addEventListener("click", newWorkbenchFlow);
  const archivePanelHost = document.createElement("div");
  archivePanelHost.className = "wb-archive";
  archiveWrap.append(archiveBtn, archivePanelHost);

  header.append(backBtn, nameInput, archiveWrap, newBtn);

  const status = document.createElement("p");
  status.className = "wb-status";

  wb.append(header, status);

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
  const cfgOpen = new Set<string>(); // object ids with the ⚙ block open
  const savedMsg = new Map<string, string>(); // "Saved." per object (survives re-render)
  let selectedId: string | null = null; // the highlighted / previewed object
  let wantScroll: string | null = null; // one-shot: scroll that object into view
  let pendingSelect: string | null = null; // select() before the first refresh
  let archiveOpen = false;
  // solve state (the queue reducer is the pure seam; `rows` + `running` mirror it
  // for display, in batch order)
  let queue = initialQueue();
  let rows: Row[] = [];
  let running = false;
  let rejectN = 0;

  // ---- Conditions detail: the 3D preview + the shared condition controls ----
  const previewWrap = document.createElement("div");
  previewWrap.className = "wb-previewwrap";
  const panel = document.createElement("div");
  panel.className = "wb-configpanel";
  condBody.append(previewWrap, panel);
  const preview = makePreview(previewWrap);

  const objectRow = makeLabelledRow("Object");
  const objectSel = document.createElement("select");
  objectRow.slot.appendChild(objectSel);
  objectSel.addEventListener("change", () => {
    selectedId = objectSel.value || null;
    void refreshPreview();
  });
  panel.appendChild(objectRow.row);

  const speedRow = sliderRow("Speed", 1, 30, 0.5, " m/s", 1);
  const thetaRow = sliderRow("θ", 0, 180, 1, "°", 0);
  thetaRow.row.title = "polar angle from straight up — 90° is horizontal";
  const phiRow = sliderRow("φ", 0, 359, 1, "°", 0);
  const { row: sweepRow, slot: sweepSlot } = makeLabelledRow("Sweep");
  const sweepTgl = document.createElement("button");
  sweepTgl.type = "button";
  sweepTgl.className = "tgl";
  sweepTgl.textContent = "Sweep";
  sweepSlot.appendChild(sweepTgl);
  const startRow = sliderRow("Start", 0, 359, 1, "°", 0);
  const endRow = sliderRow("End", 1, 360, 1, "°", 0);
  endRow.row.title = "360 wraps to 0°";
  const stepRow = sliderRow("Step", 1, 180, 1, "°", 0);
  const { row: domainRow, slot: domainSlot } = makeLabelledRow("Domain");
  const { seg: domainSeg, btns: domainBtns } = makeSegGroup<DomainPreset>(
    [
      ["small", "Small"],
      ["medium", "Medium"],
      ["large", "Large"],
    ],
    (v) => {
      mutateCond({ domainPreset: v }, true);
      previewConditionsLive();
    }
  );
  domainSlot.appendChild(domainSeg);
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
  const { row: blRow, slot: blSlot } = makeLabelledRow("Boundary layer");
  const blTgl = document.createElement("button");
  blTgl.type = "button";
  blTgl.className = "tgl";
  blTgl.textContent = "Boundary layer";
  blSlot.appendChild(blTgl);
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
  panel.append(
    speedRow.row,
    thetaRow.row,
    phiRow.row,
    sweepRow,
    startRow.row,
    endRow.row,
    stepRow.row,
    domainRow,
    refineRow,
    blRow,
    modelRow,
    iterRow.row
  );

  // ---- the shared-condition mutators (flat — no group) ----
  function mutateCond(patch: Partial<BatchConditions>, persistNow: boolean): void {
    const a = active;
    if (!a) return;
    a.project = setConditions(a.project, { ...a.project.conditions, ...patch });
    if (persistNow) persistThenRender();
  }
  function mutateSweep(patch: Partial<SweepConfig>, persistNow: boolean): void {
    const a = active;
    if (!a) return;
    a.project = setConditions(a.project, {
      ...a.project.conditions,
      sweep: { ...a.project.conditions.sweep, ...patch },
    });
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
    r: { row: HTMLElement; slider: HTMLInputElement; box: { input: HTMLInputElement; set: (v: number) => void } },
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
  wireSlider(startRow, (v) => mutateSweep({ startDeg: v }, false), true);
  wireSlider(endRow, (v) => mutateSweep({ endDeg: v }, false), true);
  wireSlider(stepRow, (v) => mutateSweep({ stepDeg: v }, false), true);
  wireSlider(iterRow, (v) => mutateCond({ iterations: v }, false), false);
  sweepTgl.addEventListener("click", () => {
    const a = active;
    if (!a) return;
    mutateSweep({ enabled: !a.project.conditions.sweep.enabled }, true);
    previewConditionsLive();
  });
  blTgl.addEventListener("click", () => {
    const a = active;
    if (!a) return;
    mutateCond({ boundaryLayer: !a.project.conditions.boundaryLayer }, true);
  });

  function syncSweepRows(): void {
    const on = active?.project.conditions.sweep.enabled ?? false;
    for (const r of [startRow.row, endRow.row, stepRow.row])
      r.style.display = on ? "" : "none";
  }

  /** The preview's wind/direction/domain, folded from the shared conditions (the
   *  preview shows the batch's FIRST angle — the base φ or the sweep's start). */
  function previewConditions(c: BatchConditions): PreviewConditions {
    return {
      windSpeed: c.windSpeed,
      windAzimuth: anglesFor(c.sweep, c.basePhi)[0]!,
      windElevation: thetaDeg(c.windTheta),
      domainPreset: c.domainPreset,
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

  function syncConditions(): void {
    const a = active;
    const c = a?.project.conditions;
    if (!a || !c) {
      objectSel.replaceChildren();
      panel.querySelectorAll<HTMLInputElement | HTMLButtonElement>("input, button").forEach((el) => {
        el.disabled = true;
      });
      syncSweepRows();
      return;
    }
    panel.querySelectorAll<HTMLInputElement | HTMLButtonElement>("input, button").forEach((el) => {
      el.disabled = false;
    });
    speedRow.slider.value = String(c.windSpeed);
    speedRow.box.set(c.windSpeed);
    thetaRow.slider.value = String(c.windTheta);
    thetaRow.box.set(c.windTheta);
    phiRow.slider.value = String(c.basePhi);
    phiRow.box.set(c.basePhi);
    startRow.slider.value = String(c.sweep.startDeg);
    startRow.box.set(c.sweep.startDeg);
    endRow.slider.value = String(c.sweep.endDeg);
    endRow.box.set(c.sweep.endDeg);
    stepRow.slider.value = String(c.sweep.stepDeg);
    stepRow.box.set(c.sweep.stepDeg);
    iterRow.slider.value = String(c.iterations);
    iterRow.box.set(c.iterations);
    domainBtns.forEach((b, v) => b.classList.toggle("active", v === c.domainPreset));
    refineBtns.forEach((b, v) => b.classList.toggle("active", v === c.meshRefinement));
    modelBtns.forEach((b, v) => b.classList.toggle("active", v === c.turbulenceModel));
    sweepTgl.classList.toggle("active", c.sweep.enabled);
    blTgl.classList.toggle("active", c.boundaryLayer);
    syncSweepRows();

    objectSel.replaceChildren();
    for (const id of a.project.objectIds) {
      const o = objects.find((x) => x.id === id);
      if (!o) continue;
      const opt = document.createElement("option");
      opt.value = o.id;
      opt.textContent = o.name;
      objectSel.appendChild(opt);
    }
    const sel = previewSelectedId();
    objectSel.value = sel ?? "";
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
  });

  /** Adopt a project as the active working copy: sanitize stale ids, reset the
   *  view + open/selected state, close the archive. */
  function adopt(p: WorkbenchProject, record: Active["record"]): void {
    active = { project: sanitizeProject(p, ids()), record };
    cfgOpen.clear();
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

  // ---- header name ----
  function syncHeaderName(): void {
    nameInput.value = active?.project.name ?? "";
  }
  function commitHeaderName(): void {
    if (!active) return;
    const name = cleanName(nameInput.value) ?? active.project.name;
    active.project = renameWorkbench(active.project, name);
    void persist().then(render);
  }
  nameInput.addEventListener("change", commitHeaderName);
  nameInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter") (e.target as HTMLInputElement).blur();
  });

  async function newWorkbenchFlow(): Promise<void> {
    if (!active) await refresh();
    active = { project: newWorkbench(), record: null };
    cfgOpen.clear();
    selectedId = null;
    view = "overview";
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
    cfgOpen.delete(o.id);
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

  // ---- the per-object ⚙ block (flip / scale / ground) ----
  async function buildCfgBlock(o: UploadedObject, block: HTMLElement): Promise<void> {
    let bm: BuildingMesh;
    try {
      bm = parseBuildingPly(o.ply);
    } catch {
      block.textContent = "(unreadable mesh)";
      return;
    }
    const maxDim = objectMaxDim(bm.bbox);
    const saved = await bakeConfigStore.get(o.id);
    const st: { config: BakeConfig } = {
      config: coalesceBakeConfig(saved, defaultBakeConfig(o.id, maxDim, Date.now())),
    };

    block.appendChild(section("Ground face (flip)"));
    const flipRow = document.createElement("div");
    flipRow.className = "wb-fliprow";
    const flipBtns: Record<"x" | "y" | "z", HTMLButtonElement> = {
      x: actionBtn("Flip X"),
      y: actionBtn("Flip Y"),
      z: actionBtn("Flip Z"),
    };
    (["x", "y", "z"] as const).forEach((axis) => {
      flipBtns[axis].addEventListener("click", () => {
        st.config.flip = { ...st.config.flip, [axis]: (st.config.flip[axis] + 1) % 2 };
        st.config.updatedAt = Date.now();
        syncFlip();
      });
      flipRow.appendChild(flipBtns[axis]);
    });
    const resetBtn = actionBtn("Reset");
    resetBtn.addEventListener("click", () => {
      st.config.flip = { ...IDENTITY_FLIP };
      st.config.updatedAt = Date.now();
      syncFlip();
    });
    flipRow.appendChild(resetBtn);
    const flipState = document.createElement("span");
    flipState.className = "wb-flipstate";
    flipRow.appendChild(flipState);
    block.appendChild(flipRow);

    block.appendChild(section("Scale"));
    const scale = sliderRow("Scale", 0.001, 1000, 0.001, " ×", 3);
    block.appendChild(scale.row);
    const fmtM = (v: number): string =>
      v >= 100 ? `${Math.round(v)}` : v >= 10 ? `${v.toFixed(1)}` : `${v.toFixed(2)}`;
    const dimReadout = document.createElement("div");
    dimReadout.className = "wb-flipstate";
    block.appendChild(dimReadout);

    block.appendChild(section("Ground & elevation"));
    const { row: groundRow, slot: groundSlot } = makeLabelledRow("Ground");
    const groundTgl = document.createElement("button");
    groundTgl.type = "button";
    groundTgl.className = "tgl";
    groundTgl.textContent = "Ground";
    groundSlot.appendChild(groundTgl);
    block.appendChild(groundRow);
    const height = sliderRow("Height", 0, maxDim * 10, maxDim / 10 || 1, " m", 2);
    block.appendChild(height.row);

    const saveBtn = actionBtn("Save");
    const savedLine = document.createElement("span");
    savedLine.className = "wb-flipstate";
    savedLine.textContent = savedMsg.get(o.id) ?? "";
    saveBtn.addEventListener("click", () => {
      void bakeConfigStore
        .save(st.config)
        .then(() => {
          savedMsg.set(o.id, "Saved.");
          return refresh();
        });
    });
    const saveRow = document.createElement("div");
    saveRow.className = "wb-fliprow";
    saveRow.append(saveBtn, savedLine);
    block.appendChild(saveRow);

    function syncFlip(): void {
      const f = st.config.flip;
      const axes = [f.x && "X", f.y && "Y", f.z && "Z"].filter(Boolean).join(" ") || "none";
      flipState.textContent = `flip ${axes}`;
      syncDims();
    }
    function syncDims(): void {
      const placed = placeFlipped(
        scaleBox(bm.bbox, st.config.scale),
        st.config.flip,
        seatHeight(st.config.ground, st.config.floatHeight)
      );
      const w = placed.max[0]! - placed.min[0]!;
      const d = placed.max[1]! - placed.min[1]!;
      const h = placed.max[2]! - placed.min[2]!;
      dimReadout.textContent = `size ${fmtM(w)} × ${fmtM(d)} × ${fmtM(h)} m`;
    }
    function syncGround(): void {
      groundTgl.classList.toggle("active", st.config.ground);
      const off = !st.config.ground;
      height.slider.disabled = off;
      height.box.input.disabled = off;
      if (off) st.config.floatHeight = 0;
      height.box.set(st.config.floatHeight);
      syncDims();
    }

    scale.slider.value = String(st.config.scale);
    scale.box.set(st.config.scale);
    scale.slider.addEventListener("input", () => {
      st.config.scale = Number(scale.slider.value);
      st.config.updatedAt = Date.now();
      scale.box.set(st.config.scale);
      syncDims();
    });
    height.slider.value = String(st.config.floatHeight);
    height.slider.addEventListener("input", () => {
      st.config.floatHeight = Number(height.slider.value);
      st.config.updatedAt = Date.now();
      height.box.set(st.config.floatHeight);
      syncDims();
    });
    groundTgl.addEventListener("click", () => {
      st.config.ground = !st.config.ground;
      st.config.updatedAt = Date.now();
      syncGround();
    });
    syncFlip();
    syncGround();
  }

  // ---- add objects (multi-file drop; the flat batch, base-1…base-N naming) ----
  async function submitUpload(baseField: HTMLInputElement, files: File[]): Promise<void> {
    if (files.length === 0) return;
    const base = cleanName(baseField.value) ?? "Object";
    const names = groupNames(
      base,
      files.length,
      nextGroupStart(objects.map((o) => o.name), base)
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
  function setView(v: View): void {
    view = v;
    for (const k of Object.keys(viewBodies) as View[])
      viewBodies[k].style.display = k === v ? "" : "none";
    backBtn.style.display = v === "overview" ? "none" : "";
    if (v === "conditions") {
      preview.resume();
      syncConditions();
    } else {
      preview.pause();
      if (v === "object") renderObjectDetail();
      else if (v === "solve") renderSolve();
      else renderOverview();
    }
  }

  function render(): void {
    syncHeaderName();
    setView(view);
    renderArchive();
  }

  // ---- overview cards ----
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
    const m = anglesFor(c.sweep, c.basePhi).length;
    newBtn.classList.toggle("wb-newpulse", a.record === null && n === 0);
    const cards = document.createElement("div");
    cards.className = "wb-cards";
    cards.appendChild(
      cardBlock("1", "Object", `${n} object${n === 1 ? "" : "s"}`, "＋ upload & manage objects", () =>
        setView("object")
      )
    );
    const sweepLine = c.sweep.enabled
      ? `sweep ${c.sweep.startDeg}–${c.sweep.endDeg}° step ${c.sweep.stepDeg}°`
      : "sweep off";
    cards.appendChild(
      cardBlock("2", "Conditions", `wind ${c.windSpeed} m/s · θ ${c.windTheta}°`, sweepLine, () =>
        setView("conditions")
      )
    );
    cards.appendChild(
      cardBlock("3", "Solve", `${n} × ${m} = ${n * m} job${n * m === 1 ? "" : "s"}`, "run the batch", () =>
        setView("solve")
      )
    );
    overviewBody.appendChild(cards);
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
    baseField.placeholder = "object base name";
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
    const gear = iconBtn("⚙", `config for ${o.name}`);
    gear.addEventListener("click", () => {
      if (cfgOpen.has(o.id)) cfgOpen.delete(o.id);
      else cfgOpen.add(o.id);
      renderObjectDetail();
    });
    const del = iconBtn("✕", `delete ${o.name}`);
    del.addEventListener("click", () => void deleteObjectFlow(o));
    acts.append(gear, del);
    line.append(nameHost, acts);

    const cfgBlock = document.createElement("div");
    cfgBlock.className = "wb-objcfg";
    const open = cfgOpen.has(o.id);
    cfgBlock.style.display = open ? "flex" : "none";
    if (open) void buildCfgBlock(o, cfgBlock);

    card.append(thumb, line, cfgBlock);
    if (wantScroll === o.id) {
      setTimeout(() => card.scrollIntoView({ block: "center" }), 0);
    }
    return card;
  }

  // ---- solve detail ----
  function solveSummaryLine(): string {
    const a = active;
    const n = a?.project.objectIds.length ?? 0;
    const m = a ? anglesFor(a.project.conditions.sweep, a.project.conditions.basePhi).length : 0;
    if (rows.length === 0) return `${n} × ${m} = ${n * m} job${n * m === 1 ? "" : "s"}`;
    const s = batchSummary(queue);
    const parts = [
      `${s.done} done`,
      s.failed ? `${s.failed} failed` : null,
      s.running ? `${s.running} running` : null,
    ].filter(Boolean);
    return `${n} × ${m} = ${n * m} jobs — ${parts.join(", ")}`;
  }

  function renderSolve(): void {
    solveBody.replaceChildren();
    const a = active;
    if (!a) {
      solveBody.appendChild(hint("loading…"));
      return;
    }
    const runRow = document.createElement("div");
    runRow.className = "wb-runrow";
    const runBtn = actionBtn(running ? "Running…" : "Run batch");
    runBtn.disabled = running;
    runBtn.addEventListener("click", () => void runBatch());
    runRow.appendChild(runBtn);
    solveBody.appendChild(runRow);

    const summary = document.createElement("div");
    summary.className = "wb-summary";
    summary.textContent = solveSummaryLine();
    solveBody.appendChild(summary);

    if (rows.length === 0) {
      solveBody.appendChild(hint("no jobs yet — add objects and run the batch"));
      return;
    }
    for (const row of rows) {
      solveBody.appendChild(renderJobRow(row, queue.activeSpec === row.spec));
    }
  }

  function renderJobRow(row: Row, isActive: boolean): HTMLElement {
    const el = document.createElement("div");
    el.className = "wb-solverow" + (isActive ? " active" : "");
    const head = document.createElement("div");
    head.className = "wb-jobhead";
    const name = document.createElement("span");
    name.className = "wb-jobname";
    name.textContent = `${row.spec.objectName} @ ${row.spec.phiDeg}°`;
    const badge = document.createElement("span");
    badge.className = `wb-jobbadge ${row.state.phase}`;
    badge.textContent = row.state.phase === "idle" ? "queued" : row.state.phase;
    head.append(name, badge);
    el.appendChild(head);

    const st = row.state;
    if (st.phase === "failed") {
      const msg = document.createElement("div");
      msg.className = "wb-jobstatus fail";
      msg.textContent = `Failed: ${st.error ?? st.stage ?? "unknown"}`;
      el.appendChild(msg);
    } else if (st.phase === "done") {
      const line = document.createElement("div");
      line.className = "wb-jobstatus";
      line.textContent = `done${st.cd !== null ? ` — Cd ${st.cd.toFixed(3)}` : ""}`;
      el.appendChild(line);
      // a done job whose server handed back the cache key can be opened in the
      // Viewer — the "View" action routes to the solved result (Stage 6).
      if (st.key) {
        const key = st.key;
        const view = document.createElement("button");
        view.type = "button";
        view.className = "reset-view wb-jobview";
        view.textContent = "View";
        view.addEventListener("click", () => cbs.onViewResult?.(row.spec.objectId, key));
        el.appendChild(view);
      }
      if (st.points.length > 0) {
        const canvas = document.createElement("canvas");
        canvas.className = "wb-jobcanvas";
        el.appendChild(canvas);
        requestAnimationFrame(() => renderConvergence(canvas, st));
      }
    } else if (st.phase === "running") {
      const frac = st.iters > 0 ? st.iter / st.iters : 0;
      const track = document.createElement("div");
      track.className = "solve-progress";
      const fill = document.createElement("div");
      fill.className = "solve-progress-fill";
      fill.style.width = `${(Math.min(1, frac) * 100).toFixed(1)}%`;
      track.appendChild(fill);
      el.appendChild(track);
      const meta = document.createElement("div");
      meta.className = "solve-progmeta";
      meta.textContent = st.iters > 0 ? `${st.iter} / ${st.iters} iters` : (st.stage ?? "starting…");
      el.appendChild(meta);
      const canvas = document.createElement("canvas");
      canvas.className = "wb-jobcanvas";
      el.appendChild(canvas);
      requestAnimationFrame(() => renderConvergence(canvas, st));
      if (st.cd !== null) {
        const cd = document.createElement("div");
        cd.className = "wb-jobstatus";
        cd.textContent = `Cd ${st.cd.toFixed(3)}`;
        el.appendChild(cd);
      }
    } else {
      const msg = document.createElement("div");
      msg.className = "wb-jobstatus";
      msg.textContent = "queued";
      el.appendChild(msg);
    }
    return el;
  }

  /** Resolve one job's full BakeConfig (its own flip/scale/ground + the shared
   *  conditions + the job's swept φ), or an honest unsupported reason. */
  async function resolveJobConfig(
    spec: JobSpec,
    obj: UploadedObject
  ): Promise<{ config: BakeConfig | null; reason: string | null }> {
    let resolved: { config: BakeConfig; maxDim: number };
    try {
      resolved = await resolvedObjectConfig(obj);
    } catch {
      return { config: null, reason: "unreadable mesh" };
    }
    const { config: cfg, maxDim } = resolved;
    const bake: ObjectBakeFields = {
      flip: cfg.flip,
      scale: cfg.scale,
      ground: cfg.ground,
      floatHeight: cfg.floatHeight,
    };
    const config = bakeConfigForJob(spec, bake, requireActive().project.conditions, maxDim);
    const reason = unsupportedSolveReason(config);
    return reason ? { config: null, reason } : { config, reason: null };
  }

  function markRejected(reason: string): void {
    const fakeId = `rejected-${rejectN++}`;
    queue = bindJob(queue, fakeId);
    queue = applyEvent(queue, fakeId, {
      name: "failed",
      payload: { jobId: fakeId, stage: "config", error: reason },
    });
  }

  function streamJob(jobId: string, row: Row): Promise<void> {
    return new Promise((resolve) => {
      const es = new EventSource(`/api/jobs/${jobId}/events`);
      const finish = (): void => {
        es.close();
        resolve();
      };
      const names = ["start", "stage", "iter", "done", "failed"] as const;
      for (const name of names) {
        es.addEventListener(name, (e: Event) => {
          const me = e as MessageEvent;
          if (typeof me.data !== "string") return;
          let payload: unknown;
          try {
            payload = JSON.parse(me.data);
          } catch {
            return;
          }
          const ev = { name, payload } as SolveEvent;
          queue = applyEvent(queue, jobId, ev);
          const st = queue.results.get(jobId);
          if (st) row.state = st;
          renderSolve();
          if (name === "done" || name === "failed") finish();
        });
      }
      es.onerror = () => {
        const st = queue.results.get(jobId);
        if (!st || !isTerminalPhase(st.phase)) {
          const err = "event stream closed before completion";
          row.state = { ...(st ?? initialSolveState()), phase: "failed", stage: "stream", error: err };
          queue = applyEvent(queue, jobId, {
            name: "failed",
            payload: { jobId, stage: "stream", error: err },
          });
          renderSolve();
          finish();
        }
      };
    });
  }

  async function processSpec(spec: JobSpec, row: Row): Promise<void> {
    const obj = objects.find((o) => o.id === spec.objectId);
    if (!obj) {
      row.state = { ...initialSolveState(), phase: "failed", stage: "config", error: "object not found" };
      markRejected("object not found");
      return;
    }
    const { config, reason } = await resolveJobConfig(spec, obj);
    if (config === null) {
      row.state = { ...initialSolveState(), phase: "failed", stage: "config", error: reason ?? "unsupported config" };
      markRejected(reason ?? "unsupported config");
      return;
    }
    let jobId: string;
    try {
      const ply = plyBytesToBase64(obj.ply);
      const res = await fetch("/api/jobs", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ply, config }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(body.error ?? `job rejected (HTTP ${res.status})`);
      }
      jobId = ((await res.json()) as { jobId: string }).jobId;
    } catch (e) {
      const err = (e as Error).message;
      row.state = { ...initialSolveState(), phase: "failed", stage: "post", error: err };
      markRejected(err);
      return;
    }
    queue = bindJob(queue, jobId);
    renderSolve();
    await streamJob(jobId, row);
  }

  async function runBatch(): Promise<void> {
    const a = requireActive();
    const specs = batchJobs(
      a.project.objectIds.map((id) => ({ id, name: objects.find((o) => o.id === id)?.name ?? id })),
      anglesFor(a.project.conditions.sweep, a.project.conditions.basePhi)
    );
    if (specs.length === 0) {
      setStatus("add objects to run a batch");
      return;
    }
    queue = enqueue(initialQueue(), specs);
    rows = specs.map((spec) => ({ spec, state: initialSolveState() }));
    running = true;
    rejectN = 0;
    renderSolve();

    let nextRow = 0;
    while (queue.pending.length > 0 || (queue.activeSpec !== null && !isActiveTerminal(queue))) {
      if (queue.activeSpec === null || isActiveTerminal(queue)) {
        queue = advance(queue);
        if (queue.activeSpec === null) break;
      }
      const spec = queue.activeSpec;
      const row = rows[nextRow]!;
      nextRow++;
      await processSpec(spec, row);
    }
    running = false;
    renderSolve();
    const s = batchSummary(queue);
    setStatus(`batch finished — ${s.done} done, ${s.failed} failed`);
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

    const actions = document.createElement("div");
    actions.className = "wb-archacts";
    const openBtn = actionBtn("⤒ Open file…");
    openBtn.addEventListener("click", () => void openFileFlow());
    const saveBtn = actionBtn("⤓ Save");
    saveBtn.addEventListener("click", () => void saveFlow());
    actions.append(openBtn, saveBtn);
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
    const prev = active;
    adopt(projectOfRecord(r) ?? newWorkbench(), recordOf(r));
    try {
      await saveFlow();
    } finally {
      active = prev;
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
    ensureRecord();
    const name = (a.project.name || fallbackName()).slice(0, MAX_NAME_LEN);
    const body = projectToJSON(a.project);
    const blob = () => new Blob([body], { type: "application/json" });

    const writeHandle = async (h: FileSystemFileHandle): Promise<void> => {
      const w = await h.createWritable();
      await w.write(blob());
      await w.close();
    };

    if (a.record?.fileHandle) {
      const h = a.record.fileHandle as FSPermissionHandle;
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
        return;
      }
      await writeHandle(h);
    } else if (pickers.showSaveFilePicker) {
      try {
        const h = await pickers.showSaveFilePicker({ suggestedName: `${name}.wcc` });
        a.record = { id: a.record!.id, source: a.record!.source, fileHandle: h };
        await writeHandle(h);
      } catch {
        return;
      }
    } else {
      downloadBlob(`${name}.wcc`, blob);
    }
    await persist();
    syncHeaderName();
    renderArchive();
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
  function section(label: string): HTMLElement {
    const h = document.createElement("h3");
    h.className = "wb-section";
    h.textContent = label;
    return h;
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
  ): { row: HTMLElement; slider: HTMLInputElement; box: { input: HTMLInputElement; set: (v: number) => void } } {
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
    onClick: () => void
  ): HTMLElement {
    const el = document.createElement("button");
    el.type = "button";
    el.className = "wb-card";
    el.addEventListener("click", onClick);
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
    el.append(head, metaEl, subEl);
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
 *  preview (refreshPreview) and the solve path (resolveJobConfig) both need
 *  exactly this — one helper so the default/coalesce rules can't drift between
 *  them. Throws on an unreadable PLY (callers that tolerate that wrap the call). */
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
