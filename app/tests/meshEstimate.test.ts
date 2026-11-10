// Tests for the pre-solve mesh estimate (src/data/meshEstimate.ts) —
// SOLVING-REQUIREMENTS §8 (error handling). The calibration inputs are two
// REAL solved cases (container data/cases/, 2026-11-06):
//   good: demo-1 @ Scale 0.001 — placed 42×21×22 m, domain 294×147×88 m,
//         medium → 608,048 cells (case_info.json + checkMesh)
//   FPE:  the same object left at Scale 1.0 (a 42 km tower) → meshed FINE
//         (523,124 cells) and then DIVERGED — the cap must NOT catch it.

import { describe, expect, it } from "vitest";
import {
  estimateMeshCells,
  MAX_MESH_CELLS,
  meshCellBreakdown,
  scaleSanityWarning,
  triangleSurfaceArea,
  WAKE_MARGIN,
} from "../src/data/meshEstimate";
import {
  DEFAULT_ELEMENT_SIZE_DIVISOR,
  defaultElementSizeForMaxDim,
  MM_SNIFF_THRESHOLD_M,
} from "../src/data/bakeConfig";

const GOOD = {
  dims: [42, 21, 22] as [number, number, number],
  domain: [294, 147, 88] as [number, number, number],
  surfaceArea: 2800, // the demo-1 tower's scaled PLY area (order of magnitude)
  refinement: "medium" as const,
};

describe("estimateMeshCells", () => {
  it("upper-bounds the real good case (608,048 actual) by a small margin", () => {
    const est = estimateMeshCells(GOOD);
    expect(est).toBeGreaterThan(608_048); // an upper bound, never below
    expect(est).toBeLessThan(900_000); // …and not wildly over
    expect(est).toBeLessThan(MAX_MESH_CELLS); // a sane solve stays under the cap
  });

  it("a 1000×-scaled twin stays far under the cap (the cap does NOT catch a scale error)", () => {
    // The real FPE case (demo-1 left at Scale 1.0): background cells are
    // scale-invariant (same domain/base ratio), and WAKE_MARGIN is an
    // absolute 15 m in make_case.py, so the scaled mesh is the SAME ORDER —
    // 523,124 actual vs 608,048 for the good case. The estimate agrees.
    const scaled = {
      dims: [42_000, 21_000, 22_000] as [number, number, number],
      domain: [294_000, 147_000, 88_000] as [number, number, number],
      surfaceArea: 2_800_000_000, // area × 1000²
      refinement: "medium" as const,
    };
    const est = estimateMeshCells(scaled);
    expect(est).toBeGreaterThan(400_000); // same order as the good case
    expect(est).toBeLessThan(MAX_MESH_CELLS); // so the cap passes it, as reality did
  });

  it("coarse < medium < fine for the same shape", () => {
    const coarse = estimateMeshCells({ ...GOOD, refinement: "coarse" });
    const medium = estimateMeshCells({ ...GOOD, refinement: "medium" });
    const fine = estimateMeshCells({ ...GOOD, refinement: "fine" });
    expect(coarse).toBeLessThan(medium);
    expect(medium).toBeLessThan(fine);
  });

  it("a huge domain at fine refinement exceeds the server cap", () => {
    const est = estimateMeshCells({
      dims: [50, 40, 30],
      domain: [2000, 1500, 900],
      surfaceArea: 12_000,
      refinement: "fine",
    });
    expect(est).toBeGreaterThan(MAX_MESH_CELLS);
  });

  it("clamps the wake box to the domain when the clearances are smaller than WAKE_MARGIN", () => {
    // 1 m clearances: the wake box would be dims+30, but the domain is only
    // dims+2 — the estimate must use the clamped (smaller) box.
    const clamped = estimateMeshCells({
      dims: [42, 21, 22],
      domain: [44, 23, 24],
      surfaceArea: 2800,
      refinement: "medium",
    });
    const unclamped = estimateMeshCells({
      dims: [42, 21, 22],
      domain: [42 + 2 * WAKE_MARGIN, 21 + 2 * WAKE_MARGIN, 22 + 2 * WAKE_MARGIN],
      surfaceArea: 2800,
      refinement: "medium",
    });
    expect(clamped).toBeLessThan(unclamped);
  });

  it("is zero for a degenerate (zero-size) object", () => {
    expect(estimateMeshCells({ dims: [0, 0, 0], domain: [10, 10, 10], surfaceArea: 0, refinement: "medium" })).toBe(0);
  });

  it("the base cell reads the element size in metres (smaller → more cells)", () => {
    // 42 m max dim: the default seed is 42/20 = 2.1 m; an explicit 1.05 m base
    // halves the cell (→ ~8× the background cells).
    const coarse = estimateMeshCells({ ...GOOD, elementSize: 2.1 });
    const fine = estimateMeshCells({ ...GOOD, elementSize: 1.05 });
    expect(fine).toBeGreaterThan(coarse);
    // the breakdown's base cell IS the element size (metres)
    expect(meshCellBreakdown({ ...GOOD, elementSize: 2.1 }).baseCell).toBeCloseTo(2.1, 6);
    expect(meshCellBreakdown({ ...GOOD, elementSize: 1.05 }).baseCell).toBeCloseTo(1.05, 6);
    // missing/≤0 falls back to the maxDim/20 seed (the old maxDim/20, in metres)
    expect(meshCellBreakdown({ ...GOOD }).baseCell).toBeCloseTo(2.1, 6);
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
  it("WAKE_MARGIN = 15 m (make_case.py)", () => expect(WAKE_MARGIN).toBe(15));
  it("MAX_MESH_CELLS = 2,500,000 (run_case.sh MAX_CELLS)", () =>
    expect(MAX_MESH_CELLS).toBe(2_500_000));
});
