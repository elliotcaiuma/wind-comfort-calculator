// The Workbench batch's pure model (Phase 5, W2 — spec in
// .claude/WORKBENCH-REQUIREMENTS.md §5). A batch runs n objects, EACH under its
// OWN per-object conditions — wind + the three sweeps + mesh + solver all live
// on the object's `BakeConfig` (data/bakeConfig.ts), so the `.wcc` stores no
// shared condition set. Each object contributes (its speed values) × (its θ
// values) × (its φ values) jobs; the batch count is the SUM over objects, and
// the client queues the jobs over the one-active-job server. This module is the
// node-tested seam for WHAT the batch is (drop naming, the swept values per
// object, the job list, each job's POST body, the Sync section's field copy) — the
// queue reducer is ui/workbenchQueue.ts, the DOM is ui/workbench.ts. No DOM,
// no IndexedDB, no three.js.
import {
  multiplierOffsets,
  placeFlipped,
  scaleBox,
  type BakeConfig,
  type FluidPhase,
} from "./bakeConfig";
import { thetaDeg } from "./cases";
import { cleanName, MAX_NAME_LEN } from "./objectModel";
import { type BBox } from "../viewer/geometry";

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

/** The wind speeds ONE object sweeps: off → its single base speed; on → the
 *  base→end range in `steps` equal parts (the base is the first value). */
export function speedValues(cfg: BakeConfig): number[] {
  return cfg.sweepSpeed.enabled
    ? sweepValues(cfg.windSpeed, cfg.sweepSpeed.end, cfg.sweepSpeed.steps)
    : [cfg.windSpeed];
}
/** The θ (polar) values ONE object sweeps: off → its single base θ
 *  (`90 − windElevation`); on → the base→end range in `steps` equal parts. */
export function thetaValues(cfg: BakeConfig): number[] {
  const base = thetaDeg(cfg.windElevation);
  return cfg.sweepTheta.enabled
    ? sweepValues(base, cfg.sweepTheta.end, cfg.sweepTheta.steps)
    : [base];
}
/** The φ (azimuth) values ONE object sweeps: off → its single base φ; on →
 *  the circular base→end range in `steps` equal parts (360→0 wrap, de-dup). */
export function phiValues(cfg: BakeConfig): number[] {
  return cfg.sweepPhi.enabled
    ? sweepAngles(cfg.windAzimuth, cfg.sweepPhi.end, cfg.sweepPhi.steps)
    : [cfg.windAzimuth];
}

/** Which of the three swept quantities. */
export type SweepKey = "speed" | "theta" | "phi";

/** The `BakeConfig` field that stores each quantity's sweep. */
const SWEEP_FIELD: Record<SweepKey, "sweepSpeed" | "sweepTheta" | "sweepPhi"> = {
  speed: "sweepSpeed",
  theta: "sweepTheta",
  phi: "sweepPhi",
};

/** The object's `QuantitySweep` for one quantity (`key`). */
export function sweepOf(cfg: BakeConfig, key: SweepKey) {
  return cfg[SWEEP_FIELD[key]];
}

/** The object's config with `key`'s sweep merged with `patch` — the single
 *  place that knows which `sweep*` field a `SweepKey` maps to. */
export function withSweep(cfg: BakeConfig, key: SweepKey, patch: Partial<BakeConfig["sweepSpeed"]>): BakeConfig {
  const next = { ...cfg };
  next[SWEEP_FIELD[key]] = { ...next[SWEEP_FIELD[key]], ...patch };
  return next;
}

/** How many (speed, θ, φ) combinations ONE object's sweeps expand to — the
 *  product of its three per-quantity lists. Nothing swept → exactly 1 (the
 *  single base conditions). The BATCH count is the sum of this over the
 *  workbench's objects. */
export function comboCount(cfg: BakeConfig): number {
  return speedValues(cfg).length * thetaValues(cfg).length * phiValues(cfg).length;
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

/** One queued job: one object at one (speed, θ, φ) combination of its OWN
 *  sweeps. Names are labels, never identity — the queue and the server key on
 *  `objectId`. */
export interface JobSpec {
  objectId: string;
  objectName: string;
  speed: number; // m/s
  thetaDeg: number; // polar from +z (the data elevation is derived at bake time)
  phiDeg: number; // azimuth
  /** The object's OWN fluid phase (ρ/μ) — part of the combo identity
   *  (`comboKey`), so a water solve is a different job than the same wind in
   *  air. Stamped from the object's `cfg.fluid`; `undefined` (an un-coalesced
   *  config) keys as standard air, the same way a pre-fluid record does. */
  fluid?: FluidPhase;
}

/** Expand a batch into its job list — objects OUTER, each object's OWN
 *  (speed, θ, φ) combinations INNER (speed × θ × φ), so the first object's
 *  whole sweep completes before the second object starts. A quantity not swept
 *  on an object contributes its single base value, so no sweeps = exactly one
 *  combo per object. */
export function batchJobs(
  objects: { id: string; name: string; cfg: BakeConfig }[]
): JobSpec[] {
  const out: JobSpec[] = [];
  for (const o of objects)
    for (const sp of speedValues(o.cfg))
      for (const th of thetaValues(o.cfg))
        for (const ph of phiValues(o.cfg))
          out.push({
            objectId: o.id,
            objectName: o.name,
            speed: sp,
            thetaDeg: th,
            phiDeg: ph,
            // the object's own fluid — part of the job's identity (comboKey)
            fluid: o.cfg.fluid,
          });
  return out;
}

/** Build the full `BakeConfig` the solve POST sends for one job — the server's
 *  `POST /api/jobs` takes `{ ply, config }` where `config` is a complete
 *  `BakeConfig` (the same shape the single-object Setup flow sends). It is the
 *  object's OWN config — per-object wind base / mesh / solver / sweeps — with
 *  the JOB's point in its own sweep folded over the wind (speed / θ→elevation /
 *  φ) and the six domain offsets re-derived per job from the object's OWN
 *  per-axis multipliers (`cfg.domainMult`) against its PLACED size:
 *  `rawBbox` is the un-scaled PLY bbox; it's scaled, flipped and re-seated
 *  exactly as the preview places it, then `multiplierOffsets` sizes each face
 *  off that axis's real metre size. `updatedAt` is 0 — the server ignores it.
 *  The `sweep*` fields ride along on the record; the server reads only the
 *  known BakeConfig fields, so they are inert there. */
export function bakeConfigForJob(
  spec: JobSpec,
  cfg: BakeConfig,
  rawBbox: BBox
): BakeConfig {
  const placed = placeFlipped(
    scaleBox(rawBbox, cfg.scale),
    cfg.flip,
    cfg.floatHeight,
    cfg.ground
  );
  return {
    ...cfg,
    // explicit (not the spread's copy) — documents the contract: the job
    // solves AS spec.objectId, whatever the config's own field carries
    objectId: spec.objectId,
    domain: multiplierOffsets(placed, cfg.domainMult, cfg.domainInc, cfg.ground),
    floatHeight: cfg.ground ? cfg.floatHeight : 0,
    windSpeed: spec.speed,
    windAzimuth: spec.phiDeg,
    windElevation: thetaDeg(spec.thetaDeg),
    updatedAt: 0,
  };
}

/** What the Workbench's Sync section can copy from one object's config to the
 *  others, as one named group per toggle button (eleven). The three "sweep" keys
 *  each carry their quantity's base value together with the sweep (see
 *  `applySyncFields`); "domain" is the six per-axis multipliers + their fixed
 *  metre increments (the derived offsets are re-derived by the caller);
 *  "fluid" is the fluid phase (density + dynamic viscosity). The three "mesh*"
 *  keys split the old single "refinement" group so each mesh zone syncs on its
 *  own: `meshBackground` copies the absolute `baseCell` (metres) while
 *  `meshWake`/`meshSurface` copy the dimensionless % of the base cell — copying
 *  `baseCell` verbatim carries an absolute size that may not suit a
 *  differently-sized object (the % zones are size-agnostic).
 *  The object-placement fields (flip / ground / floatHeight) are NEVER synced
 *  — they are each object's own seating. */
export type SyncKey =
  | "scale"
  | "domain"
  | "meshBackground"
  | "meshWake"
  | "meshSurface"
  | "sweepSpeed"
  | "sweepTheta"
  | "sweepPhi"
  | "model"
  | "fluid"
  | "iterations";

/** Apply a Sync: return a copy of `dst` with exactly the `keys` fields taken
 *  from `src` (the selected source object's config); every other field keeps
 *  the destination's own value. The three sweep keys copy the quantity's BASE
 *  value AND its sweep together ("Wind speed + sweep" / "θ + sweep" /
 *  "φ + sweep" — the base is the sweep's start, so the two travel as one).
 *  Compound values (`domainMult`, the three sweeps) are copied deep — editing
 *  the copy can't reach the source. Pure: no store, no DOM (the Workbench
 *  loop resolves each target's saved config and persists the result). */
export function applySyncFields(
  dst: BakeConfig,
  src: BakeConfig,
  keys: SyncKey[]
): BakeConfig {
  const out: BakeConfig = { ...dst };
  for (const key of keys) {
    switch (key) {
      case "scale":
        out.scale = src.scale;
        break;
      case "domain":
        out.domainMult = { ...src.domainMult };
        out.domainInc = { ...src.domainInc };
        break;
      case "meshBackground":
        out.meshZones = { ...out.meshZones, baseCell: src.meshZones.baseCell };
        break;
      case "meshWake":
        out.meshZones = { ...out.meshZones, wake: src.meshZones.wake };
        break;
      case "meshSurface":
        out.meshZones = { ...out.meshZones, surface: src.meshZones.surface };
        break;
      case "sweepSpeed":
        out.windSpeed = src.windSpeed;
        out.sweepSpeed = { ...src.sweepSpeed };
        break;
      case "sweepTheta":
        out.windElevation = src.windElevation;
        out.sweepTheta = { ...src.sweepTheta };
        break;
      case "sweepPhi":
        out.windAzimuth = src.windAzimuth;
        out.sweepPhi = { ...src.sweepPhi };
        break;
      case "model":
        out.turbulenceModel = src.turbulenceModel;
        break;
      case "fluid":
        out.fluid = { ...src.fluid };
        break;
      case "iterations":
        out.iterations = src.iterations;
        break;
    }
  }
  return out;
}
