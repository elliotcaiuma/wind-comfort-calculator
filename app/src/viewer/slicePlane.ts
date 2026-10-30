// Slice-plane mesh (Phase 1 S8): renders a SliceGrid as a coloured triangle
// grid, |U| (speed LUT) or Cp (RdBu LUT), with per-vertex alpha so the part of
// the plane inside the building bbox is transparent (the solid shows through).
// A tiny ShaderMaterial carries the per-vertex colour + alpha and a global
// opacity uniform; construction is plain JS (no GL until the first render), so
// it is buildable headlessly for the fact-check.

import * as THREE from "three";
import { foamToThree, type BBox } from "./geometry";
import { rdbuLut, speedLut } from "./color";
import { sliceNodeCoord, type SliceGrid } from "./slice";

export type SliceMode = "speed" | "cp";

export interface SlicePlaneOpts {
  mode: SliceMode;
  /** global plane opacity, 0..1 */
  opacity: number;
  /** speed-LUT normalisation (m/s) for mode = "speed" */
  vMax: number;
  /** q = 0.5·ρ·U∞² (Pa) for mode = "cp" */
  q: number;
  /** freestream pressure pRef (Pa) for mode = "cp" */
  pRef: number;
  /** building bbox (FOAM): vertices strictly inside it get alpha 0 */
  bbox?: BBox;
}

const VERT = /* glsl */ `
  attribute vec3 vcolor;
  attribute float valpha;
  varying vec3 c;
  varying float a;
  void main() {
    c = vcolor;
    a = valpha;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;
const FRAG = /* glsl */ `
  precision mediump float;
  varying vec3 c;
  varying float a;
  uniform float uOpacity;
  void main() {
    gl_FragColor = vec4(c, a * uOpacity);
  }
`;

/** Build the slice as a THREE.Mesh. Data channels: 3 (Ux,Uy,Uz) for
 *  "speed", 1 (p) for "cp". Nodes strictly inside `bbox` are made transparent. */
export function buildSlicePlane(s: SliceGrid, opts: SlicePlaneOpts): THREE.Mesh {
  const { width, height } = s;
  const n = width * height;
  const pos = new Float32Array(n * 3);
  const col = new Float32Array(n * 3);
  const alp = new Float32Array(n);

  const bb = opts.bbox;
  const inSolid = (p: [number, number, number]): boolean =>
    !!bb &&
    p[0]! > bb.min[0]! && p[0]! < bb.max[0]! &&
    p[1]! > bb.min[1]! && p[1]! < bb.max[1]! &&
    p[2]! > bb.min[2]! && p[2]! < bb.max[2]!!;

  for (let ib = 0; ib < height; ib++) {
    for (let ia = 0; ia < width; ia++) {
      const idx = ib * width + ia;
      const coord = sliceNodeCoord(s, ia, ib);
      const t3 = foamToThree(coord);
      pos[idx * 3] = t3[0]!;
      pos[idx * 3 + 1] = t3[1]!;
      pos[idx * 3 + 2] = t3[2]!;
      const c0 = idx * s.channels;
      let rgb: [number, number, number];
      if (opts.mode === "speed") {
        const sp = Math.hypot(s.data[c0]!, s.data[c0 + 1]!, s.data[c0 + 2]!);
        rgb = speedLut(sp, opts.vMax);
      } else {
        const cp = (s.data[c0]! - opts.pRef) / opts.q;
        rgb = rdbuLut(cp);
      }
      col[idx * 3] = rgb[0]! / 255;
      col[idx * 3 + 1] = rgb[1]! / 255;
      col[idx * 3 + 2] = rgb[2]! / 255;
      alp[idx] = inSolid(coord) ? 0 : 1;
    }
  }

  const indices: number[] = [];
  for (let ib = 0; ib < height - 1; ib++)
    for (let ia = 0; ia < width - 1; ia++) {
      const a0 = ib * width + ia;
      const a1 = a0 + 1;
      const a2 = a0 + width;
      const a3 = a2 + 1;
      indices.push(a0, a2, a1, a1, a2, a3);
    }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  geo.setAttribute("vcolor", new THREE.BufferAttribute(col, 3));
  geo.setAttribute("valpha", new THREE.BufferAttribute(alp, 1));
  geo.setIndex(indices);
  const mat = new THREE.ShaderMaterial({
    vertexShader: VERT,
    fragmentShader: FRAG,
    uniforms: { uOpacity: { value: opts.opacity } },
    transparent: true,
    side: THREE.DoubleSide,
    depthWrite: false,
  });
  return new THREE.Mesh(geo, mat);
}
