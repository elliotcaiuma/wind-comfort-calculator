// The gallery page (Phase 3, P3.6; workbench cards 2026-11-07): a card grid of
// the baked objects (one card per building+facade, its solved cases revealed on
// hover) and the visitor's WORKBENCHES (one card per archived workbench with
// ≥1 done solve — its objects as a 2 s thumbnail carousel, its done results as
// job rows in the hover panel, and an Open that loads it in the Workbench tab).
// A "Upload workbench" button imports a portable .wcc into the archive in
// place (no navigation). Thin DOM over the pure card model + ordering
// (ui/galleryCard.ts) and the object + workbench stores — the card shape and
// the card ORDER live in the pure seam; this module renders each card (title +
// a 3-D object thumbnail or carousel + stats + actions + the hover slide-out
// panel) and wires the actions. A scene module — it touches the DOM, IndexedDB,
// and the thumbnail renderer — so it's fact-checked on :5174, not node-tested.
// The baked cases are loaded once by main.ts and handed in; the object +
// workbench lists are re-read on every render, so `refresh()` reflects a fresh
// solve, a .wcc upload, or an object change. Per-object cards were removed
// 2026-11-07 (the Gallery is workbench-centric — .claude/GALLERY-
// REQUIREMENTS.md); object rename/delete lives in Workbench → OBJECTS.
import * as THREE from "three";
import { objectStore } from "../data/objectStore";
import { projectOfRecord, workbenchStore } from "../data/workbenchStore";
import { bakeConfigStore } from "../data/bakeConfigStore";
import { bakeTransform, fluidLabel, transformThreeVertices } from "../data/bakeConfig";
import { thetaDeg, type CaseEntry } from "../data/cases";
import {
  azimuthsOf,
  elevationsOf,
  galleryCards,
  resolveVariation,
  speedsOf,
  type CardAction,
  type CardKind,
  type CaseVariation,
  type GalleryCard,
  type ThumbSource,
  type WorkbenchCardInput,
  type WorkbenchJobRow,
} from "./galleryCard";
import type { UploadedObject } from "../data/objectModel";
import { loadBuildingPly, parseBuildingPly } from "../viewer/building";
import { renderObjectThumb } from "../viewer/thumb";

export interface GalleryCallbacks {
  /** A solved case chosen from a baked card's hover overlay. */
  onViewCase: (key: string) => void;
  /** A job row clicked on a workbench card's hover panel — main.ts opens that
   *  job's solved field in the Viewer (viewSolvedResult). */
  onViewJob?: (objectId: string, resultKey: string) => void;
  /** "Open" on a workbench card — main.ts loads that workbench (by record id,
   *  the card's id) in the Workbench tab and switches the page. */
  onOpenWorkbench?: (card: GalleryCard) => void;
  /** "Delete" on a workbench card — main.ts removes the workbench from the
   *  archive (confirming first; its objects stay in the library) and re-renders
   *  the gallery. The card's id is the archive record to drop. */
  onDeleteWorkbench?: (card: GalleryCard) => void;
  /** "Upload workbench" — main.ts picks a .wcc (the shared picker) and imports
   *  it into the archive WITHOUT switching the active workbench, and returns
   *  the status line to show ("" on a plain success). */
  onUploadWorkbench?: () => Promise<string>;
}

// Thumbnails are stable per object (object id for library objects, mesh URL
// for baked), so cache the rendered data URL across refreshes to avoid
// re-fetching / re-parsing the same PLY on every render.
const thumbCache = new Map<string, string>();

/** Dispose a parsed building mesh (geometry + material) after its thumbnail is
 *  rendered. Structural types so this module needn't import three.js just to
 *  dispose. */
function disposeMesh(mesh: {
  geometry: { dispose(): void };
  material: { dispose(): void } | { dispose(): void }[];
}): void {
  mesh.geometry.dispose();
  (Array.isArray(mesh.material) ? mesh.material : [mesh.material]).forEach((m) =>
    m.dispose()
  );
}

/** Render a library object's thumbnail to a PNG data URL ("" when the PLY
 *  won't parse). The card reflects the object's saved Setup config (flip only —
 *  scale/float drop, the thumb re-frames on the mesh bbox), so the cache key
 *  includes the config's `updatedAt` — editing the config re-renders it. */
async function objectThumb(obj: UploadedObject): Promise<string> {
  const cfg = await bakeConfigStore.get(obj.id);
  const cacheKey = cfg ? `${obj.id}@${cfg.updatedAt}` : obj.id;
  const cached = thumbCache.get(cacheKey);
  if (cached) return cached;
  let url: string;
  try {
    const bm = parseBuildingPly(obj.ply);
    if (cfg) {
      const t = bakeTransform(bm.bbox, cfg.flip);
      const pos = bm.mesh.geometry.getAttribute("position") as THREE.BufferAttribute;
      pos.array.set(transformThreeVertices(pos.array as Float32Array, t));
      pos.needsUpdate = true;
    }
    url = renderObjectThumb(bm.mesh);
    disposeMesh(bm.mesh);
  } catch {
    url = ""; // a missing/broken PLY just leaves the placeholder
  }
  thumbCache.set(cacheKey, url);
  return url;
}

/** Render a baked object's thumbnail (its PLY fetched by URL, the float height
 *  lifting it) to a PNG data URL ("" on a fetch/parse failure). */
async function bakedThumb(src: ThumbSource): Promise<string> {
  const cached = thumbCache.get(src.url);
  if (cached) return cached;
  let url: string;
  try {
    const bm = await loadBuildingPly(src.url, src.zOffset);
    url = renderObjectThumb(bm.mesh);
    disposeMesh(bm.mesh);
  } catch {
    url = "";
  }
  thumbCache.set(src.url, url);
  return url;
}

/** Build the gallery into `container`. Renders the card grid (baked objects
 *  first, then workbench cards most-recently-solved first) and wires the
 *  actions + the Upload-workbench button. `cases` are the baked cases, loaded
 *  once by the caller; the object + workbench lists are read from the stores on
 *  every render. Returns `{ refresh }` to re-read them (after a solve lands, a
 *  .wcc import, or an object change). */
export function makeGallery(
  container: HTMLElement,
  cases: CaseEntry[],
  cbs: GalleryCallbacks,
): { refresh: () => Promise<void> } {
  // header row: the Upload-workbench button + its status line (the import's
  // honest result — "no solved results in that workbench file" when there's
  // no card to add, the import count otherwise).
  const header = document.createElement("div");
  header.className = "gallery-header";
  const uploadBtn = document.createElement("button");
  uploadBtn.type = "button";
  uploadBtn.className = "reset-view";
  uploadBtn.textContent = "⤒ Upload workbench";
  const status = document.createElement("div");
  status.className = "gallery-status";
  status.hidden = true;
  header.append(uploadBtn, status);
  container.appendChild(header);

  const grid = document.createElement("div");
  grid.className = "gallery";
  container.appendChild(grid);

  // The carousel 2 s timers — cleared on EVERY re-render (the old cards' DOM
  // is replaced), so a refresh can never leave a cycle pointing at a removed
  // img. The render token closes the async window too: carouselFor registers
  // its interval only AFTER its thumbnails resolve, so a re-render that lands
  // while they render must disqualify that late registration (a timer cycling
  // a detached img that stopCarousels already ran past).
  let carousels: ReturnType<typeof setInterval>[] = [];
  let renderSeq = 0;
  const stopCarousels = (): void => {
    for (const t of carousels) clearInterval(t);
    carousels = [];
  };

  async function render(): Promise<void> {
    const seq = ++renderSeq;
    const [objects, records] = await Promise.all([
      objectStore.list(),
      workbenchStore.list(),
    ]);
    const inputs: WorkbenchCardInput[] = [];
    for (const r of records) {
      const p = projectOfRecord(r);
      if (p) inputs.push({ id: r.id, name: r.name, savedAt: r.savedAt, project: p });
    }
    const cards = galleryCards(cases, inputs, objects);
    const children = cards.map((c) => renderCard(c, seq));
    if (!cards.some((c) => c.kind === "workbench")) {
      const hint = document.createElement("div");
      hint.className = "gallery-empty";
      hint.textContent =
        "No solved workbenches yet — add objects in the Workbench and run a solve to see results here.";
      children.push(hint);
    }
    // A newer render started while the store lists were in flight — its grid
    // (and its carousel timers) are the live ones; this one is stale and must
    // not clobber them.
    if (seq !== renderSeq) return;
    stopCarousels();
    grid.replaceChildren(...children);
  }

  function renderCard(card: GalleryCard, seq: number): HTMLElement {
    const el = document.createElement("div");
    el.className = "gallery-card";

    const head = document.createElement("div");
    head.className = "gallery-cardhead";
    const kind = document.createElement("span");
    kind.className = "gallery-cardkind";
    kind.textContent = KIND_LABEL[card.kind];
    const title = document.createElement("div");
    title.className = "gallery-cardtitle";
    title.textContent = card.title;
    head.append(kind, title);
    el.appendChild(head);

    // the object preview: a placeholder until the thumbnail data URL resolves
    // (rendered async and cached, so the first paint isn't blocked on PLY IO).
    // A workbench card instead gets its carousel (one object → static, several
    // → the 2 s cycle).
    const thumb = document.createElement("div");
    thumb.className = "gallery-thumb";
    el.appendChild(thumb);
    if (card.kind === "baked" && card.thumb) {
      void bakedThumb(card.thumb).then((url) => {
        if (!url) return;
        const img = document.createElement("img");
        img.alt = card.title;
        img.src = url;
        thumb.replaceChildren(img);
      });
    } else if (card.carousel && card.carousel.length) {
      void carouselFor(card.carousel, thumb, seq);
    }

    if (card.stats.length) {
      const dl = document.createElement("dl");
      dl.className = "metrics";
      for (const s of card.stats) {
        const dt = document.createElement("dt");
        dt.textContent = s.label;
        const dd = document.createElement("dd");
        dd.textContent = s.value;
        dl.append(dt, dd);
      }
      el.appendChild(dl);
    }

    const actions = document.createElement("div");
    actions.className = "gallery-cardactions";
    for (const a of card.actions) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "reset-view";
      b.textContent = ACTION_LABEL[a];
      b.addEventListener("click", () => onAction(a, card));
      actions.appendChild(b);
    }
    el.appendChild(actions);

    // the hover slide-out panel: a baked object's wind selector (speed → φ → θ),
    // a workbench's done-result job rows.
    if (card.variations && card.variations.length) {
      el.appendChild(panelFor(card.variations));
    } else if (card.jobRows && card.jobRows.length) {
      el.appendChild(jobPanelFor(card.jobRows));
    }

    return el;
  }

  /** The workbench card's thumbnail: one object renders once (a static
   *  thumbnail); several cycle to the next every 2 s over the PRE-RENDERED data
   *  URLs — no re-render per tick. A thumbnail that fails to render is skipped,
   *  never a blank frame. `seq` is the render that created this card — a newer
   *  render means this card's DOM was already replaced, so a late-resolving
   *  thumbnail (or its timer) is dropped instead of cycling a detached img. */
  async function carouselFor(
    objects: UploadedObject[],
    thumb: HTMLElement,
    seq: number
  ): Promise<void> {
    // pair each object with ITS rendered thumbnail (a failed render is
    // skipped, never a blank frame) — the pair keeps the frame's alt in step
    // with the object being shown
    const urls = await Promise.all(objects.map(objectThumb));
    const pairs = objects
      .map((o, i) => ({ o, url: urls[i]! }))
      .filter((p) => p.url !== "");
    if (pairs.length === 0) return;
    if (seq !== renderSeq || !thumb.isConnected) return; // a newer render took over
    const img = document.createElement("img");
    img.alt = pairs[0]!.o.name;
    thumb.appendChild(img);
    img.src = pairs[0]!.url;
    if (pairs.length === 1) return;
    let i = 0;
    const t = setInterval(() => {
      i = (i + 1) % pairs.length;
      img.src = pairs[i]!.url;
      img.alt = pairs[i]!.o.name;
    }, 2000);
    carousels.push(t);
  }

  /** The hover-revealed slide-out panel: three cascading dropdowns — speed →
   *  φ (azimuth) → θ (polar from up, shown as 90 − el) — that resolve to one
   *  solved case, plus a View button. Slides out to the card's right via CSS
   *  (`.gallery-card:hover`). The option lists + resolution are the pure seams
   *  in ui/galleryCard.ts; the θ/φ display conversion happens here (the select
   *  VALUES stay the data az/el). */
  function panelFor(variations: CaseVariation[]): HTMLElement {
    const box = document.createElement("div");
    box.className = "gallery-cardpanel";

    const head = document.createElement("div");
    head.className = "gallery-panel-head";
    head.textContent = `${variations.length} solved cases`;
    box.appendChild(head);

    const mkRow = (label: string): HTMLSelectElement => {
      const r = document.createElement("div");
      r.className = "gallery-panelrow";
      const lab = document.createElement("label");
      lab.textContent = label;
      const s = document.createElement("select");
      r.append(lab, s);
      box.appendChild(r);
      return s;
    };
    const speedSel = mkRow("Speed");
    const phiSel = mkRow("φ");
    const thetaSel = mkRow("θ");

    // an honest note while only horizontal cases are solved: θ has a single
    // (90°) value — more wind angles appear the moment elevation cases bake.
    if (variations.every((v) => v.el === 0)) {
      const hint = document.createElement("div");
      hint.className = "gallery-panelhint";
      hint.textContent =
        "θ: horizontal (90°) only — more angles once elevation cases bake.";
      box.appendChild(hint);
    }

    const view = document.createElement("button");
    view.type = "button";
    view.className = "reset-view";
    view.textContent = "View";
    box.appendChild(view);

    // live cascade state (data az/el internally; θ is display-only)
    let speed = 0;
    let az = 0;
    let el = 0;

    const fillSelect = (
      s: HTMLSelectElement,
      entries: [string, string][],
      current: string
    ): void => {
      s.replaceChildren();
      for (const [value, label] of entries) {
        const o = document.createElement("option");
        o.value = value;
        o.textContent = label;
        s.appendChild(o);
      }
      s.value = current;
    };

    function populate(): void {
      const speeds = speedsOf(variations);
      speed = speeds.includes(speed) ? speed : (speeds[0] ?? 0);
      fillSelect(speedSel, speeds.map((s) => [String(s), `${s} m/s`]), String(speed));
      const azs = azimuthsOf(variations, speed);
      az = azs.includes(az) ? az : (azs[0] ?? 0);
      fillSelect(phiSel, azs.map((a) => [String(a), `${a}°`]), String(az));
      const els = elevationsOf(variations, speed, az);
      el = els.includes(el) ? el : (els[0] ?? 0);
      // θ select: value = el (data), label = θ = 90 − el (display)
      fillSelect(thetaSel, els.map((e) => [String(e), `${thetaDeg(e)}°`]), String(el));
      view.disabled = resolveVariation(variations, speed, az, el) == null;
    }

    speedSel.addEventListener("change", () => { speed = Number(speedSel.value); populate(); });
    phiSel.addEventListener("change", () => { az = Number(phiSel.value); populate(); });
    thetaSel.addEventListener("change", () => { el = Number(thetaSel.value); populate(); });
    view.addEventListener("click", () => {
      const v = resolveVariation(variations, speed, az, el);
      if (v) cbs.onViewCase(v.key);
    });

    populate();
    return box;
  }

  /** The workbench card's hover panel: one row per DONE result —
   *  `object · <speed> m/s · θ <θ>° · φ <φ>° · <fluid>` (+ `Cd …` when the
   *  job carries one) — the same rows the SOLVING tab lists, not a cascade
   *  (it stays clear when several objects in the workbench are solved). The
   *  fluid tag (`fluidLabel`) is part of the job's combo identity, so a water
   *  solve of the same wind gets its own row. A row's click opens that job's
   *  solved field. The row data (the done + resultKey gate, the
   *  objectIds-then-at order, the deleted-object name fallback) is the pure
   *  `jobRowsOf` seam. */
  function jobPanelFor(rows: WorkbenchJobRow[]): HTMLElement {
    const box = document.createElement("div");
    box.className = "gallery-cardpanel";

    const head = document.createElement("div");
    head.className = "gallery-panel-head";
    head.textContent = `${rows.length} solved result${rows.length === 1 ? "" : "s"}`;
    box.appendChild(head);

    for (const r of rows) {
      const row = document.createElement("div");
      row.className = "gallery-jobrow";
      row.title = "open this solved result in the Viewer";
      const label = document.createElement("span");
      label.className = "gallery-jobrowlabel";
      label.textContent =
        `${r.objectName} · ${r.speed} m/s · θ ${r.thetaDeg}° · φ ${r.phiDeg}° · ${fluidLabel(r.fluid)}`;
      label.title = label.textContent; // the full row when it ellipsizes
      row.appendChild(label);
      if (r.cd != null) {
        const chip = document.createElement("span");
        chip.className = "gallery-jobrowcd";
        chip.textContent = `Cd ${r.cd.toFixed(3)}`;
        row.appendChild(chip);
      }
      row.addEventListener("click", () => cbs.onViewJob?.(r.objectId, r.resultKey));
      box.appendChild(row);
    }
    return box;
  }

  function onAction(a: CardAction, card: GalleryCard): void {
    if (a === "open") cbs.onOpenWorkbench?.(card);
    else if (a === "delete") cbs.onDeleteWorkbench?.(card);
  }

  uploadBtn.addEventListener("click", async () => {
    if (!cbs.onUploadWorkbench) return;
    uploadBtn.disabled = true;
    let msg: string;
    try {
      msg = await cbs.onUploadWorkbench();
    } catch (e) {
      msg = `upload failed: ${(e as Error).message}`;
    } finally {
      uploadBtn.disabled = false;
    }
    status.textContent = msg;
    status.hidden = msg === "";
    await render();
  });

  void render();
  return { refresh: render };
}

const ACTION_LABEL: Record<CardAction, string> = {
  open: "Open",
  delete: "Delete",
};

const KIND_LABEL: Record<CardKind, string> = {
  baked: "Baked",
  workbench: "Workbench",
};
