// P3.4: the three-page router's pure state (ui/pages.ts) is node-testable — the
// Page set, the default page, and which page each action lands on. The .seg nav
// control (ui/nav.ts) is thin DOM over this and is fact-checked on :5174.
import { describe, expect, it } from "vitest";
import { DEFAULT_PAGE, PAGES, targetPage } from "../src/ui/pages";

describe("PAGES / DEFAULT_PAGE", () => {
  it("lists the three pages in nav-tab order", () => {
    expect([...PAGES]).toEqual(["gallery", "upload", "viewer"]);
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
  it("finishing an upload returns to the Gallery", () => {
    expect(targetPage({ type: "after-upload" })).toBe("gallery");
  });
});
