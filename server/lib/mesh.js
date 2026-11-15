// Mesh-key + mesh-cache helpers (Phase 7 S2). A snapped mesh depends only on a
// subset of the BakeConfig (the object's geometry + placement + the meshing
// knobs) — NOT the wind/sweep/iterations/fluid, which change the FIELD, not
// constant/polyMesh. So a whole wind sweep shares ONE mesh: build once, reuse
// via run_case.sh's `--mesh-from`. Pure over injected paths/bytes for node --test.

import crypto from "node:crypto";
import path from "node:path";

import { stageFiles } from "./result.js";

// The buildable refinement levels snappyHexMesh can produce: level N = the zone
// cell is baseCell / 2^N (0→100%, 1→50%, 2→25%, 3→12.5%, 4→6.25%). Mirrors the
// client's MAX_REFINE_LEVEL + ZONE_REFINE_LEVEL (app/src/data/bakeConfig.ts).
const MAX_REFINE_LEVEL = 4;
const REFINE_LEVEL = { coarse: 0, medium: 1, fine: 2 };

// The mesh-format version, hashed into every mesh key. The key covers only the
// config + PLY bytes, so a change to the MESH-BUILDING CODE (blockMeshDict /
// snappyHexMeshDict / transform_geometry.py / make_case.py mesh args) that
// alters the snapped mesh WITHOUT altering the config would otherwise re-serve a
// stale cached mesh (and the client's stored `builtFor` would still read
// "current"). Bump this whenever that code changes so old meshes are rebuilt.
// v2 = the free-air blockMesh floor (blockMeshDict bottom vertices @ZMIN@) —
// a free-air mesh built before it was cut at z=0 (half the object). v3 = the
// free-air location_in_mesh fix (make_case.py keys it off the placed z-extents
// at the per-axis upwind midpoint) — a free-air mesh cached under v2 classified
// the body's INSIDE as the fluid region (the solve died on "Unable to set
// reference cell"), so it must be superseded; grounded meshes are unchanged.
// v4 = boundary layers ON in the snappy template (addLayers true, 5 relative
// layers off the bldg wall) — a no-layer mesh under-resolves the near-wall flow
// of small smooth bodies (the 2 m sphere at Re 1.7e6 solved to Cd 0.047 vs
// ~0.18 physical + a spurious 3.6x-U-inf surface jet), so every cached mesh is
// layered now and must be rebuilt, not reused.
// v5 = the meshing method (8B): a `meshMethod` field now joins the subset, so a
// snappy and a polyhedral mesh hash differently; a mesh cached under v4
// (method-less) is superseded, not reused.
export const MESH_FORMAT_VERSION = "v5";

// Snap a per-zone refine value to its buildable LEVEL — the EXACT rule the
// client's `pctToLevel(zoneValueToPct(x))` (meshConfig.ts `zonesEqual`) and
// make_case.py's `_refine_level` use, so the mesh KEY, the client's builtFor
// equality, and the solver all agree on which mesh a config builds. Accepts a
// free % (any value), a legacy whole level 0–4, or a legacy "coarse/medium/
// fine" name; a negative/missing/odd value falls to the medium default.
function refineLevelOf(x) {
  if (typeof x === "number" && Number.isFinite(x)) {
    if (Number.isInteger(x) && x >= 0 && x <= MAX_REFINE_LEVEL) return x; // legacy whole level
    if (x > 0) return Math.max(0, Math.min(MAX_REFINE_LEVEL, Math.round(Math.log2(100 / x))));
    return REFINE_LEVEL.medium; // negative → the medium default
  }
  if (x === "coarse" || x === "medium" || x === "fine") return REFINE_LEVEL[x];
  return REFINE_LEVEL.medium; // missing / odd → the medium default
}

// The meshZones in the form the mesh KEY hashes: the raw base cell (m) + each
// zone's SNAPPED buildable level — NOT the raw free %. Two %s that round to the
// same level (48% vs 52% → level 1) build a byte-identical mesh, so they must
// share a key; hashing the raw % would re-mesh a re-dial that didn't cross a
// level. Mirrors the client's `zonesEqual` comparison (the same snap). The
// client always POSTs the flat `{ baseCell, wake, surface }` shape.
function canonicalMeshZones(zones) {
  return {
    baseCell: zones.baseCell,
    wake: refineLevelOf(zones.wake),
    surface: refineLevelOf(zones.surface),
  };
}

/** The config fields that change the snapped mesh. Everything else (windSpeed,
 *  windAzimuth/Elevation, the three sweeps, turbulenceModel, fluid, iterations)
 *  leaves constant/polyMesh byte-identical, so it stays OUT of the key. The
 *  client's `meshConfigOf` (S3) mirrors this subset for its `builtFor` equality
 *  check, so the two can't drift. */
export function meshConfigSubset(config) {
  return {
    scale: config.scale,
    flip: config.flip,
    ground: config.ground,
    floatHeight: config.floatHeight,
    domainMult: config.domainMult,
    domainInc: config.domainInc,
    meshZones: canonicalMeshZones(config.meshZones),
    meshMethod: config.meshMethod ?? "snappy",
    boundaryLayer: config.boundaryLayer,
    // NOT a config field — the mesh-format version, injected so a mesh-building
    // code change busts the cache (see MESH_FORMAT_VERSION). The client's
    // `meshConfigOf` mirrors it in `builtFor` so both caches supersede together.
    formatVersion: MESH_FORMAT_VERSION,
  };
}

/** sha256 over the mesh-relevant config subset + the object's raw PLY bytes
 *  (the decoded `ply` from the POST body), truncated to 16 hex chars — matching
 *  the cache-key convention. Two jobs that differ only in wind/sweep/etc. hash
 *  identically. */
export function meshKeyOf(config, plyBytes) {
  const h = crypto.createHash("sha256");
  h.update(JSON.stringify(meshConfigSubset(config)));
  h.update("\u0000");
  h.update(plyBytes);
  return h.digest("hex").slice(0, 16);
}

/** The on-disk dir a snapped mesh is cached at, for `--mesh-from` reuse. The
 *  server copies `<caseDir>/constant/polyMesh` here after every successful
 *  build (mesh-only or solve); a later job with the same key passes the dir to
 *  run_case.sh, which skips snappyHexMesh. */
export function meshCacheDir(casesRoot, key) {
  return path.join(casesRoot, "meshcache", key);
}

/** The on-disk path of a snapped polyMesh cached under `meshCacheDir`. Exists
 *  once any job with this key has built (mesh-only or solve). */
export function cachedPolyMeshDir(casesRoot, key) {
  return path.join(meshCacheDir(casesRoot, key), "constant", "polyMesh");
}

/** Copy the built surface artifacts (`mesh_<key>.ply` + `mesh_<key>.json`) from
 *  `caseDir` to `targetDir` (the Vite-served cache). Shares result.js
 *  `stageFiles`, so a missing file is skipped, not an error. Returns the list
 *  of copied filenames. */
export function stageMeshSurface(caseDir, key, targetDir) {
  return stageFiles([`mesh_${key}.ply`, `mesh_${key}.json`], caseDir, targetDir);
}

/** The conditional run_case.sh flags for a job, from the mesh-reuse decision.
 *  mode "mesh" → `--mesh-only` (build + surface, stop before decomposePar); a
 *  solve whose mesh key is already cached → `--mesh-from <dir>` (skip
 *  snappyHexMesh). Note the dir passed is `meshCacheDir` (the PARENT) — NOT
 *  `cachedPolyMeshDir` (the leaf) — because run_case.sh appends
 *  `$MESH_FROM/constant/polyMesh` itself. Pure so the decision is pinned by
 *  node --test. */
export function meshRunArgs(mode, meshKey, casesRoot, meshCached) {
  if (mode === "mesh") return ["--mesh-only"];
  if (meshCached) return ["--mesh-from", meshCacheDir(casesRoot, meshKey)];
  return [];
}
