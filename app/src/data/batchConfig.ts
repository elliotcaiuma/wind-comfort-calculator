// The Workbench batch's pure model (Phase 5, W2 — see
// .claude/PHASE-5-WORKBENCH.md §6/§7/§8). A batch runs n objects × m angles =
// J jobs under one shared condition set; the client queues the jobs over the
// one-active-job server. This module is the node-tested seam for WHAT the batch
// is (group naming, the swept angles, the job list, each job's POST body) —
// the queue reducer is ui/workbenchQueue.ts (W4), the DOM is ui/workbench.ts.
// No DOM, no IndexedDB, no three.js.
import {
  multiplierOffsets,
  placeFlipped,
  scaleBox,
  seatHeight,
  type BakeConfig,
  type DomainMultipliers,
  type Flip,
  type MeshRefinement,
  type TurbulenceModel,
} from "./bakeConfig";
import { thetaDeg } from "./cases";
import { cleanName, MAX_NAME_LEN } from "./objectModel";
import { type BBox } from "../viewer/geometry";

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
 *  is derived in {@link jobPayload} via the shared `thetaDeg` conversion. The
 *  domain is NOT shared: each object carries its own six per-axis multipliers
 *  on its `BakeConfig` (`domainMult`, data/bakeConfig.ts), derived per job in
 *  {@link bakeConfigForJob} — so the conditions hold only wind / sweep / mesh /
 *  solver. */
export interface BatchConditions {
  windSpeed: number; // m/s
  windTheta: number; // polar from +z, degrees (90 = horizontal)
  basePhi: number; // azimuth used when the sweep is off, degrees
  sweep: SweepConfig;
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

/** The names a drop of files under group base `base` gets — the
 *  `group-ply-name` rule: each object is named after its own file stem
 *  (extension already stripped by the caller, via `defaultName`), prefixed by
 *  the shared group/base name — `tower` + `bridge-a` → `tower-bridge-a`.
 *  ONE file + a base → the plain base name, no suffix. NO base typed (empty
 *  `base`) → the names come straight from the stems — `["bridge-a","bridge-b"]`
 *  → `bridge-a`, `bridge-b` (one file → its stem) — which is what the
 *  user-picks-files-without-typing flow wants, not `Object`. A stem equal to
 *  the base (or an empty one) is the plain base itself (never `tower-tower`);
 *  a collision — two dropped files with the same stem, or a name already in
 *  `existing` (the object library) — gets a `-2`, `-3`, … suffix. `Object`
 *  remains only for the empty-stem-with-no-base corner. Every returned name
 *  fits `MAX_NAME_LEN`. */
export function dropNames(base: string, stems: string[], existing: string[]): string[] {
  const b = cleanName(base);
  if (stems.length <= 0) return [];
  const taken = new Set(existing);
  return stems.map((raw) => {
    const s = cleanName(raw);
    const candidate = b
      ? stems.length === 1 || !s || s === b
        ? b
        : `${b}-${s}`
      : (s ?? "Object");
    let name = candidate.slice(0, MAX_NAME_LEN);
    let k = 2;
    while (taken.has(name)) {
      name = `${candidate}-${k}`.slice(0, MAX_NAME_LEN);
      k++;
    }
    taken.add(name);
    return name;
  });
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

/** The per-object bake fields a job carries (the rest of a `BakeConfig`). The
 *  domain OFFSETS are derived per job from the object's own `domainMult` (six
 *  per-axis multipliers) against its placed size — the multipliers are stored
 *  per object, not shared. */
export interface ObjectBakeFields {
  flip: Flip;
  scale: number;
  ground: boolean;
  floatHeight: number;
  domainMult: DomainMultipliers;
}

/** Build the full `BakeConfig` the solve POST sends for one job — the server's
 *  `POST /api/jobs` takes `{ ply, config }` where `config` is a complete
 *  `BakeConfig` (the same shape the single-object Setup flow sends). It folds
 *  the object's own bake fields (flip / scale / ground / floatHeight /
 *  domainMult) together with the batch's shared conditions (speed /
 *  θ→elevation / mesh / solver) and the JOB's swept azimuth. The six domain
 *  offsets are derived per job from the object's OWN per-axis multipliers
 *  (`bake.domainMult`) against its PLACED size — `rawBbox` is the un-scaled PLY
 *  bbox; it's scaled, flipped and re-seated exactly as the preview places it,
 *  then `multiplierOffsets` sizes each face off that axis's real metre size.
 *  `updatedAt` is 0 — the server ignores it. */
export function bakeConfigForJob(
  spec: JobSpec,
  bake: ObjectBakeFields,
  c: BatchConditions,
  rawBbox: BBox
): BakeConfig {
  const placed = placeFlipped(
    scaleBox(rawBbox, bake.scale),
    bake.flip,
    seatHeight(bake.ground, bake.floatHeight)
  );
  return {
    objectId: spec.objectId,
    flip: { ...bake.flip },
    scale: bake.scale,
    ground: bake.ground,
    floatHeight: bake.ground ? bake.floatHeight : 0,
    domain: multiplierOffsets(placed, bake.domainMult, bake.ground),
    domainMult: { ...bake.domainMult },
    windSpeed: c.windSpeed,
    windAzimuth: spec.phiDeg,
    windElevation: thetaDeg(c.windTheta),
    meshRefinement: c.meshRefinement,
    boundaryLayer: c.boundaryLayer,
    turbulenceModel: c.turbulenceModel,
    iterations: c.iterations,
    updatedAt: 0,
  };
}
