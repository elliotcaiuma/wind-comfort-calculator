// P3.4 (the Setup tab is 3C): the page router's pure state (ui/pages.ts) is
// node-testable — the Page set, the default page, and which page each action
// lands on. The .seg nav control (ui/nav.ts) is thin DOM over this and is
// fact-checked on :5174.
import { describe, expect, it } from "vitest";
import { DEFAULT_PAGE, PAGES, targetPage, topbarVisibility } from "../src/ui/pages";

describe("PAGES / DEFAULT_PAGE", () => {
  it("lists the pages in nav-tab order (browse → workbench → view flow)", () => {
    expect([...PAGES]).toEqual(["gallery", "workbench", "viewer"]);
  });
  it("opens on the gallery (the browse surface)", () => {
    expect(DEFAULT_PAGE).toBe("gallery");
  });
});

describe("targetPage", () => {
  it("a nav choice lands on the chosen page", () => {
    for (const page of PAGES) expect(targetPage({ type: "nav", page })).toBe(page);
  });
  it("View on a gallery card opens the Viewer", () => {
    expect(targetPage({ type: "view-object" })).toBe("viewer");
  });
  it("Simulate on a viewed object routes to the Workbench (to run its solve)", () => {
    expect(targetPage({ type: "simulate-object" })).toBe("workbench");
  });
});

describe("topbarVisibility", () => {
  it("shows the case picker only in the Viewer's baked-case mode", () => {
    expect(topbarVisibility("viewer", "case").casePicker).toBe(true);
    expect(topbarVisibility("viewer", "object").casePicker).toBe(false);
    expect(topbarVisibility("viewer", "empty").casePicker).toBe(false);
    // off the Viewer page the case picker is always hidden, even for a case.
    expect(topbarVisibility("gallery", "case").casePicker).toBe(false);
  });
  it("shows the object-mode block only in the Viewer's object mode", () => {
    expect(topbarVisibility("viewer", "object").objectMode).toBe(true);
    expect(topbarVisibility("viewer", "case").objectMode).toBe(false);
    expect(topbarVisibility("workbench", "object").objectMode).toBe(false);
  });
  it("shows the metrics aside whenever a case's field is loaded (page-independent)", () => {
    expect(topbarVisibility("viewer", "case").metrics).toBe(true);
    expect(topbarVisibility("gallery", "case").metrics).toBe(true);
    expect(topbarVisibility("viewer", "object").metrics).toBe(false);
    expect(topbarVisibility("viewer", "empty").metrics).toBe(false);
  });
  it("a solved upload shows the object block + metrics but no case picker", () => {
    const vis = topbarVisibility("viewer", "solved");
    expect(vis.objectMode).toBe(true);
    expect(vis.metrics).toBe(true);
    expect(vis.casePicker).toBe(false);
    // off the Viewer page the object block still hides, but the field stays loaded
    expect(topbarVisibility("gallery", "solved").metrics).toBe(true);
    expect(topbarVisibility("gallery", "solved").objectMode).toBe(false);
  });
  it("the Workbench page hides the Viewer's top-bar blocks (case picker + object-mode)", () => {
    // (metrics is page-independent by design - it tracks the loaded field, and
    // its DOM element lives inside the hidden Viewer page, so it can't show here.)
    for (const mode of ["empty", "case", "object", "solved"] as const) {
      const vis = topbarVisibility("workbench", mode);
      expect(vis.casePicker).toBe(false);
      expect(vis.objectMode).toBe(false);
    }
  });
});
