// The Workbench batch's pure model (Phase 5, W2 — spec in
// .claude/WORKBENCH-REQUIREMENTS.md §5). A batch runs n objects × (the
// speed × θ × φ sweep combinations) = J jobs under one shared condition set;
// the client queues the jobs over the
// one-active-job server. This module is the node-tested seam for WHAT the batch
// is (group naming, the swept angles, the job list, each job's POST body) —
// the queue reducer is ui/workbenchQueue.ts (W4), the DOM is ui/workbench.ts.
// No DOM, no IndexedDB, no three.js.
import {
  multiplierOffsets,
  placeFlipped,
  scaleBox,
  type BakeConfig,
  type DomainMultipliers,
  type Flip,
  type MeshRefinement,
  type TurbulenceModel,
} from "./bakeConfig";
import { thetaDeg } from "./cases";
import { cleanName, MAX_NAME_LEN } from "./objectModel";
import { type BBox } from "../viewer/geometry";

/** A single sweepable quantity's sweep (Panel 2): off → the single BASE value
 *  is used; on → divide the range base → `end` into `steps` EQUAL parts,
 *  sweeping the `steps + 1` resulting values (first = base, last = `end`).
 *  The base slider at the top of the quantity IS the start, so there is no
 *  separate start — `end` / `steps` are the only two controls. `end` is in
 *  the quantity's own units (m/s for wind speed, degrees for θ (polar) and
 *  φ (azimuth)); `steps` is a plain count (≥ 1). For φ the range is circular
 *  — `end = 360` means "full circle back to 0°" (handled by {@link
 *  sweepAngles}); speed and θ are plain linear ranges. */
export interface QuantitySweep {
  enabled: boolean;
  end: number;
  steps: number; // N equal parts of base → end → N+1 values (first base, last end)
}

/** The shared condition set one batch runs under (Panel 2's state). `windTheta`
 *  is the DISPLAY frame (polar from +z, UI-GUIDE §5); the data frame (elevation)
 *  is derived in {@link jobPayload} via the shared `thetaDeg` conversion. The
 *  domain is NOT shared: each object carries its own six per-axis multipliers
 *  on its `BakeConfig` (`domainMult`, data/bakeConfig.ts), derived per job in
 *  {@link bakeConfigForJob} — so the conditions hold only wind / sweep / mesh /
 *  solver. */
export interface BatchConditions {
  windSpeed: number; // m/s — the base value, and the START of the speed sweep when it's on
  windTheta: number; // polar from +z, degrees — base (90 = horizontal); also the θ sweep's start
  basePhi: number; // azimuth, degrees — base; also the φ sweep's start
  sweepSpeed: QuantitySweep; // optional speed sweep (m/s), base → end
  sweepTheta: QuantitySweep; // optional θ sweep (polar, degrees), base → end
  sweepPhi: QuantitySweep; // optional φ sweep (azimuth, degrees), base → end
  meshRefinement: MeshRefinement;
  boundaryLayer: boolean;
  turbulenceModel: TurbulenceModel;
  iterations: number;
}

/** The swept φ (azimuth) list: divide the circular range `start`° → `end`°
 *  into `parts` EQUAL parts, returning the `parts + 1` resulting angles in
 *  sweep order (first = `start`, last = `end`), each normalized to
 *  `[0, 360)` and de-duplicated. `end = 360` means "full circle back to 0°" —
 *  the final value wraps onto the first, so a full circle yields exactly
 *  `parts` distinct angles (0→360 in 8 parts is the classic 8 directions).
 *  A wrapped range (`end < start`) continues increasing past 360 to
 *  `end + 360` — so 315→45 in 3 parts is [315, 345, 15, 45]. A part count
 *  below 1 clamps to 1; non-integer counts are rounded; values are rounded to
 *  3 decimals (e.g. 90° in 7 parts → 12.857°). */
export function sweepAngles(start: number, end: number, parts: number): number[] {
  const n = Math.max(1, Math.round(parts));
  const s = ((start % 360) + 360) % 360;
  const limit = end >= s ? end : end + 360;
  const out: number[] = [];
  for (let i = 0; i <= n; i++) {
    const v = Number(((((s + (i * (limit - s)) / n) % 360) + 360) % 360).toFixed(3));
    if (!out.includes(v)) out.push(v);
  }
  return out;
}

/** A plain (non-wrapping) swept list — for wind speed and θ: divide the range
 *  `start` → `end` into `parts` EQUAL parts, returning the `parts + 1`
 *  resulting values in order (first = `start`, last = `end`), each rounded to
 *  3 decimals (the fractional case) to keep float drift out. `start = end` is
 *  a point — just that single value. A part count below 1 clamps to 1;
 *  non-integer counts are rounded. */
export function sweepValues(start: number, end: number, parts: number): number[] {
  const n = Math.max(1, Math.round(parts));
  const out: number[] = [];
  for (let i = 0; i <= n; i++) {
    const v = Number((start + (i * (end - start)) / n).toFixed(3));
    if (!out.includes(v)) out.push(v);
  }
  return out;
}

/** The wind speeds a batch sweeps: off → the single base speed; on → the
 *  base→end range in `steps` equal parts (the base is the first value). */
export function speedValues(c: BatchConditions): number[] {
  return c.sweepSpeed.enabled
    ? sweepValues(c.windSpeed, c.sweepSpeed.end, c.sweepSpeed.steps)
    : [c.windSpeed];
}
/** The θ (polar) values a batch sweeps: off → the single base θ; on → the
 *  base→end range in `steps` equal parts (the base is the first value). */
export function thetaValues(c: BatchConditions): number[] {
  return c.sweepTheta.enabled
    ? sweepValues(c.windTheta, c.sweepTheta.end, c.sweepTheta.steps)
    : [c.windTheta];
}
/** The φ (azimuth) values a batch sweeps: off → the single base φ; on → the
 *  circular base→end range in `steps` equal parts (360→0 wrap, de-dup). */
export function phiValues(c: BatchConditions): number[] {
  return c.sweepPhi.enabled
    ? sweepAngles(c.basePhi, c.sweepPhi.end, c.sweepPhi.steps)
    : [c.basePhi];
}

/** Which of the three swept quantities. */
export type SweepKey = "speed" | "theta" | "phi";

/** The `BatchConditions` field that stores each quantity's `QuantitySweep`. */
const SWEEP_FIELD: Record<SweepKey, "sweepSpeed" | "sweepTheta" | "sweepPhi"> = {
  speed: "sweepSpeed",
  theta: "sweepTheta",
  phi: "sweepPhi",
};

/** The `QuantitySweep` for one quantity (`key`), read from the shared conditions. */
export function sweepOf(c: BatchConditions, key: SweepKey): QuantitySweep {
  return c[SWEEP_FIELD[key]];
}

/** The shared conditions with `key`'s sweep merged with `patch` — the single
 *  place that knows which `sweep*` field a `SweepKey` maps to. */
export function withSweep(
  c: BatchConditions,
  key: SweepKey,
  patch: Partial<QuantitySweep>
): BatchConditions {
  const next = { ...c };
  next[SWEEP_FIELD[key]] = { ...next[SWEEP_FIELD[key]], ...patch };
  return next;
}

/** How many (speed, θ, φ) combinations the batch's sweeps expand to — the
 *  product of the three per-quantity lists. Nothing swept → exactly 1 (the
 *  single base conditions). */
export function comboCount(c: BatchConditions): number {
  return speedValues(c).length * thetaValues(c).length * phiValues(c).length;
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

/** One queued job: one object at one (speed, θ, φ) combination. Names are
 *  labels, never identity — the queue and the server key on `objectId`. */
export interface JobSpec {
  objectId: string;
  objectName: string;
  speed: number; // m/s
  thetaDeg: number; // polar from +z (the data elevation is derived at bake time)
  phiDeg: number; // azimuth
}

/** Expand a batch into its job list — objects OUTER, the (speed, θ, φ)
 *  combinations INNER (speed × θ × φ), so the first object's whole sweep
 *  completes before the second object starts. A quantity not swept contributes
 *  its single base value, so no sweeps = exactly one combo per object. */
export function batchJobs(
  objects: { id: string; name: string }[],
  c: BatchConditions
): JobSpec[] {
  const out: JobSpec[] = [];
  for (const o of objects)
    for (const sp of speedValues(c))
      for (const th of thetaValues(c))
        for (const ph of phiValues(c))
          out.push({ objectId: o.id, objectName: o.name, speed: sp, thetaDeg: th, phiDeg: ph });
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
 *  domainMult) together with the batch's shared conditions (mesh / solver)
 *  and the JOB's own wind (speed / θ→elevation / swept φ) — each job carries
 *  its point in the speed × θ × φ sweep. The six domain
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
    bake.floatHeight,
    bake.ground
  );
  return {
    objectId: spec.objectId,
    flip: { ...bake.flip },
    scale: bake.scale,
    ground: bake.ground,
    floatHeight: bake.ground ? bake.floatHeight : 0,
    domain: multiplierOffsets(placed, bake.domainMult, bake.ground),
    domainMult: { ...bake.domainMult },
    windSpeed: spec.speed,
    windAzimuth: spec.phiDeg,
    windElevation: thetaDeg(spec.thetaDeg),
    meshRefinement: c.meshRefinement,
    boundaryLayer: c.boundaryLayer,
    turbulenceModel: c.turbulenceModel,
    iterations: c.iterations,
    updatedAt: 0,
  };
}
