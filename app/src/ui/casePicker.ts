// Case picker data flow: fetch app/public/cache/manifest.json, list cases,
// load the selected case's NPZ (+ mesh via viewer/building.ts).

import {
  caseFromSidecar,
  floatSuffix,
  parseManifest,
  parseSidecar,
  windThetaPhi,
  type CaseEntry,
  type Manifest,
} from "../data/cases";
import { loadCaseNpz, type CaseNpz } from "../data/npz";
import { getEmbeddedField } from "../solve/embeddedFields";

export interface LoadedCase {
  entry: CaseEntry;
  npz: CaseNpz;
}

export function caseLabel(c: CaseEntry): string {
  // wind direction in spherical θ/φ (θ = polar from up). The data-layer c.az/c.el
  // fields + the cache-key "az=;el=" attribute are unchanged (hash + sidecar
  // contract); only the display changes.
  const { thetaDeg, phiDeg } = windThetaPhi(c.az, c.el);
  return `${c.building} ${c.facade} — ${c.speed} m/s — φ ${phiDeg}° · θ ${thetaDeg}°${floatSuffix(c)}`;
}

export async function loadManifest(
  url = "cache/manifest.json"
): Promise<Manifest> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`manifest: HTTP ${res.status}`);
  return parseManifest(await res.text());
}

export async function loadCase(man: Manifest, key: string): Promise<LoadedCase> {
  const entry = man.cases.find((c) => c.key === key);
  if (!entry) throw new Error(`no case with key ${key}`);
  const res = await fetch(`cache/${key}.npz`);
  if (!res.ok) throw new Error(`npz: HTTP ${res.status} for ${key}`);
  return { entry, npz: loadCaseNpz(new Uint8Array(await res.arrayBuffer())) };
}

/** Load a SOLVED case (a live Phase 3B result) by its cache key alone — there is
 *  no manifest entry for it. The sidecar `<key>.json` (fetched, then parsed via
 *  `caseFromSidecar`) supplies the CaseEntry (including the decoded
 *  `buildingConfig` / `windDirection` / `floatHeight`), and `<key>.npz` the field
 *  — the same `LoadedCase` shape `loadCase` returns.
 *
 *  An EMBEDDED field (a portable `.wcc` opened on a machine with no local cache)
 *  is served straight from the runtime map — no fetch — so another user's results
 *  resolve without the local server ever having staged them. */
export async function loadSolvedCase(key: string): Promise<LoadedCase> {
  const embedded = getEmbeddedField(key);
  if (embedded) {
    return {
      entry: caseFromSidecar(parseSidecar(embedded.sidecar)),
      npz: loadCaseNpz(embedded.npz),
    };
  }
  const sidecarRes = await fetch(`cache/${key}.json`);
  if (!sidecarRes.ok) throw new Error(`sidecar: HTTP ${sidecarRes.status} for ${key}`);
  const entry = caseFromSidecar(parseSidecar(await sidecarRes.text()));
  const res = await fetch(`cache/${key}.npz`);
  if (!res.ok) throw new Error(`npz: HTTP ${res.status} for ${key}`);
  return { entry, npz: loadCaseNpz(new Uint8Array(await res.arrayBuffer())) };
}
