// Lagrangian particle tracing (Phase 6 C4): seed points advected client-side by
// the trilinear velocity field — shows debris/dust being carried through the
// corner jets + wake. The integrator is the SAME RK2 midpoint family as the
// streamlines, but TIME-parameterized: p' = U(p)·dt (metres per sim-second),
// not the streamlines' arc-length p' = U/|U| (metres per step). Seeded in the
// ROI (the `region` BBox), and — when `ParticleOpts.plane` is set — confined
// to the flow's active cut plane: seeded on the plane's in-plane footprint and
// advanced along the in-plane component of the field only (a plane selection
// shows dust on THAT plane, not the 3-D volume; "3d" keeps the volume). Pure
// (no three.js): the per-particle step, the seed state, and the advance+reseed
// loop. The thin three.js render (a THREE.Points updated in place each frame)
// is viewer/particlesScene.ts; node-tested here, fact-checked on :5174.
import {
  inRegion,
  planeExtent,
  sampleField,
  strictlyInside,
  type BBox,
  type UniformField,
  type Vec3,
} from "./geometry";
import { planeBasis, type Plane } from "./plane";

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
   *  [1.5, 4] — the FALLBACK for callers with no freestream to derive a band
   *  from). Whole-flow callers pass geometry.ts
   *  `particleLifeBand(region, dir, uInf)` — the domain traverse time — so a
   *  particle always lives long enough to cross the WHOLE domain once, no
   *  matter how small uInf or how large the speed multiplier. */
  life?: [number, number];
  /** a particle reading |U| below this INSIDE `solid` counts as stuck and is
   *  reseeded (default 0.1 m/s — the one-cell wall band still blends in fluid,
   *  so only a true-solid interior point reseeds on speed). Whole-flow callers
   *  pass geometry.ts `flowMinSpeed(uInf)` (1% of U∞) — an absolute floor
   *  would count a slow-flow particle passing through a HOLE as stuck. */
  minSolidSpeed?: number;
  /** a cut plane (the flow's active plane): when set, particles are seeded ON
   *  it (within the `region`'s in-plane footprint, the SAME `planeExtent` the
   *  contour + plane seeders use) and advected along the PLANE component of
   *  the field — the normal component is dropped each step, so a plane
   *  selection confines the dust to that plane rather than the whole volume.
   *  Unset = the 3-D volume behaviour. */
  plane?: Plane;
}

const DEFAULT_LIFE: [number, number] = [1.5, 4];
const DEFAULT_MIN_SOLID = 0.1;

const rand = (lo: number, hi: number, rng: () => number): number => lo + (hi - lo) * rng();

/** A random point uniformly inside `region` (the 3-D seed location). */
function randInRegion(region: BBox, rng: () => number): Vec3 {
  return [
    region.min[0]! + rng() * (region.max[0]! - region.min[0]!),
    region.min[1]! + rng() * (region.max[1]! - region.min[1]!),
    region.min[2]! + rng() * (region.max[2]! - region.min[2]!),
  ];
}

/** Drop the `normal` component of `v` — the in-plane velocity a plane-confined
 *  particle integrates along. `normal` is a unit vector (the flow planes are).
 *  `v` is a plain triple — `sampleField` returns `number[]`, not a Vec3. */
function inPlaneVelocity(v: number[], normal: Vec3): Vec3 {
  const d = v[0]! * normal[0]! + v[1]! * normal[1]! + v[2]! * normal[2]!;
  return [v[0]! - d * normal[0]!, v[1]! - d * normal[1]!, v[2]! - d * normal[2]!];
}

/** A random point ON `plane` inside `region`'s in-plane footprint (the SAME
 *  `planeExtent` the contour grid + plane seeders span, so the dust covers
 *  exactly the plane region the flow draws). A degenerate footprint (the plane
 *  misses a narrowed ROI) collapses to the footprint's clamped centre — a
 *  few parked points at the nearest point, the honest "no plane here" state. */
export function randOnPlane(plane: Plane, region: BBox, rng: () => number): Vec3 {
  const { u, v } = planeBasis(plane.normal);
  const { uLo, uHi, vLo, vHi } = planeExtent(plane.point, u, v, region);
  const pu =
    uHi - uLo > 1e-12 ? uLo + rng() * (uHi - uLo) : 0.5 * (uLo + uHi);
  const pv =
    vHi - vLo > 1e-12 ? vLo + rng() * (vHi - vLo) : 0.5 * (vLo + vHi);
  return [
    plane.point[0]! + pu * u[0]! + pv * v[0]!,
    plane.point[1]! + pu * u[1]! + pv * v[1]!,
    plane.point[2]! + pu * u[2]! + pv * v[2]!,
  ];
}

/**
 * One RK2 (midpoint) time step: p' = p + U(p + U(p)·dt/2)·dt, sampled
 * trilinearly. Returns the advanced position + the |U|/direction read AT THE
 * CURRENT position (for coloring — the advanced position's field is the next
 * step's read), or null when the current or the midpoint falls outside the
 * sampleable box (the field is undefined there). `dt` is in sim-seconds; dt = 0
 * is a warmup read that samples in place without moving.
 *
 * `planeNormal` (a plane-confined particle): the ADVANCE integrates only the
 * in-plane component of the field (the normal component is dropped at both the
 * start and the midpoint), so the particle never leaves the plane. The
 * reported `speed`/`dir` stay the TRUE (unprojected) field at `p` — the same
 * "color/emphasis stay on the true |U|" rule the pinned streamlines use, so
 * the dust's color can't drift from the streamlines it accompanies.
 */
export function stepParticle(
  f: UniformField,
  p: Vec3,
  dt: number,
  planeNormal?: Vec3
): { pos: Vec3; speed: number; dir: Vec3 } | null {
  const v = sampleField(f, p);
  if (!v) return null;
  const vx = v[0]!,
    vy = v[1]!,
    vz = v[2]!;
  const speed = Math.hypot(vx, vy, vz);
  const dir: Vec3 = speed > 1e-12 ? [vx / speed, vy / speed, vz / speed] : [0, 0, 0];
  const v1 = planeNormal ? inPlaneVelocity(v, planeNormal) : v;
  const m = sampleField(f, [
    p[0]! + (dt / 2) * v1[0]!,
    p[1]! + (dt / 2) * v1[1]!,
    p[2]! + (dt / 2) * v1[2]!,
  ]);
  if (!m) return null;
  const v2 = planeNormal ? inPlaneVelocity(m, planeNormal) : m;
  return {
    pos: [p[0]! + dt * v2[0]!, p[1]! + dt * v2[1]!, p[2]! + dt * v2[2]!],
    speed,
    dir,
  };
}

/**
 * A fresh field of `n` particles, seeded uniformly in `region` (3-D volume),
 * or — when `opts.plane` is set — uniformly ON that plane within the
 * region's in-plane footprint (a plane selection confines the dust to the
 * plane, not the volume). All age 0 with a randomized life so they reseed on
 * a spread (the field never blinks in unison). `speed`/`dir` start at
 * 0 / [0,0,0] — run one dt=0 {@link advanceParticles} to warm them with the
 * field's real values (and reseed any that landed in the building solid)
 * before the first draw.
 */
export function makeParticles(
  n: number,
  region: BBox,
  rng: () => number,
  opts: ParticleOpts = {}
): Particle[] {
  const life = opts.life ?? DEFAULT_LIFE;
  const seedOne = () =>
    opts.plane ? randOnPlane(opts.plane, region, rng) : randInRegion(region, rng);
  const out: Particle[] = new Array(n);
  for (let i = 0; i < n; i++) {
    out[i] = {
      pos: seedOne(),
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
 * particle is reseeded — to a fresh random point in `region` (or ON `opts.plane`
 * within its footprint), age 0, a new life, speed 0 — when it steps outside the
 * sampleable box, drifts outside `region`, exceeds its `maxAge`, or sits slow
 * inside the `solid` building. Otherwise it moves to the advanced position,
 * takes on the field's speed + direction, and ages up by `dt`. `dt` is
 * sim-seconds (a frame's worth); pass 0 for a warmup read that colors in
 * place. With `opts.plane` the step integrates the in-plane component only
 * (see `stepParticle`), so the field stays confined to that plane.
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
  const plane = opts.plane;
  const seedOne = () =>
    plane ? randOnPlane(plane, region, rng) : randInRegion(region, rng);
  for (const p of parts) {
    const s = stepParticle(f, p.pos, dt, plane ? plane.normal : undefined);
    const outOfDomain = s === null;
    const pos = s ? s.pos : p.pos;
    const slowInSolid =
      solid !== undefined &&
      strictlyInside(pos, solid) &&
      (s ? s.speed : 0) < minSolidSpeed;
    const aged = p.age + dt >= p.maxAge;
    if (outOfDomain || !inRegion(pos, region) || slowInSolid || aged) {
      p.pos = seedOne();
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
