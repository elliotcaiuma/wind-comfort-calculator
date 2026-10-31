// S7 real-data fact-check: run the ACTUAL staged NPZ through the metrics
// pipeline (grid coords -> pedestrian Lawson stats + facade Cp -> panel) and
// assert the panel shows the sidecar forces to 3 decimals and produces sane
// comfort/Cp numbers. Skipped when app/public/cache is not staged (run
// scripts/stage_public.py).
import { existsSync, readFileSync } from "node:fs";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import {
  facadeCpStats,
  gridCoordArrays,
  pedestrianZoneStats,
} from "../src/data/metrics";
import { computeMetrics } from "../src/ui/metricsPanel";

const PUB = path.resolve(__dirname, "../public/cache");
const CACHE = path.resolve(__dirname, "../../data/building_cache");
const CASE = "dc799526c5707992"; // tower smooth, 10 m/s, az=270, el=0 (3000-iter)
const staged =
  existsSync(path.join(PUB, "manifest.json")) &&
  existsSync(path.join(PUB, `${CASE}.npz`)) &&
  existsSync(path.join(CACHE, `${CASE}.json`));

describe.skipIf(!staged)(`S7 metrics panel on real case ${CASE}`, () => {
  it("panel forces == sidecar to 3 decimals; comfort + Cp are sane", async () => {
    const { parseManifest } = await import("../src/data/cases");
    const { loadCaseNpz } = await import("../src/data/npz");

    // entry (what the panel is fed) + the raw sidecar (the truth)
    const man = parseManifest(readFileSync(path.join(PUB, "manifest.json"), "utf8"));
    const entry = man.cases.find((c) => c.key === CASE);
    expect(entry).toBeDefined();
    const sidecar = JSON.parse(
      readFileSync(path.join(CACHE, `${CASE}.json`), "utf8")
    );
    const f = entry!.forces;
    expect(f).toBeDefined();

    const npz = loadCaseNpz(
      new Uint8Array(readFileSync(path.join(PUB, `${CASE}.npz`)))
    );
    const { x, y, z } = gridCoordArrays(entry!.grid);
    const ped = pedestrianZoneStats(npz.mag, x, y, z, entry!.grid);
    const bBbox: [[number, number], [number, number], [number, number]] = [
      [-15, 15],
      [-10, 10],
      [0, 50],
    ];
    const cp = facadeCpStats(npz.pressure, x, y, z, entry!.grid, bBbox, f!.U_inf_mps);
    const data = computeMetrics(entry!, ped, cp);
    const by = (l: string) =>
      data.sections.flatMap((s) => s.rows).find((r) => r.label === l)?.value;

    // the panel must show the sidecar forces to 3 decimals (the acceptance gate)
    const sf = sidecar.forces as import("../src/data/cases").ForcesInfo;
    expect(by("Fd")).toBe(`${(sf.Fd_N / 1000).toFixed(3)} kN`);
    expect(by("Fl")).toBe(`${(sf.Fl_N / 1000).toFixed(3)} kN`);
    expect(by("Fs")).toBe(`${(sf.Fside_N / 1000).toFixed(3)} kN`);
    expect(by("Ftotal")).toBe(`${(sf.Ftotal_N / 1000).toFixed(3)} kN`);
    expect(by("Cd")).toBe(sf.Cd.toFixed(3));
    expect(by("Cl")).toBe(sf.Cl.toFixed(3));
    expect(by("Cs")).toBe(sf.Cs.toFixed(3));
    // and the panel's Cd string must equal the manifest entry's Cd (same source)
    expect(by("Cd")).toBe(f!.Cd.toFixed(3));

    // comfort: a valid Lawson category, p10 above ground-level zero
    expect(["sitting","standing","strolling","fast-walking","uncomfortable"]).toContain(
      data.badge!.level
    );
    expect(ped.p10).toBeGreaterThan(0);
    expect(ped.n).toBeGreaterThan(0);
    console.log(`[S7] Lawson ${data.badge!.value}, n=${ped.n} pedestrian voxels`);

    // facade Cp: windward positive suction/pressure, leeward negative
    expect(cp.max).toBeGreaterThan(0);
    expect(cp.min).toBeLessThan(0);
    expect(cp.n).toBeGreaterThan(0);
    console.log(
      `[S7] Cp max=${cp.max.toFixed(3)} min=${cp.min.toFixed(3)} ` +
        `meanAbs=${cp.meanAbs.toFixed(3)} n=${cp.n}`
    );

    // momentum diagnostic surfaced (ratio out of band -> flagged, not a pass)
    const mom = by("momentum");
    expect(mom).toContain("(diagnostic)");
  });
});
