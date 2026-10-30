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

export async function loadBuildingPly(url: string): Promise<BuildingMesh> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`mesh: HTTP ${res.status} for ${url}`);
  const geo = new PLYLoader().parse(await res.arrayBuffer()) as THREE.BufferGeometry;
  const pos = geo.attributes.position as THREE.BufferAttribute;
  const min: Vec3 = [Infinity, Infinity, Infinity];
  const max: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i),
      y = pos.getY(i),
      z = pos.getZ(i);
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
