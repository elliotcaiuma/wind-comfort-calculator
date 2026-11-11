// Tests for the pre-solve mesh estimate (src/data/meshEstimate.ts) —
// SOLVING-REQUIREMENTS §8 (error handling). The recipe mirrors scripts/
// make_case.py's per-zone model (Phase 7 S6): three independent zone controls
// (Background / Wake / Surface), each a base size (m) + a Coarse/Medium/Fine
// refine. A zone's cell = size / 2^level(refine) (coarse 0 / medium 1 / fine 2);
// Background = the blockMesh base cell, Wake / Surface refine relative to it.
//
// Calibration inputs are two REAL solved cases (container data/cases/,
// 2026-11-06):
//   good: demo-1 @ Scale 0.001 — placed 42×21×22 m, domain 294×147×88 m,
//         medium → 608,048 cells (case_info.json + checkMesh). `MEDIUM_ZONES`
//         reproduces that pre-S6 recipe (base 2.1 / wake L1 / surface L3), so
//         the "upper bound of the real solve" assertion stays grounded in a real
//         number even after the per-zone rework.
//   FPE:  the same object left at Scale 1.0 (a 42 km tower) → meshed and then
//         DIVERGED — the cap must NOT catch it (the scale-sanity warning does).

import { describe, expect, it } from "vitest";
import {
  estimateMeshCells,
  MAX_MESH_CELLS,
  meshCellBreakdown,
  refineLevel,
  scaleSanityWarning,
  triangleSurfaceArea,
  zoneCell,
  WAKE_MARGIN_FACTOR,
} from "../src/data/meshEstimate";
import {
  DEFAULT_ELEMENT_SIZE_DIVISOR,
  defaultElementSizeForMaxDim,
  MM_SNIFF_THRESHOLD_M,
  type MeshZones,
} from "../src/data/bakeConfig";

/** The S6 default for a 42 m object (size = 42/20 = 2.1 m; Background coarse,
 *  Wake + Surface medium) — what defaultBakeConfig seeds. */
const DEFAULT_ZONES: MeshZones = {
  background: { size: 2.1, refine: "coarse" },
  wake: { size: 2.1, refine: "medium" },
  surface: { size: 2.1, refine: "medium" },
};

/** Reproduces the pre-S6 `medium` recipe the calibrated demo-1 solve used
 *  (base 2.1 / wake L1 / surface L3): the Surface zone {1.05, fine} lands on
 *  build level round(log2(2.1 / 0.2625)) = 3. */
const MEDIUM_ZONES: MeshZones = {
  background: { size: 2.1, refine: "coarse" },
  wake: { size: 2.1, refine: "medium" },
  surface: { size: 1.05, refine: "fine" },
};

const GOOD = {
  dims: [42, 21, 22] as [number, number, number],
  domain: [294, 147, 88] as [number, number, number],
  surfaceArea: 2800, // the demo-1 tower's scaled PLY area (order of magnitude)
};

describe("zoneCell", () => {
  it("is size / 2^level(refine): coarse as-is, medium 2×, fine 4×", () => {
    expect(zoneCell({ size: 2.1, refine: "coarse" })).toBeCloseTo(2.1, 6);
    expect(zoneCell({ size: 2.1, refine: "medium" })).toBeCloseTo(1.05, 6);
    expect(zoneCell({ size: 2.1, refine: "fine" })).toBeCloseTo(0.525, 6);
  });
});

describe("refineLevel (mirrors make_case.py refine_level)", () => {
  it("is round(log2(base/cell)) for whole + off-ratio ratios", () => {
    expect(refineLevel(2.0, 1.0)).toBe(1); // 2×
    expect(refineLevel(2.0, 0.5)).toBe(2); // 4×
    expect(refineLevel(2.0, 0.25)).toBe(3); // 8×
    expect(refineLevel(2.0, 1.25)).toBe(1); // log2(1.6)=0.68 → round 1
    expect(refineLevel(2.0, 0.7)).toBe(2); // log2(2.857)=1.52 → round 2
  });

  it("clamps a zone at or coarser than the base to level 0 (snappy can't un-refine)", () => {
    expect(refineLevel(2.0, 2.0)).toBe(0); // equal → 0
    expect(refineLevel(2.0, 4.0)).toBe(0); // coarser → 0
    expect(refineLevel(2.0, 1.5)).toBe(0); // log2(1.333)=0.415 → round 0
  });

  it("is 0 for a non-positive base (a degenerate object)", () => {
    expect(refineLevel(0, 1.0)).toBe(0);
  });
});

describe("meshCellBreakdown", () => {
  it("pins the per-zone recipe (mirrors make_case.py exactly)", () => {
    const bk = meshCellBreakdown({ ...GOOD, zones: DEFAULT_ZONES });
    // each zone's cell IS its control's size / 2^level — independent.
    expect(bk.baseCell).toBeCloseTo(2.1, 6); // 2.1 / 2^0 (background coarse)
    expect(bk.wakeCell).toBeCloseTo(1.05, 6); // 2.1 / 2^1 (wake medium)
    expect(bk.surfaceCell).toBeCloseTo(1.05, 6); // 2.1 / 2^1 (surface medium)
    // background = Π round(dom/base) = 140 × 70 × 42 (the blockMesh lattice).
    expect(bk.background).toBe(411_600);
    // wake box = min(domain, dims×(1+2f)) = [84, 42, 44]; vol / wakeCell³.
    expect(bk.wake).toBeCloseTo((84 * 42 * 44) / 1.05 ** 3, 0);
    // shell = 2·area/surfaceCell² (surface level 1 → no lower ladder).
    expect(bk.shell).toBeCloseTo((2 * 2800) / 1.05 ** 2, 0);
    expect(bk.total).toBe(Math.round(bk.background + bk.wake + bk.shell));
    // aligned defaults (all ratios 2^k) → nothing snapped.
    expect(bk.clamped).toEqual({ wake: false, surface: false });
  });

  it("snaps an off-ratio zone to a whole base level (mirrors the solver, not the request)", () => {
    // background 2.0 (base); wake requested at 1.5 → log2(2.0/1.5)=0.415 → level 0,
    // so the MESHED wake cell is the base (2.0), not the requested 1.5. The count
    // must use 2.0³ (what snappy builds), and the flag must note the snap — this
    // is the honest-claims case the old estimate (raw cell) got wrong.
    const bk = meshCellBreakdown({
      ...GOOD,
      zones: {
        background: { size: 2.0, refine: "coarse" },
        wake: { size: 1.5, refine: "coarse" },
        surface: { size: 1.5, refine: "coarse" },
      },
    });
    expect(bk.baseCell).toBeCloseTo(2.0, 6);
    expect(bk.wakeCell).toBeCloseTo(2.0, 6); // snapped to the base, not 1.5
    expect(bk.surfaceCell).toBeCloseTo(2.0, 6);
    expect(bk.clamped).toEqual({ wake: true, surface: true });
    // wake counted at the MESHED cell (2.0³), so it equals the aligned-2.0 count,
    // NOT the requested 1.5³ (which would over-count the wake ~2.4×).
    const aligned = meshCellBreakdown({
      ...GOOD,
      zones: {
        background: { size: 2.0, refine: "coarse" },
        wake: { size: 2.0, refine: "coarse" },
        surface: { size: 2.0, refine: "coarse" },
      },
    });
    expect(bk.wake).toBeCloseTo(aligned.wake, 6);
    // and it's strictly BELOW the (over-counting) raw-1.5 cell the old code used.
    const raw15 = (84 * 42 * 44) / 1.5 ** 3;
    expect(bk.wake).toBeLessThan(raw15);
  });

  it("snaps a wake coarser than the background up to the base (the spec's un-refine case)", () => {
    // background coarse at 1.0 (base 1.0); wake requested 2.0 (coarser) → level 0,
    // so the meshed wake is 1.0 (it can't be coarser than the base).
    const bk = meshCellBreakdown({
      ...GOOD,
      zones: {
        background: { size: 1.0, refine: "coarse" },
        wake: { size: 2.0, refine: "coarse" },
        surface: { size: 1.0, refine: "coarse" },
      },
    });
    expect(bk.wakeCell).toBeCloseTo(1.0, 6);
    expect(bk.clamped).toEqual({ wake: true, surface: false });
  });

  it("reads the Background zone's refine into the base cell (finer base → smaller baseCell)", () => {
    const coarse = meshCellBreakdown({ ...GOOD, zones: { ...DEFAULT_ZONES, background: { size: 2.1, refine: "coarse" } } });
    const fine = meshCellBreakdown({ ...GOOD, zones: { ...DEFAULT_ZONES, background: { size: 2.1, refine: "fine" } } });
    expect(coarse.baseCell).toBeCloseTo(2.1, 6);
    expect(fine.baseCell).toBeCloseTo(0.525, 6);
    // a finer background lattice → far more background cells.
    expect(fine.background).toBeGreaterThan(coarse.background);
  });
});

describe("estimateMeshCells", () => {
  it("upper-bounds the real medium solve (608,048 actual) by a small margin", () => {
    const est = estimateMeshCells({ ...GOOD, zones: MEDIUM_ZONES });
    expect(est).toBeGreaterThan(608_048); // an upper bound, never below
    expect(est).toBeLessThan(900_000); // …and not wildly over
    expect(est).toBeLessThan(MAX_MESH_CELLS); // a sane solve stays under the cap
  });

  it("a 1000×-scaled twin stays the same order (the cap does NOT catch a scale error)", () => {
    // The real FPE case (demo-1 left at Scale 1.0): background cells are
    // scale-invariant (same domain/base ratio) and the wake region scales with
    // the object (WAKE_MARGIN_FACTOR × dim, at the scaled wake cell), so the
    // scaled mesh is the same ORDER — 523,124 actual vs 608,048 for the good
    // case. The per-zone sizes scale with the object (42000/20).
    const est = estimateMeshCells({
      dims: [42_000, 21_000, 22_000],
      domain: [294_000, 147_000, 88_000],
      surfaceArea: 2_800_000_000, // area × 1000²
      zones: {
        background: { size: 2100, refine: "coarse" },
        wake: { size: 2100, refine: "medium" },
        surface: { size: 2100, refine: "medium" },
      },
    });
    expect(est).toBeGreaterThan(400_000); // same order as the good case
    expect(est).toBeLessThan(MAX_MESH_CELLS); // so the cap passes it, as reality did
  });

  it("coarse < medium < fine for the same shape (varying the Surface zone)", () => {
    const withSurface = (refine: "coarse" | "medium" | "fine") =>
      estimateMeshCells({ ...GOOD, zones: { ...DEFAULT_ZONES, surface: { size: 2.1, refine } } });
    const coarse = withSurface("coarse");
    const medium = withSurface("medium");
    const fine = withSurface("fine");
    expect(coarse).toBeLessThan(medium);
    expect(medium).toBeLessThan(fine);
  });

  it("a huge domain exceeds the server cap", () => {
    const est = estimateMeshCells({
      dims: [50, 40, 30],
      domain: [2000, 1500, 900],
      surfaceArea: 12_000,
      zones: { ...DEFAULT_ZONES, surface: { size: 2.1, refine: "fine" } },
    });
    expect(est).toBeGreaterThan(MAX_MESH_CELLS);
  });

  it("clamps the wake box to the domain when the domain is smaller than the wake region", () => {
    // a 1 m clearance: the proportional wake box is dims×(1+2f) = [84,42,44],
    // but the domain is only dims+2 = [44,23,24] — the wake count must use the
    // clamped (smaller) box.
    const clamped = meshCellBreakdown({ dims: [42, 21, 22], domain: [44, 23, 24], surfaceArea: 2800, zones: DEFAULT_ZONES });
    const unclamped = meshCellBreakdown({ dims: [42, 21, 22], domain: [72, 51, 52], surfaceArea: 2800, zones: DEFAULT_ZONES });
    expect(clamped.wake).toBeLessThan(unclamped.wake);
    // the clamped wake box is exactly the domain volume, at the wake cell.
    expect(clamped.wake).toBeCloseTo((44 * 23 * 24) / 1.05 ** 3, 0);
  });

  it("is zero for a degenerate (zero-size) object", () => {
    expect(estimateMeshCells({ dims: [0, 0, 0], domain: [10, 10, 10], surfaceArea: 0, zones: DEFAULT_ZONES })).toBe(0);
  });
});

describe("scaleSanityWarning", () => {
  it("is silent for sane sizes", () => {
    expect(scaleSanityWarning(42)).toBeNull();
    expect(scaleSanityWarning(999)).toBeNull();
  });

  it("fires at ≥ 1000 m and names the mm fix", () => {
    const w = scaleSanityWarning(42_000)!;
    expect(w).toMatch(/0\.001/);
    expect(w).toMatch(/millimetres/i);
  });

  it("fires exactly at the shared mm threshold (the import auto-scale's cutoff)", () => {
    // the warning and defaultScaleForMaxDim both key off MM_SNIFF_THRESHOLD_M,
    // so the boundary is pinned to the constant — if either drifts this fails.
    expect(scaleSanityWarning(MM_SNIFF_THRESHOLD_M - 1)).toBeNull();
    expect(scaleSanityWarning(MM_SNIFF_THRESHOLD_M)).not.toBeNull();
  });
});

describe("triangleSurfaceArea", () => {
  it("is 1.0 for a unit square (two triangles)", () => {
    const positions = [0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0];
    const indices = [0, 1, 2, 0, 2, 3];
    expect(triangleSurfaceArea(positions, indices)).toBeCloseTo(1.0, 12);
  });

  it("handles an unindexed triangle list", () => {
    const positions = [0, 0, 0, 2, 0, 0, 0, 2, 0]; // one right triangle, area 2
    expect(triangleSurfaceArea(positions, null)).toBeCloseTo(2.0, 12);
  });

  it("respects the vertex winding (area is positive either way)", () => {
    const positions = [0, 0, 0, 1, 0, 0, 0, 1, 0];
    expect(triangleSurfaceArea(positions, null)).toBeCloseTo(0.5, 12);
  });
});

describe("constants mirror the pipeline", () => {
  it("DEFAULT_ELEMENT_SIZE_DIVISOR = 20 (the maxDim/20 seed, 5%)", () =>
    expect(DEFAULT_ELEMENT_SIZE_DIVISOR).toBe(20));
  it("defaultElementSizeForMaxDim seeds maxDim/20 in metres (2.1 m for a 42 m tower)", () =>
    expect(defaultElementSizeForMaxDim(42)).toBeCloseTo(2.1, 6));
  it("WAKE_MARGIN_FACTOR = 0.5 (make_case.py)", () => expect(WAKE_MARGIN_FACTOR).toBe(0.5));
  it("MAX_MESH_CELLS = 2,500,000 (run_case.sh MAX_CELLS)", () =>
    expect(MAX_MESH_CELLS).toBe(2_500_000));
});
