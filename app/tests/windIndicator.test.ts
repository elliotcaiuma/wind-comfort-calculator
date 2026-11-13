// Headless fact-check of the S6 wind-direction indicator's pure geometry
// (freestream arrow + ground compass ring), in FOAM coordinates. The three.js
// builder (buildWindIndicator) is exercised separately for structure only.
import * as THREE from "three";
import { describe, expect, it } from "vitest";
import {
  COMPASS_M,
  arrowSpec,
  azimuthMarker,
  buildWindIndicator,
  compassTick,
  compassTicks,
  ringPoints,
} from "../src/viewer/windIndicator";
import { flowDirection, foamToThree } from "../src/viewer/geometry";

const eq3 = (
  got: readonly number[],
  want: readonly number[]
) => {
  expect(got[0]!).toBeCloseTo(want[0]!, 12);
  expect(got[1]!).toBeCloseTo(want[1]!, 12);
  expect(got[2]!).toBeCloseTo(want[2]!, 12);
};

describe("arrowSpec: base upstream against the flow, pointing along d", () => {
  // az=270, el=0 -> d=(0,-1,0): wind blows toward -y, so upstream is +y
  it("az=270: base sits at +y (upstream), dir is the flow (0,-1,0)", () => {
    const d = flowDirection(270, 0);
    const { base, dir } = arrowSpec(d, [0, 0, 25], 30);
    eq3(base, [0, 30, 25]); // 30 m upstream of the mid-height center
    eq3(dir, [0, -1, 0]);
  });

  it("az=0: base at -x (upstream), dir +x", () => {
    const d = flowDirection(0, 0);
    const { base, dir } = arrowSpec(d, [0, 0, 25], 30);
    eq3(base, [-30, 0, 25]);
    eq3(dir, [1, 0, 0]);
  });

  it("elevation tilts the arrow and lifts the base against the flow", () => {
    const d = flowDirection(90, 90); // straight up (0,0,1)
    const { base, dir } = arrowSpec(d, [0, 0, 25], 30);
    eq3(base, [0, 0, 25 - 30]); // 30 m below, against the upward flow
    eq3(dir, [0, 0, 1]);
  });
});

describe("compassTicks: the 8 wind TOWARD azimuths, 0 = +x", () => {
  it("is [0,45,...,315]", () => {
    expect(compassTicks()).toEqual([0, 45, 90, 135, 180, 225, 270, 315]);
  });
});

describe("compassTick: a short radial segment on the ground (z=0)", () => {
  it("az=0 lies along +x, at the given radii, on the ground", () => {
    const [inr, out] = compassTick(0, [0, 0, 0], 19, 22);
    eq3(inr, [19, 0, 0]);
    eq3(out, [22, 0, 0]);
  });
  it("az=270 lies along -y", () => {
    const [inr, out] = compassTick(270, [0, 0, 0], 19, 22);
    eq3(inr, [0, -19, 0]);
    eq3(out, [0, -22, 0]);
  });
  it("respects an off-origin ring center", () => {
    const [inr, out] = compassTick(90, [10, 5, 0], 19, 22);
    eq3(inr, [10, 5 + 19, 0]); // +y from (10,5)
    eq3(out, [10, 5 + 22, 0]);
  });
});

describe("azimuthMarker: the current-θ dot, on the ground", () => {
  it("az=270 is at -y (matches the flow direction)", () => {
    eq3(azimuthMarker(270, [0, 0, 0], 22), [0, -22, 0]);
  });
  it("az=0 is at +x", () => {
    eq3(azimuthMarker(0, [0, 0, 0], 22), [22, 0, 0]);
  });
});

describe("ringPoints: a closed circle of n points at the radius", () => {
  it("has n points, all at the radius from the center", () => {
    const pts = ringPoints([0, 0, 0], 22, 32);
    expect(pts.length).toBe(32);
    for (const p of pts) {
      const r = Math.hypot(p[0]!, p[1]!);
      expect(r).toBeCloseTo(22, 9);
      expect(p[2]!).toBeCloseTo(0, 12); // on the ground
    }
  });
});

describe("foamToThree(d): the S6 visual fact-check anchor", () => {
  // az=270 -> FOAM d=(0,-1,0) -> three (0,0,+1): the arrow/compass point
  // along three +z, i.e. toward the default camera (+z). Confirms the
  // "arrow points -y for az=270" requirement through the coordinate map.
  it("maps az=270 flow to three +z", () => {
    eq3(foamToThree(flowDirection(270, 0)), [0, 0, 1]);
  });
});

describe("buildWindIndicator (headless: constructs the Group without throwing)", () => {
  const ringRadius = (g: THREE.Group): number => {
    const ring = g.children.find((c) => c instanceof THREE.LineLoop)!;
    const pos = (ring.geometry as THREE.BufferGeometry).getAttribute("position")!;
    let max = 0;
    for (let i = 0; i < pos.count; i++) {
      const r = Math.hypot(pos.getX(i), pos.getY(i));
      if (r > max) max = r;
    }
    return max;
  };
  const dotRadius = (g: THREE.Group): number => {
    const dot = g.children.find((c) => c instanceof THREE.Mesh)!;
    return (dot.geometry as THREE.SphereGeometry).parameters.radius;
  };

  it("builds arrow + ring + 8 ticks + θ marker", () => {
    const g = buildWindIndicator(270, 0, [0, 0, 25]);
    // arrow, ring LineLoop, tick LineSegments, θ Line, θ dot
    expect(g.children.length).toBe(5);
    expect(g.children.some((c) => c instanceof THREE.ArrowHelper)).toBe(true);
    // arrow direction (three +z for az=270) is verified by the pure
    // arrowSpec + foamToThree tests above; here we only confirm it constructs
    g.traverse((o) => {
      const m = o as { geometry?: { dispose?: () => void } };
      m.geometry?.dispose?.();
    });
  });

  it("default scale = the tower-tuned compass (COMPASS_M) sizes", () => {
    const g = buildWindIndicator(270, 0, [0, 0, 25]);
    expect(ringRadius(g)).toBeCloseTo(COMPASS_M.ring, 9);
    expect(dotRadius(g)).toBeCloseTo(COMPASS_M.dot, 12);
    g.traverse((o) => (o as { geometry?: { dispose?: () => void } }).geometry?.dispose?.());
  });

  it("scales the compass with the object (the displayScale factor)", () => {
    const k = 0.5;
    const g = buildWindIndicator(270, 0, [0, 0, 25], { scale: k });
    expect(ringRadius(g)).toBeCloseTo(COMPASS_M.ring * k, 9);
    expect(dotRadius(g)).toBeCloseTo(COMPASS_M.dot * k, 12);
    g.traverse((o) => (o as { geometry?: { dispose?: () => void } }).geometry?.dispose?.());
  });
});
