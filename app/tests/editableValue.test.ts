import { describe, expect, it } from "vitest";
import { commitReadout } from "../src/ui/editableValue";

describe("commitReadout (parse → clamp → snap-to-step, pure)", () => {
  it("parses and returns a plain value within range", () => {
    expect(commitReadout("5", 0, 10, 1)).toBe(5);
    expect(commitReadout(" 7.5 ", 0, 10, 0.5)).toBe(7.5);
  });

  it("clamps to [min, max]", () => {
    expect(commitReadout("15", 0, 10, 1)).toBe(10);
    expect(commitReadout("-3", 0, 10, 1)).toBe(0);
  });

  it("snaps to the step grid (relative to min)", () => {
    expect(commitReadout("5.2", 0, 10, 1)).toBe(5);
    expect(commitReadout("5.6", 0, 10, 1)).toBe(6);
    // a non-zero min: grid is min + k*step
    expect(commitReadout("0.03", 0, 1, 0.05)).toBe(0.05);
    expect(commitReadout("0.04", 0, 1, 0.05)).toBe(0.05);
    expect(commitReadout("0.074", 0, 1, 0.05)).toBe(0.05);
  });

  it("snaps a fractional spacing grid (a real tower case, spacing 2.395833)", () => {
    // grid 0, 2.395833, 4.791666, …; "100" → nearest grid point 42×2.395833
    expect(commitReadout("100", 0, 113.8, 2.395833)).toBeCloseTo(100.624986, 6);
    // a value already on the grid (20×2.395833) is unchanged
    expect(commitReadout("47.91666", 0, 113.8, 2.395833)).toBeCloseTo(
      47.91666,
      6
    );
  });

  it("a snapped value that overshoots max by float noise is clamped back", () => {
    // 48×2.395833 = 115.0 > 113.8 → clamps to the max endpoint
    expect(commitReadout("113.8", 0, 113.8, 2.395833)).toBe(113.8);
    expect(commitReadout("115", 0, 113.8, 2.395833)).toBe(113.8);
  });

  it("returns null for blank / non-numeric input (keep the current value)", () => {
    expect(commitReadout("", 0, 10, 1)).toBeNull();
    expect(commitReadout("   ", 0, 10, 1)).toBeNull();
    expect(commitReadout("abc", 0, 10, 1)).toBeNull();
  });

  it("a non-finite / zero step skips snapping (clamp only)", () => {
    expect(commitReadout("3.3", 0, 10, 0)).toBe(3.3);
    expect(commitReadout("3.3", 0, 10, NaN)).toBe(3.3);
  });
});
