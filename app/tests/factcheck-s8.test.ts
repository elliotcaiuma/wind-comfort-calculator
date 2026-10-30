// S8 real-data fact-check: run the ACTUAL staged NPZ through the slice. A
// plane far upstream is uniform freestream (|U| ~ U∞); a downstream plane shows
// the wake deficit; a plane through the building centre shows windward + /
// leeward − Cp; and a full 96x96 slice computes in < 16 ms (the slider
// round-trip budget). Skipped when the cache is not staged.
import { existsSync, readFileSync } from "node:fs";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import { sliceField, type SliceGrid } from "../src/viewer/slice";
import type { UniformField } from "../src/viewer/geometry";

const PUB = path.resolve(__dirname, "../public/cache");
const CASE = "dc799526c5707992"; // tower smooth, 10 m/s, az=270, el=0
const staged =
  existsSync(path.join(PUB, "manifest.json")) &&
  existsSync(path.join(PUB, `${CASE}.npz`));

const speeds = (s: SliceGrid): Float32Array => {
  const out = new Float32Array(s.width * s.height);
  for (let i = 0; i < out.length; i++)
    out[i] = Math.hypot(s.data[i * 3]!, s.data[i * 3 + 1]!, s.data[i * 3 + 2]!);
  return out;
};

describe.skipIf(!staged)(`S8 slice on real case ${CASE}`, () => {
  let vel: UniformField;
  let pres: UniformField;
  let U: number;
  let q: number;
  let pRef: number;
  let entry;

  it("loads the real velocity + pressure fields", async () => {
    const { parseManifest } = await import("../src/data/cases");
    const { loadCaseNpz } = await import("../src/data/npz");
    const { freestreamPRef } = await import("../src/data/metrics");
    const { gridCoordArrays } = await import("../src/data/metrics");

    const man = parseManifest(readFileSync(path.join(PUB, "manifest.json"), "utf8"));
    entry = man.cases.find((c) => c.key === CASE);
    expect(entry).toBeDefined();
    const npz = loadCaseNpz(
      new Uint8Array(readFileSync(path.join(PUB, `${CASE}.npz`)))
    );
    U = entry!.forces!.U_inf_mps;
    q = 0.5 * 1.225 * U * U;
    vel = {
      origin: entry!.grid.origin,
      spacing: entry!.grid.spacing,
      dims: entry!.grid.dims,
      values: npz.velocity,
      channels: 3,
    };
    pres = { ...vel, values: npz.pressure, channels: 1 };
    const { x, y, z } = gridCoordArrays(entry!.grid);
    pRef = freestreamPRef(npz.pressure, x, y, z);
  });

  it("a plane far upstream is uniform freestream (|U| ~ U∞)", () => {
    // az=270 -> wind toward -y, so +y is upstream; y=+80 is well ahead of the tower
    const s = sliceField(vel, { axis: 1, value: 80 });
    expect(s).not.toBeNull();
    const sp = speeds(s!);
    let min = Infinity, max = -Infinity;
    for (const v of sp) {
      min = Math.min(min, v);
      max = Math.max(max, v);
    }
    console.log(`[S8] upstream y=+80 |U| min=${min.toFixed(2)} max=${max.toFixed(2)} (U∞=${U})`);
    // uniform freestream: every point within 0.6 of U∞
    for (const v of sp) expect(Math.abs(v - U)).toBeLessThan(0.6);
  });

  it("a downstream plane shows the wake deficit (some |U| << U∞, edges ~ U∞)", () => {
    const s = sliceField(vel, { axis: 1, value: -30 });
    const sp = speeds(s!);
    let min = Infinity, max = -Infinity;
    for (const v of sp) {
      min = Math.min(min, v);
      max = Math.max(max, v);
    }
    console.log(`[S8] downstream y=-30 |U| min=${min.toFixed(2)} max=${max.toFixed(2)}`);
    expect(min).toBeLessThan(6); // wake core well below freestream
    expect(max).toBeGreaterThan(U - 1); // edges still ~freestream
  });

  it("a plane through the building shows windward + / leeward - Cp", () => {
    const s = sliceField(pres, { axis: 0, value: 0 });
    const cps: number[] = [];
    for (let i = 0; i < s!.width * s!.height; i++) {
      const p = s!.data[i]!;
      if (p !== 0) cps.push((p - pRef) / q);
    }
    const max = Math.max(...cps);
    const min = Math.min(...cps);
    console.log(`[S8] x=0 slice Cp max=${max.toFixed(3)} min=${min.toFixed(3)}`);
    expect(max).toBeGreaterThan(0.05); // windward stagnation
    expect(min).toBeLessThan(-0.05); // leeward suction
  });

  it("a full 96x96 slice computes in < 16 ms", () => {
    const t0 = performance.now();
    const s = sliceField(vel, { axis: 2, value: 25 }); // horizontal, 96x96
    const dt = performance.now() - t0;
    expect(s).not.toBeNull();
    console.log(`[S8] 96x96 horizontal slice: ${dt.toFixed(1)} ms`);
    expect(dt).toBeLessThan(16);
  });
});
