// Building mesh loading: PLY (FOAM coordinates, base at z=0, origin-centered
// — see scripts/generate_building_ply.py) -> three.js coordinates.

import * as THREE from "three";
import { PLYLoader } from "three/addons/loaders/PLYLoader.js";
import { foamToThree } from "./geometry";

export async function loadBuildingPly(url: string): Promise<THREE.Mesh> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`mesh: HTTP ${res.status} for ${url}`);
  const geo = new PLYLoader().parse(await res.arrayBuffer()) as THREE.BufferGeometry;
  const pos = geo.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < pos.count; i++) {
    const [tx, ty, tz] = foamToThree([pos.getX(i), pos.getY(i), pos.getZ(i)]);
    pos.setXYZ(i, tx, ty, tz);
  }
  pos.needsUpdate = true;
  geo.computeVertexNormals(); // normals were in FOAM space — rebuild
  return new THREE.Mesh(
    geo,
    new THREE.MeshStandardMaterial({
      color: 0x9aa7b3,
      roughness: 0.85,
      metalness: 0.05,
    })
  );
}
