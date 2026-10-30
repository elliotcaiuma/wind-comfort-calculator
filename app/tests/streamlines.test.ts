import { describe, expect, it } from "vitest";
import * as THREE from "three";
import { speedLut } from "../src/viewer/color";
import type { Streamline } from "../src/viewer/geometry";
import { buildStreamlines } from "../src/viewer/streamlines";

const BG: [number, number, number] = [16, 20, 24]; // #101418

describe("buildStreamlines (headless: geometry + vertex colors only)", () => {
  it("builds one segment pair per consecutive point, colored by |U|", () => {
    const sl: Streamline = {
      points: [
        [0, 0, 0],
        [1, 0, 0],
        [2, 0, 0],
      ],
      speeds: [10, 10, 10],
    };
    const ls = buildStreamlines([sl], 10, BG);
    const pos = ls.geometry.getAttribute("position") as THREE.BufferAttribute;
    const col = ls.geometry.getAttribute("color") as THREE.BufferAttribute;
    expect(pos.count).toBe(4); // 2 segments × 2 endpoints
    expect(col.count).toBe(4);
    // vertex 0 = foamToThree([0,0,0]) = (0,0,0); color = speedLut(10,10)
    // (precision 6: the color attribute is a float32 buffer)
    const c = speedLut(10, 10);
    expect(col.getX(0)).toBeCloseTo(c[0] / 255, 6);
    expect(col.getY(0)).toBeCloseTo(c[1] / 255, 6);
    expect(col.getZ(0)).toBeCloseTo(c[2] / 255, 6);
    // vertex 2 (segment 1 start) = foamToThree([1,0,0])
    expect(pos.getX(2)).toBeCloseTo(1, 12);
    expect(pos.getY(2)).toBeCloseTo(0, 12);
    expect(pos.getZ(2)).toBeCloseTo(0, 12);
    ls.geometry.dispose();
  });

  it("fades the tail toward the background when the line ends in the wake", () => {
    const wake: Streamline = {
      points: [
        [0, 0, 0],
        [1, 0, 0],
        [2, 0, 0],
        [3, 0, 0],
      ],
      speeds: [10, 8, 3, 0.05], // ends below 0.5·uInf
    };
    const ls = buildStreamlines([wake], 10, BG);
    const col = ls.geometry.getAttribute("color") as THREE.BufferAttribute;
    // 4 points -> 3 segments -> 6 vertices; tail = vertex 5
    const last = [col.getX(5), col.getY(5), col.getZ(5)];
    const pure = speedLut(0.05, 10).map((v) => v / 255);
    const toBg = Math.hypot(BG[0] / 255 - last[0]!, BG[1] / 255 - last[1]!, BG[2] / 255 - last[2]!);
    const toPure = Math.hypot(pure[0]! - last[0]!, pure[1]! - last[1]!, pure[2]! - last[2]!);
    expect(toBg).toBeLessThan(toPure); // tail is pulled toward the background
    // head is untouched (fade only applies to the last 25% of the line)
    const head = speedLut(10, 10);
    expect(col.getX(0)).toBeCloseTo(head[0] / 255, 6);
    ls.geometry.dispose();
  });

  it("does not fade a line that ends at full speed", () => {
    const fast: Streamline = {
      points: [
        [0, 0, 0],
        [1, 0, 0],
        [2, 0, 0],
        [3, 0, 0],
      ],
      speeds: [10, 10, 9, 8],
    };
    const ls = buildStreamlines([fast], 10, BG);
    const col = ls.geometry.getAttribute("color") as THREE.BufferAttribute;
    const c = speedLut(8, 10);
    expect(col.getX(5)).toBeCloseTo(c[0] / 255, 6);
    expect(col.getY(5)).toBeCloseTo(c[1] / 255, 6);
    expect(col.getZ(5)).toBeCloseTo(c[2] / 255, 6);
    ls.geometry.dispose();
  });
});
