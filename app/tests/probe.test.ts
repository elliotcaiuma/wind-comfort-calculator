import { describe, expect, it } from "vitest";
import { foamToThree, type UniformField } from "../src/viewer/geometry";
import { probeAt, threeToFoam } from "../src/viewer/probe";

function uniformField(vel: [number, number, number]): UniformField {
  const dims: [number, number, number] = [3, 3, 3];
  const values = new Float32Array(3 * 3 * 3 * 3);
  for (let b = 0; b < 27; b++) {
    values[b * 3] = vel[0];
    values[b * 3 + 1] = vel[1];
    values[b * 3 + 2] = vel[2];
  }
  return { origin: [0, 0, 0], spacing: [1, 1, 1], dims, values, channels: 3 };
}

describe("threeToFoam", () => {
  it("round-trips with foamToThree", () => {
    for (const p of [
      [0, 0, 0],
      [1, 2, 3],
      [-4, 7, -1],
      [0.5, -0.25, 10],
    ] as [number, number, number][]) {
      expect(threeToFoam(foamToThree(p))).toEqual(p);
    }
  });

  it("maps (x, z, -y)_three back to (x, y, z)_foam", () => {
    expect(foamToThree([1, 2, 3])).toEqual([1, 3, -2]);
    expect(threeToFoam([1, 3, -2])).toEqual([1, 2, 3]);
  });
});

describe("probeAt", () => {
  it("returns the velocity and magnitude at an interior point", () => {
    const f = uniformField([5, 0, -2]);
    const r = probeAt(f, [1, 1, 1]);
    expect(r).not.toBeNull();
    expect(r!.vel).toEqual([5, 0, -2]);
    expect(r!.speed).toBeCloseTo(Math.hypot(5, 0, -2), 5);
  });

  it("returns null outside the sampleable box", () => {
    const f = uniformField([5, 0, -2]);
    expect(probeAt(f, [10, 1, 1])).toBeNull();
    expect(probeAt(f, [1, 1, 50])).toBeNull();
  });
});
