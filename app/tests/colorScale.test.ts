import { describe, expect, it } from "vitest";
import { rdbuLut, speedLut } from "../src/viewer/color";
import { buildColorScale, formatTick, rgbCss } from "../src/viewer/colorScale";

describe("rgbCss", () => {
  it("rounds to ints and formats rgb()", () => {
    expect(rgbCss([255.4, 10.0, 0])).toBe("rgb(255,10,0)");
    expect(rgbCss([0, 0, 0])).toBe("rgb(0,0,0)");
  });
});

describe("formatTick", () => {
  it("trims to at most 2 decimals and never prints -0", () => {
    expect(formatTick(0)).toBe("0");
    expect(formatTick(-0)).toBe("0");
    expect(formatTick(10)).toBe("10");
    expect(formatTick(0.5)).toBe("0.5");
    expect(formatTick(-0.5)).toBe("-0.5");
    expect(formatTick(1.234)).toBe("1.23");
    expect(formatTick(2.5)).toBe("2.5");
  });
  it("uses exponential for very large / very small magnitudes", () => {
    expect(formatTick(3.3e7)).toBe("3.3e+7");
    expect(formatTick(1e-4)).toBe("1.0e-4");
  });
});

describe("buildColorScale", () => {
  // identity ramp t -> (255t, 0, 0)
  const red = (t: number): [number, number, number] => [255 * t, 0, 0];

  it("spreads 5 ticks evenly across [min,max] with matching labels", () => {
    const s = buildColorScale({ norm: red, min: 0, max: 10, unit: "m/s" });
    expect(s.tickValues).toEqual([0, 2.5, 5, 7.5, 10]);
    expect(s.tickLabels).toEqual(["0", "2.5", "5", "7.5", "10"]);
    expect(s.min).toBe(0);
    expect(s.max).toBe(10);
    expect(s.unit).toBe("m/s");
  });

  it("builds a CSS gradient spanning 0%..100% that samples the LUT", () => {
    const s = buildColorScale({
      norm: red,
      min: 0,
      max: 10,
      unit: "m/s",
      samples: 3,
    });
    expect(s.cssGradient).toBe(
      "linear-gradient(to right, rgb(0,0,0) 0.00%, rgb(128,0,0) 50.00%, rgb(255,0,0) 100.00%)"
    );
  });

  it("maps a Cp range onto the RdBu LUT (middle tick at the neutral stop)", () => {
    const norm = (t: number) => rdbuLut(-1 + t * 2); // t in [0,1] -> cp in [-1,1]
    const s = buildColorScale({ norm, min: -1, max: 1, unit: "-", ticks: 5 });
    expect(s.tickValues).toEqual([-1, -0.5, 0, 0.5, 1]);
    expect(s.tickLabels).toEqual(["-1", "-0.5", "0", "0.5", "1"]);
    // the neutral stop at cp=0 is #f7f7f7
    expect(norm(0.5)).toEqual([247, 247, 247]);
    // sanity: the speed LUT endpoints are the expected blue / red
    expect(speedLut(0, 10)).toEqual([49, 54, 149]); // #313695
    expect(speedLut(10, 10)).toEqual([215, 48, 39]); // #d73027
  });
});
