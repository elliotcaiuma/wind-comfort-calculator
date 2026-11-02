// The top-bar page nav (Phase 3, P3.4): the .seg control that switches between
// the Gallery / Upload / Setup / Viewer pages. Thin DOM over the pure
// ui/pages.ts. The
// active tab is the source of truth, and there is ONE place that moves it —
// `setActive`, used both by a tab click and by main.ts (P3.8) when it navigates
// programmatically (View on a card, a finished upload). makeNav returns a handle
// so the caller can drive the active tab without poking the DOM.
import { PAGES, type Page } from "./pages";

const LABELS: Record<Page, string> = {
  gallery: "Gallery",
  upload: "Upload",
  setup: "Setup",
  viewer: "Viewer",
};

/** A built nav: `el` is the `.seg` control to mount; `setActive` moves the
 *  active tab (idempotent, does not fire `onSelect` — it is a sync, not a click). */
export interface NavHandle {
  el: HTMLElement;
  setActive: (page: Page) => void;
}

/** Build the top-bar page nav. `initial` is the active tab; `onSelect` fires
 *  with the chosen page when a different tab is clicked (a click on the already-
 *  active tab is a no-op). Programmatic navigation moves the tab via the
 *  returned `setActive`, the same path a click takes. */
export function makeNav(initial: Page, onSelect: (page: Page) => void): NavHandle {
  const group = document.createElement("span");
  group.className = "seg";
  const btns = new Map<Page, HTMLButtonElement>();
  const setActive = (page: Page): void => {
    for (const [p, b] of btns) b.classList.toggle("active", p === page);
  };
  for (const page of PAGES) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "seg-btn";
    b.textContent = LABELS[page];
    b.addEventListener("click", () => {
      if (b.classList.contains("active")) return; // no-op if already active
      setActive(page);
      onSelect(page);
    });
    group.appendChild(b);
    btns.set(page, b);
  }
  setActive(initial);
  return { el: group, setActive };
}
