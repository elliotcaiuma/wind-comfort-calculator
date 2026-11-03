// The Workbench page (Phase 5 — see .claude/PHASE-5-WORKBENCH.md): three
// pipeline panels — 1 · WORKBENCH → 2 · CONDITIONS → 3 · SOLVE — that replace
// the old Upload + Setup tabs. A workbench is an ANSYS-style project (a .wcc
// file of named groups; §4); a group is a batch — N objects + one shared
// condition set + a wind-angle sweep — queued on the client over the
// one-active-job server (§10).
//
// W2 (this file now): Panel 1 — the workbench header (name + archive + New),
// the group tree (titled blocks: object rows + per-object ⚙ + add-objects),
// the archive slide-out (list / Load / Save / Delete), and the .wcc
// save/open file flows (File System Access API with download/upload fallback,
// §4.3). W3 fills Panel 2 (the active group's conditions), W4 Panel 3 (the
// run). The old pages stay mounted-but-unroutable until W5.
//
// Scene (DOM + IndexedDB + File System Access API): fact-checked on :5174, not
// node-tested — the page logic is carved into pure seams
// (data/workbenchModel.ts, data/batchConfig.ts, ui/workbenchQueue.ts,
// ui/pages.ts); data/workbenchStore.ts is the IndexedDB adapter.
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
} from "../data/bakeConfig";
import { objectStore } from "../data/objectStore";
import { bakeConfigStore } from "../data/bakeConfigStore";
import {
  type Group,
  type WorkbenchProject,
  addGroup,
  addObjectsToGroup,
  newGroup,
  newWorkbench,
  projectFromJSON,
  projectToJSON,
  removeGroup,
  removeObjectEverywhere,
  renameGroup,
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
  baseOf,
  groupNames,
  nextGroupStart,
  type BatchConditions,
  type SweepConfig,
} from "../data/batchConfig";
import { parseBuildingPly, type BuildingMesh } from "../viewer/building";
import { renderObjectThumb } from "../viewer/thumb";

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
 *  registry identity (null until the first persist registers it).
 *  `pendingName` is the header name held while this workbench has no groups —
 *  per-workbench, so switching can't leak one project's name into another's. */
interface Active {
  project: WorkbenchProject;
  record: Omit<WorkbenchRecord, "name" | "savedAt" | "projectJSON"> | null;
  pendingName: string;
}

export interface WorkbenchCallbacks {
  /** The global object library changed (upload / rename / delete) — the
   *  gallery + the Viewer's object-mode block resync from this. */
  onObjectsChanged?: () => void;
}

export interface WorkbenchHandle {
  refresh: () => Promise<void>;
  /** The Viewer's object-mode Simulate: land on the group containing the
   *  object (§12) with its row open. */
  select: (objectId: string) => void;
}

/** The W2 Panel-1 state + DOM, assembled once. */
export function makeWorkbench(
  container: HTMLElement,
  cbs: WorkbenchCallbacks = {}
): WorkbenchHandle {
  const wb = document.createElement("div");
  wb.className = "wb";

  const PANELS = [
    ["1", "Workbench"],
    ["2", "Conditions"],
    ["3", "Solve"],
  ] as const;
  const bodies: Record<number, HTMLElement> = {};
  PANELS.forEach(([num, title], i) => {
    if (i > 0) {
      const arrow = document.createElement("div");
      arrow.className = "wb-arrow";
      arrow.setAttribute("aria-hidden", "true");
      arrow.textContent = "→";
      wb.appendChild(arrow);
    }
    const panel = document.createElement("section");
    panel.className = "wb-panel";
    const head = document.createElement("h2");
    head.className = "wb-panelhead";
    head.textContent = `${num} · ${title}`;
    const body = document.createElement("div");
    body.className = "wb-panelbody";
    bodies[i] = body;
    panel.append(head, body);
    wb.appendChild(panel);
  });
  container.appendChild(wb);

  // ---- state ----
  let objects: UploadedObject[] = [];
  let active: Active | null = null; // null until refresh() resolves one
  let activeGroupId: string | null = null;
  const cfgOpen = new Set<string>(); // object ids with the ⚙ block open
  const savedMsg = new Map<string, string>(); // "Saved." per object (survives re-render)
  let selectedId: string | null = null; // the pre-selected row's highlight (select)
  let wantScroll: string | null = null; // one-shot: scroll that row into view
  let pendingSelect: string | null = null; // select() before the first refresh
  let archiveOpen = false;

  // ---- Panel 1 skeleton (header + groups + ＋group) ----
  const p1 = bodies[0]!;
  const header = document.createElement("div");
  header.className = "wb-header";
  const nameInput = document.createElement("input");
  nameInput.type = "text";
  nameInput.maxLength = MAX_NAME_LEN;
  nameInput.className = "gallery-rename-input wb-nameinput";
  nameInput.title = "workbench name — follows the first group's name";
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
  header.append(nameInput, archiveWrap, newBtn);

  const status = document.createElement("p");
  status.className = "wb-status";
  const groupsHost = document.createElement("div");
  groupsHost.className = "wb-groups";
  const addGroupBtn = actionBtn("＋ group");
  addGroupBtn.addEventListener("click", addGroupFlow);
  p1.append(header, status, groupsHost, addGroupBtn);

  // ---- Panel 2 skeleton: the ACTIVE group's conditions (§6) — built once,
  //      re-pointed by syncConditions() on every render ----
  const p2 = bodies[1]!;
  const countLine = document.createElement("div");
  countLine.className = "wb-count";
  const condHint = document.createElement("p");
  condHint.className = "wb-hint";
  condHint.textContent = "Add a group to set conditions.";
  const condHost = document.createElement("div");
  condHost.className = "wb-conditions";
  p2.append(countLine, condHint, condHost);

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
    (v) => mutate({ domainPreset: v }, true)
  );
  domainSlot.appendChild(domainSeg);
  const { row: refineRow, slot: refineSlot } = makeLabelledRow("Refinement");
  const { seg: refineSeg, btns: refineBtns } = makeSegGroup<MeshRefinement>(
    [
      ["coarse", "Coarse"],
      ["medium", "Medium"],
      ["fine", "Fine"],
    ],
    (v) => mutate({ meshRefinement: v }, true)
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
    (v) => mutate({ turbulenceModel: v }, true)
  );
  modelSlot.appendChild(modelSeg);
  const iterRow = sliderRow("Iterations", 100, 3000, 100, "", 0);
  condHost.append(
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

  // ---- Panel 2 logic: edits land on the ACTIVE group (§6 — group switch
  //      re-points, no cross-group bleed) ----
  const currentGroup = (): Group | null =>
    active?.project.groups.find((g) => g.id === activeGroupId) ?? null;

  function persistThenRender(): void {
    ensureRecord();
    void persist().then(render);
  }

  /** Mutate the active group's conditions in memory; `persistNow` also saves
   *  the working copy. Sliders mutate on `input` (no save per drag tick) and
   *  persist on `change`; seg/tgl clicks persist immediately. */
  function mutate(patch: Partial<BatchConditions>, persistNow: boolean): void {
    const g = currentGroup();
    if (!g) return;
    active!.project = setConditions(active!.project, g.id, { ...g.conditions, ...patch });
    syncCount();
    if (persistNow) persistThenRender();
  }

  function mutateSweep(patch: Partial<SweepConfig>, persistNow: boolean): void {
    const g = currentGroup();
    if (!g) return;
    active!.project = setConditions(active!.project, g.id, {
      ...g.conditions,
      sweep: { ...g.conditions.sweep, ...patch },
    });
    syncSweepRows();
    syncCount();
    if (persistNow) persistThenRender();
  }

  /** Bind a slider row to a condition field: `input` mutates (a drag AND a
   *  typed-box commit — makeNumberBox dispatches the slider's `input`), and
   *  `change` (drag end / box commit) is the one persist point. */
  function wireSlider(
    r: {
      row: HTMLElement;
      slider: HTMLInputElement;
      box: { input: HTMLInputElement; set: (v: number) => void };
    },
    write: (v: number) => void
  ): void {
    r.slider.addEventListener("input", () => write(Number(r.slider.value)));
    const onCommit = (): void => {
      if (currentGroup()) persistThenRender();
    };
    r.slider.addEventListener("change", onCommit);
    r.box.input.addEventListener("change", onCommit);
  }
  wireSlider(speedRow, (v) => mutate({ windSpeed: v }, false));
  wireSlider(thetaRow, (v) => mutate({ windTheta: v }, false));
  wireSlider(phiRow, (v) => mutate({ basePhi: v }, false));
  wireSlider(startRow, (v) => mutateSweep({ startDeg: v }, false));
  wireSlider(endRow, (v) => mutateSweep({ endDeg: v }, false));
  wireSlider(stepRow, (v) => mutateSweep({ stepDeg: v }, false));
  wireSlider(iterRow, (v) => mutate({ iterations: v }, false));
  sweepTgl.addEventListener("click", () => {
    const g = currentGroup();
    if (!g) return;
    mutateSweep({ enabled: !g.conditions.sweep.enabled }, true);
  });
  blTgl.addEventListener("click", () => {
    const g = currentGroup();
    if (!g) return;
    mutate({ boundaryLayer: !g.conditions.boundaryLayer }, true);
  });

  /** The Start/End/Step rows follow the sweep toggle (hidden while off). */
  function syncSweepRows(): void {
    const on = currentGroup()?.conditions.sweep.enabled ?? false;
    for (const r of [startRow.row, endRow.row, stepRow.row])
      r.style.display = on ? "" : "none";
  }

  /** The live "n objects × m angles = J jobs" readout for the active group. */
  function syncCount(): void {
    const g = currentGroup();
    if (!g) {
      countLine.textContent = "";
      return;
    }
    const n = g.objectIds.length;
    const m = anglesFor(g.conditions.sweep, g.conditions.basePhi).length;
    countLine.textContent =
      `${n} object${n === 1 ? "" : "s"} × ${m} angle${m === 1 ? "" : "s"} = ` +
      `${n * m} job${n * m === 1 ? "" : "s"}`;
  }

  /** Re-point every control at the active group (render() calls it) — a group
   *  switch must not bleed the previous group's values into the controls, and
   *  with no active group the block is a hint + inert controls. */
  function syncConditions(): void {
    const g = currentGroup();
    condHint.textContent = g ? "" : "Add a group to set conditions.";
    condHint.style.display = g ? "none" : "";
    condHost
      .querySelectorAll<HTMLInputElement | HTMLButtonElement>("input, button")
      .forEach((el) => {
        el.disabled = g === null;
      });
    if (g) {
      const c = g.conditions;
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
    }
    syncSweepRows();
    syncCount();
  }

  // ---- the status line ----
  const setStatus = (msg: string): void => {
    status.textContent = msg;
  };

  // ---- persistence (the §4.2 layer-3 rule: every edit rewrites the record) ----
  function ensureRecord(): void {
    if (!active) active = { project: newWorkbench(), record: null, pendingName: "" };
    if (!active.record)
      active.record = { id: crypto.randomUUID(), source: "internal" };
  }

  async function persist(): Promise<void> {
    if (!active || !active.record) return;
    const r: WorkbenchRecord = {
      id: active.record.id,
      name: active.project.name,
      savedAt: Date.now(),
      source: active.record.source,
      fileHandle: active.record.fileHandle,
      projectJSON: projectToJSON(active.project),
    };
    await workbenchStore.save(r);
  }

  const requireActive = (): Active => {
    if (!active) throw new Error("workbench not loaded");
    return active;
  };

  const ids = (): string[] => objects.map((o) => o.id);

  /** The registry identity of a record (everything except the derived
   *  name/savedAt/projectJSON). */
  const recordOf = (r: WorkbenchRecord): Active["record"] => ({
    id: r.id,
    source: r.source,
    fileHandle: r.fileHandle,
  });

  /** Adopt a project as the active working copy: sanitize stale ids, land on
   *  the FIRST group, clear the open/selected state, close the archive. For
   *  explicit loads (archive Load, file open, the first refresh) — a plain
   *  refresh() keeps the current group instead. */
  function adopt(p: WorkbenchProject, record: Active["record"]): void {
    active = { project: sanitizeProject(p, ids()), record, pendingName: "" };
    activeGroupId = active.project.groups[0]?.id ?? null;
    cfgOpen.clear();
    selectedId = null;
    archiveOpen = false;
  }

  // ---- refresh: the source of truth is the registry (§4.2) ----
  async function refresh(): Promise<void> {
    objects = await objectStore.list();
    const records = await workbenchStore.list();
    const rec = active?.record;
    if (active && rec) {
      const kept = records.find((r) => r.id === rec.id);
      if (kept) {
        // a plain refresh KEEPS the current group + open state (it runs on
        // every page show and after object renames/deletes)
        const p = projectOfRecord(kept) ?? newWorkbench();
        active = {
          project: sanitizeProject(p, ids()),
          record: recordOf(kept),
          pendingName: active.pendingName,
        };
      } else {
        // dropped from the registry (archive Delete) → keep the in-memory
        // project but unregistered; the next edit re-registers it (lossless).
        active = { ...active, record: null };
      }
    }
    if (!active) {
      const latest = [...records].sort((a, b) => b.savedAt - a.savedAt)[0];
      if (latest) adopt(projectOfRecord(latest) ?? newWorkbench(), recordOf(latest));
      else active = { project: newWorkbench(), record: null, pendingName: "" };
    }
    // non-null: the block above materialized a working copy (adopt() assigns
    // through the closure, so the proof is requireActive's check)
    const a = requireActive();
    if (activeGroupId && !a.project.groups.some((g) => g.id === activeGroupId))
      activeGroupId = null;
    // a reload drops the in-memory active group — fall back to the first one
    // (loadFlow does the same on an explicit Load).
    if (!activeGroupId) activeGroupId = a.project.groups[0]?.id ?? null;
    if (pendingSelect) {
      // a select() arrived before the first refresh — resolve it now
      // (it may live in an archived workbench — see resolveSelect).
      const want = pendingSelect;
      pendingSelect = null;
      void resolveSelect(want);
    }
    render();
  }

  // ---- header name: the §2 rule, in one direction ----
  function syncHeaderName(): void {
    const a = active;
    nameInput.value =
      a && a.project.groups.length > 0 ? a.project.groups[0]!.name : a?.pendingName ?? "";
  }

  function commitHeaderName(): void {
    if (!active) return; // the first refresh is still in flight — it re-renders
    const a = active;
    const name = cleanName(nameInput.value) ?? (a.project.groups[0]?.name ?? a.pendingName);
    if (a.project.groups.length > 0) {
      // the name follows the first group — editing the header renames GROUP 1
      // (never the other groups).
      a.project = renameGroup(a.project, a.project.groups[0]!.id, name);
    } else {
      a.pendingName = name; // no groups yet: held for the save file name
    }
    void persist().then(render);
  }
  nameInput.addEventListener("change", commitHeaderName);
  nameInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter") (e.target as HTMLInputElement).blur();
  });

  // ---- group flows (each awaits the first refresh if it's still in flight,
  //      so a fast click on a fresh page can't throw on a null active) ----
  async function newWorkbenchFlow(): Promise<void> {
    if (!active) await refresh();
    // the current one is always registered (persist on every edit), so
    // switching is lossless (§4.3).
    active = { project: newWorkbench(), record: null, pendingName: "" };
    activeGroupId = null;
    cfgOpen.clear();
    selectedId = null;
    render();
  }

  async function addGroupFlow(): Promise<void> {
    if (!active) await refresh();
    const a = requireActive();
    ensureRecord();
    const n = a.project.groups.length + 1;
    const group = newGroup(`Group ${n}`, crypto.randomUUID());
    a.project = addGroup(a.project, group);
    activeGroupId = group.id; // immediately active (§5)
    cfgOpen.clear();
    selectedId = null;
    await persist();
    render();
  }

  function activateGroup(id: string): void {
    if (activeGroupId === id) return;
    activeGroupId = id;
    cfgOpen.clear();
    selectedId = null; // the pre-selection belongs to the group it landed in
    render();
  }

  async function deleteGroupFlow(g: Group): Promise<void> {
    if (!window.confirm(`Delete group "${g.name}"? Its objects stay in the library.`))
      return;
    if (!active) await refresh();
    const a = requireActive();
    a.project = removeGroup(a.project, g.id);
    if (activeGroupId === g.id) {
      activeGroupId = a.project.groups[0]?.id ?? null;
      cfgOpen.clear();
      selectedId = null; // the active group changed — its open state is stale
    }
    await persist();
    render();
  }

  function renameGroupFlow(g: Group, host: HTMLElement): void {
    inlineRename(host, g.name, (name) => {
      if (name && active) {
        active.project = renameGroup(active.project, g.id, name);
        void persist().then(render);
      } else {
        render();
      }
    });
  }

  // ---- object rows (the W1 rows, now inside a group block) ----
  async function deleteObjectFlow(o: UploadedObject): Promise<void> {
    if (!window.confirm(`Delete object "${o.name}"? It is removed from every group.`))
      return;
    await objectStore.remove(o.id);
    await bakeConfigStore.remove(o.id);
    if (!active) await refresh(); // the awaits above widened the refresh race
    const a = requireActive();
    a.project = removeObjectEverywhere(a.project, o.id);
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

  /** Double-click inline rename (group titles + object rows): swap the host's
   *  contents for a `.gallery-rename-input`, commit on change/Enter via
   *  `cleanName`, Escape reverts. `onCommit` gets the new name, or `null` for
   *  revert / no change. */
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

  // ---- thumbnails (flip-only, the gallery pattern; scale is excluded — the
  //      renderer re-frames on the bbox, so scale would show nothing) ----
  const thumbCache = new Map<string, string>();
  async function thumbFor(o: UploadedObject): Promise<string> {
    let cfg: BakeConfig | undefined;
    try {
      cfg = await bakeConfigStore.get(o.id);
    } catch {
      return "";
    }
    // no saved config yet (a fresh upload) → the raw mesh, no flip transform.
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
        // flip only (the gallery rule): scale would show nothing, the
        // renderer re-frames on the mesh bbox.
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

  // ---- the per-object ⚙ block (lazy-built on first open) ----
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

    // Ground face (flip) — Flip X/Y/Z + Reset + the flip-state readout.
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

    // Scale — object only (the domain is the group's preset, Panel 2).
    block.appendChild(section("Scale"));
    const scale = sliderRow("Scale", 0.001, 1000, 0.001, " ×", 3);
    block.appendChild(scale.row);
    // unit-less — the readout template adds the single trailing " m" (setup.ts
    // pattern: `size W × D × H m`).
    const fmtM = (v: number): string =>
      v >= 100 ? `${Math.round(v)}` : v >= 10 ? `${v.toFixed(1)}` : `${v.toFixed(2)}`;
    const dimReadout = document.createElement("div");
    dimReadout.className = "wb-flipstate";
    block.appendChild(dimReadout);

    // Ground & elevation — "no ground → no elevation".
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

    // Save — through the global per-object store (shared across workbenches).
    const saveBtn = actionBtn("Save");
    const savedLine = document.createElement("span");
    savedLine.className = "wb-flipstate";
    savedLine.textContent = savedMsg.get(o.id) ?? "";
    saveBtn.addEventListener("click", () => {
      void bakeConfigStore
        .save(st.config)
        .then(() => {
          savedMsg.set(o.id, "Saved."); // the re-render rebuilds this block
          return refresh(); // the thumb cache key (updatedAt) changed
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
      if (off) st.config.floatHeight = 0; // "no ground → no elevation"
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

  // ---- add objects to one group (multi-file drop, §5 naming rule) ----
  async function submitUpload(g: Group, baseField: HTMLInputElement, files: File[]): Promise<void> {
    if (files.length === 0) return;
    const base = cleanName(baseField.value) ?? (g.name || "Object");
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
        parseBuildingPly(await file.arrayBuffer()); // validate before storing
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
    if (!active) await refresh(); // the per-file awaits widened the refresh race
    const a = requireActive();
    a.project = addObjectsToGroup(a.project, g.id, newIds);
    // §5: dropping objects into a still-default group (`Group N`) names it.
    // A group the user already renamed keeps its name.
    if (newIds.length && base !== g.name && /^Group \d+$/.test(g.name)) {
      a.project = renameGroup(a.project, g.id, base);
    }
    // read the (possibly just-changed) name before refresh() swaps `active`
    const groupName = a.project.groups.find((x) => x.id === g.id)?.name ?? g.name;
    await persist();
    if (newIds.length) activeGroupId = g.id; // the drop lands you in the group
    await refresh();
    cbs.onObjectsChanged?.();
    setStatus(
      rejected.length
        ? `rejected ${rejected.join(", ")} (not a valid PLY)`
        : `added ${newIds.length} object${newIds.length > 1 ? "s" : ""} to "${groupName}"`
    );
  }

  // ---- select (the Viewer's object-mode Simulate, §12) ----
  function applySelect(objectId: string): void {
    const g = requireActive().project.groups.find((gr) => gr.objectIds.includes(objectId));
    if (!g) return;
    activeGroupId = g.id;
    cfgOpen.add(objectId);
    selectedId = objectId; // the highlight survives the showPage refresh() that
    wantScroll = objectId; // follows select() — only the scroll is one-shot
    render();
  }

  /** Land on the group containing `objectId` (first wins). §12: when the
   *  object lives in an ARCHIVED (non-active) workbench, that workbench is
   *  loaded first; when it is in no group, say so instead of no-oping. */
  async function resolveSelect(objectId: string): Promise<void> {
    if (requireActive().project.groups.some((g) => g.objectIds.includes(objectId))) {
      applySelect(objectId);
      return;
    }
    const records = await workbenchStore.list();
    for (const r of records) {
      if (active?.record?.id === r.id) continue;
      const p = projectOfRecord(r);
      if (p?.groups.some((g) => g.objectIds.includes(objectId))) {
        await loadFlow(r); // activates the workbench on its first group
        applySelect(objectId); // re-points at the containing group
        return;
      }
    }
    const o = objects.find((x) => x.id === objectId);
    setStatus(o ? `"${o.name}" is not in any workbench group` : "object not found");
  }

  // ---- the render ----
  function render(): void {
    syncHeaderName();
    syncConditions(); // Panel 2 re-points at the active group
    groupsHost.replaceChildren();
    const a = active;
    if (!a) {
      groupsHost.appendChild(hint("loading…"));
      newBtn.classList.remove("wb-newpulse");
      return;
    }
    if (a.project.groups.length === 0) {
      // §5 empty states: no workbench yet (unregistered, no groups) pulses
      // New; a registered workbench that simply has no groups doesn't.
      const fresh = a.record === null;
      newBtn.classList.toggle("wb-newpulse", fresh);
      groupsHost.appendChild(
        hint(
          fresh
            ? "No workbench open — add a group or load one from the archive."
            : "Add a group to start."
        )
      );
    } else {
      newBtn.classList.remove("wb-newpulse");
    }
    for (const g of a.project.groups) {
      groupsHost.appendChild(groupBlock(g));
    }
    wantScroll = null; // one-shot — the next render is a plain re-render
    renderArchive();
  }

  function groupBlock(g: Group): HTMLElement {
    const block = document.createElement("div");
    block.className = "wb-group" + (g.id === activeGroupId ? " active" : "");

    // title bar: Group: <name> · count · ✕
    const title = document.createElement("div");
    title.className = "wb-grouptitle";
    const nameHost = document.createElement("button");
    nameHost.type = "button";
    nameHost.className = "wb-groupname";
    const label = document.createElement("span");
    label.textContent = `Group: ${g.name}`;
    nameHost.appendChild(label);
    title.appendChild(nameHost);
    const count = document.createElement("span");
    count.className = "wb-groupcount";
    const liveIds = g.objectIds.filter((id) => objects.some((o) => o.id === id));
    count.textContent = `${liveIds.length} object${liveIds.length === 1 ? "" : "s"}`;
    title.appendChild(count);
    const delBtn = iconBtn("✕", `delete group ${g.name}`);
    delBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      void deleteGroupFlow(g);
    });
    title.appendChild(delBtn);
    title.addEventListener("click", () => activateGroup(g.id));
    nameHost.addEventListener("dblclick", (e) => {
      e.stopPropagation();
      renameGroupFlow(g, nameHost);
    });
    block.appendChild(title);

    // object rows
    const list = document.createElement("div");
    list.className = "wb-objlist";
    for (const id of g.objectIds) {
      const o = objects.find((x) => x.id === id);
      if (o) list.appendChild(objectRow(g, o));
    }
    if (liveIds.length === 0)
      list.appendChild(hint("drop .ply files below to add objects to this group"));
    block.appendChild(list);

    // add-objects: the group's base name + a multi-file picker
    const addRow = document.createElement("div");
    addRow.className = "wb-addrow";
    const baseField = document.createElement("input");
    baseField.type = "text";
    baseField.maxLength = MAX_NAME_LEN;
    baseField.className = "upload-name wb-basefield";
    baseField.placeholder = "group base name";
    baseField.value = baseOf(g.name);
    const picker = document.createElement("input");
    picker.type = "file";
    picker.accept = ".ply";
    picker.multiple = true;
    picker.className = "upload-file";
    picker.addEventListener("change", () => {
      const files = Array.from(picker.files ?? []);
      picker.value = "";
      void submitUpload(g, baseField, files).then(syncHeaderName);
    });
    addRow.append(baseField, picker);
    block.appendChild(addRow);

    return block;
  }

  function objectRow(g: Group, o: UploadedObject): HTMLElement {
    const row = document.createElement("div");
    row.className = "wb-objrow" + (selectedId === o.id ? " selected" : "");
    row.dataset.objectId = o.id;

    const line = document.createElement("div");
    line.className = "wb-objline";
    const img = document.createElement("img");
    img.className = "wb-thumb";
    img.alt = o.name;
    img.style.visibility = "hidden"; // until the thumbnail resolves
    void thumbFor(o).then((url) => {
      if (url) {
        img.src = url;
        img.style.visibility = "visible";
      }
    });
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
      else {
        cfgOpen.add(o.id);
        activeGroupId = g.id; // the ⚙ you open is the group you're working in
      }
      render();
    });
    const del = iconBtn("✕", `delete ${o.name}`);
    del.addEventListener("click", () => void deleteObjectFlow(o));
    acts.append(gear, del);
    line.append(img, nameHost, acts);
    row.appendChild(line);

    // the ⚙ config block (lazy-built on first open)
    const cfgBlock = document.createElement("div");
    cfgBlock.className = "wb-objcfg";
    const open = cfgOpen.has(o.id);
    cfgBlock.style.display = open ? "flex" : "none";
    if (open) void buildCfgBlock(o, cfgBlock);
    row.appendChild(cfgBlock);

    if (wantScroll === o.id) {
      // one-shot: scroll after render() re-appends the block.
      setTimeout(() => row.scrollIntoView({ block: "center" }), 0);
    }
    return row;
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
          const groups = p?.groups.length ?? 0;
          const objs = p ? p.groups.reduce((n, g) => n + g.objectIds.length, 0) : 0;
          meta.textContent = `${groups} group${groups === 1 ? "" : "s"} · ${objs} object${
            objs === 1 ? "" : "s"
          } · ${new Date(r.savedAt).toLocaleDateString()} · ${
            r.source === "file" ? "file" : "internal"
          }${r.id === active?.record?.id ? " · open" : ""}`;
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

  /** Archive-row Save: write THAT record's project to a `.wcc` (its own
   *  handle when file-sourced) without leaving the current workbench behind
   *  a half-swapped state — swap, save, restore. */
  async function saveRecord(r: WorkbenchRecord): Promise<void> {
    const prev = active;
    const prevGroup = activeGroupId;
    adopt(projectOfRecord(r) ?? newWorkbench(), recordOf(r));
    try {
      await saveFlow();
    } finally {
      active = prev;
      activeGroupId = prevGroup;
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
        return; // the user dismissed the picker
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
    // Re-opening a file whose (sanitized) content already matches an existing
    // file-sourced record refreshes THAT record — no duplicate archive row.
    // The file's own group ids are kept as-is (they're identity, not labels).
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
    const name = (a.project.name || a.pendingName || fallbackName()).slice(0, MAX_NAME_LEN);
    const body = projectToJSON(a.project);
    const blob = () => new Blob([body], { type: "application/json" });

    const writeHandle = async (h: FileSystemFileHandle): Promise<void> => {
      const w = await h.createWritable();
      await w.write(blob());
      await w.close();
    };

    if (a.record?.fileHandle) {
      // re-open the SAME file: the grant lapses on reload, so re-ask inside
      // this click gesture (MDN: requestPermission needs transient activation).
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
        // remember the handle so the next save re-opens the SAME file
        a.record = { id: a.record!.id, source: a.record!.source, fileHandle: h };
        await writeHandle(h);
      } catch {
        return; // dismissed
      }
    } else {
      downloadBlob(`${name}.wcc`, blob);
    }
    if (a.project.groups.length === 0) a.pendingName = name; // keep the fallback visible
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

  // ---- small builders (the UI-GUIDE skins, no new shapes) ----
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

  // ---- handle ----
  return {
    refresh,
    select(objectId: string): void {
      // §12: land on the group containing the object (first one wins), open
      // its row — loading an archived workbench first when needed. If the
      // first refresh hasn't run yet, hold it for refresh().
      if (!active) {
        pendingSelect = objectId;
        return;
      }
      void resolveSelect(objectId);
    },
  };
}

/** Dispose a parsed building mesh (geometry + material) after its thumbnail
 *  is rendered. Structural types so this module needn't import three.js just
 *  to dispose. */
function disposeMesh(bm: BuildingMesh): void {
  bm.mesh.geometry.dispose();
  const mats = Array.isArray(bm.mesh.material) ? bm.mesh.material : [bm.mesh.material];
  mats.forEach((m) => m.dispose());
}

