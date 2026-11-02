// P3.5: the unified gallery card (ui/galleryCard.ts) is pure / node-testable —
// one { id, title, kind, stats, actions } shape for a baked CaseEntry or an
// UploadedObject, so the gallery page (P3.6) renders one kind of card for both.
// The actions differ by kind: a baked case is baked data (view-only), an
// uploaded object is the visitor's (view / rename / delete). The .seg/inline
// DOM that renders these cards is thin and fact-checked on :5174.
import { describe, expect, it } from "vitest";
import { cardForCase, cardForObject, galleryCards } from "../src/ui/galleryCard";
import { caseFromSidecar, type CaseEntry } from "../src/data/cases";
import type { UploadedObject } from "../src/data/objectModel";
import { SIDECAR } from "./fixtures/sidecar";

// The baked card is grounded in the repo's real sidecar fixture (the same one
// cases.test.ts derives its entries from), so the card is exercised against a
// real 16-char key + real az/el/floatHeight shapes — not a hand-invented
// CaseEntry. SIDECAR is tower_smooth @ 10 m/s, azimuth 270°, ground.
const BAKED: CaseEntry = caseFromSidecar(SIDECAR);

function objectFixture(over: Partial<UploadedObject> = {}): UploadedObject {
  return {
    id: "obj-1",
    name: "My tower",
    ply: new ArrayBuffer(4096),
    createdAt: Date.parse("2026-11-02T10:00:00Z"),
    ...over,
  };
}

describe("cardForCase (baked)", () => {
  it("is a view-only baked card keyed by the case key", () => {
    const c = cardForCase(BAKED);
    expect(c.kind).toBe("baked");
    expect(c.id).toBe("dc799526c5707992");
    expect(c.actions).toEqual(["view"]);
  });
  it("titles from building + facade and stats wind / azimuth / elevation", () => {
    const c = cardForCase(BAKED);
    expect(c.title).toBe("tower smooth");
    expect(c.stats).toContainEqual({ label: "Wind", value: "10 m/s" });
    expect(c.stats).toContainEqual({ label: "Azimuth", value: "270°" });
    expect(c.stats).toContainEqual({ label: "Elevation", value: "0°" });
  });
  it("suffixes the title for a float case", () => {
    const c = cardForCase({ ...BAKED, floatHeight: 3 });
    expect(c.title).toBe("tower smooth (float h=3)");
  });
});

describe("cardForObject (uploaded)", () => {
  it("is a view/rename/delete card keyed by the object id, titled by name", () => {
    const c = cardForObject(objectFixture());
    expect(c.kind).toBe("uploaded");
    expect(c.id).toBe("obj-1");
    expect(c.title).toBe("My tower");
    expect(c.actions).toEqual(["view", "rename", "delete"]);
  });
  it("stats the upload date (YYYY-MM-DD) and the PLY size", () => {
    const c = cardForObject(objectFixture());
    expect(c.stats).toContainEqual({ label: "Uploaded", value: "2026-11-02" });
    expect(c.stats).toContainEqual({ label: "Size", value: "4 KB" });
  });
});

describe("galleryCards (order)", () => {
  const mkObj = (id: string, createdAt: number): UploadedObject => ({
    id,
    name: id,
    ply: new ArrayBuffer(16),
    createdAt,
  });
  it("lists baked cases first, then uploads newest-first", () => {
    const objects = [mkObj("b", 1000), mkObj("a", 3000), mkObj("c", 2000)];
    const ids = galleryCards([BAKED], objects).map((c) => c.id);
    expect(ids).toEqual(["dc799526c5707992", "a", "c", "b"]);
  });
  it("does not mutate the objects argument", () => {
    const objects = [mkObj("b", 1000), mkObj("a", 3000)];
    galleryCards([], objects);
    expect(objects.map((o) => o.id)).toEqual(["b", "a"]);
  });
  it("is empty when there are no cases and no uploads", () => {
    expect(galleryCards([], [])).toEqual([]);
  });
});

describe("unified shape", () => {
  it("both kinds emit the same five fields", () => {
    for (const c of [cardForCase(BAKED), cardForObject(objectFixture())]) {
      expect(Object.keys(c).sort()).toEqual(["actions", "id", "kind", "stats", "title"]);
      expect(typeof c.title).toBe("string");
      expect(Array.isArray(c.stats)).toBe(true);
      expect(Array.isArray(c.actions)).toBe(true);
    }
  });
});
