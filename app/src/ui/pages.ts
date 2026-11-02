// The three-page router's pure state (Phase 3, P3.4). No DOM — ui/nav.ts builds
// the top-bar .seg control from PAGES, and main.ts (P3.8) shows/hides the panels
// from the current Page. Keeping "which page an action lands on" here (node-
// testable) means the nav, the gallery's View, and the upload form all agree.

/** The three pages, in the order their tabs appear in the top-bar nav. */
export const PAGES = ["gallery", "upload", "viewer"] as const;
/** A page of the app. Derived from PAGES so the page set has one source of truth. */
export type Page = (typeof PAGES)[number];
/** Where the app opens: the gallery is the browse surface. */
export const DEFAULT_PAGE: Page = "gallery";
/** A user action that can change the current page. */
export type PageAction =
  | { type: "nav"; page: Page } // a top-bar tab was chosen
  | { type: "view-object" } // "View" on a gallery card -> open it in the Viewer
  | { type: "after-upload" }; // the upload form finished -> back to the gallery

/** Which page an action lands on. Centralizes the "action -> page" mapping so
 *  nav.ts, gallery.ts and upload.ts all agree (and it stays node-testable). */
export function targetPage(action: PageAction): Page {
  switch (action.type) {
    case "nav":
      return action.page;
    case "view-object":
      return "viewer";
    case "after-upload":
      return "gallery";
  }
}
