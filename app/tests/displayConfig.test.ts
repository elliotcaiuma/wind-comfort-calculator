import { describe, expect, it } from "vitest";
import {
  defaultDisplayState,
  setFlow,
  toggleOverlay,
} from "../src/ui/displayConfig";

describe("defaultDisplayState", () => {
  it("matches the shipped S1–S8 defaults", () => {
    expect(defaultDisplayState()).toEqual({
      flow: "streamlines",
      flowVisible: true,
      slice: false, // flow is the hero on load; the slice is one click away
      forceArrows: true,
      windIndicator: true,
      groundPlane: true,
    });
  });
});

describe("toggleOverlay", () => {
  it("flips only the named key and returns a new object", () => {
    const s = defaultDisplayState();
    const t = toggleOverlay(s, "forceArrows");
    expect(t).not.toBe(s); // immutable
    expect(t.forceArrows).toBe(false);
    expect(t.slice).toBe(s.slice);
    expect(t.windIndicator).toBe(s.windIndicator);
    expect(t.groundPlane).toBe(s.groundPlane);
    expect(t.flow).toBe(s.flow);
    expect(t.flowVisible).toBe(s.flowVisible);
  });

  it("toggling twice returns to the original value", () => {
    const s = defaultDisplayState();
    const twice = toggleOverlay(toggleOverlay(s, "slice"), "slice");
    expect(twice.slice).toBe(s.slice);
  });
});

describe("setFlow", () => {
  it("changes only the flow mode", () => {
    const s = defaultDisplayState();
    const t = setFlow(s, "vectors");
    expect(t.flow).toBe("vectors");
    expect(t.flowVisible).toBe(true);
    expect(t.forceArrows).toBe(true);
    expect(t).not.toBe(s);
  });
});
