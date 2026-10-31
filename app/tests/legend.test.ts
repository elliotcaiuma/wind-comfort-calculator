import { describe, expect, it } from "vitest";
import { scaleForMode } from "../src/viewer/legend";

describe("scaleForMode (pure: active display mode -> ColorScale)", () => {
  it("speed: |U| 0..vMax, unit m/s, blue->red endpoints", () => {
    const s = scaleForMode("speed", 10);
    expect(s.min).toBe(0);
    expect(s.max).toBe(10);
    expect(s.unit).toBe("m/s");
    expect(s.tickValues).toEqual([0, 2.5, 5, 7.5, 10]);
    expect(s.tickLabels).toEqual(["0", "2.5", "5", "7.5", "10"]);
    // gradient endpoints = speed LUT at 0 (#313695) and at vMax (#d73027)
    expect(s.cssGradient).toContain("rgb(49,54,149) 0.00%");
    expect(s.cssGradient).toContain("rgb(215,48,39) 100.00%");
  });

  it("cp: -1..+1, unit '-', blue(-1)->red(+1) endpoints", () => {
    const s = scaleForMode("cp", 10); // vMax is unused for the Cp scale
    expect(s.min).toBe(-1);
    expect(s.max).toBe(1);
    expect(s.unit).toBe("-");
    expect(s.tickValues).toEqual([-1, -0.5, 0, 0.5, 1]);
    expect(s.tickLabels).toEqual(["-1", "-0.5", "0", "0.5", "1"]);
    // gradient endpoints = RdBu at cp=-1 (#053061) and cp=+1 (#67001f)
    expect(s.cssGradient).toContain("rgb(5,48,97) 0.00%");
    expect(s.cssGradient).toContain("rgb(103,0,31) 100.00%");
  });
});
