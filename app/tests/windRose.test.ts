// Tests for the site wind-climate dataset + seams (src/data/windRose.ts) —
// Phase 6 §4.1. Pure: no DOM. The seams A1/A2 will sample from are
// `probabilities` (normalized 16-sector share of time), `dominantSector`,
// `sectorCenterAzimuth`, and `normalizeSectors`.

import { describe, expect, it } from "vitest";
import {
  SECTOR_COUNT,
  SECTOR_LABELS,
  WIND_ROSES,
  dominantSector,
  normalizeSectors,
  probabilities,
  sectorCenterAzimuth,
  windRoseByName,
} from "../src/data/windRose";

describe("sector geometry", () => {
  it("has 16 sectors and 16 labels, N first, clockwise", () => {
    expect(SECTOR_COUNT).toBe(16);
    expect(SECTOR_LABELS).toHaveLength(16);
    expect(SECTOR_LABELS[0]).toBe("N");
    expect(SECTOR_LABELS[4]).toBe("E");
    expect(SECTOR_LABELS[8]).toBe("S");
    expect(SECTOR_LABELS[12]).toBe("W");
    expect(SECTOR_LABELS[15]).toBe("NNW");
  });

  it("sectorCenterAzimuth places N=0, E=90, S=180, W=270 and steps 22.5°", () => {
    expect(sectorCenterAzimuth(0)).toBe(0);
    expect(sectorCenterAzimuth(1)).toBe(22.5);
    expect(sectorCenterAzimuth(4)).toBe(90);
    expect(sectorCenterAzimuth(8)).toBe(180);
    expect(sectorCenterAzimuth(12)).toBe(270);
    expect(sectorCenterAzimuth(15)).toBeCloseTo(337.5);
  });
});

describe("normalizeSectors", () => {
  it("scales a weight vector to a probability vector (sum 1)", () => {
    const p = normalizeSectors([1, 1, 1, 1]);
    expect(p).toHaveLength(4);
    for (const v of p) expect(v).toBeCloseTo(0.25);
    expect(p.reduce((a, b) => a + b, 0)).toBeCloseTo(1);
  });

  it("treats zero / negative entries as 0 and keeps the rest proportional", () => {
    const p = normalizeSectors([0, 3, -2, 3]);
    expect(p[0]).toBe(0);
    expect(p[2]).toBe(0);
    expect(p[1]).toBeCloseTo(0.5);
    expect(p[3]).toBeCloseTo(0.5);
  });

  it("yields all zeros (not NaN) for an empty or all-zero vector", () => {
    expect(normalizeSectors([])).toEqual([]);
    expect(normalizeSectors([0, 0, 0])).toEqual([0, 0, 0]);
  });
});

describe("built-in WIND_ROSES", () => {
  it("has a default (index 0) + several distinct cities", () => {
    expect(WIND_ROSES.length).toBeGreaterThanOrEqual(5);
    expect(WIND_ROSES[0]?.name).toBe("London, UK");
    const names = new Set(WIND_ROSES.map((r) => r.name));
    expect(names.size).toBe(WIND_ROSES.length); // no duplicate city names
  });

  for (const rose of WIND_ROSES) {
    it(`${rose.name}: 16 finite non-negative weights, probabilities sum to 1`, () => {
      expect(rose.weights).toHaveLength(16);
      for (const w of rose.weights) {
        expect(Number.isFinite(w)).toBe(true);
        expect(w).toBeGreaterThanOrEqual(0);
      }
      const p = probabilities(rose);
      expect(p.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 5);
      for (const v of p) expect(v).toBeGreaterThanOrEqual(0);
    });
  }
});

describe("dominantSector", () => {
  it("picks the largest sector with its compass label, azimuth and share", () => {
    // index 10 = SW, weight 40 → 40/(40+10)=0.8 of time
    const rose = {
      name: "t",
      weights: [0, 0, 0, 0, 0, 0, 0, 0, 0, 10, 40, 0, 0, 0, 0, 0],
      weibull: { k: 2, A: 5 },
    };
    const d = dominantSector(rose);
    expect(d.label).toBe("SW");
    expect(d.azDeg).toBe(225);
    expect(d.prob).toBeCloseTo(0.8);
  });

  it("breaks ties toward the earlier (smaller-index) sector", () => {
    const rose = {
      name: "t",
      weights: [5, 0, 5, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
      weibull: { k: 2, A: 5 },
    };
    expect(dominantSector(rose).label).toBe("N");
  });

  it("London's prevailing direction is SW (Atlantic)", () => {
    expect(dominantSector(windRoseByName("London, UK")!).label).toBe("SW");
  });
});

describe("windRoseByName", () => {
  it("finds a known city and returns undefined for an unknown one", () => {
    expect(windRoseByName("Melbourne, AU")?.weibull.A).toBe(6.5);
    expect(windRoseByName("Atlantis")).toBeUndefined();
  });
});
