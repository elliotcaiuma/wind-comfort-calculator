import { describe, expect, it } from "vitest";
import * as THREE from "three";
import { speedLut } from "../src/viewer/color";
import type { Streamline, Vec3 } from "../src/viewer/geometry";
import { buildStreamlines } from "../src/viewer/streamlines";

const BG: [number, number, number] = [16, 20, 24]; // #101418
const D: Vec3 = [1, 0, 0]; // freestream direction (FOAM +x)
const ALIGNED: Vec3[] = [[1, 0, 0], [1, 0, 0], [1, 0, 0]]; // unit dirs along D

describe("buildStreamlines (headless: geometry + emphasis-baked vertex colors)", () => {
  it("resamples each segment (Catmull-Rom) and keeps the endpoints", () => {
    const sl: Streamline = {
      points: [[0, 0, 0], [1, 0, 0], [2, 0, 0]],
      speeds: [10, 10, 10],
      dirs: ALIGNED,
    };
    const ls = buildStreamlines([sl], 10, D, BG);
    const pos = ls.geometry.getAttribute("position") as THREE.BufferAttribute;
    // 3 points → 2 segments; RESAMPLE=2 → each segment = 3 sub-segments × 2 vertices
    expect(pos.count).toBe(12);
    // endpoints preserved: first vertex = points[0], last = points[2]
    // (foamToThree([x,0,0]) = [x,0,0])
    expect(pos.getX(0)).toBeCloseTo(0, 12);
    expect(pos.getX(pos.count - 1)).toBeCloseTo(2, 12);
    ls.geometry.dispose();
  });

  it("keeps the undisturbed freestream faint (pulled toward the background)", () => {
    const sl: Streamline = {
      points: [[0, 0, 0], [1, 0, 0], [2, 0, 0]],
      speeds: [10, 10, 10], // = uInf
      dirs: ALIGNED, // aligned with D → weight = the faint floor 0.1
    };
    const ls = buildStreamlines([sl], 10, D, BG);
    const col = ls.geometry.getAttribute("color") as THREE.BufferAttribute;
    const lut = speedLut(10, 10);
    const w = 0.1; // flowEmphasis(10, 10, 1)
    // every vertex is the same: bg + 0.1·(lut − bg)
    const exp: number[] = [
      (BG[0]! + w * (lut[0]! - BG[0]!)) / 255,
      (BG[1]! + w * (lut[1]! - BG[1]!)) / 255,
      (BG[2]! + w * (lut[2]! - BG[2]!)) / 255,
    ];
    for (let v = 0; v < col.count; v++) {
      expect(col.getX(v)).toBeCloseTo(exp[0]!, 5);
      expect(col.getY(v)).toBeCloseTo(exp[1]!, 5);
      expect(col.getZ(v)).toBeCloseTo(exp[2]!, 5);
    }
    // …i.e. far closer to the background than to the pure LUT colour
    const v0 = [col.getX(0), col.getY(0), col.getZ(0)];
    const toBg = Math.hypot(
      BG[0]! / 255 - v0[0]!,
      BG[1]! / 255 - v0[1]!,
      BG[2]! / 255 - v0[2]!
    );
    const toLut = Math.hypot(
      lut[0]! / 255 - v0[0]!,
      lut[1]! / 255 - v0[1]!,
      lut[2]! / 255 - v0[2]!
    );
    expect(toBg).toBeLessThan(toLut);
    ls.geometry.dispose();
  });

  it("reads a building-disturbed (slow) point at full strength (no fade)", () => {
    const sl: Streamline = {
      points: [[0, 0, 0], [1, 0, 0], [2, 0, 0]],
      speeds: [10, 2, 10], // mid-point = wake slowdown → weight 1
      dirs: ALIGNED,
    };
    const ls = buildStreamlines([sl], 10, D, BG);
    const col = ls.geometry.getAttribute("color") as THREE.BufferAttribute;
    const pure = speedLut(2, 10).map((v) => v! / 255); // un-faded LUT at speed 2
    // the mid-point vertex is drawn at full strength: some vertex matches the
    // pure LUT colour (weight 1 → no bake toward bg)
    let best = Infinity;
    for (let v = 0; v < col.count; v++) {
      const d = Math.hypot(
        col.getX(v) - pure[0]!,
        col.getY(v) - pure[1]!,
        col.getZ(v) - pure[2]!
      );
      if (d < best) best = d;
    }
    expect(best).toBeLessThan(0.002);
    ls.geometry.dispose();
  });

  it("ramps to full strength when the direction departs from the wind (deflection)", () => {
    const sl: Streamline = {
      points: [[0, 0, 0], [1, 0, 0], [2, 0, 0]],
      speeds: [10, 10, 10], // = uInf, but…
      dirs: [[0, 1, 0], [0, 1, 0], [0, 1, 0]], // …flow ⊥ D → align 0 → weight 1
    };
    const ls = buildStreamlines([sl], 10, D, BG);
    const col = ls.geometry.getAttribute("color") as THREE.BufferAttribute;
    const lut = speedLut(10, 10); // weight 1 → the pure LUT colour, unfaded
    expect(col.getX(0)).toBeCloseTo(lut[0]! / 255, 5);
    expect(col.getY(0)).toBeCloseTo(lut[1]! / 255, 5);
    expect(col.getZ(0)).toBeCloseTo(lut[2]! / 255, 5);
    ls.geometry.dispose();
  });
});
