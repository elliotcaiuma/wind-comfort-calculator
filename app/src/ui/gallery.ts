// The gallery page (Phase 3, P3.6): a card grid of the baked objects (one card
// per building+facade, its solved cases revealed on hover) and the visitor's
// uploads (view / rename / delete). Thin DOM over the pure card model +
// ordering (ui/galleryCard.ts) and the object store (data/objectStore.ts) — the
// card shape and the card ORDER live in the pure seam; this module renders each
// card (title + a 3-D object thumbnail + stats + actions + the hover slide-out
// panel) and wires the actions. A scene module — it touches the DOM, IndexedDB, and the
// thumbnail renderer — so it's fact-checked on :5174, not node-tested. The baked
// cases are loaded once by main.ts (P3.8) and handed in; only the (mutable)
// upload list is re-read on refresh, so `refresh()` reflects a fresh upload
// (P3.7) or a completed rename/delete.
import * as THREE from "three";
import { objectStore } from "../data/objectStore";
import { cleanName, MAX_NAME_LEN } from "../data/objectModel";
import { bakeConfigStore } from "../data/bakeConfigStore";
import {
  bakeTransform,
  scaleBox,
  scaleVertices,
  transformThreeVertices,
} from "../data/bakeConfig";
import { thetaDeg, type CaseEntry } from "../data/cases";
import {
  azimuthsOf,
  elevationsOf,
  galleryCards,
  resolveVariation,
  speedsOf,
  type CardAction,
  type CaseVariation,
  type GalleryCard,
} from "./galleryCard";
import { loadBuildingPly, parseBuildingPly } from "../viewer/building";
import { renderObjectThumb } from "../viewer/thumb";

export interface GalleryCallbacks {
  /** "View" on an uploaded card — main.ts navigates to the Viewer and loads the
   *  object (P3.8). Baked cards have no single "view": their variation rows fire
   *  {@link onViewCase} instead. */
  onView: (card: GalleryCard) => void;
  /** A solved case chosen from a baked card's hover overlay. */
  onViewCase: (key: string) => void;
  /** Fired after a delete, with the deleted object's id, so the caller can clean
   *  up any per-object data (e.g. its saved pre-bake config). */
  onDeleteObject?: (id: string) => void;
  /** Fired after a rename or delete changes the upload list. */
  onObjectsChanged?: () => void;
}

// Thumbnails are stable per object (group key for baked, object id for uploads),
// so cache the rendered data URL across refreshes to avoid re-fetching /
// re-parsing the same PLY on every render.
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

/** Render a card's thumbnail to a PNG data URL ("" when the card has no mesh
 *  source). Baked objects fetch their PLY; uploads parse the bytes in hand. An
 *  uploaded card reflects its saved Setup config (flip + scale), so its cache key
 *  includes the config's `updatedAt` — editing the config re-renders the thumbnail. */
async function thumbnailFor(card: GalleryCard): Promise<string> {
  const cfg =
    card.kind === "uploaded" ? await bakeConfigStore.get(card.id) : undefined;
  const cacheKey = cfg ? `${card.id}@${cfg.updatedAt}` : card.id;
  const cached = thumbCache.get(cacheKey);
  if (cached) return cached;
  const src = card.thumb;
  if (!src) return "";
  let url: string;
  try {
    if (src.kind === "baked") {
      const bm = await loadBuildingPly(src.url, src.zOffset);
      url = renderObjectThumb(bm.mesh);
      disposeMesh(bm.mesh);
    } else {
      const bm = parseBuildingPly(src.ply);
      if (cfg) {
        // scale the mesh uniformly (raw PLY units → metres) then re-orient by the
        // saved flip, so the card shows the object as the solve will bake it. The
        // float height is a pure z-translation — renderObjectThumb re-frames on the
        // mesh bbox, so it needn't be applied.
        const t = bakeTransform(scaleBox(bm.bbox, cfg.scale), cfg.flip);
        const pos = bm.mesh.geometry.getAttribute("position") as THREE.BufferAttribute;
        const srcArr = pos.array as Float32Array;
        pos.array.set(transformThreeVertices(scaleVertices(srcArr, cfg.scale), t));
        pos.needsUpdate = true;
      }
      url = renderObjectThumb(bm.mesh);
      disposeMesh(bm.mesh);
    }
  } catch {
    url = ""; // a missing/broken PLY just leaves the placeholder
  }
  thumbCache.set(cacheKey, url);
  return url;
}

/** Build the gallery into `container`. Renders the card grid (baked objects
 *  first, uploads newest-first) and wires the actions. `cases` are the baked
 *  cases, loaded once by the caller; the upload list is read from the object
 *  store on every render. Returns `{ refresh }` to re-read the upload list (after
 *  an upload lands in P3.7, or after the viewer shows one). */
export function makeGallery(
  container: HTMLElement,
  cases: CaseEntry[],
  cbs: GalleryCallbacks,
): { refresh: () => Promise<void> } {
  const grid = document.createElement("div");
  grid.className = "gallery";
  container.appendChild(grid);

  async function render(): Promise<void> {
    const objects = await objectStore.list();
    const cards = galleryCards(cases, objects);
    const children = cards.map(renderCard);
    if (objects.length === 0) {
      const hint = document.createElement("div");
      hint.className = "gallery-empty";
      hint.textContent = "No uploads yet — use the Upload page to add your own PLY.";
      children.push(hint);
    }
    grid.replaceChildren(...children);
  }

  function renderCard(card: GalleryCard): HTMLElement {
    const el = document.createElement("div");
    el.className = "gallery-card";

    const head = document.createElement("div");
    head.className = "gallery-cardhead";
    const kind = document.createElement("span");
    kind.className = "gallery-cardkind";
    kind.textContent = card.kind === "baked" ? "Baked" : "Yours";
    const title = document.createElement("div");
    title.className = "gallery-cardtitle";
    title.textContent = card.title;
    head.append(kind, title);
    el.appendChild(head);

    // the object preview: a placeholder until the thumbnail data URL resolves
    // (rendered async and cached, so the first paint isn't blocked on PLY IO).
    const thumb = document.createElement("div");
    thumb.className = "gallery-thumb";
    el.appendChild(thumb);
    if (card.thumb) {
      void thumbnailFor(card).then((url) => {
        if (!url) return;
        const img = document.createElement("img");
        img.alt = card.title;
        img.src = url;
        thumb.replaceChildren(img);
      });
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
      b.addEventListener("click", () => onAction(a, card, title));
      actions.appendChild(b);
    }
    el.appendChild(actions);

    // the hover slide-out panel: a baked object's wind selector (speed → φ → θ).
    if (card.variations && card.variations.length) {
      el.appendChild(panelFor(card.variations));
    }

    return el;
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

  function onAction(a: CardAction, card: GalleryCard, titleEl: HTMLElement): void {
    if (a === "view") cbs.onView(card);
    else if (a === "rename") startRename(card, titleEl);
    else void confirmDelete(card);
  }

  // Inline rename: swap the title for a text box; Enter/blur commits (trimmed,
  // capped), Escape or an empty field reverts.
  function startRename(card: GalleryCard, titleEl: HTMLElement): void {
    const input = document.createElement("input");
    input.type = "text";
    input.className = "gallery-rename-input";
    input.value = card.title;
    input.maxLength = MAX_NAME_LEN;
    let settled = false;
    const commit = async (save: boolean): Promise<void> => {
      if (settled) return;
      settled = true;
      const next = save ? cleanName(input.value) : null;
      if (next !== null && next !== card.title) {
        await objectStore.rename(card.id, next);
        cbs.onObjectsChanged?.();
      }
      await render();
    };
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") void commit(true);
      else if (e.key === "Escape") void commit(false);
    });
    input.addEventListener("blur", () => void commit(true));
    titleEl.replaceWith(input);
    input.focus();
    input.select();
  }

  async function confirmDelete(card: GalleryCard): Promise<void> {
    if (!confirm(`Delete "${card.title}"? This can't be undone.`)) return;
    await objectStore.remove(card.id);
    cbs.onDeleteObject?.(card.id); // clean up per-object data (e.g. its bake config)
    cbs.onObjectsChanged?.();
    await render();
  }

  void render();
  return { refresh: render };
}

const ACTION_LABEL: Record<CardAction, string> = {
  view: "View",
  rename: "Rename",
  delete: "Delete",
};
