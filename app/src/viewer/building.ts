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

/** Load a building PLY. `zOffset` (metres, FOAM z) lifts the whole solid —
 *  used for floating cases, where the cached field has the building elevated
 *  off the ground plane but the PLY file is still the base-at-z=0 mesh. The
 *  offset is applied to both the remapped vertices and the returned FOAM bbox
 *  (so solid-masking, the probe target, and slices line up with the field). */
export async function loadBuildingPly(
  url: string,
  zOffset = 0
): Promise<BuildingMesh> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`mesh: HTTP ${res.status} for ${url}`);
  const geo = new PLYLoader().parse(await res.arrayBuffer()) as THREE.BufferGeometry;
  const pos = geo.attributes.position as THREE.BufferAttribute;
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
