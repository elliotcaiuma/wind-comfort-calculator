// S8: the client-side trilinear slice — pure, so it is unit-tested. Covers
// exact grid-node sampling, midpoint interpolation along the constant axis,
// the in-plane node layout, and out-of-domain rejection.
import { describe, expect, it } from "vitest";
import { sliceField, sliceNodeCoord } from "../src/viewer/slice";
import type { UniformField, Vec3 } from "../src/viewer/geometry";

/** Build a 1-channel UniformField whose scalar = fn(ix,iy,iz). */
function makeField(nx: number, ny: number, nz: number, fn: (ix: number, iy: number, iz: number) => number): UniformField {
  const values = new Float32Array(nx * ny * nz);
  for (let iz = 0; iz < nz; iz++)
    for (let iy = 0; iy < ny; iy++)
      for (let ix = 0; ix < nx; ix++)
        values[(iz * ny + iy) * nx + ix] = fn(ix, iy, iz);
  return { origin: [0, 0, 0], spacing: [1, 1, 1], dims: [nx, ny, nz], values, channels: 1 };
}

describe("sliceField: constant-axis sampling on a uniform grid", () => {
  it("exact grid node: field=z, slice at a z-center -> every node = that value", () => {
    const f = makeField(4, 4, 4, (_x, _y, iz) => iz);
    const s = sliceField(f, { axis: 2, value: 1.5 }); // iz=1 center (z=1.5)
    expect(s).not.toBeNull();
    expect(s!.channels).toBe(1);
    for (const v of s!.data) expect(v).toBeCloseTo(1.0, 12);
  });

  it("midpoint along the constant axis interpolates (average of the two nodes)", () => {
    const f = makeField(4, 4, 4, (_x, _y, iz) => iz);
    const s = sliceField(f, { axis: 2, value: 1.0 }); // between iz=0 (0) and iz=1 (1)
    for (const v of s!.data) expect(v).toBeCloseTo(0.5, 12);
  });

  it("in-plane layout: field=x, slice at y-const -> x-axis fastest, x-index exact", () => {
    const f = makeField(4, 4, 4, (ix) => ix);
    const s = sliceField(f, { axis: 1, value: 0.5 }); // iy=0 center (y=0.5)
    expect(s!.axes).toEqual([0, 2]); // varying x, then z
    expect(s!.width).toBe(4); // along x
    expect(s!.height).toBe(4); // along z
    // row ib=0: x-index 0..3; row ib=2: same x values
    for (let ia = 0; ia < 4; ia++) expect(s!.data[ia]).toBeCloseTo(ia, 12);
    for (let ia = 0; ia < 4; ia++) expect(s!.data[2 * 4 + ia]).toBeCloseTo(ia, 12);
  });

  it("returns null when the constant-axis value is outside the sampleable box", () => {
    const f = makeField(4, 4, 4, () => 1);
    expect(sliceField(f, { axis: 0, value: 100 })).toBeNull(); // far outside
    expect(sliceField(f, { axis: 0, value: -100 })).toBeNull();
    expect(sliceField(f, { axis: 0, value: 3.5 })).not.toBeNull(); // last center
    expect(sliceField(f, { axis: 0, value: 0.5 })).not.toBeNull(); // first center
  });
});

describe("sliceNodeCoord: node (ia,ib) -> FOAM coordinate on the plane", () => {
  const f = makeField(4, 4, 4, () => 0);
  const s = sliceField(f, { axis: 1, value: 0.5 })!; // y fixed at 0.5
  it("holds the constant axis and places the varying axes at their centers", () => {
    // node (ia=1, ib=2): x=1.5, y=0.5, z=2.5
    const p = sliceNodeCoord(s, 1, 2);
    const want: Vec3 = [1.5, 0.5, 2.5];
    for (let a = 0; a < 3; a++) expect(p[a]!).toBeCloseTo(want[a]!, 12);
  });
});
