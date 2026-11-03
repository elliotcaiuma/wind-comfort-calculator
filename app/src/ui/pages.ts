// The page router's pure state (Phase 3, P3.4; the Setup tab is 3C). No DOM —
// ui/nav.ts builds the top-bar .seg control from PAGES, and main.ts (P3.8)
// shows/hides the panels from the current Page. Keeping "which page an action
// lands on" here (node-testable) means the nav, the gallery's View, and the
// upload form all agree.

/** The pages, in the order their tabs appear in the top-bar nav. Order is the
 *  browse → build → view flow: Gallery (browse), Workbench (add objects, set
 *  shared conditions, run the batch solve — Phase 5; it replaces the old
 *  Upload + Setup tabs), Viewer (see the result). */
export const PAGES = ["gallery", "workbench", "viewer"] as const;
/** A page of the app. Derived from PAGES so the page set has one source of truth. */
export type Page = (typeof PAGES)[number];
/** Where the app opens: the gallery is the browse surface. */
export const DEFAULT_PAGE: Page = "gallery";
/** A user action that can change the current page. */
export type PageAction =
  | { type: "nav"; page: Page } // a top-bar tab was chosen
  | { type: "view-object" } // "View" on a gallery card -> open it in the Viewer
  | { type: "simulate-object" }; // Viewer object-mode "Simulate" -> Workbench (pre-select it)

/** Which page an action lands on. Centralizes the "action -> page" mapping so
 *  nav.ts and gallery.ts agree (and it stays node-testable). */
export function targetPage(action: PageAction): Page {
  switch (action.type) {
    case "nav":
      return action.page;
    case "view-object":
      return "viewer";
    case "simulate-object":
      return "workbench";
  }
}

/** What the Viewer page is showing: nothing yet, a baked CFD case (full field),
 *  an uploaded object (mesh only — no field until the solve), or a SOLVED
 *  uploaded object (mesh + the live solve's field). Drives the top bar (the case
 *  picker vs the object-mode block vs neither). */
export type ViewerMode = "empty" | "case" | "object" | "solved";

/** Which top-bar / aside blocks are visible for a (page, viewer-mode) pair.
 *  Pure so main.ts stays a thin DOM adapter and the mapping stays node-testable. */
export interface TopbarVisibility {
  /** the baked-case picker (building / facade / speed / azimuth). */
  casePicker: boolean;
  /** the object-mode block (object name + the stubbed Simulate). */
  objectMode: boolean;
  /** the metrics aside (+ the Display menu inside it) — only with a loaded field. */
  metrics: boolean;
}

/** The (page, viewer-mode) -> top-bar visibility mapping. The Viewer page shows
 *  the case picker in "case" mode and the object-mode block in "object" or
 *  "solved" mode (a solved upload has no case picker); the metrics aside is only
 *  meaningful once a case's field is loaded (a "case" or "solved" view). */
export function topbarVisibility(page: Page, mode: ViewerMode): TopbarVisibility {
  const inViewer = page === "viewer";
  return {
    casePicker: inViewer && mode === "case",
    objectMode: inViewer && (mode === "object" || mode === "solved"),
    metrics: mode === "case" || mode === "solved",
  };
}
