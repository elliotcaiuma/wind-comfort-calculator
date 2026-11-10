// Lagrangian particle tracing (Phase 6 C4): seed points advected client-side by
// the trilinear velocity field — shows debris/dust being carried through the
// corner jets + wake. The integrator is the SAME RK2 midpoint family as the
// streamlines, but TIME-parameterized: p' = U(p)·dt (metres per sim-second),
// not the streamlines' arc-length p' = U/|U| (metres per step). Pure (no
// three.js): the per-particle step, the seed state, and the advance+reseed loop.
// The thin three.js render (a THREE.Points updated in place each frame) is
// viewer/particlesScene.ts; node-tested here, fact-checked on :5174.
import {
  inRegion,
  sampleField,
  strictlyInside,
  type BBox,
  type UniformField,
  type Vec3,
} from "./geometry";

/** One traced particle in FOAM coordinates. `speed`/`dir` are the field's last
 *  read at `pos` (0 / [0,0,0] when freshly reseeded, before its first step);
 *  the render colors each particle from them (the speed LUT, emphasized against
 *  the freestream the same way the streamlines are). */
export interface Particle {
  pos: Vec3;
  /** sim-seconds alive since the last reseed. */
  age: number;
  /** sim-seconds the particle lives before it is reseeded (randomized per seed,
 *  so the field never blinks in unison). */
  maxAge: number;
  /** |U| (m/s) at `pos` from the last sample. */
  speed: number;
  /** unit velocity at `pos` from the last sample (the emphasis alignment). */
  dir: Vec3;
}

/** Options shared by the seed + advance seams (defaults keep both honest). */
export interface ParticleOpts {
  /** building bbox (FOAM): a particle that lands strictly inside it while slow
   *  (true solid, not air passing through a hole) is reseeded — the same
   *  velocity-aware solid rule the streamline integrator's `solid` uses. */
  solid?: BBox;
  /** sim-seconds a particle lives before reseed, drawn from [lo, hi] (default
   *  [1.5, 4] — long enough to cross a large part of the domain, short enough
   *  that a recirculation particle doesn't park forever). */
  life?: [number, number];
  /** a particle reading |U| below this INSIDE `solid` counts as stuck and is
   *  reseeded (default 0.1 m/s — the one-cell wall band still blends in fluid,
   *  so only a true-solid interior point reseeds on speed). */
  minSolidSpeed?: number;
}

const DEFAULT_LIFE: [number, number] = [1.5, 4];
const DEFAULT_MIN_SOLID = 0.1;

const rand = (lo: number, hi: number, rng: () => number): number => lo + (hi - lo) * rng();

/** A random point uniformly inside `region` (the single seed location). */
function randInRegion(region: BBox, rng: () => number): Vec3 {
  return [
    region.min[0]! + rng() * (region.max[0]! - region.min[0]!),
    region.min[1]! + rng() * (region.max[1]! - region.min[1]!),
    region.min[2]! + rng() * (region.max[2]! - region.min[2]!),
  ];
}

/**
 * One RK2 (midpoint) time step: p' = p + U(p + U(p)·dt/2)·dt, sampled
 * trilinearly. Returns the advanced position + the |U|/direction read AT THE
 * CURRENT position (for coloring — the advanced position's field is the next
 * step's read), or null when the current or the midpoint falls outside the
 * sampleable box (the field is undefined there). `dt` is in sim-seconds; dt = 0
 * is a warmup read that samples in place without moving.
 */
export function stepParticle(
  f: UniformField,
  p: Vec3,
  dt: number
): { pos: Vec3; speed: number; dir: Vec3 } | null {
  const v = sampleField(f, p);
  if (!v) return null;
  const vx = v[0]!,
    vy = v[1]!,
    vz = v[2]!;
  const speed = Math.hypot(vx, vy, vz);
  const dir: Vec3 = speed > 1e-12 ? [vx / speed, vy / speed, vz / speed] : [0, 0, 0];
  const m = sampleField(f, [
    p[0]! + (dt / 2) * vx,
    p[1]! + (dt / 2) * vy,
    p[2]! + (dt / 2) * vz,
  ]);
  if (!m) return null;
  return {
    pos: [p[0]! + dt * m[0]!, p[1]! + dt * m[1]!, p[2]! + dt * m[2]!],
    speed,
    dir,
  };
}

/**
 * A fresh field of `n` particles, seeded uniformly in `region`, all age 0 with a
 * randomized life so they reseed on a spread (the field never blinks in unison).
 * `speed`/`dir` start at 0 / [0,0,0] — run one dt=0 {@link advanceParticles} to
 * warm them with the field's real values (and reseed any that landed in the
 * building solid) before the first draw.
 */
export function makeParticles(
  n: number,
  region: BBox,
  rng: () => number,
  opts: ParticleOpts = {}
): Particle[] {
  const life = opts.life ?? DEFAULT_LIFE;
  const out: Particle[] = new Array(n);
  for (let i = 0; i < n; i++) {
    out[i] = {
      pos: randInRegion(region, rng),
      age: 0,
      maxAge: rand(life[0]!, life[1]!, rng),
      speed: 0,
      dir: [0, 0, 0],
    };
  }
  return out;
}

/**
 * Advance every particle one step and reseed the ones that died, mutating +
 * returning `parts` in place (a fixed-size buffer the render writes into). A
 * particle is reseeded — to a fresh random point in `region`, age 0, a new life,
 * speed 0 — when it steps outside the sampleable box, drifts outside `region`,
 * exceeds its `maxAge`, or sits slow inside the `solid` building. Otherwise it
 * moves to the advanced position, takes on the field's speed + direction, and
 * ages up by `dt`. `dt` is sim-seconds (a frame's worth); pass 0 for a warmup
 * read that colors in place.
 */
export function advanceParticles(
  parts: Particle[],
  f: UniformField,
  dt: number,
  region: BBox,
  rng: () => number,
  opts: ParticleOpts = {}
): Particle[] {
  const solid = opts.solid;
  const life = opts.life ?? DEFAULT_LIFE;
  const minSolidSpeed = opts.minSolidSpeed ?? DEFAULT_MIN_SOLID;
  for (const p of parts) {
    const s = stepParticle(f, p.pos, dt);
    const outOfDomain = s === null;
    const pos = s ? s.pos : p.pos;
    const slowInSolid =
      solid !== undefined &&
      strictlyInside(pos, solid) &&
      (s ? s.speed : 0) < minSolidSpeed;
    const aged = p.age + dt >= p.maxAge;
    if (outOfDomain || !inRegion(pos, region) || slowInSolid || aged) {
      p.pos = randInRegion(region, rng);
      p.age = 0;
      p.maxAge = rand(life[0]!, life[1]!, rng);
      p.speed = 0;
      p.dir = [0, 0, 0];
    } else {
      p.pos = s!.pos;
      p.speed = s!.speed;
      p.dir = s!.dir;
      p.age += dt;
    }
  }
  return parts;
}
