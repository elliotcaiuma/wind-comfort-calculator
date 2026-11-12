// The thin three.js layer for C4 particle tracing: one THREE.Points over a
// fixed-size buffer, updated IN PLACE each frame. The pure viewer/particles.ts
// owns the advection; this only holds the GPU buffers the render writes into
// (foam→three positions + baked speed colours) and commits them. Vertex-coloured
// (the SAME speed LUT the streamlines bake) and depth-write off so the dust
// reads over the building without z-fighting. Fact-checked on :5174.
import * as THREE from "three";

export interface ParticleField {
  points: THREE.Points;
  /** live position buffer — write foamToThree coordinates here, then commit(). */
  positions: THREE.BufferAttribute;
  /** live colour buffer — write baked 0-1 rgb here, then commit(). */
  colors: THREE.BufferAttribute;
  count: number;
  /** flag both attribute buffers dirty for the next draw (one call per frame). */
  commit(): void;
  /** change the dot size (px) in place — the particle slider applies this
   *  without a reseed (the dust keeps its positions). */
  setSize(px: number): void;
  dispose(): void;
}

/** Default point size in pixels (sizeAttenuation off → constant screen size,
 *  so the field reads as fine dust rather than growing dots as you zoom in). */
const POINT_SIZE = 2;

export function makeParticleField(count: number, sizePx: number = POINT_SIZE): ParticleField {
  const positions = new THREE.BufferAttribute(new Float32Array(count * 3), 3);
  const colors = new THREE.BufferAttribute(new Float32Array(count * 3), 3);
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", positions);
  geo.setAttribute("color", colors);
  const material = new THREE.PointsMaterial({
    vertexColors: true,
    size: sizePx,
    sizeAttenuation: false,
    transparent: true,
    opacity: 0.9,
    depthWrite: false,
  });
  const points = new THREE.Points(geo, material);
  // the particles move every frame; culling against a stale bounding sphere
  // would make the whole field pop out of view.
  points.frustumCulled = false;
  return {
    points,
    positions,
    colors,
    count,
    commit: () => {
      positions.needsUpdate = true;
      colors.needsUpdate = true;
    },
    setSize: (px: number) => {
      material.size = px;
    },
    dispose: () => {
      geo.dispose();
      material.dispose();
    },
  };
}
