// The Workbench batch's pure model (Phase 5, W2 — see
// .claude/PHASE-5-WORKBENCH.md §6/§7/§8). A batch runs n objects × m angles =
// J jobs under one shared condition set; the client queues the jobs over the
// one-active-job server. This module is the node-tested seam for WHAT the batch
// is (group naming, the swept angles, the job list, each job's POST body) —
// the queue reducer is ui/workbenchQueue.ts (W4), the DOM is ui/workbench.ts.
// No DOM, no IndexedDB, no three.js.
import {
  type DomainPreset,
  type Flip,
  type MeshRefinement,
  type TurbulenceModel,
} from "./bakeConfig";
import { thetaDeg } from "./cases";
import { cleanName, MAX_NAME_LEN } from "./objectModel";

/** The shared angle sweep (Panel 2): off → the single base φ is used; on →
 *  step `stepDeg`° from `startDeg`° to `endDeg`° (inclusive). Angles are
 *  degrees; `endDeg = 360` means "full circle back to 0°". */
export interface SweepConfig {
  enabled: boolean;
  startDeg: number;
  endDeg: number;
  stepDeg: number;
}

/** The shared condition set one batch runs under (Panel 2's state). `windTheta`
 *  is the DISPLAY frame (polar from +z, UI-GUIDE §5); the data frame (elevation)
 *  is derived in {@link jobPayload} via the shared `thetaDeg` conversion. */
export interface BatchConditions {
  windSpeed: number; // m/s
  windTheta: number; // polar from +z, degrees (90 = horizontal)
  basePhi: number; // azimuth used when the sweep is off, degrees
  sweep: SweepConfig;
  domainPreset: DomainPreset;
  meshRefinement: MeshRefinement;
  boundaryLayer: boolean;
  turbulenceModel: TurbulenceModel;
  iterations: number;
}

/** The angles a batch sweeps over. Sweep OFF → the single base φ; ON → the
 *  swept list (the base φ is ignored). */
export function anglesFor(sweep: SweepConfig, basePhi: number): number[] {
  return sweep.enabled ? sweepAngles(sweep) : [basePhi];
}

/** The swept angle list: step `stepDeg` from `startDeg` while ≤ the limit
 *  (inclusive), each value normalized to `[0, 360)`, de-duplicated and sorted
 *  ascending. `endDeg = 360` wraps to 0 (no duplicate first angle); a wrapped
 *  range (`end < start`) continues increasing past 360 to `end + 360` — so
 *  315→45 step 45 is [315, 0, 45], while 45→315 is the full 8-step circle.
 *  A sub-degree step clamps to 1; non-integer steps are rounded. */
export function sweepAngles(s: SweepConfig): number[] {
  const step = Math.max(1, Math.round(s.stepDeg));
  const limit = s.endDeg >= s.startDeg ? s.endDeg : s.endDeg + 360;
  const seen = new Set<number>();
  let raw = s.startDeg;
  let guard = 0;
  while (raw <= limit && guard++ < 1000) {
    seen.add(((raw % 360) + 360) % 360);
    raw += step;
  }
  return [...seen].sort((a, b) => a - b);
}

/** The names a drop of `n` files under group base `base` gets. The single-file
 *  rule: `n === 1` → the plain base name, NO `-1` suffix. `n > 1` →
 *  `base-start … base-(start+n-1)`, with the base truncated so the longest
 *  entry fits `MAX_NAME_LEN`. `start` (default 1) continues an existing group
 *  (the caller gets it from {@link nextGroupStart}); `base` is expected
 *  non-empty (the caller falls back — e.g. to `defaultName` — when the field
 *  is empty). */
export function groupNames(base: string, n: number, start = 1): string[] {
  const b = cleanName(base) ?? "Object";
  if (n <= 0) return [];
  if (n === 1) return [b];
  const last = start + n - 1;
  const bb = b.slice(0, MAX_NAME_LEN - String(last).length - 1);
  return Array.from({ length: n }, (_, i) => `${bb}-${start + i}`);
}

/** The next group index for base `base` given the object names already in the
 *  store: 1 + the highest existing `base-k` (1 when none), so a second drop
 *  named `tower` after `tower-1/2/3` continues at `tower-4`. Other groups'
 *  numbers (and a plain `base` name) are ignored. */
export function nextGroupStart(existing: string[], base: string): number {
  const esc = base.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(`^${esc}-(\\d+)$`);
  let max = 0;
  for (const name of existing) {
    const m = re.exec(name);
    if (m) max = Math.max(max, Number(m[1]!));
  }
  return max + 1;
}

/** The `base` in a `base-k` object/group name — the naming stem the
 *  add-objects field is prefilled with (a plain name is its own stem). */
export function baseOf(name: string): string {
  const m = /^(.*)-(\d+)$/.exec(name);
  return m ? m[1]! : name;
}

/** One queued job: one object at one swept φ. Names are labels, never
 *  identity — the queue and the server key on `objectId`. */
export interface JobSpec {
  objectId: string;
  objectName: string;
  phiDeg: number;
}

/** Expand a batch into its job list — objects OUTER, angles INNER, so the
 *  first object's whole sweep completes before the second object starts. */
export function batchJobs(
  objects: { id: string; name: string }[],
  angles: number[]
): JobSpec[] {
  const out: JobSpec[] = [];
  for (const o of objects)
    for (const a of angles)
      out.push({ objectId: o.id, objectName: o.name, phiDeg: a });
  return out;
}

/** The per-object bake fields a job carries (the rest of a `BakeConfig`; the
 *  domain offsets are derived per job from the shared preset, not stored here). */
export interface ObjectBakeFields {
  flip: Flip;
  scale: number;
  ground: boolean;
  floatHeight: number;
}

/** The POST /api/jobs body for one job: the shared conditions + the object's
 *  own bake fields + the job's swept φ. `iters` is what the mock runner
 *  consumes today; the rest document the real runner's per-job fields
 *  (PHASE-3B-DESIGN §8) — the queue never changes across that swap. */
export interface JobPayload {
  iters: number;
  object: string;
  speed: number;
  /** elevation (data frame) — the θ display value converted via `thetaDeg`. */
  el: number;
  /** the JOB's swept azimuth, not the base φ. */
  az: number;
  flip: Flip;
  scale: number;
  ground: boolean;
  /** 0 when the ground is off ("no ground → no elevation"). */
  floatHeight: number;
  domainPreset: DomainPreset;
  mesh: MeshRefinement;
  boundaryLayer: boolean;
  turbulence: TurbulenceModel;
}

export function jobPayload(
  spec: JobSpec,
  bake: ObjectBakeFields,
  c: BatchConditions
): JobPayload {
  return {
    iters: c.iterations,
    object: spec.objectId,
    speed: c.windSpeed,
    el: thetaDeg(c.windTheta),
    az: spec.phiDeg,
    flip: bake.flip,
    scale: bake.scale,
    ground: bake.ground,
    floatHeight: bake.ground ? bake.floatHeight : 0,
    domainPreset: c.domainPreset,
    mesh: c.meshRefinement,
    boundaryLayer: c.boundaryLayer,
    turbulence: c.turbulenceModel,
  };
}
