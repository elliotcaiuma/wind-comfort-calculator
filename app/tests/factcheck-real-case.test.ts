// Real-data fact-check of the S2/S5 data path on the staged cache pair.
// Skipped when app/public/cache is not staged (run scripts/stage_public.py).
// This is the test that would have caught the sampleField stride bug on
// production-shaped data, where the synthetic tests (nx==ny) hide it.

import { existsSync, readFileSync } from "node:fs";
import * as THREE from "three";
import { describe, expect, it } from "vitest";
import * as path from "node:path";
import type { BBox, Vec3 } from "../src/viewer/geometry";

const PUB = path.resolve(__dirname, "../public/cache");
const CASE = "dc799526c5707992"; // tower smooth, 10 m/s, az=270, el=0 (500-iter E2E)
const staged = existsSync(path.join(PUB, "manifest.json")) &&
  existsSync(path.join(PUB, `${CASE}.npz`));

describe.skipIf(!staged)(`real case ${CASE}: manifest -> npz -> streamlines`, () => {
  it("reproduces the cache key from the real sidecar's app_state", async () => {
    const { cacheKey } = await import("../src/data/cachekey");
    const sidecar = JSON.parse(
      readFileSync(
        path.resolve(__dirname, `../../data/building_cache/${CASE}.json`),
        "utf8"
      )
    );
    const attrs: Record<string, string> = {};
    for (const [k, v] of Object.entries(sidecar.app_state as Record<string, string>))
      if (k.startsWith("omni:rtwt:app_state:"))
        attrs[k.slice("omni:rtwt:app_state:".length)] = v;
    expect(cacheKey(attrs)).toBe(CASE);
  });

  it("seeds, integrates, and stays out of the building on real data", async () => {
    const { parseManifest } = await import("../src/data/cases");
    const { loadCaseNpz } = await import("../src/data/npz");
    const {
      entryFaceSeeds,
      flowDirection,
      integrateStreamline,
      sampleBounds,
      sampleField,
    } = await import("../src/viewer/geometry");
    const { PLYLoader } = await import("three/addons/loaders/PLYLoader.js");

    const man = parseManifest(readFileSync(path.join(PUB, "manifest.json"), "utf8"));
    const entry = man.cases.find((c) => c.key === CASE);
    expect(entry).toBeDefined();
    const npz = loadCaseNpz(
      new Uint8Array(readFileSync(path.join(PUB, `${CASE}.npz`)))
    );

    const field = {
      origin: entry!.grid.origin,
      spacing: entry!.grid.spacing,
      dims: entry!.grid.dims,
      values: npz.velocity,
      channels: 3,
    };
    const d = flowDirection(entry!.az, entry!.el);
    // az=270: wind blows toward -y (FOAM)
    expect(d[0]!).toBeCloseTo(0, 10);
    expect(d[1]!).toBeCloseTo(-1, 10);
    expect(d[2]!).toBeCloseTo(0, 10);

    // building bbox from the PLY (FOAM space)
    const plyBytes = readFileSync(
      path.resolve(__dirname, `../../data/building_meshes/${entry!.building}_${entry!.facade}.ply`)
    );
    // PLYLoader expects a standalone ArrayBuffer (browser fetch path), not a
    // Node Buffer view into its pool
    const geo = new PLYLoader().parse(
      plyBytes.buffer.slice(plyBytes.byteOffset, plyBytes.byteOffset + plyBytes.byteLength)
    ) as THREE.BufferGeometry;
    const pos = geo.attributes.position as THREE.BufferAttribute;
    const bbox: BBox = { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] };
    for (let i = 0; i < pos.count; i++) {
      const vs = [pos.getX(i), pos.getY(i), pos.getZ(i)];
      for (let a = 0; a < 3; a++) {
        bbox.min[a] = Math.min(bbox.min[a]!, vs[a]!);
        bbox.max[a] = Math.max(bbox.max[a]!, vs[a]!);
      }
    }
    // tower 30 x 20 x 50 at the origin
    expect(bbox.min[0]!).toBeCloseTo(-15, 3);
    expect(bbox.max[0]!).toBeCloseTo(15, 3);
    expect(bbox.min[1]!).toBeCloseTo(-10, 3);
    expect(bbox.max[1]!).toBeCloseTo(10, 3);
    expect(bbox.min[2]!).toBeCloseTo(0, 3);
    expect(bbox.max[2]!).toBeCloseTo(50, 3);

    // S2: seed the region's flow-entry face over the full cross-section (the
    // whole domain, not a building-sized rake). az=270 blows toward -y, so the
    // entry face is the max-y face (y = region.max[1] ≈ +108.85 m).
    const region = sampleBounds(entry!.grid.origin, entry!.grid.spacing, entry!.grid.dims);
    const seeds = entryFaceSeeds(d, bbox, entry!.grid, 10, region);
    expect(seeds.length).toBe(16 * 24); // z 147.6 m / 10 -> 16, x 227.6 m / 10 -> 24
    // every seed sits on the upstream flow-entry face
    for (const s of seeds) expect(s[1]!).toBeCloseTo(region.max[1]!, 3);

    // freestream reaches the seed plane
    for (const s of seeds) {
      const v = sampleField(field, s);
      expect(v).not.toBeNull();
    }
    const seedSpeeds = seeds.map((s) => {
      const v = sampleField(field, s)!;
      return Math.hypot(v[0]!, v[1]!, v[2]!);
    });
    // freestream is 10 m/s. The seeds sit on the far upstream face (~90 m ahead
    // of the building), so there is no pre-body deceleration — only the ground
    // boundary layer slows the lowest seeds. > 5 keeps the check honest without
    // hard-coding one convergence state.
    console.log(`[factcheck] seed |U| min=${Math.min(...seedSpeeds).toFixed(2)} max=${Math.max(...seedSpeeds).toFixed(2)} m/s`);
    expect(Math.min(...seedSpeeds)).toBeGreaterThan(5);

    // solid = the building bbox, as main.ts passes it
    const solid = { min: bbox.min as [number, number, number], max: bbox.max as [number, number, number] };
    const lines = seeds.map((s) => integrateStreamline(field, s, { solid }));
    const lens = lines.map((l) => l.points.length);
    console.log(`[factcheck] ${seeds.length} streamlines, path points min=${Math.min(...lens)} max=${Math.max(...lens)}`);

    // velocity-aware solid stop (2026-11-06): a point that reads the
    // trilinear WALL-BAND blend (within ~1 grid cell of a face) may land
    // strictly inside the bbox — that is the no-slip band, not a leak. What
    // must not happen is a line going DEEP into the solid (the old
    // purely-geometric stop pinned nInside === 0 but also clipped every line
    // at the bbox face, erasing solved hole flow).
    const inside = (p: [number, number, number]) =>
      p[0] > bbox.min[0]! && p[0] < bbox.max[0]! &&
      p[1] > bbox.min[1]! && p[1] < bbox.max[1]! &&
      p[2] > bbox.min[2]! && p[2] < bbox.max[2]!;
    const maxSpacing = Math.max(
      entry!.grid.spacing[0]!, entry!.grid.spacing[1]!, entry!.grid.spacing[2]!
    );
    const band = 1.5 * maxSpacing; // the wall band, with slack
    const deep = (p: [number, number, number]) =>
      p[0] - bbox.min[0]! > band && bbox.max[0]! - p[0]! > band &&
      p[1] - bbox.min[1]! > band && bbox.max[1]! - p[1]! > band &&
      p[2] - bbox.min[2]! > band && bbox.max[2]! - p[2]! > band;
    let nDeep = 0;
    for (const l of lines) for (const p of l.points) if (inside(p) && deep(p)) nDeep++;
    console.log(`[factcheck] deep-inside path points: ${nDeep}`);
    expect(nDeep).toBe(0);

    // every line moves downstream (toward -y) from its seed
    for (const l of lines)
      expect(l.points[l.points.length - 1]![1]!).toBeLessThan(l.points[0]![1]!);

    // wake: |U| well below freestream 30 m behind the leeward face (y=-10)
    let wakeMax = 0;
    for (let x = -10; x <= 10; x += 2)
      for (let z = 5; z <= 45; z += 10) {
        const v = sampleField(field, [x, -30, z]);
        if (v) wakeMax = Math.max(wakeMax, Math.hypot(v[0]!, v[1]!, v[2]!));
      }
    console.log(`[factcheck] wake |U| max at y=-30: ${wakeMax.toFixed(2)} m/s`);
    expect(wakeMax).toBeLessThan(7); // wake deficit at 20 m downstream

    // far field still ~freestream
    let farMax = 0;
    const far: Vec3[] = [
      [-80, -80, 25],
      [80, -80, 25],
      [-80, 80, 25],
      [80, 80, 25],
    ];
    for (const s of far) {
      const v = sampleField(field, s);
      if (v) farMax = Math.max(farMax, Math.hypot(v[0]!, v[1]!, v[2]!));
    }
    console.log(`[factcheck] far-field |U| max: ${farMax.toFixed(2)} m/s`);
    expect(farMax).toBeGreaterThan(9.5);
  });
});
