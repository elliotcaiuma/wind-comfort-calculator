// Building mesh loading: PLY (FOAM coordinates, base at z=0, origin-centered
// — see scripts/generate_building_ply.py) -> three.js coordinates.

import * as THREE from "three";
import { PLYLoader } from "three/addons/loaders/PLYLoader.js";
import { foamToThree, type BBox, type Vec3 } from "./geometry";

export interface BuildingMesh {
  mesh: THREE.Mesh;
  /** bounding box in FOAM coordinates (before the three.js remap) */
  bbox: BBox;
}

/** Parse a building PLY from a buffer. `zOffset` (metres, FOAM z) lifts the
 *  whole solid — used for floating cases, where the cached field has the
 *  building elevated off the ground plane but the PLY file is still the
 *  base-at-z=0 mesh. The offset is applied to both the remapped vertices and
 *  the returned FOAM bbox (so solid-masking, the probe target, and slices line
 *  up with the field). This is the buffer-based seam the upload path (Phase 3)
 *  calls with a `File.arrayBuffer()` directly; only the FOAM→three remap + bbox
 *  + normals run here, so it is node-testable (no fetch, no WebGL). */
export function parseBuildingPly(
  arrayBuffer: ArrayBuffer,
  zOffset = 0
): BuildingMesh {
  const geo = new PLYLoader().parse(arrayBuffer) as THREE.BufferGeometry;
  const pos = geo.attributes.position as THREE.BufferAttribute | undefined;
  // PLYLoader silently parses a non-PLY / vertex-less buffer to an empty geometry
  // instead of throwing, so a building (always non-empty) is only valid if it has
  // vertices — reject otherwise. This is what makes the upload path's "parse to
  // validate" (P3.7) actually reject a bad file, not just a blank one.
  if (!pos || pos.count === 0) throw new Error("no vertices");
  const min: Vec3 = [Infinity, Infinity, Infinity];
  const max: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i),
      y = pos.getY(i),
      z = pos.getZ(i) + zOffset;
    min[0] = Math.min(min[0]!, x);
    min[1] = Math.min(min[1]!, y);
    min[2] = Math.min(min[2]!, z);
    max[0] = Math.max(max[0]!, x);
    max[1] = Math.max(max[1]!, y);
    max[2] = Math.max(max[2]!, z);
    const [tx, ty, tz] = foamToThree([x, y, z]);
    pos.setXYZ(i, tx, ty, tz);
  }
  pos.needsUpdate = true;
  geo.computeVertexNormals(); // normals were in FOAM space — rebuild
  return {
    bbox: { min, max },
    mesh: new THREE.Mesh(
      geo,
      new THREE.MeshStandardMaterial({
        color: 0x9aa7b3,
        roughness: 0.85,
        metalness: 0.05,
      })
    ),
  };
}

/** Load a building PLY from a URL: `fetch` → {@link parseBuildingPly} — the
 *  baked-case path in main.ts. The Phase 3 upload path skips the fetch and calls
 *  `parseBuildingPly` on a `File.arrayBuffer()` directly. */
export async function loadBuildingPly(
  url: string,
  zOffset = 0
): Promise<BuildingMesh> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`mesh: HTTP ${res.status} for ${url}`);
  return parseBuildingPly(await res.arrayBuffer(), zOffset);
}
