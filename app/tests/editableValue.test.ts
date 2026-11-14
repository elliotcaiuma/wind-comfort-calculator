import { describe, expect, it } from "vitest";
import { commitReadout, logScaleMap } from "../src/ui/editableValue";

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

describe("commitReadout freeEntry (any value past the floor, track is where the thumb parks)", () => {
  // STRICT floor (a Setup Speed: track 0.1–100 m/s, a typed entry valid for
  // ANY value > 0, a 0/negative/blank entry → null (the box reverts) — 0 m/s
  // would divide the Cp normalisation).
  const strict = { freeEntry: { min: 0, exclusive: true } } as const;
  it("keeps a typed value above the track's max verbatim (no clamp)", () => {
    expect(commitReadout("300", 0.1, 100, 0, strict)).toBe(300);
    expect(commitReadout("10", 0.1, 100, 0, strict)).toBe(10);
  });
  it("keeps a typed value below the track's min verbatim (no clamp)", () => {
    expect(commitReadout("0.05", 0.1, 100, 0, strict)).toBe(0.05);
    expect(commitReadout("0.1", 0.1, 100, 0, strict)).toBe(0.1);
  });
  it("rejects a non-positive entry (the caller reverts to the current value)", () => {
    expect(commitReadout("0", 0.1, 100, 0, strict)).toBeNull();
    expect(commitReadout("-2", 0.1, 100, 0, strict)).toBeNull();
  });
  it("rejects blank / non-numeric like the clamp mode", () => {
    expect(commitReadout("", 0.1, 100, 0, strict)).toBeNull();
    expect(commitReadout("abc", 0.1, 100, 0, strict)).toBeNull();
  });

  // INCLUSIVE floor (the Viewer particle Speed: track 0–10×, a typed entry
  // valid for ANY value ≥ 0 — 0× = frozen is a documented state, not an error).
  const inclusive = { freeEntry: { min: 0 } } as const;
  it("accepts 0 (frozen is a valid state, not a revert)", () => {
    expect(commitReadout("0", 0, 10, 0.1, inclusive)).toBe(0);
  });
  it("keeps a typed value above the track's max verbatim (no clamp)", () => {
    expect(commitReadout("100", 0, 10, 0.1, inclusive)).toBe(100);
  });
  it("keeps a typed value off the step grid verbatim (no snap — the track grid binds drags only)", () => {
    expect(commitReadout("2.35", 0, 10, 0.1, inclusive)).toBe(2.35);
  });
  it("rejects a below-floor entry (the caller reverts to the current value)", () => {
    expect(commitReadout("-0.5", 0, 10, 0.1, inclusive)).toBeNull();
  });

  it("leaves the clamp mode untouched (no opts = old behaviour)", () => {
    expect(commitReadout("150", 0.1, 100, 0)).toBe(100); // clamps above
    expect(commitReadout("0.05", 0.1, 100, 0)).toBe(0.1); // clamps below
  });
});

describe("logScaleMap (log-range slider mapping, pure)", () => {
  // the Workbench Scale slider's range: six decades, 600 raw positions
  // (100 per decade → ×1.023 per step, smooth enough to drag; the number box
  // is the precision tool).
  const m = logScaleMap(0.001, 1000, 600);

  it("maps the raw endpoints to the value endpoints", () => {
    expect(m.toValue(0)).toBeCloseTo(0.001, 9);
    expect(m.toValue(600)).toBeCloseTo(1000, 3);
  });

  it("spaces every decade equally (100 raw steps = ×10)", () => {
    expect(m.toValue(0)).toBeCloseTo(0.001, 9);
    expect(m.toValue(100)).toBeCloseTo(0.01, 6);
    expect(m.toValue(200)).toBeCloseTo(0.1, 5);
    expect(m.toValue(300)).toBeCloseTo(1, 6); // the middle = the geometric mean
    expect(m.toValue(400)).toBeCloseTo(10, 4);
    expect(m.toValue(500)).toBeCloseTo(100, 3);
    expect(m.toValue(600)).toBeCloseTo(1000, 3);
  });

  it("toRaw is the inverse of toValue", () => {
    expect(m.toRaw(0.001)).toBe(0);
    expect(m.toRaw(0.01)).toBe(100);
    expect(m.toRaw(1)).toBe(300);
    expect(m.toRaw(10)).toBe(400);
    expect(m.toRaw(1000)).toBe(600);
  });

  it("toRaw clamps out-of-range values to the nearest endpoint", () => {
    expect(m.toRaw(0.00001)).toBe(0); // below min
    expect(m.toRaw(999999)).toBe(600); // above max
  });

  it("a round-trip toValue(toRaw(v)) lands within one step of v", () => {
    // one step = ×10^(1/100) = ×1.0233, so a half-step error is ×1.0116 —
    // assert within a full step (×1.0233) on each side.
    for (const v of [0.001, 0.02, 0.15, 1, 7, 33, 500, 1000]) {
      const rt = m.toValue(m.toRaw(v));
      expect(rt / v).toBeGreaterThanOrEqual(1 / 1.024);
      expect(rt / v).toBeLessThanOrEqual(1.024);
    }
  });

  it("clamps an off-range raw to the track (no NaN/∞)", () => {
    expect(m.toValue(-50)).toBeCloseTo(0.001, 9);
    expect(m.toValue(900)).toBeCloseTo(1000, 3);
  });
});
