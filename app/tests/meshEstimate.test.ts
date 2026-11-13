// Tests for the pre-solve mesh estimate (src/data/meshEstimate.ts) —
// SOLVING-REQUIREMENTS §8 (error handling). The recipe mirrors scripts/
// make_case.py's free-% model (Phase 7 S7b): three independent zone controls,
// ONE control per zone — the Background is a base cell SIZE (m), and the
// Wake / Surface are a FREE % of that base (0–100; coarse/medium/fine are the
// 100/50/25% preset steps). Because snappy refines by whole levels only, a free
// % is snapped to the nearest buildable level (base / 2^pctToLevel(pct)); the
// tests below dial BUILDABLE %s (100/50/25/12.5/6.25) so each pins to its exact
// level (no off-ratio snap to hide behind).
//
// Calibration inputs are two REAL solved cases (container data/cases/,
// 2026-11-06):
//   good: demo-1 @ Scale 0.001 — placed 42×21×22 m, domain 294×147×88 m,
//         medium → 608,048 cells (case_info.json + checkMesh). The real solve
//         used the pre-S6 recipe (base 2.1 / wake L1 / surface L3); the Levels
//         model caps a zone at fine = L2, so `MEDIUM_ZONES` (surface "fine")
//         lands ~6% under — the assertion pins the ORDER, not the exact cell.
//   FPE:  the same object left at Scale 1.0 (a 42 km tower) → meshed and then
//         DIVERGED — the cap must NOT catch it (the scale-sanity warning does).

import { describe, expect, it } from "vitest";
import {
  estimateMeshCells,
  MAX_MESH_CELLS,
  meshCellBreakdown,
  meshCells,
  scaleSanityWarning,
  SNAPPY_WALL_LAYERS,
  triangleSurfaceArea,
  WAKE_MARGIN_FACTOR,
} from "../src/data/meshEstimate";
import {
  DEFAULT_ELEMENT_SIZE_DIVISOR,
  defaultElementSizeForMaxDim,
  MM_SNIFF_THRESHOLD_M,
  type MeshZones,
} from "../src/data/bakeConfig";

/** The default for a 42 m object (base = 42/20 = 2.1 m; Wake + Surface at the
 *  "medium" buildable step = 50% of the base, 2× finer) — what defaultBakeConfig
 *  seeds. */
const DEFAULT_ZONES: MeshZones = {
  baseCell: 2.1,
  wake: 50, // medium
  surface: 50, // medium
};

/** The free-% model's closest to the pre-S6 `medium` recipe the calibrated
 *  demo-1 solve used (base 2.1 / wake L1 / surface L3): wake at the "medium"
 *  step (50%) + surface at "fine" (25% = level 2, the preset the calibration
 *  used). */
const MEDIUM_ZONES: MeshZones = {
  baseCell: 2.1,
  wake: 50, // medium
  surface: 25, // fine
};

const GOOD = {
  dims: [42, 21, 22] as [number, number, number],
  domain: [294, 147, 88] as [number, number, number],
  surfaceArea: 2800, // the demo-1 tower's scaled PLY area (order of magnitude)
};

describe("meshCells", () => {
  it("is base / 2^pctToLevel(pct) per zone (the % snapped to its buildable level)", () => {
    expect(meshCells({ baseCell: 2.1, wake: 100, surface: 100 })).toEqual({
      base: 2.1,
      wake: 2.1,
      surface: 2.1,
    });
    expect(meshCells({ baseCell: 2.1, wake: 50, surface: 25 })).toEqual({
      base: 2.1,
      wake: 1.05,
      surface: 0.525,
    });
  });

  it("snaps a free % to the nearest buildable level (an off-ratio % builds the closest step)", () => {
    // 30% is off the grid; the nearest buildable step is 25% (level 2).
    expect(meshCells({ baseCell: 2.1, wake: 30, surface: 30 })).toEqual({
      base: 2.1,
      wake: 0.525, // 2.1 / 4
      surface: 0.525,
    });
  });

  it("reaches past the fine preset up to MAX_REFINE_LEVEL (6.25% = level 4 = 16×)", () => {
    expect(meshCells({ baseCell: 2.1, wake: 12.5, surface: 6.25 })).toEqual({
      base: 2.1,
      wake: 0.2625, // 2.1 / 8
      surface: 0.13125, // 2.1 / 16
    });
  });
});

describe("meshCellBreakdown", () => {
  it("pins the per-zone recipe (mirrors make_case.py exactly)", () => {
    const bk = meshCellBreakdown({ ...GOOD, zones: DEFAULT_ZONES });
    // each zone's cell IS its level — direct, independent, no snap.
    expect(bk.baseCell).toBeCloseTo(2.1, 6); // baseCell (the background base)
    expect(bk.wakeCell).toBeCloseTo(1.05, 6); // 2.1 / 2^1 (wake medium)
    expect(bk.surfaceCell).toBeCloseTo(1.05, 6); // 2.1 / 2^1 (surface medium)
    // background = Π round(dom/base) = 140 × 70 × 42 (the blockMesh lattice).
    expect(bk.background).toBe(411_600);
    // wake = the box's EXTRA cells refining base→wake (a DELTA, not the full
    // count): vol × (1/wakeCell³ − 1/base³).
    expect(bk.wake).toBeCloseTo((84 * 42 * 44) * (1 / 1.05 ** 3 - 1 / 2.1 ** 3), 0);
    // shell = the wall band's delta + the boundary-layer stack (5 cells per
    // wall face at the surface cell).
    expect(bk.shell).toBeCloseTo(
      2800 * (1 / 1.05 ** 2 - 1 / 2.1 ** 2) + (SNAPPY_WALL_LAYERS * 2800) / 1.05 ** 2,
      0
    );
    expect(bk.total).toBe(Math.round(bk.background + bk.wake + bk.shell));
  });

  it("counts the boundary-layer stack (5 cells per wall face at the surface cell)", () => {
    // shell = the wall band's delta + the layer stack. Pin the stack directly:
    // shell − band == SNAPPY_WALL_LAYERS cells per wall face.
    const bk = meshCellBreakdown({ ...GOOD, zones: DEFAULT_ZONES });
    const face = 2800 / 1.05 ** 2; // one wall face at the surface cell
    const band = 2800 * (1 / 1.05 ** 2 - 1 / 2.1 ** 2);
    expect(bk.shell - band).toBeCloseTo(SNAPPY_WALL_LAYERS * face, 0);
  });

  it("adds ZERO wake cells when the wake is at the base level (no double-count)", () => {
    // wake 100% = base level (no refinement) → the wake term must be 0, not the
    // box's full cells re-counted (the pre-delta bug inflated the estimate).
    const bk = meshCellBreakdown({ ...GOOD, zones: { ...DEFAULT_ZONES, wake: 100 } });
    expect(bk.wakeCell).toBeCloseTo(2.1, 6); // base level
    expect(bk.wake).toBeCloseTo(0, 9);
  });

  it("maps each buildable surface % to its exact level (no drift on the preset steps)", () => {
    // Surface 100% = level 0 = base 2.1; 50% = level 1 = 1.05; 25% = level 2 =
    // 0.525. A buildable % snaps to its own level exactly, so the cell is
    // precise (no off-ratio drift).
    const coarse = meshCellBreakdown({ ...GOOD, zones: { ...DEFAULT_ZONES, surface: 100 } });
    const medium = meshCellBreakdown({ ...GOOD, zones: { ...DEFAULT_ZONES, surface: 50 } });
    const fine = meshCellBreakdown({ ...GOOD, zones: { ...DEFAULT_ZONES, surface: 25 } });
    expect(coarse.surfaceCell).toBeCloseTo(2.1, 6);
    expect(medium.surfaceCell).toBeCloseTo(1.05, 6);
    expect(fine.surfaceCell).toBeCloseTo(0.525, 6);
    // the wake is independent of the surface %.
    expect(coarse.wakeCell).toBeCloseTo(1.05, 6);
    expect(fine.wakeCell).toBeCloseTo(1.05, 6);
  });

  it("a smaller base cell → a finer lattice (more background cells)", () => {
    const coarse = meshCellBreakdown({ ...GOOD, zones: { ...DEFAULT_ZONES, baseCell: 2.1 } });
    const fine = meshCellBreakdown({ ...GOOD, zones: { ...DEFAULT_ZONES, baseCell: 1.05 } });
    expect(coarse.baseCell).toBeCloseTo(2.1, 6);
    expect(fine.baseCell).toBeCloseTo(1.05, 6);
    expect(fine.background).toBeGreaterThan(coarse.background);
    // the wake + surface refine RELATIVE to the base, so they halve too.
    expect(fine.wakeCell).toBeCloseTo(0.525, 6);
    expect(fine.surfaceCell).toBeCloseTo(0.525, 6);
  });
});

describe("estimateMeshCells", () => {
  it("lands in the same order as the real medium solve (608,048 actual)", () => {
    // The real solve used surface L3 (the pre-S6 medium); the Levels model's
    // surface "fine" = L2 is slightly coarser, so the estimate is ~3% under the
    // real cell count — same order, never off by a factor.
    const est = estimateMeshCells({ ...GOOD, zones: MEDIUM_ZONES });
    expect(est).toBeGreaterThan(500_000);
    expect(est).toBeLessThan(700_000);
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
      zones: { baseCell: 2100, wake: 50, surface: 50 },
    });
    expect(est).toBeGreaterThan(400_000); // same order as the good case
    expect(est).toBeLessThan(MAX_MESH_CELLS); // so the cap passes it, as reality did
  });

  it("coarser % give fewer cells (varying the Surface %)", () => {
    const withSurface = (pct: number) =>
      estimateMeshCells({ ...GOOD, zones: { ...DEFAULT_ZONES, surface: pct } });
    const coarse = withSurface(100);
    const medium = withSurface(50);
    const fine = withSurface(25);
    expect(coarse).toBeLessThan(medium);
    expect(medium).toBeLessThan(fine);
  });

  it("a huge domain exceeds the server cap", () => {
    const est = estimateMeshCells({
      dims: [50, 40, 30],
      domain: [2000, 1500, 900],
      surfaceArea: 12_000,
      zones: { ...DEFAULT_ZONES, surface: 25 },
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
    // the clamped wake box is exactly the domain volume, at the wake cell
    // (a DELTA: vol × (1/wakeCell³ − 1/base³)).
    expect(clamped.wake).toBeCloseTo((44 * 23 * 24) * (1 / 1.05 ** 3 - 1 / 2.1 ** 3), 0);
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

  it("fires exactly at the shared mm threshold", () => {
    // the warning keys off MM_SNIFF_THRESHOLD_M, so the boundary is pinned to
    // the constant — if it drifts this fails.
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
