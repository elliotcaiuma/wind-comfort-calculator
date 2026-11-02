import { describe, expect, it } from "vitest";
import {
  defaultDisplayState,
  setFlow,
  toggleOverlay,
} from "../src/ui/displayConfig";

describe("defaultDisplayState", () => {
  it("matches the shipped defaults", () => {
    expect(defaultDisplayState()).toEqual({
      flow: "streamlines",
      flowVisible: true,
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
    expect(t.windIndicator).toBe(s.windIndicator);
    expect(t.groundPlane).toBe(s.groundPlane);
    expect(t.flow).toBe(s.flow);
    expect(t.flowVisible).toBe(s.flowVisible);
  });

  it("toggling twice returns to the original value", () => {
    const s = defaultDisplayState();
    const twice = toggleOverlay(toggleOverlay(s, "windIndicator"), "windIndicator");
    expect(twice.windIndicator).toBe(s.windIndicator);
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
