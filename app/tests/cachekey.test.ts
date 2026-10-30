import { describe, expect, it } from "vitest";
import { cacheKey, dirAttr, fmtNum } from "../src/data/cachekey";

// Must byte-match scripts/convert_building_cfd.py:cache_key. The three
// golden vectors are the hand-computed ones in tests/python/test_convert.py
// (test_key_golden_vectors) — a SHA-256 port bug or a recipe divergence
// shows up here.
const BASE_ATTRS: Record<string, string> = {
  mirrors: "On",
  rims: "Standard",
  spoiler: "On",
  velocity: "10",
  windDirection: "az=270;el=0",
  windSpeed: "10",
  terrainType: "Open",
  buildingConfig: "tower_smooth",
};

describe("cacheKey (byte-match with Python converter)", () => {
  it("golden vector: base attrs", () => {
    expect(cacheKey(BASE_ATTRS)).toBe("dc799526c5707992");
  });

  it("golden vector: el=45", () => {
    expect(cacheKey({ ...BASE_ATTRS, windDirection: "az=270;el=45" })).toBe(
      "bb61cac4dd209151"
    );
  });

  it("golden vector: speed 15", () => {
    expect(
      cacheKey({ ...BASE_ATTRS, velocity: "15", windSpeed: "15" })
    ).toBe("550756363cdaadcd");
  });

  it("no collisions across the 24 (theta, phi) pre-bake grid", () => {
    const keys = new Set<string>();
    for (let th = 0; th < 360; th += 45) {
      for (const ph of [-45, 0, 45]) {
        keys.add(cacheKey({ ...BASE_ATTRS, windDirection: dirAttr(th, ph) }));
      }
    }
    expect(keys.size).toBe(24);
  });

  it("is order-independent in the attr map", () => {
    const flipped: Record<string, string> = {};
    for (const k of Object.keys(BASE_ATTRS).reverse()) flipped[k] = BASE_ATTRS[k]!;
    expect(cacheKey(flipped)).toBe("dc799526c5707992");
  });
});

describe("fmtNum (key-string form, matches Python _fmt_num)", () => {
  it("integer values have no decimal point", () => {
    expect(fmtNum(10)).toBe("10");
    expect(fmtNum(15.0)).toBe("15");
  });
  it("non-integer values use the shortest repr", () => {
    expect(fmtNum(37.5)).toBe("37.5");
  });
});

describe("dirAttr (windDirection attribute value)", () => {
  it("formats az=..;el=.. with fmtNum", () => {
    expect(dirAttr(270, 0)).toBe("az=270;el=0");
    expect(dirAttr(45, -45)).toBe("az=45;el=-45");
    expect(dirAttr(13.5, 7.5)).toBe("az=13.5;el=7.5");
  });
});
