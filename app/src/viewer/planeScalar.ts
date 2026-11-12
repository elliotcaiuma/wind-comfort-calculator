// The scalar-contour flow plane (Phase 6 C3): texture the flow plane by |U| as a
// color map, in addition to the streamlines/vectors. `planeScalarGrid` is PURE
// (FOAM coords, no three.js — node-tested): a regular vertex grid ON the plane,
// trilinearly sampled for |U|, spanning the ROI's in-plane footprint — the SAME
// footprint the streamline seeder + vector quiver already honour (the shared
// `planeBasis` + `planeExtent`), so the contour covers exactly the region the
// flow draws. `buildScalarPlaneMesh` is the thin three.js layer over it: a
// vertex-colored quad grid colored by the SAME speed LUT the legend + quiver use
// (so the contour can't drift from the on-screen colorbar), semi-transparent so
// the flow on the plane still reads.
//
// Follows the `vectors.ts` split: the pure sampler + the scene builder live in
// one file (three.js is importable under vitest's node env; the tests exercise
// only the pure half).

import * as THREE from "three";
import { speedLut } from "./color";
import {
  foamToThree,
  planeExtent,
  sampleField,
  type BBox,
  type UniformField,
} from "./geometry";
import { planeBasis, type Plane } from "./plane";

/** The pure output: a nu×nv vertex grid on the plane, each vertex carrying its
 *  world position (FOAM) + the |U| trilinearly sampled there. Row-major,
 *  `index = j*nu + i` (j along v, i along u). */
export interface PlaneScalarGrid {
  nu: number;
  nv: number;
  /** nu*nv*3, FOAM world coordinates, row-major. */
  pos: Float32Array;
  /** nu*nv: |U| (m/s) at each vertex — 0 where the field is undefined (off-domain). */
  speeds: Float32Array;
  /** nu*nv: 1 where `sampleField` defined the value (in the sampleable box), else 0. */
  valid: Uint8Array;
}

export interface PlaneScalarOpts {
  /** target vertex spacing = `step` · min-voxel-spacing (default 6, like the
   *  custom-plane quiver). Denser = smoother. */
  step?: number;
  /** cap the per-axis vertex count (default 96); a wider region stretches the
   *  spacing so the grid still spans the whole extent at exactly maxRes. */
  maxRes?: number;
}

/** Build a regular |U| grid on `plane`, clipped to `region` (the ROI). The
 *  in-plane basis + footprint come from the SAME `planeBasis`/`planeExtent` the
 *  seeder + quiver use, so the contour's extent matches the flow's. The vertex
 *  spacing is `step`·(min voxel spacing); a region wider than `maxRes`·spacing
 *  stretches the spacing to keep the grid at `maxRes`/axis (a contour should
 *  cover the plane, not drop its far corners). `sampleField` is null off-domain
 *  → those vertices are speed 0 + `valid 0` (never a NaN). */
export function planeScalarGrid(
  f: UniformField,
  plane: Plane,
  region: BBox,
  opts: PlaneScalarOpts = {}
): PlaneScalarGrid {
  const step = Math.max(1, Math.trunc(opts.step ?? 6));
  const maxRes = Math.max(2, Math.trunc(opts.maxRes ?? 96));
  const vs = Math.min(f.spacing[0]!, f.spacing[1]!, f.spacing[2]!);
  const spacing = Math.max(1e-6, step * vs);
  const { u, v } = planeBasis(plane.normal);
  const { uLo, uHi, vLo, vHi } = planeExtent(plane.point, u, v, region);
  const spanU = Math.max(0, uHi - uLo);
  const spanV = Math.max(0, vHi - vLo);
  // a near-zero span (a degenerate / off-domain region) collapses that axis to a
  // 2-vertex sliver instead of dividing by ~0 — the mesh builder then draws a
  // zero-area quad (invisible), which is the honest "no plane here" state.
  const count = (span: number): number =>
    Math.max(2, Math.min(maxRes, Math.floor(span / spacing) + 1));
  const nu = count(spanU);
  const nv = count(spanV);
  const du = nu > 1 ? spanU / (nu - 1) : 0;
  const dv = nv > 1 ? spanV / (nv - 1) : 0;
  const pos = new Float32Array(nu * nv * 3);
  const speeds = new Float32Array(nu * nv);
  const valid = new Uint8Array(nu * nv);
  const [px, py, pz] = plane.point;
  for (let j = 0; j < nv; j++) {
    const pv = vLo + j * dv;
    for (let i = 0; i < nu; i++) {
      const pu = uLo + i * du;
      const wx = px + pu * u[0]! + pv * v[0]!;
      const wy = py + pu * u[1]! + pv * v[1]!;
      const wz = pz + pu * u[2]! + pv * v[2]!;
      const k = j * nu + i;
      pos[k * 3] = wx;
      pos[k * 3 + 1] = wy;
      pos[k * 3 + 2] = wz;
      const val = sampleField(f, [wx, wy, wz]);
      if (val) {
        speeds[k] = Math.hypot(val[0]!, val[1]!, val[2]!);
        valid[k] = 1;
      }
    }
  }
  return { nu, nv, pos, speeds, valid };
}

/** The thin three.js layer: a vertex-colored quad mesh from a `PlaneScalarGrid`.
 *  Colors come from the SAME `speedLut(speed, vMax)` the legend + quiver use (so
 *  the contour matches the on-screen colorbar at `vMax`), semi-transparent (0.6)
 *  + double-sided so it reads from either orbit and the flow on the plane shows
 *  through. Off-domain vertices (valid 0) take the LUT's speed-0 color (a thin
 *  dark fringe at the ROI edge for a slanted plane — the honest off-data edge). */
export function buildScalarPlaneMesh(grid: PlaneScalarGrid, vMax: number): THREE.Mesh {
  const { nu, nv, pos, speeds } = grid;
  // a sub-2 vertex axis can't form a quad — return an empty mesh (draws nothing)
  // rather than building a degenerate geometry.
  if (nu < 2 || nv < 2) return new THREE.Mesh(new THREE.BufferGeometry());
  const positions = new Float32Array(nu * nv * 3);
  const colors = new Float32Array(nu * nv * 3);
  for (let k = 0; k < nu * nv; k++) {
    const t = foamToThree([pos[k * 3]!, pos[k * 3 + 1]!, pos[k * 3 + 2]!]);
    positions[k * 3] = t[0]!;
    positions[k * 3 + 1] = t[1]!;
    positions[k * 3 + 2] = t[2]!;
    const c = speedLut(speeds[k] ?? 0, vMax);
    colors[k * 3] = c[0]! / 255;
    colors[k * 3 + 1] = c[1]! / 255;
    colors[k * 3 + 2] = c[2]! / 255;
  }
  const indices: number[] = [];
  for (let j = 0; j < nv - 1; j++) {
    for (let i = 0; i < nu - 1; i++) {
      const a = j * nu + i;
      const b = a + 1;
      const c2 = a + nu;
      const d = c2 + 1;
      // two triangles per cell, consistent winding (DoubleSide makes it moot,
      // but keep a sane order so cull changes don't flip the normal).
      indices.push(a, c2, b, b, c2, d);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  geo.setAttribute("color", new THREE.BufferAttribute(colors, 3));
  geo.setIndex(indices);
  const mat = new THREE.MeshBasicMaterial({
    vertexColors: true,
    side: THREE.DoubleSide,
    transparent: true,
    // 0.6: dark enough that the streamlines/vectors on the plane read through,
    // light enough that the |U| distribution still dominates.
    opacity: 0.6,
    // a TRANSPARENT overlay must not write depth: with depthWrite on, the quad
    // clipped everything drawn after it (streamlines crossing behind the plane
    // in Free mode, the particle dust, far-side objects) — the reported
    // "the contour hides what's behind it". depthWrite off keeps the quad
    // depth-TESTED against the building (correctly occluded behind it) while
    // the flow behind the quad still draws through the 0.6 alpha.
    depthWrite: false,
  });
  return new THREE.Mesh(geo, mat);
}
