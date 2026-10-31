// Vector quiver (Phase 1.5 B.1): the velocity grid rendered as a field of
// arrows instead of streamlines — the "Vectors" mode of the Display ▾ menu.
//
// `quiverSamples` is pure (no three.js): it walks a regular subgrid of the
// uniform cache field and returns one {pos, vel, speed} per kept voxel, so the
// subsampling / building-interior / stagnation logic is node-unit-testable.
// `buildVectorQuiver` is the thin three.js layer: line-segment shafts (colored
// by the speed LUT, matching the streamlines) + one InstancedMesh of cones for
// the heads.

import * as THREE from "three";
import { speedLut } from "./color";
import { foamToThree, type BBox, type UniformField, type Vec3 } from "./geometry";

export interface QuiverSample {
  /** voxel center, FOAM coordinates */
  pos: Vec3;
  /** velocity at `pos`, FOAM coordinates */
  vel: Vec3;
  /** |vel| (m/s) */
  speed: number;
}

export interface QuiverOpts {
  /** keep every `step`-th voxel along each axis (default 6) */
  step?: number;
  /** drop vectors with |U| below this (m/s; default 0.15) */
  minSpeed?: number;
  /** building bbox (FOAM): voxels strictly inside are dropped */
  solid?: BBox;
  /** restrict to a single voxel-thick plane: keep only voxels whose coordinate
   *  on `planeAxis` is within `spacing[axis]/2` of `planePos`. Both must be set
   *  to activate (else the full volume is sampled). */
  planeAxis?: number;
  planePos?: number;
}

/** Subsample the velocity grid into quiver samples: a regular `step`-spaced
 *  subgrid, dropping building-interior and near-stagnant points. Reads the
 *  flat x-fastest layout directly (no trilinear — voxels are at exact centers). */
export function quiverSamples(f: UniformField, opts: QuiverOpts = {}): QuiverSample[] {
  const step = Math.max(1, Math.trunc(opts.step ?? 6));
  const minSpeed = opts.minSpeed ?? 0.15;
  const solid = opts.solid;
  const planeAxis = opts.planeAxis;
  const planePos = opts.planePos;
  const planeTol =
    planeAxis != null && planePos != null ? f.spacing[planeAxis]! / 2 : null;
  const [nx, ny, nz] = f.dims;
  const [ox, oy, oz] = f.origin;
  const [sx, sy, sz] = f.spacing;
  const out: QuiverSample[] = [];
  for (let k = 0; k < nz; k += step) {
    const z = oz + k * sz;
    for (let j = 0; j < ny; j += step) {
      const y = oy + j * sy;
      for (let i = 0; i < nx; i += step) {
        const x = ox + i * sx;
        if (planeTol != null) {
          const coord = [x, y, z][planeAxis!]!;
          if (Math.abs(coord - planePos!) > planeTol) continue;
        }
        if (
          solid &&
          x > solid.min[0]! && x < solid.max[0]! &&
          y > solid.min[1]! && y < solid.max[1]! &&
          z > solid.min[2]! && z < solid.max[2]!
        )
          continue;
        const base = (k * ny + j) * nx + i;
        const ux = f.values[base * 3]!;
        const uy = f.values[base * 3 + 1]!;
        const uz = f.values[base * 3 + 2]!;
        const speed = Math.hypot(ux, uy, uz);
        if (speed < minSpeed) continue;
        out.push({ pos: [x, y, z], vel: [ux, uy, uz], speed });
      }
    }
  }
  return out;
}

/** Build a quiver Group (shaft LineSegments + head InstancedMesh) from samples.
 *  Arrow length = min(|U|·lenScale, 1.5·U∞·lenScale); color = speed LUT at U∞
 *  so it matches the streamlines and the legend. */
export function buildVectorQuiver(
  samples: QuiverSample[],
  uInf: number,
  lenScale = 1.0
): THREE.Group {
  const group = new THREE.Group();
  const n = samples.length;
  if (n === 0) return group;
  const maxLen = Math.max(1, 1.5 * uInf * lenScale);

  // unit cone, base at the origin, apex at +y (scaled/oriented per instance)
  const coneGeo = new THREE.ConeGeometry(1, 1, 8);
  coneGeo.translate(0, 0.5, 0);
  const headMat = new THREE.MeshBasicMaterial();
  const heads = new THREE.InstancedMesh(coneGeo, headMat, n);

  const positions: number[] = [];
  const colors: number[] = [];
  const up = new THREE.Vector3(0, 1, 0);
  const dir = new THREE.Vector3();
  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const scl = new THREE.Vector3();
  const pos = new THREE.Vector3();
  const col = new THREE.Color();

  for (let idx = 0; idx < n; idx++) {
    const { pos: sp, vel, speed } = samples[idx]!;
    const L = Math.min(speed * lenScale, maxLen);
    const t0 = foamToThree(sp);
    const d = foamToThree(vel);
    const dLen = Math.hypot(d[0]!, d[1]!, d[2]!) || 1;
    dir.set(d[0]! / dLen, d[1]! / dLen, d[2]! / dLen);
    const tip: Vec3 = [t0[0]! + dir.x * L, t0[1]! + dir.y * L, t0[2]! + dir.z * L];

    const c = speedLut(speed, uInf);
    const r = c[0] / 255, g = c[1] / 255, b = c[2] / 255;
    positions.push(t0[0]!, t0[1]!, t0[2]!, tip[0]!, tip[1]!, tip[2]!);
    colors.push(r, g, b, r, g, b);

    const headLen = Math.min(3, Math.max(0.5, 0.35 * L));
    const headRad = 0.32 * headLen;
    q.setFromUnitVectors(up, dir);
    scl.set(headRad, headLen, headRad);
    pos.set(tip[0]! - dir.x * headLen, tip[1]! - dir.y * headLen, tip[2]! - dir.z * headLen);
    m.compose(pos, q, scl);
    heads.setMatrixAt(idx, m);
    col.setRGB(r, g, b);
    heads.setColorAt(idx, col);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute("color", new THREE.Float32BufferAttribute(colors, 3));
  const shafts = new THREE.LineSegments(
    geo,
    new THREE.LineBasicMaterial({ vertexColors: true })
  );

  group.add(shafts, heads);
  return group;
}
