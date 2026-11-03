// The pre-bake (OpenFOAM solve) configuration for an uploaded object — the
// setup the visitor tunes in the Setup tab (Phase 3C). The solve itself stays
// Phase 3B; this is the config that phase will consume to drive make_case.py.
// Pure — no DOM, no three.js, no IndexedDB — so the flip / bounding-box /
// domain math is node-testable. `Vec3`/`BBox` are the pure shapes from
// viewer/geometry (type-only: that module has no three.js, so a data/ module can
// take its types without a runtime coupling). The IndexedDB store that persists
// a config per object (data/bakeConfigStore.ts) is a thin browser adapter,
// mirroring the objectModel/objectStore split.
import { foamToThree, threeToFoam, type BBox, type Vec3 } from "../viewer/geometry";

/** Domain-size preset → the domain span as a multiple of the object's largest
 *  dimension, so the obstacle fills 1/f of the domain: small 1/2, medium 1/4,
 *  large 1/8 — standard CFD domain sizing. */
export type DomainPreset = "small" | "medium" | "large";
export const DOMAIN_FACTOR: Record<DomainPreset, number> = {
  small: 2,
  medium: 4,
  large: 8,
};

/** The domain box as six clearances from the placed object's bounding-box faces
 *  (world metres — independent of the object's own `scale`). `nz` (the floor
 *  clearance below the object) is only meaningful when the solve has no ground
 *  plane; when grounded the domain floor is the ground (z=0) and `nz` is ignored
 *  (see {@link domainBox}). */
export interface DomainOffsets {
  /** +x: object +x face → domain +x face. */
  px: number;
  /** −x: domain −x face ← object −x face. */
  nx: number;
  /** +y: object +y face → domain +y face. */
  py: number;
  /** −y: domain −y face ← object −y face. */
  ny: number;
  /** +z: object top → domain top. */
  pz: number;
  /** −z: object bottom → domain floor (ground off only). */
  nz: number;
}

/** A discrete 90° flip: how many quarter-turns to apply about each FOAM axis
 *  (each 0..3; 1 = one 90° right-hand turn). Composed x→y→z. Identity = zero.
 *  This is how the user picks which face is the ground: each axis flip turns the
 *  object a quarter-turn, so the 24 reachable orientations cover any face-down
 *  choice. */
export interface Flip {
  x: number;
  y: number;
  z: number;
}
export const IDENTITY_FLIP: Flip = { x: 0, y: 0, z: 0 };

/** Overall mesh density for the (future) OpenFOAM bake — the obstacle's cell
 *  size, coarse → fine. A display-only convenience label the solver maps to a
 *  cell-size scale; the config stores the discrete level, not a concrete metre
 *  value (the solver's mesh pipeline resolves that in Phase 3B). */
export type MeshRefinement = "coarse" | "medium" | "fine";

/** The turbulence model the (future) bake solves with. `kOmegaSST` is the
 *  default (matches the case_template's k-ω SST solver). */
export type TurbulenceModel = "kOmegaSST" | "kEpsilon";

/** The per-object bake configuration, persisted in the browser (keyed by
 *  objectId). All angles are degrees; wind follows the flowDirection convention
 *  (azimuth = the direction the wind blows TOWARD, 0 = +x; elevation + = up). */
export interface BakeConfig {
  objectId: string;
  /** the object orientation (which face is the ground). */
  flip: Flip;
  /** uniform scale applied to the object's own geometry (raw PLY units → metres;
   *  a millimetre PLY sets this to 0.001). Does NOT scale the domain offsets or
   *  float height — those are already world metres. */
  scale: number;
  /** whether the solve includes a ground plane. When false the object floats in
   *  free air and `floatHeight` is ignored ("no ground → no elevation"). */
  ground: boolean;
  /** elevation of the object's bottom above the ground (metres), only when
   *  `ground`; 0 = seated on the ground. */
  floatHeight: number;
  /** the domain box as six clearances from the placed object's faces. */
  domain: DomainOffsets;
  /** freestream speed, m/s. */
  windSpeed: number;
  windAzimuth: number;
  windElevation: number;
  /** overall mesh density (coarse/medium/fine). */
  meshRefinement: MeshRefinement;
  /** whether the bake adds near-wall (boundary-layer) refinement. */
  boundaryLayer: boolean;
  /** the turbulence model the solve uses. */
  turbulenceModel: TurbulenceModel;
  /** solver iteration count. */
  iterations: number;
  /** epoch ms — when the config was last saved (the Setup tab + a future solver
   *  both read it). */
  updatedAt: number;
}

/** The default config for an object with no saved one yet: no flip, scale 1,
 *  grounded, a medium domain sized off the object, 10 m/s, wind toward +x at
 *  the horizon. */
export function defaultBakeConfig(
  objectId: string,
  maxDimM: number,
  updatedAt: number
): BakeConfig {
  return {
    objectId,
    flip: { ...IDENTITY_FLIP },
    scale: 1,
    ground: true,
    floatHeight: 0,
    domain: presetOffsets(maxDimM, "medium"),
    windSpeed: 10,
    windAzimuth: 0,
    windElevation: 0,
    meshRefinement: "medium",
    boundaryLayer: true,
    turbulenceModel: "kOmegaSST",
    iterations: 500,
    updatedAt,
  };
}

/** Merge a saved config over the defaults, so every field — including ones added
 *  to {@link BakeConfig} after the record was written — has a value. Saved fields
 *  win where present; a field missing from an older record (the four mesh/solver
 *  fields, pre-3C-S3) falls back to the default rather than surfacing as
 *  `undefined` in the Setup controls. */
export function coalesceBakeConfig(
  saved: Partial<BakeConfig> | undefined,
  defaults: BakeConfig
): BakeConfig {
  return { ...defaults, ...saved };
}

/** A one-line reason this config can't be solved yet, or null when supported —
 *  the **client mirror** of `server/lib/makeArgs.js` `unsupportedReason` (Phase
 *  3B Stage 5). The Setup Solve handler blocks these before POSTing (the honest
 *  reason, never a silent clamp); the server's copy is the backstop
 *  (defense-in-depth). Keep the two byte-identical — a node test pins each of the
 *  three reasons against the server's golden strings. */
export function unsupportedSolveReason(config: BakeConfig): string | null {
  if (config.ground !== true) return "free-air (ground off) not solved yet";
  if (config.turbulenceModel !== "kOmegaSST") return "k-ε not solved yet (k-ω SST only)";
  if (config.boundaryLayer !== true) return "boundary-layer-off not solved yet";
  return null;
}

/** The object's largest dimension (metres), from its (FOAM) bbox. */
export function objectMaxDim(bbox: BBox): number {
  return Math.max(
    bbox.max[0]! - bbox.min[0]!,
    bbox.max[1]! - bbox.min[1]!,
    bbox.max[2]! - bbox.min[2]!
  );
}

/** Scale a bbox uniformly by `s` (the object's own scale, applied before the
 *  flip / place / domain so everything downstream measures the real size). */
export function scaleBox(bbox: BBox, s: number): BBox {
  return {
    min: [bbox.min[0]! * s, bbox.min[1]! * s, bbox.min[2]! * s],
    max: [bbox.max[0]! * s, bbox.max[1]! * s, bbox.max[2]! * s],
  };
}

/** Scale a flat N*3 vertex-position array uniformly by `s` (a new array — the
 *  input is not mutated). Shared by the Viewer (main.ts) and the gallery
 *  thumbnail so the two scale an object's raw PLY units identically. */
export function scaleVertices(positions: Float32Array, s: number): Float32Array {
  const out = new Float32Array(positions.length);
  for (let i = 0; i < positions.length; i++) out[i] = positions[i]! * s;
  return out;
}

/** The elevation an object seats at for a bake: `floatHeight` when the solve has
 *  a ground plane, 0 when it doesn't ("no ground → no elevation"). Centralises
 *  the rule so the Setup preview and the Viewer's load agree. */
export function seatHeight(ground: boolean, floatHeight: number): number {
  return ground ? floatHeight : 0;
}

/** The six clearances a preset implies: the offset `(factor − 1)/2 × maxDim`
 *  applied to the four horizontal + the top clearances (so the domain spans
 *  `factor × maxDim` across the object, matching the old `presetDomainSide`
 *  sizing), and `nz = 0` when grounded (the floor is the ground) or the same
 *  offset when free (a full box around a floating object — the domain then
 *  extends below z=0 by the −z clearance). */
export function presetOffsets(
  objectMaxDim: number,
  preset: DomainPreset,
  ground = true
): DomainOffsets {
  const offset = ((DOMAIN_FACTOR[preset] - 1) / 2) * objectMaxDim;
  return { px: offset, nx: offset, py: offset, ny: offset, pz: offset, nz: ground ? 0 : offset };
}

/** Which preset a set of clearances matches for this object (null when custom):
 *  the five upper clearances + the floor clearance must equal one preset offset —
 *  `nz` is the same offset when `ground` is false, 0 when true — lets the Setup
 *  tab's preset seg reflect the current clearances without a separate "custom"
 *  mode. */
export function presetForOffsets(
  objectMaxDim: number,
  offsets: DomainOffsets,
  ground = true
): DomainPreset | null {
  for (const p of Object.keys(DOMAIN_FACTOR) as DomainPreset[]) {
    const o = presetOffsets(objectMaxDim, p, ground);
    if (
      Math.abs(o.px - offsets.px) < 1e-6 &&
      Math.abs(o.nx - offsets.nx) < 1e-6 &&
      Math.abs(o.py - offsets.py) < 1e-6 &&
      Math.abs(o.ny - offsets.ny) < 1e-6 &&
      Math.abs(o.pz - offsets.pz) < 1e-6 &&
      Math.abs(o.nz - offsets.nz) < 1e-6
    )
      return p;
  }
  return null;
}

// ---- the flip: 90° quarter-turns about the FOAM axes ----
// One 90° right-hand turn about each + axis (cycling x→y→z→x), applied to a
// point:
//   about +x : (x, y, z) -> (x, -z, y)
//   about +y : (x, y, z) -> (z, y, -x)
//   about +z : (x, y, z) -> (-y, x, z)
const turnX = (p: Vec3): Vec3 => [p[0]!, -p[2]!, p[1]!];
const turnY = (p: Vec3): Vec3 => [p[2]!, p[1]!, -p[0]!];
const turnZ = (p: Vec3): Vec3 => [-p[1]!, p[0]!, p[2]!];
/** Apply `n` (mod 4) turns. */
function turns(f: (p: Vec3) => Vec3, p: Vec3, n: number): Vec3 {
  let q = p;
  const k = ((n % 4) + 4) % 4;
  for (let i = 0; i < k; i++) q = f(q);
  return q;
}

/** Rotate a point by `flip` (quarter-turns, composed x→y→z). */
export function applyFlip(p: Vec3, flip: Flip): Vec3 {
  return turns(turnZ, turns(turnY, turns(turnX, p, flip.x), flip.y), flip.z);
}

/** The centre of a bbox, per axis (0.5·(min+max)). */
const center = (b: BBox): Vec3 => [
  0.5 * (b.min[0]! + b.max[0]!),
  0.5 * (b.min[1]! + b.max[1]!),
  0.5 * (b.min[2]! + b.max[2]!),
];

/** The 8 corners of a bbox. */
function corners(bbox: BBox): Vec3[] {
  const out: Vec3[] = [];
  for (const x of [bbox.min[0]!, bbox.max[0]!])
    for (const y of [bbox.min[1]!, bbox.max[1]!])
      for (const z of [bbox.min[2]!, bbox.max[2]!]) out.push([x, y, z]);
  return out;
}

/** Re-orient the object by `flip` (rotating about its bbox centre) and re-seat
 *  it for a bake: grounded (min z → 0) and centred in x/y on the origin. Returns
 *  the placed (FOAM) bbox. This is the "flip the object so the chosen face is
 *  the ground" operation — the ground condition lands on the placed min z (= 0),
 *  which is what the auto-detected bounding box applies it at. */
/** Rotate all 8 corners of `bbox` about its centre by `flip`; the not-yet
 *  re-seated corner bbox. Shared by `placeFlipped` and `bakeTransform` so the
 *  previewed mesh and the placed bbox can't drift apart. */
function orientedCorners(bbox: BBox, flip: Flip): { min: Vec3; max: Vec3 } {
  const c = center(bbox);
  const min: Vec3 = [Infinity, Infinity, Infinity];
  const max: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (const q of corners(bbox)) {
    const r = applyFlip([q[0]! - c[0]!, q[1]! - c[1]!, q[2]! - c[2]!], flip);
    for (let a = 0; a < 3; a++) {
      if (r[a]! < min[a]!) min[a] = r[a]!;
      if (r[a]! > max[a]!) max[a] = r[a]!;
    }
  }
  return { min, max };
}

export function placeFlipped(bbox: BBox, flip: Flip, floatHeight = 0): BBox {
  const { min, max } = orientedCorners(bbox, flip);
  // re-seat: centred in x/y on the origin, min z seated at `floatHeight`
  // (0 = grounded, >0 = floating above the ground).
  const rc = center({ min, max });
  const dz = floatHeight - min[2]!;
  return {
    min: [min[0]! - rc[0]!, min[1]! - rc[1]!, min[2]! + dz],
    max: [max[0]! - rc[0]!, max[1]! - rc[1]!, max[2]! + dz],
  };
}

/** A re-orient + re-seat as a closed form a mesh applies per-vertex: rotate the
 *  point about the original bbox centre by `flip`, then translate by `offset`.
 *  `offset` comes from the same oriented corner bbox `placeFlipped` re-seats, so
 *  the 8 original corners map exactly onto `placeFlipped`'s corners — the Setup
 *  preview's mesh lines up with the placed bbox by construction. */
export interface FlipTransform {
  /** the rotation axis: the original bbox centre. */
  center: Vec3;
  flip: Flip;
  /** the re-seat translation, applied after the rotation. */
  offset: Vec3;
}

export function bakeTransform(bbox: BBox, flip: Flip, floatHeight = 0): FlipTransform {
  const { min, max } = orientedCorners(bbox, flip);
  const rc = center({ min, max });
  const offset: Vec3 = [-rc[0]!, -rc[1]!, floatHeight - min[2]!];
  return { center: center(bbox), flip, offset };
}

/** Apply a {@link bakeTransform} to one point (rotate about the centre, then
 *  re-seat). The Setup preview maps every PLY vertex through this. */
export function transformForBake(v: Vec3, t: FlipTransform): Vec3 {
  const r = applyFlip(
    [v[0]! - t.center[0]!, v[1]! - t.center[1]!, v[2]! - t.center[2]!],
    t.flip
  );
  return [r[0]! + t.offset[0]!, r[1]! + t.offset[1]!, r[2]! + t.offset[2]!];
}

/** Apply a {@link bakeTransform} to a flat N*3 array of THREE-space vertex
 *  positions, returning the transformed positions (still THREE-space). The
 *  round-trip through FOAM lets the Viewer apply a flip to a `parseBuildingPly`
 *  mesh — whose vertices are already FOAM→three remapped — using the same pure
 *  transform the Setup preview uses, so the two can't disagree. */
export function transformThreeVertices(
  positions: Float32Array,
  t: FlipTransform
): Float32Array {
  const out = new Float32Array(positions.length);
  for (let i = 0; i < positions.length; i += 3) {
    const foam = threeToFoam([positions[i]!, positions[i + 1]!, positions[i + 2]!]);
    const placed = transformForBake(foam, t);
    const th = foamToThree(placed);
    out[i] = th[0]!;
    out[i + 1] = th[1]!;
    out[i + 2] = th[2]!;
  }
  return out;
}

/** The domain box for a placed object: the object's placed bbox expanded by
 *  `offsets`. When `ground` the floor is the ground plane (z=0) — `nz` is
 *  ignored; with the ground off the floor is a clearance `nz` below the object's
 *  bottom (a full box around a free-floating object). */
export function domainBox(placed: BBox, offsets: DomainOffsets, ground: boolean): BBox {
  return {
    min: [
      placed.min[0]! - offsets.nx,
      placed.min[1]! - offsets.ny,
      ground ? 0 : placed.min[2]! - offsets.nz,
    ],
    max: [
      placed.max[0]! + offsets.px,
      placed.max[1]! + offsets.py,
      placed.max[2]! + offsets.pz,
    ],
  };
}
