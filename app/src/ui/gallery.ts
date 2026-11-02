// The gallery page (Phase 3, P3.6): a card grid of the baked cases (view-only)
// and the visitor's uploads (view / rename / delete). Thin DOM over the pure
// card model + ordering (ui/galleryCard.ts) and the object store
// (data/objectStore.ts) — the card shape and the card ORDER live in the pure
// seam; this module only renders and wires the three actions. A scene module —
// it touches the DOM and the browser's IndexedDB — so it's fact-checked on
// :5174, not node-tested. The baked cases are loaded once by main.ts (P3.8) and
// handed in; only the (mutable) upload list is re-read on refresh, so `refresh()`
// reflects a fresh upload (P3.7) or a completed rename/delete.
import { objectStore } from "../data/objectStore";
import { cleanName, MAX_NAME_LEN } from "../data/objectModel";
import type { CaseEntry } from "../data/cases";
import { galleryCards, type CardAction, type GalleryCard } from "./galleryCard";

export interface GalleryCallbacks {
  /** "View" on a card — main.ts navigates to the Viewer and loads it (P3.8). */
  onView: (card: GalleryCard) => void;
  /** Fired after a rename or delete changes the upload list. */
  onObjectsChanged?: () => void;
}

/** Build the gallery into `container`. Renders the card grid (baked first,
 *  uploads newest-first) and wires View / Rename (inline) / Delete (confirm).
 *  `cases` are the baked cases, loaded once by the caller; the upload list is
 *  read from the object store on every render. Returns `{ refresh }` to re-read
 *  the upload list (after an upload lands in P3.7, or after the viewer shows one). */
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
    return el;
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
