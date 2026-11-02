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

/** Domain-size preset → the domain side as a multiple of the object's largest
 *  dimension, so the obstacle fills 1/f of the domain: small 1/2, medium 1/4,
 *  large 1/8 — standard CFD domain sizing. */
export type DomainPreset = "small" | "medium" | "large";
export const DOMAIN_FACTOR: Record<DomainPreset, number> = {
  small: 2,
  medium: 4,
  large: 8,
};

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
  /** the domain box side length, metres — a preset sets this via
   *  presetDomainSide; the Setup tab can override it freely (custom). */
  domainSide: number;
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

/** The default config for an object with no saved one yet: no flip, a medium
 *  domain sized off the object, 10 m/s, wind toward +x at the horizon. */
export function defaultBakeConfig(
  objectId: string,
  maxDimM: number,
  updatedAt: number
): BakeConfig {
  return {
    objectId,
    flip: { ...IDENTITY_FLIP },
    domainSide: presetDomainSide(maxDimM, "medium"),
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

/** The object's largest dimension (metres), from its (FOAM) bbox. */
export function objectMaxDim(bbox: BBox): number {
  return Math.max(
    bbox.max[0]! - bbox.min[0]!,
    bbox.max[1]! - bbox.min[1]!,
    bbox.max[2]! - bbox.min[2]!
  );
}

/** The domain side length (metres) a preset implies: factor × the object's
 *  largest dimension. */
export function presetDomainSide(objectMaxDim: number, preset: DomainPreset): number {
  return DOMAIN_FACTOR[preset] * objectMaxDim;
}

/** Which preset a given side length matches for this object (null when it is a
 *  custom value that is not a whole preset multiple) — lets the Setup tab's
 *  preset seg reflect the current side without a separate "custom" mode. */
export function presetForSide(objectMaxDim: number, domainSide: number): DomainPreset | null {
  for (const p of Object.keys(DOMAIN_FACTOR) as DomainPreset[]) {
    if (Math.abs(presetDomainSide(objectMaxDim, p) - domainSide) < 1e-6) return p;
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

export function placeFlipped(bbox: BBox, flip: Flip): BBox {
  const { min, max } = orientedCorners(bbox, flip);
  // re-seat: centred in x/y on the origin, grounded (min z -> 0)
  const rc = center({ min, max });
  const dz = -min[2]!;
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

export function bakeTransform(bbox: BBox, flip: Flip): FlipTransform {
  const { min, max } = orientedCorners(bbox, flip);
  const rc = center({ min, max });
  const offset: Vec3 = [-rc[0]!, -rc[1]!, -min[2]!];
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

/** The domain box for a placed (grounded, centred) object: a box of side
 *  `sideM`, centred on the object in x/y, sitting on the ground (min z = 0, top
 *  at `sideM`). For the standard presets the object's largest dimension ≤
 *  sideM, so it always fits under the top. */
export function domainBox(placed: BBox, sideM: number): BBox {
  const c = center(placed);
  return {
    min: [c[0]! - sideM / 2, c[1]! - sideM / 2, 0],
    max: [c[0]! + sideM / 2, c[1]! + sideM / 2, sideM],
  };
}
