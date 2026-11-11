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
  placeFlipped,
  scaleBox,
  type BakeConfig,
  type DomainMultipliers,
  type Flip,
  type MeshZones,
} from "./bakeConfig";
import { type BBox } from "../viewer/geometry";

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
  boundaryLayer: boolean;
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
    boundaryLayer: cfg.boundaryLayer,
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
  return {
    background: { ...z.background },
    wake: { ...z.wake },
    surface: { ...z.surface },
  };
}

function zonesEqual(a: MeshZones | undefined, b: MeshZones | undefined): boolean {
  // A pre-S6 stored builtFor has the old subset shape (elementSize +
  // meshRefinement, no meshZones) — its mesh was built under the old recipe, so
  // it can't match the per-zone model. Return false (superseded), not a crash:
  // a S3-era IndexedDB record would otherwise throw on the first SETUP visit.
  if (!a || !b) return false;
  return (
    a.background.size === b.background.size &&
    a.background.refine === b.background.refine &&
    a.wake.size === b.wake.size &&
    a.wake.refine === b.wake.refine &&
    a.surface.size === b.surface.size &&
    a.surface.refine === b.surface.refine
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
    a.boundaryLayer === b.boundaryLayer &&
    flipEqual(a.flip, b.flip) &&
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
