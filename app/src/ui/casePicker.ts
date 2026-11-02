// Case picker data flow: fetch app/public/cache/manifest.json, list cases,
// load the selected case's NPZ (+ mesh via viewer/building.ts).

import {
  caseMode,
  parseManifest,
  type CaseEntry,
  type Manifest,
} from "../data/cases";
import { loadCaseNpz, type CaseNpz } from "../data/npz";

export interface LoadedCase {
  entry: CaseEntry;
  npz: CaseNpz;
}

export function caseLabel(c: CaseEntry): string {
  const mode = caseMode(c) === "float" ? ` (float h=${c.floatHeight})` : "";
  // wind direction in FULL words (azimuth / elevation) — the D4 coordinate
  // unification. The data-layer c.az/c.el fields + the cache-key "az=;el="
  // attribute are unchanged (hash + sidecar contract); only the display changes.
  return `${c.building} ${c.facade} — ${c.speed} m/s — azimuth ${c.az}° · elevation ${c.el}°${mode}`;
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
