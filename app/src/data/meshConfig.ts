// The mesh-relevant config subset (Phase 7 S3). A snapped mesh depends only on
// the object's geometry + placement + the meshing knobs — NOT the wind/sweep/
// iterations/fluid, which change the FIELD, not constant/polyMesh. This module
// is the CLIENT mirror of `server/lib/mesh.js` `meshConfigSubset` (which hashes
// this exact subset into the mesh key), so the two can't drift: the client
// stores `builtFor = meshConfigOf(cfg)` beside the server's mesh key and
// `meshConfigEqual`s it to decide whether a stored mesh still matches the
// current setup.
//
// Pure (node-testable): no DOM, no IndexedDB, no three.js.

import {
  multiplierOffsets,
  pctToLevel,
  placeFlipped,
  scaleBox,
  zoneValueToPct,
  type BakeConfig,
  type DomainMultipliers,
  type Flip,
  type MeshMethod,
  type MeshZones,
} from "./bakeConfig";
import { type BBox } from "../viewer/geometry";

/** The mesh-format version (mirrors server `MESH_FORMAT_VERSION`). Bump BOTH
 *  together whenever the mesh-building code changes (blockMeshDict /
 *  snappyHexMeshDict / transform_geometry.py / make_case.py mesh args) so a
 *  stale mesh — server `meshcache` and the client's stored `builtFor` — is
 *  superseded rather than reused. v2 = the free-air blockMesh floor (blockMesh
 *  bottom vertices @ZMIN@); v3 = the free-air `location_in_mesh` fix
 *  (make_case.py now keys it off the placed z-extents at the per-axis upwind
 *  midpoint — a free-air mesh cached under v2 classified the body's INSIDE as
 *  the fluid region and the solve died, so it must be rebuilt, not reused;
 *  grounded meshes are unchanged); v4 = boundary layers ON in the snappy
 *  template (addLayers true, 5 relative layers off the bldg wall) — a no-layer
 *  mesh under-resolves the near-wall flow of small smooth bodies (the 2 m
 *  sphere at Re 1.7e6 solved to Cd 0.047 vs ~0.18 physical + a spurious
 *  3.6x-U-inf surface jet), so every cached mesh is layered now and must be
 *  rebuilt, not reused. v5 = the meshing method (8B): a `meshMethod` field now
 *  joins the subset, so a snappy and a polyhedral mesh hash differently; a mesh
 *  cached under v4 (method-less) is superseded, not reused. */
export const MESH_FORMAT_VERSION = "v5";

/** The config fields that change the snapped mesh (mirrors server
 *  `meshConfigSubset`). Everything else is inert for meshing. */
export interface MeshConfigSubset {
  scale: number;
  flip: Flip;
  ground: boolean;
  floatHeight: number;
  domainMult: DomainMultipliers;
  domainInc: DomainMultipliers;
  meshZones: MeshZones;
  /** the meshing method (8B): `snappy` hex mesh or `polyhedral` (snappy +
   *  polyDualMesh). A method change re-meshes the same region with a different
   *  cell topology, so it joins the subset. */
  meshMethod: MeshMethod;
  boundaryLayer: boolean;
  /** NOT a config field — the mesh-format version (see {@link
   *  MESH_FORMAT_VERSION}), carried so a stored `builtFor` built by an older
   *  mesh-builder revision reads "superseded" and rebuilds. */
  formatVersion: string;
}

/** Extract the mesh-relevant subset from a full config (deep-copied, so a later
 *  edit to the source can't mutate the stored `builtFor`). `floatHeight` is
 *  normalised the SAME way `meshBuildConfig` (and the server's placement) does —
 *  a free-air object ignores its stored floatHeight, so `meshConfigOf` drops it
 *  to 0 when not grounded. Without this, `builtFor` (from the normalised build
 *  config) and the raw config would compare `floatHeight: 0 ≠ nonzero` and a
 *  valid, current build would read "not built". */
export function meshConfigOf(cfg: BakeConfig): MeshConfigSubset {
  return {
    scale: cfg.scale,
    flip: { ...cfg.flip },
    ground: cfg.ground,
    floatHeight: cfg.ground ? cfg.floatHeight : 0,
    domainMult: { ...cfg.domainMult },
    domainInc: { ...cfg.domainInc },
    meshZones: copyZones(cfg.meshZones),
    meshMethod: cfg.meshMethod ?? "snappy",
    boundaryLayer: cfg.boundaryLayer,
    formatVersion: MESH_FORMAT_VERSION,
  };
}

function flipEqual(a: Flip, b: Flip): boolean {
  return a.x === b.x && a.y === b.y && a.z === b.z;
}

function multEqual(a: DomainMultipliers, b: DomainMultipliers): boolean {
  return (
    a.px === b.px && a.nx === b.nx && a.py === b.py &&
    a.ny === b.ny && a.pz === b.pz && a.nz === b.nz
  );
}

function copyZones(z: MeshZones): MeshZones {
  return { baseCell: z.baseCell, wake: z.wake, surface: z.surface };
}

function zonesEqual(a: MeshZones | undefined, b: MeshZones | undefined): boolean {
  // Compare the SNAPPED buildable levels, not the raw %: two configs whose free
  // %s round to the same level (48% vs 52% → level 1) build the SAME mesh, so
  // they must read as REUSED. zoneValueToPct first normalises a pre-free-% stored
  // builtFor (a whole level 0–4, or a legacy "coarse"/"medium"/"fine" name) to
  // its buildable %, then pctToLevel snaps to the level — so a legacy record
  // whose level matches the current one reuses, not supersedes. A record missing
  // meshZones entirely (pre-S6) returns false (superseded), not a crash: a
  // S3-era IndexedDB record would otherwise throw on the first SETUP visit.
  if (!a || !b) return false;
  const lvl = (x: number) => pctToLevel(zoneValueToPct(x));
  return (
    a.baseCell === b.baseCell &&
    lvl(a.wake) === lvl(b.wake) &&
    lvl(a.surface) === lvl(b.surface)
  );
}

/** Whether two mesh subsets describe the SAME snapped mesh — used to decide if
 *  a stored mesh key still applies after the user edits the setup (a wind/sweep/
 *  fluid/iterations change is INVISIBLE here, so it never invalidates a mesh). */
export function meshConfigEqual(a: MeshConfigSubset, b: MeshConfigSubset): boolean {
  return (
    a.scale === b.scale &&
    a.ground === b.ground &&
    a.floatHeight === b.floatHeight &&
    zonesEqual(a.meshZones, b.meshZones) &&
    a.meshMethod === b.meshMethod &&
    a.boundaryLayer === b.boundaryLayer &&
    flipEqual(a.flip, b.flip) &&
    multEqual(a.domainMult, b.domainMult) &&
    multEqual(a.domainInc, b.domainInc) &&
    // a stored builtFor from an older mesh-builder revision (no/older
    // formatVersion) reads as superseded — its mesh must be rebuilt, not reused.
    a.formatVersion === b.formatVersion
  );
}

/** Whether a stored mesh record still matches the object's CURRENT config —
 *  the SOLVING gate: an object is offered a solve only while it has a built
 *  mesh AND that mesh matches the setup (`builtFor` vs `meshConfigOf(cfg)`,
 *  the SAME comparison SETUP's "not built" status makes, so the two can't
 *  drift). No record (undefined / null) or a stale mesh → not solvable; the
 *  user rebuilds in SETUP first. Pure. */
export function meshMatchesConfig(
  builtFor: MeshConfigSubset | null | undefined,
  cfg: BakeConfig
): boolean {
  return builtFor != null && meshConfigEqual(builtFor, meshConfigOf(cfg));
}

/** Whether two mesh subsets place the object in the SAME size / orientation /
 *  domain region — the scale, flip, ground, floatHeight + the six domain
 *  multipliers + increments. This is a SUBSET of {@link meshConfigEqual}: it
 *  EXCLUDES the meshing knobs (the meshZones cell %s + boundaryLayer) and the
 *  format version, which change how the SAME region is refined, not the region
 *  the object sits in. The SETUP invalidation warning fires when a built
 *  mesh's `builtFor` stops matching on THESE (the object/domain the mesh was
 *  built for is gone) — not on a cell-% or boundary-layer change, which
 *  re-meshes the same region and simply reads "not built". Pure. */
export function objectAndDomainEqual(a: MeshConfigSubset, b: MeshConfigSubset): boolean {
  return (
    a.scale === b.scale &&
    flipEqual(a.flip, b.flip) &&
    a.ground === b.ground &&
    a.floatHeight === b.floatHeight &&
    multEqual(a.domainMult, b.domainMult) &&
    multEqual(a.domainInc, b.domainInc)
  );
}

/** The config a mesh-only build POSTs — the object's base config with the
 *  `domain` re-derived from its per-axis multipliers (the SAME re-derivation
 *  `bakeConfigForJob` does at solve time, so the mesh domain can't drift from
 *  the solved one). Wind/sweep/iterations/fluid ride along at their base values
 *  — inert for meshing, but the server reads a full BakeConfig. */
export function meshBuildConfig(cfg: BakeConfig, bbox: BBox): BakeConfig {
  const placed = placeFlipped(
    scaleBox(bbox, cfg.scale),
    cfg.flip,
    cfg.floatHeight,
    cfg.ground
  );
  return {
    ...cfg,
    domain: multiplierOffsets(placed, cfg.domainMult, cfg.domainInc, cfg.ground),
    floatHeight: cfg.ground ? cfg.floatHeight : 0,
    updatedAt: 0,
  };
}
