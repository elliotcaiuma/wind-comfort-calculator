// Mesh-key + mesh-cache helpers (Phase 7 S2). A snapped mesh depends only on a
// subset of the BakeConfig (the object's geometry + placement + the meshing
// knobs) — NOT the wind/sweep/iterations/fluid, which change the FIELD, not
// constant/polyMesh. So a whole wind sweep shares ONE mesh: build once, reuse
// via run_case.sh's `--mesh-from`. Pure over injected paths/bytes for node --test.

import crypto from "node:crypto";
import path from "node:path";

import { stageFiles } from "./result.js";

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
    elementSizePct: config.elementSizePct,
    meshRefinement: config.meshRefinement,
    boundaryLayer: config.boundaryLayer,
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
