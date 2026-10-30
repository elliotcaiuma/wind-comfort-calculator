// Client-side trilinear slice of the uniform cache grid (Phase 1 S8). Pure
// (no three.js) and unit-tested: it samples the field on the plane
// axis = constant, returning a 2-D grid of nodes plus the metadata the
// three.js builder (slicePlane.ts) needs to place and colour them.

import { sampleField, type UniformField, type Vec3 } from "./geometry";

export type Axis = 0 | 1 | 2;

export interface SliceSpec {
  axis: Axis; // the FOAM axis held constant
  value: number; // the constant coordinate (FOAM, metres)
}

export interface SliceGrid {
  axis: Axis;
  value: number;
  /** the two varying axis indices, ascending (e.g. axis=1 -> [0, 2]) */
  axes: [number, number];
  /** # nodes along axes[0] (fastest) and axes[1] */
  width: number;
  height: number;
  origin: Vec3;
  spacing: Vec3;
  channels: number;
  /** width·height·channels, node (ia, ib) channel c at
   *  data[(ib·width + ia)·channels + c]; ia along axes[0], ib along axes[1]. */
  data: Float32Array;
}

/** Sample the field on the plane `axis = value`. Returns null when the plane
 *  is entirely outside the sampleable box (all nodes would be null). Each node
 *  sits at a voxel center in the two varying axes, so the in-plane values are
 *  exact and only the constant axis is interpolated (trilinear). */
export function sliceField(f: UniformField, spec: SliceSpec): SliceGrid | null {
  const a = spec.axis;
  const o = f.origin[a]!;
  const sp = f.spacing[a]!;
  const n = f.dims[a]!;
  // Match sampleField's sampleable box on this axis: the full cell extent
  // origin-0.5·sp .. origin+(n-0.5)·sp (u in [-0.5, n-0.5]); the half-voxel
  // band beyond the first/last center clamps to the nearest center.
  const lo = o - 0.5 * sp;
  const hi = o + (n - 0.5) * sp;
  if (spec.value < lo - 1e-9 || spec.value > hi + 1e-9) return null;

  const axes: [number, number] = a === 0 ? [1, 2] : a === 1 ? [0, 2] : [0, 1];
  const width = f.dims[axes[0]!]!;
  const height = f.dims[axes[1]!]!;
  const data = new Float32Array(width * height * f.channels);

  for (let ib = 0; ib < height; ib++) {
    for (let ia = 0; ia < width; ia++) {
      const p: Vec3 = [0, 0, 0];
      p[a] = spec.value;
      p[axes[0]!] = f.origin[axes[0]!]! + ia * f.spacing[axes[0]!]!;
      p[axes[1]!] = f.origin[axes[1]!]! + ib * f.spacing[axes[1]!]!;
      const base = (ib * width + ia) * f.channels;
      const v = sampleField(f, p);
      if (v) for (let c = 0; c < f.channels; c++) data[base + c] = v[c]!;
    }
  }
  return {
    axis: a,
    value: spec.value,
    axes,
    width,
    height,
    origin: f.origin,
    spacing: f.spacing,
    channels: f.channels,
    data,
  };
}

/** World (FOAM) coordinate of node (ia, ib) on the slice plane. */
export function sliceNodeCoord(s: SliceGrid, ia: number, ib: number): Vec3 {
  const p: Vec3 = [0, 0, 0];
  p[s.axis] = s.value;
  p[s.axes[0]!] = s.origin[s.axes[0]!]! + ia * s.spacing[s.axes[0]!]!;
  p[s.axes[1]!] = s.origin[s.axes[1]!]! + ib * s.spacing[s.axes[1]!]!;
  return p;
}
