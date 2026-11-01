// Flow geometry: the FOAM -> three coordinate map (single source of truth for
// every geometry builder), trilinear sampling on the uniform cache grid, the
// flow-direction convention, seed planes, and the RK2 streamline integrator.
// All functions here are pure (no three.js) and work in FOAM coordinates.

export type Vec3 = [number, number, number];

const sub = (a: Vec3, b: Vec3): Vec3 => [a[0]! - b[0]!, a[1]! - b[1]!, a[2]! - b[2]!];
const dot = (a: Vec3, b: Vec3): number => a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]!;
const cross = (a: Vec3, b: Vec3): Vec3 => [
  a[1]! * b[2]! - a[2]! * b[1]!,
  a[2]! * b[0]! - a[0]! * b[2]!,
  a[0]! * b[1]! - a[1]! * b[0]!,
];

function normalize(v: readonly number[]): Vec3 | null {
  const m = Math.hypot(v[0]!, v[1]!, v[2]!);
  if (m < 1e-12) return null;
  return [v[0]! / m, v[1]! / m, v[2]! / m];
}

/** (x, y, z)_foam -> (x, z, -y)_three. Foam +z (up) -> three +y (up);
 *  a proper rotation (det +1), so lengths, angles and handedness are
 *  preserved. */
export function foamToThree(v: Vec3): Vec3 {
  return [v[0], v[2], -v[1]];
}

/** A field on a uniform grid. Voxel centers are `origin + i*spacing`
 *  (the sidecar `origin` is the FIRST voxel center, per sample_grid.py
 *  `grid_points` / postprocess_forces.py `mn`). `values` is flat, x-fastest:
 *  flat = (k*ny + j)*nx + i, followed by `channels` values (1 = scalar,
 *  3 = vector). Layout matches the cache .npz (`velocity (N,3)` f32) and the
 *  sidecar `grid` block. */
export interface UniformField {
  origin: Vec3;
  spacing: Vec3;
  dims: [number, number, number];
  values: Float32Array;
  channels: number;
}

/** The box where sampling is defined: the convex hull of voxel centers,
 *  `origin <= p <= origin + (dims-1)*spacing` per axis. */
export function sampleBounds(origin: Vec3, spacing: Vec3, dims: [number, number, number]): {
  min: Vec3;
  max: Vec3;
} {
  const max: Vec3 = [
    origin[0]! + (dims[0]! - 1) * spacing[0]!,
    origin[1]! + (dims[1]! - 1) * spacing[1]!,
    origin[2]! + (dims[2]! - 1) * spacing[2]!,
  ];
  return { min: [origin[0]!, origin[1]!, origin[2]!], max };
}

/** Trilinear sample of all channels at `p`. Returns null outside the
 *  sampleable box (the half-voxel band around the center grid is clamped to
 *  the nearest center). Exact for plane (multilinear) fields. */
export function sampleField(f: UniformField, p: Vec3): number[] | null {
  const [nx, ny, nz] = f.dims;
  const i0: number[] = [];
  const i1: number[] = [];
  const w: number[] = [];
  for (let a = 0; a < 3; a++) {
    const n = f.dims[a]!;
    // u is the fractional index: data index i sits at world origin + i*spacing,
    // so u = (p - origin)/spacing. u in [-0.5, n-0.5] covers the full cell
    // extent (the half-voxel band beyond the first/last center clamps).
    const u = (p[a]! - f.origin[a]!) / f.spacing[a]!;
    if (u < -0.5 - 1e-9 || u > n - 0.5 + 1e-9) return null;
    let lo = Math.floor(u);
    if (lo < 0) lo = 0;
    if (lo > n - 1) lo = n - 1;
    i0[a] = lo;
    i1[a] = Math.min(lo + 1, n - 1); // neighbor (same cell in the edge band)
    w[a] = Math.min(Math.max(u - lo, 0), 1);
  }
  const i0x = i0[0]!,
    i1x = i1[0]!,
    i0y = i0[1]!,
    i1y = i1[1]!,
    i0z = i0[2]!,
    i1z = i1[2]!;
  const wi = w[0]!,
    wj = w[1]!,
    wk = w[2]!;
  const out: number[] = new Array(f.channels).fill(0);
  for (let c = 0; c < f.channels; c++) {
    // flat x-fastest strides: x -> 1, y -> nx, z -> nx*ny; dx/dy/dz are 0 in
    // the edge band (neighbor clamped to the same cell)
    const dx = i1x - i0x,
      dy = i1y - i0y,
      dz = i1z - i0z;
    const base = (i0z * ny + i0y) * nx + i0x;
    const s = f.channels;
    const v000 = f.values[base * s + c]!;
    const v100 = f.values[(base + dx) * s + c]!;
    const v010 = f.values[(base + nx * dy) * s + c]!;
    const v110 = f.values[(base + dx + nx * dy) * s + c]!;
    const v001 = f.values[(base + nx * ny * dz) * s + c]!;
    const v101 = f.values[(base + dx + nx * ny * dz) * s + c]!;
    const v011 = f.values[(base + nx * dy + nx * ny * dz) * s + c]!;
    const v111 = f.values[(base + dx + nx * dy + nx * ny * dz) * s + c]!;
    const l = (a: number, b: number, t: number) => a + t * (b - a);
    out[c] = l(l(l(v000, v100, wi), l(v010, v110, wi), wj), l(l(v001, v101, wi), l(v011, v111, wi), wj), wk);
  }
  return out;
}

/** Flow direction in FOAM coordinates: azimuth θ is the direction the wind
 *  blows TOWARD (0° = +x), elevation φ positive up.
 *  d = (cosφ·cosθ, cosφ·sinθ, sinφ). Matches scripts/make_case.py. */
export function flowDirection(azDeg: number, elDeg: number): Vec3 {
  const az = (azDeg * Math.PI) / 180;
  const el = (elDeg * Math.PI) / 180;
  return [Math.cos(el) * Math.cos(az), Math.cos(el) * Math.sin(az), Math.sin(el)];
}

/** Orthonormal basis (u, v) of the plane through the origin perpendicular
 *  to unit `d`: u = normalize(z × d), v = d × u. Requires |d·z| < 1
 *  (satisfied for all elevations up to ±84°; the pre-bake grid tops out at
 *  ±45°). For horizontal flow v is exactly z-up. */
function planeBasis(d: Vec3): { du: Vec3; u: Vec3; v: Vec3 } {
  const du = normalize(d);
  if (!du) throw new Error("planeBasis: d must be non-zero");
  const u = normalize([-du[1]!, du[0]!, 0]); // z × d
  if (!u) throw new Error("planeBasis: d parallel to z");
  const v = cross(du, u);
  return { du, u, v };
}

const MAX_SEEDS_PER_AXIS = 40;

/** Number of seed points to lay out over a `span` (metres) at a target
 *  neighbour-to-neighbour `spacing` (metres): round(span/spacing)+1, so the
 *  neighbours sit ~`spacing` apart with both endpoints included — until the
 *  per-axis cap engages, where they sit further apart (span/(cap−1)) to bound
 *  the total streamline count. A sub-spacing (or zero) span floors at 1 (a
 *  single seed). This is what makes streamline density a physical
 *  seeds-per-metre (Phase 1.11 S1) instead of a fixed count, so it is invariant
 *  under an ROI change: a smaller region simply yields fewer seeds at the same
 *  spacing. */
export function gridCount(span: number, spacing: number): number {
  if (!(span > 0)) return 1; // a collapsed span keeps a single seed
  if (!(spacing > 0)) return MAX_SEEDS_PER_AXIS; // degenerate spacing → cap
  return Math.max(1, Math.min(MAX_SEEDS_PER_AXIS, Math.round(span / spacing) + 1));
}

/** The per-axis seed positions to lay out over a `[lo, hi]` span (metres) at a
 *  target neighbour `spacing`: both endpoints included, evenly spaced, with a
 *  single midpoint seed when the span is too small to hold `spacing`. Shared by
 *  `makeSeedPlane` + `axisSeedPlane` so the index→position math lives in one
 *  tested place (the per-axis count comes from `gridCount`). */
export function gridPositions(lo: number, hi: number, spacing: number): number[] {
  const n = gridCount(hi - lo, spacing);
  const out: number[] = new Array(n);
  for (let i = 0; i < n; i++)
    out[i] = n > 1 ? lo + (i / (n - 1)) * (hi - lo) : 0.5 * (lo + hi);
  return out;
}

/** Seed grid on the plane through `center` perpendicular to `d`, at a target
 *  neighbour `spacing` (metres) in each plane direction: point (i,j) =
 *  center + su·u + sv·v where su/sv run over `gridPositions` of the two
 *  half-ranges (a sub-spacing range keeps one seed at the center). */
export function makeSeedPlane(
  d: Vec3,
  center: Vec3,
  rangeUV: [number, number],
  spacing: number
): Vec3[] {
  const { u, v } = planeBasis(d);
  const uPos = gridPositions(-rangeUV[0]! / 2, rangeUV[0]! / 2, spacing);
  const vPos = gridPositions(-rangeUV[1]! / 2, rangeUV[1]! / 2, spacing);
  const pts: Vec3[] = [];
  for (const sv of vPos)
    for (const su of uPos)
      pts.push([
        center[0]! + su * u[0]! + sv * v[0]!,
        center[1]! + su * u[1]! + sv * v[1]!,
        center[2]! + su * u[2]! + sv * v[2]!,
      ]);
  return pts;
}

export interface BBox {
  min: Vec3;
  max: Vec3;
}

export interface GridBox {
  origin: Vec3;
  spacing: Vec3;
  dims: [number, number, number];
}

/** Grow one axis of `bbox` (×`factor` + `marginM`, centred on the bbox centre)
 *  and clip it to the sampleable domain extent. If the clip collapses the span
 *  below 2 m (building near a domain edge / short axis) it is re-centred on the
 *  clipped mid to keep a ≥2 m span — which in that degenerate case may extend
 *  up to ~1 m past a domain bound. The grown-and-clipped extent used by
 *  `regionBox` (flowPlane) and by `axisSeedPlane`'s no-region path, so the auto
 *  footprint can't drift. */
export function growAxis(
  bbox: BBox,
  grid: GridBox,
  k: 0 | 1 | 2,
  factor = 1.5,
  marginM = 10
): [number, number] {
  const center = 0.5 * (bbox.min[k]! + bbox.max[k]!);
  const domLo = grid.origin[k]!;
  const domHi = grid.origin[k]! + (grid.dims[k]! - 1) * grid.spacing[k]!;
  const half = Math.max(1, ((bbox.max[k]! - bbox.min[k]!) * factor + marginM) / 2);
  let lo = Math.max(center - half, domLo);
  let hi = Math.min(center + half, domHi);
  if (hi - lo < 2) {
    const mid = 0.5 * (lo + hi);
    lo = mid - 1;
    hi = mid + 1;
  }
  return [lo, hi];
}

/** The centre of a bbox, per axis (0.5·(min+max)) — the "middle of the
 *  building" the seed planes + the ROI are centred on (was 3× inline). */
export function bboxCenter(bbox: BBox): Vec3 {
  return [
    0.5 * (bbox.min[0]! + bbox.max[0]!),
    0.5 * (bbox.min[1]! + bbox.max[1]!),
    0.5 * (bbox.min[2]! + bbox.max[2]!),
  ];
}

/** Inclusive box-membership test: true when `p` is within `box` on every axis
 *  (a point on the boundary counts as inside). The single ROI membership rule,
 *  used by the streamline seed filter AND as the integrator's region stop
 *  (`!inRegion` = the path leaving the box) — shared by both renderers, so the
 *  quiver's inclusive region and the seed/stop bounds can't drift apart. */
export function inRegion(p: Vec3, box: BBox): boolean {
  return (
    p[0]! >= box.min[0]! && p[0]! <= box.max[0]! &&
    p[1]! >= box.min[1]! && p[1]! <= box.max[1]! &&
    p[2]! >= box.min[2]! && p[2]! <= box.max[2]!
  );
}

/** Seed plane for a building case: 30 m upstream of the bbox center, sized
 *  to `factor`× the building's projected extent on the plane (+`marginM` per
 *  axis), then clipped against the domain's z range so no seed lands below
 *  ground or above the domain top (v is z-up for horizontal flow and close
 *  to it for |φ| ≤ 45°). */
export function seedPlaneForBuilding(
  d: Vec3,
  bbox: BBox,
  grid: GridBox,
  spacing: number,
  upstreamM = 30,
  marginM = 10,
  factor = 1.5
): Vec3[] {
  const { du, u, v } = planeBasis(d);
  const center = bboxCenter(bbox);
  const planeCenter: Vec3 = sub(center, [du[0]! * upstreamM, du[1]! * upstreamM, du[2]! * upstreamM]);
  // building extent projected onto the plane (8 bbox corners)
  let uMin = Infinity,
    uMax = -Infinity,
    vMin = Infinity,
    vMax = -Infinity;
  for (const cx of [bbox.min[0]!, bbox.max[0]!])
    for (const cy of [bbox.min[1]!, bbox.max[1]!])
      for (const cz of [bbox.min[2]!, bbox.max[2]!]) {
        const pu = dot([cx, cy, cz], u) - dot(center, u);
        const pv = dot([cx, cy, cz], v) - dot(center, v);
        uMin = Math.min(uMin, pu);
        uMax = Math.max(uMax, pu);
        vMin = Math.min(vMin, pv);
        vMax = Math.max(vMax, pv);
      }
  const uRange = Math.max(2, (uMax - uMin) * factor + marginM);
  const vRange = Math.max(2, (vMax - vMin) * factor + marginM);
  // clip the v extent to the domain's z range (z(v) = planeCenter.z + sv·v.z)
  const zMin = grid.origin[2]!;
  const zMax = grid.origin[2]! + (grid.dims[2]! - 1) * grid.spacing[2]!;
  let svLo = -vRange / 2;
  let svHi = vRange / 2;
  if (v[2]! > 1e-6) {
    svLo = Math.max(svLo, (zMin - planeCenter[2]!) / v[2]!);
    svHi = Math.min(svHi, (zMax - planeCenter[2]!) / v[2]!);
  }
  if (svHi - svLo < 2) {
    // degenerate after clipping (very short domain / building): keep a 2 m
    // span centered where the plane intersects the domain
    const mid = 0.5 * (svLo + svHi);
    svLo = mid - 1;
    svHi = mid + 1;
  }
  const centerShift = 0.5 * (svLo + svHi); // shift along v so the clipped span is centered
  const shiftedCenter: Vec3 = [
    planeCenter[0]! + centerShift * v[0]!,
    planeCenter[1]! + centerShift * v[1]!,
    planeCenter[2]! + centerShift * v[2]!,
  ];
  return makeSeedPlane(du, shiftedCenter, [uRange, svHi - svLo], spacing);
}

/** Seed grid on an axis-aligned plane at a constant coordinate on `axis`,
 *  spanning the other two axes over the building's projected extent (via the
 *  shared `growAxis` = the regionBox footprint), clipped to the domain extent.
 *  Companion to `seedPlaneForBuilding` (the upstream rake) for the "seed on a
 *  chosen plane" flow mode: axis 0 = constant x (YZ), 1 = constant y (XZ),
 *  2 = constant z (XY). `opts.position` sets the held coordinate (the sweep);
 *  default = the bbox centre. `opts.region` (the ROI) makes the two in-plane
 *  axes span the region's extent (clipped to the domain) instead of the grown
 *  building footprint, so the seed grid covers exactly where the user is
 *  looking — matching the quiver. The seed **count** is derived per-axis from
 *  the span / `spacing` (gridCount): a rectangular grid at constant spacing, so
 *  a sub-spacing span keeps one seed at its midpoint. */
export function axisSeedPlane(
  axis: 0 | 1 | 2,
  bbox: BBox,
  grid: GridBox,
  spacing: number,
  opts: { marginM?: number; factor?: number; position?: number; region?: BBox } = {}
): Vec3[] {
  const marginM = opts.marginM ?? 10;
  const factor = opts.factor ?? 1.5;
  const a = ((axis + 1) % 3) as 0 | 1 | 2; // first in-plane axis
  const b = ((axis + 2) % 3) as 0 | 1 | 2; // second in-plane axis
  const center = bboxCenter(bbox);
  const pos = opts.position ?? center[axis]!; // held coordinate (the sweep)
  // With a region (the ROI) span the region's in-plane extent, clipped to the
  // domain; without one, the grown-building footprint (backward compat). Both
  // paths land on the same `span` so the seeds track exactly what is drawn.
  const dom = sampleBounds(grid.origin, grid.spacing, grid.dims);
  const span = (k: 0 | 1 | 2): [number, number] => {
    if (opts.region) {
      const lo = Math.max(opts.region.min[k]!, dom.min[k]!);
      const hi = Math.min(opts.region.max[k]!, dom.max[k]!);
      return lo <= hi ? [lo, hi] : [lo, lo]; // region off-domain on k → collapse
    }
    return growAxis(bbox, grid, k, factor, marginM);
  };
  const [aLo, aHi] = span(a);
  const [bLo, bHi] = span(b);
  // per-axis positions at the target spacing (gridPositions spans the clipped
  // range directly, so an asymmetric clip — e.g. the domain floor cutting the
  // z span — still lands seeds on the available extent; a sub-spacing span
  // keeps its single midpoint seed)
  const aPos = gridPositions(aLo, aHi, spacing);
  const bPos = gridPositions(bLo, bHi, spacing);
  const pts: Vec3[] = [];
  for (const pv of bPos)
    for (const pu of aPos) {
      const p: Vec3 = [center[0], center[1], center[2]];
      p[a] = pu;
      p[b] = pv;
      p[axis] = pos; // keep the constant coordinate exactly on the plane
      pts.push(p);
    }
  return pts;
}

export interface StreamlineOpts {
  /** arc-length step in meters (default 0.5, per PHASE-1-VIEWER.md) */
  step?: number;
  /** stop when |U| falls below this (m/s, default 0.1) */
  minSpeed?: number;
  /** max RK2 steps (default 2000) */
  maxSteps?: number;
  /** building bbox (FOAM space): a path point that would land strictly
   *  inside it is not appended and integration stops. The grid zeroes the
   *  building interior, but trilinear sampling within one cell of a wall
   *  still sees fluid values, so an unguarded path can dip a few cm
   *  through the mesh (the factcheck's 55 "inside" points). */
  solid?: BBox;
  /** region (the ROI, FOAM space): a path point that would land outside it is
   *  not appended and integration stops — the streamline ends at the box edge.
   *  At the full-domain region this coincides with the sampleable-box stop. */
  region?: BBox;
}

export interface Streamline {
  /** path points in FOAM coordinates, seed first */
  points: Vec3[];
  /** |U| (m/s) at each point */
  speeds: number[];
  /** unit velocity direction (FOAM) at each point — parallel to `points`.
   *  [0,0,0] where the field is undefined (e.g. a seed outside the domain).
   *  Used by the renderers to fade freestream vs. building-disturbed flow. */
  dirs: Vec3[];
}

/** Integrate one streamline: p' = U(p)/|U(p)| (arc-length parameterization),
 *  RK2 midpoint method, dt = `step` meters. Stops when |U| < minSpeed (the
 *  final point is recorded), when a path point would enter `solid`, when it
 *  leaves the `region` box, when it leaves the sampleable box, or at
 *  maxSteps. */
export function integrateStreamline(
  f: UniformField,
  seed: Vec3,
  opts: StreamlineOpts = {}
): Streamline {
  const step = opts.step ?? 0.5;
  const minSpeed = opts.minSpeed ?? 0.1;
  const maxSteps = opts.maxSteps ?? 2000;
  const solid = opts.solid;
  const inSolid = (q: Vec3): boolean =>
    solid !== undefined &&
    q[0]! > solid.min[0]! && q[0]! < solid.max[0]! &&
    q[1]! > solid.min[1]! && q[1]! < solid.max[1]! &&
    q[2]! > solid.min[2]! && q[2]! < solid.max[2]!;
  const region = opts.region;
  // stop when the next point leaves the region: the complement of the inclusive
  // inRegion test — the same box + bounds the quiver and the seed filter use.
  const outOfRegion = (q: Vec3): boolean => region !== undefined && !inRegion(q, region);
  const points: Vec3[] = [[seed[0], seed[1], seed[2]]];
  const speeds: number[] = [];
  const dirs: Vec3[] = [];
  const sp = (a: number[]) => Math.hypot(a[0]!, a[1]!, a[2]!);
  let v = sampleField(f, seed);
  if (!v) return { points, speeds: [0], dirs: [[0, 0, 0]] };
  speeds.push(sp(v));
  dirs.push(normalize(v) ?? [0, 0, 0]);
  if (speeds[0]! < minSpeed) return { points, speeds, dirs };
  let p: Vec3 = [seed[0], seed[1], seed[2]];
  for (let s = 0; s < maxSteps; s++) {
    const v1 = normalize(v);
    if (!v1) break;
    const mid = sampleField(f, [
      p[0]! + (step / 2) * v1[0]!,
      p[1]! + (step / 2) * v1[1]!,
      p[2]! + (step / 2) * v1[2]!,
    ]);
    if (!mid) break;
    const v2 = normalize(mid);
    if (!v2) break;
    const p2: Vec3 = [
      p[0]! + step * v2[0]!,
      p[1]! + step * v2[1]!,
      p[2]! + step * v2[2]!,
    ];
    if (inSolid(p2) || outOfRegion(p2)) break; // building face / ROI edge
    const v2s = sampleField(f, p2);
    if (!v2s) break;
    points.push(p2);
    speeds.push(sp(v2s));
    dirs.push(normalize(v2s) ?? [0, 0, 0]);
    if (speeds[speeds.length - 1]! < minSpeed) break;
    p = p2;
    v = v2s;
  }
  return { points, speeds, dirs };
}

/** One Catmull-Rom position: the point at fraction `t` between `p1` and `p2`
 *  on the (uniform) curve through (p0, p1, p2, p3). t=0 → p1, t=1 → p2; for
 *  four collinear equally-spaced points the curve is that straight segment.
 *  Used by the streamline renderer to smooth the 0.5 m integrated polyline. */
export function catmullRomPoint(p0: Vec3, p1: Vec3, p2: Vec3, p3: Vec3, t: number): Vec3 {
  const t2 = t * t,
    t3 = t2 * t;
  const comp = (a: number, b: number, c: number, d: number): number =>
    0.5 *
    (2 * b +
      (c - a) * t +
      (2 * a - 5 * b + 4 * c - d) * t2 +
      (-a + 3 * b - 3 * c + d) * t3);
  return [
    comp(p0[0]!, p1[0]!, p2[0]!, p3[0]!),
    comp(p0[1]!, p1[1]!, p2[1]!, p3[1]!),
    comp(p0[2]!, p1[2]!, p2[2]!, p3[2]!),
  ];
}
