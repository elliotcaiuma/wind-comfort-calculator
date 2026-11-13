// S7 fact-check: the force arrows point along the sidecar's dragDir/liftDir/
// sideDir (FOAM space, as-is), are log-scaled so the wide force range stays
// readable, and map through foamToThree to the expected three.js directions
// for the tower case (az=270: drag -y, lift +z, side -x).
import * as THREE from "three";
import { describe, expect, it } from "vitest";
import {
  FORCE_ARROW_LEN_M,
  FORCE_COLORS,
  buildForceArrows,
  forceArrowLengths,
  forceArrowSpecs,
} from "../src/viewer/forceArrows";
import { foamToThree } from "../src/viewer/geometry";
import type { ForcesInfo } from "../src/data/cases";

const eq3 = (got: readonly number[], want: readonly number[]) => {
  expect(got[0]!).toBeCloseTo(want[0]!, 12);
  expect(got[1]!).toBeCloseTo(want[1]!, 12);
  expect(got[2]!).toBeCloseTo(want[2]!, 12);
};

// The real tower case (dc799526c5707992) — forces block copied from the sidecar.
const tower: ForcesInfo = {
  Fd_N: 134439.5115,
  Fl_N: 21585.173137499998,
  Fside_N: -162.5562290625,
  Ftotal_N: 136161.4056047531,
  F_pressure: null,
  F_viscous: null,
  Cd: 1.4632872,
  Cl: 0.23494065999999997,
  Cs: -0.0017693194999999998,
  q_Pa: 61.25,
  rho_kgm3: 1.225,
  U_inf_mps: 10.0,
  Aref_m2: 1500.0,
  lRef_m: 50.0,
  CofR: [0, 0, 25],
  dragDir: [0, -1, 0],
  liftDir: [0, 0, 1],
  sideDir: [-1, 0, 0],
  iterations_total: 3000,
  iterations_averaged: 3000,
  convergence: { cd_drift: 0.02564705, residuals: {} },
  momentum_balance: { deficit_N: null, ratio: null, valid: false },
};

describe("forceArrowLengths: log-scaled, bounded in [minLen, maxLen]", () => {
  const { drag, lift, side } = forceArrowLengths(
    tower.Fd_N,
    tower.Fl_N,
    tower.Fside_N,
    tower.Ftotal_N
  );
  it("every arrow stays within the [4, 24] m window", () => {
    for (const L of [drag, lift, side]) {
      expect(L).toBeGreaterThanOrEqual(4);
      expect(L).toBeLessThanOrEqual(24);
    }
  });
  it("dominant force (drag) -> longest, then lift, then |side|", () => {
    expect(drag).toBeGreaterThan(lift);
    expect(lift).toBeGreaterThan(side);
  });
  it("length depends on |force| only (sign-invariant)", () => {
    const a = forceArrowLengths(1000, 0, -500, 1000);
    const b = forceArrowLengths(1000, 0, 500, 1000);
    expect(a.side).toBeCloseTo(b.side, 12);
  });
  it("zero total force -> every arrow at minLen", () => {
    expect(forceArrowLengths(0, 0, 0, 0).drag).toBeCloseTo(4, 12);
  });
});

describe("forceArrowSpecs: at CofR, along the sidecar basis, in FOAM space", () => {
  const specs = forceArrowSpecs(tower);
  it("three arrows, one per component, in drag/lift/side order", () => {
    expect(specs.length).toBe(3);
    expect(specs.map((s) => s.label)).toEqual(["drag", "lift", "side"]);
  });
  it("all originate at CofR (FOAM)", () => {
    for (const s of specs) eq3(s.origin, tower.CofR);
  });
  it("point along the sidecar dragDir/liftDir/sideDir, unmodified", () => {
    eq3(specs[0]!.dir, tower.dragDir);
    eq3(specs[1]!.dir, tower.liftDir);
    eq3(specs[2]!.dir, tower.sideDir);
  });
  it("carry the signed force + the fixed color per component", () => {
    expect(specs[0]!.forceN).toBeCloseTo(tower.Fd_N, 9);
    expect(specs[0]!.color).toBe(FORCE_COLORS.drag);
    expect(specs[1]!.color).toBe(FORCE_COLORS.lift);
    expect(specs[2]!.color).toBe(FORCE_COLORS.side);
  });
});

describe("foamToThree anchors (the az=270 visual fact-check)", () => {
  const specs = forceArrowSpecs(tower);
  it("drag -y (FOAM) -> three +z (toward the default camera)", () => {
    eq3(foamToThree(specs[0]!.dir), [0, 0, 1]);
  });
  it("lift +z (FOAM) -> three +y (up)", () => {
    eq3(foamToThree(specs[1]!.dir), [0, 1, 0]);
  });
  it("side -x (FOAM) -> three -x", () => {
    eq3(foamToThree(specs[2]!.dir), [-1, 0, 0]);
  });
});

describe("buildForceArrows (headless: constructs without a DOM)", () => {
  const arrowsOf = (g: THREE.Group) =>
    g.children.filter((c) => c instanceof THREE.ArrowHelper);
  // the ArrowHelper keeps no public length field; setLength parks the cone
  // head at local y = the total arrow length
  const lengthsOf = (g: THREE.Group) => arrowsOf(g).map((a) => a.cone.position.y);
  const disposeGroup = (g: THREE.Group) =>
    g.traverse((o) => (o as { geometry?: { dispose?: () => void } }).geometry?.dispose?.());

  it("builds one ArrowHelper per component", () => {
    const g = buildForceArrows(tower);
    expect(arrowsOf(g).length).toBe(3);
    disposeGroup(g);
  });

  it("default scale = the tower-tuned lengths (backward-compatible)", () => {
    const g = buildForceArrows(tower);
    const { drag, lift, side } = forceArrowLengths(
      tower.Fd_N,
      tower.Fl_N,
      tower.Fside_N,
      tower.Ftotal_N
    );
    expect(lengthsOf(g)).toEqual([drag, lift, side]); // drag/lift/side order
    disposeGroup(g);
  });

  it("scales every metre with the object (the displayScale factor)", () => {
    // a half-size object → half the tower arrows: the length window is
    // FORCE_ARROW_LEN_M × 0.5 = [2, 12]
    const k = 0.5;
    const expected = forceArrowLengths(tower.Fd_N, tower.Fl_N, tower.Fside_N, tower.Ftotal_N, {
      maxLen: FORCE_ARROW_LEN_M.max * k,
      minLen: FORCE_ARROW_LEN_M.min * k,
    });
    const g = buildForceArrows(tower, { scale: k });
    expect(lengthsOf(g)).toEqual([expected.drag, expected.lift, expected.side]);
    disposeGroup(g);
  });
});
