// Flow geometry: the FOAM -> three coordinate map (single source of truth for
// every geometry builder), trilinear sampling on the uniform cache grid, the
// flow-direction convention, seed planes, and the RK2 streamline integrator.
// All functions here are pure (no three.js) and work in FOAM coordinates.

export type Vec3 = [number, number, number];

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

/** Inverse of foamToThree: (x, y, z)_three -> (x, -z, y)_foam. The pure
 *  inverse lives here (not in probe.ts, whose attachProbe needs three.js) so
 *  frame conversions stay testable under vitest's node environment. */
export function threeToFoam(v: Vec3): Vec3 {
  return [v[0], -v[2], v[1]];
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
  const [nx, ny] = f.dims;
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
 *  single midpoint seed when the span is too small to hold `spacing`. Used by
 *  `axisSeedPlane` so the index→position math lives in one tested place (the
 *  per-axis count comes from `gridCount`). */
export function gridPositions(lo: number, hi: number, spacing: number): number[] {
  const n = gridCount(hi - lo, spacing);
  const out: number[] = new Array(n);
  for (let i = 0; i < n; i++)
    out[i] = n > 1 ? lo + (i / (n - 1)) * (hi - lo) : 0.5 * (lo + hi);
  return out;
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

/** The largest extent of a bbox (max over the three axes) — the one size that
 *  everything camera/clip/grid is scaled off (a single metre length). */
export function bboxMaxDim(bbox: BBox): number {
  return Math.max(
    bbox.max[0]! - bbox.min[0]!,
    bbox.max[1]! - bbox.min[1]!,
    bbox.max[2]! - bbox.min[2]!,
  );
}

/** The object size the Viewer's metre-sized display elements were tuned for:
 *  the 42 m demo tower. `displayScale` normalises every element's tuned size
 *  against this, so the tower renders EXACTLY as before and every other object
 *  size scales the annotations proportionally (a 2 m sphere gets 1/21-sized
 *  force arrows / quiver heads / compass ring — nothing hardcoded to one
 *  object). */
export const REF_OBJECT_M = 42;

/** The object-relative display scale: the placed building's max dim /
 *  {@link REF_OBJECT_M} (1.0 at the tower). Every scene element that carries a
 *  metre-sized part (force arrows, quiver arrow length, the wind compass ring,
 *  the plane-handle tip, the probe marker, the streamline seed spacing +
 *  integration step) multiplies its tuned size by this. Degenerate / empty
 *  bbox (max dim ≤ 0 or non-finite) → 1 (the tuned default). */
export function displayScale(bbox: BBox): number {
  const m = bboxMaxDim(bbox);
  return m > 0 && Number.isFinite(m) ? m / REF_OBJECT_M : 1;
}

/** The distance from `center` to the `domain` face the wind enters through: the
 *  ray from `center` along −`dir` exits the axis-aligned box at the nearest
 *  face — min over axes with `dir[a] ≠ 0` of (center[a] − face[a]) / |dir[a]|,
 *  where the face is the min face when the wind blows toward +a (upwind is −a)
 *  and the max face otherwise. The Setup preview uses this to place the wind
 *  arrow's tail just outside the upwind face of a (possibly non-square) domain. */
export function upwindReach(domain: BBox, center: Vec3, dir: Vec3): number {
  let reach = Infinity;
  for (let a = 0; a < 3; a++) {
    const da = dir[a]!;
    if (Math.abs(da) < 1e-12) continue; // no motion on this axis → no face here
    const face = da > 0 ? domain.min[a]! : domain.max[a]!;
    const dist = da > 0 ? center[a]! - face : face - center[a]!;
    reach = Math.min(reach, dist / Math.abs(da));
  }
  return reach;
}

/** The freestream wind arrow's placement, sized off the OBJECT (not the
 *  domain): the arrow's LENGTH is `reach + 0.6·maxDim` (it grows with the
 *  object, so a km-scale upload doesn't get a toy arrow and a mm-scale model
 *  doesn't get a wall-sized one), and its TAIL sits `reach + 0.5·maxDim +
 *  length` upstream of `center` — i.e. the HEAD stops a `0.5·maxDim` gap
 *  UPWIND of the upwind face ({@link upwindReach}), never inside or touching
 *  the object. This is the ONE placement rule shared by the Setup preview
 *  (ui/preview.ts) and the Viewer's wind indicator (main.ts →
 *  viewer/windIndicator.ts) so the two can't drift. Returns the tail's
 *  upstream distance (feed it to `arrowSpec`) + the length. */
export function windArrowSpec(
  placed: BBox,
  center: Vec3,
  dir: Vec3
): { upstream: number; length: number } {
  const reach = upwindReach(placed, center, dir);
  const maxDim = bboxMaxDim(placed);
  const length = reach + 0.6 * maxDim;
  return { upstream: reach + 0.5 * maxDim + length, length };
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

/** Strict box-interior test: true when `p` is strictly between the box faces on
 *  every axis (a point on the boundary counts as OUTSIDE — the complement of
 *  `inRegion`'s inclusivity). The building-solid test: a voxel/seed/point on the
 *  wall still sees fluid via trilinear sampling, so the interior must exclude
 *  the boundary. Shared by the streamline integrator, the quiver, and the
 *  arbitrary-plane quiver so the three solid drops can't drift apart. */
export function strictlyInside(p: Vec3, box: BBox): boolean {
  return (
    p[0]! > box.min[0]! && p[0]! < box.max[0]! &&
    p[1]! > box.min[1]! && p[1]! < box.max[1]! &&
    p[2]! > box.min[2]! && p[2]! < box.max[2]!
  );
}

/** Every region face the freestream enters through: for each axis where the
 *  flow has a component, the face the wind comes *from* (`d[axis] > 0` → the
 *  min face, else the max face). An axis-aligned wind (one nonzero component)
 *  gives exactly one face; a diagonal wind enters through one face per nonzero
 *  component (a 45° azimuth enters through both the −x and −y faces; an
 *  elevated wind adds the ground/top face). Phase 1.11 S2 used to seed only the
 *  single argmax|d| face — correct at φ = 0, but at an oblique wind (e.g.
 *  φ = 45°) the two horizontal components are equal, so seeding one face
 *  dropped the entire flow entering the other face ("half the streamlines").
 *  Seeding *all* inflow faces keeps the full volume populated. */
export function entryFaces(d: Vec3, region: BBox): Array<{ axis: 0 | 1 | 2; pos: number }> {
  const faces: Array<{ axis: 0 | 1 | 2; pos: number }> = [];
  for (const axis of [0, 1, 2] as const) {
    if (d[axis]! > 0) faces.push({ axis, pos: region.min[axis]! });
    else if (d[axis]! < 0) faces.push({ axis, pos: region.max[axis]! });
  }
  return faces;
}

/** Seed the 3D volume over the full flow-entry boundary: every face the
 *  freestream enters (`entryFaces`), each seeded with a constant-spacing grid
 *  across its two in-plane axes spanning the `region` (clipped to the domain).
 *  Every part of the domain's inflow cross-section gets seeds, so 3D mode has
 *  no empty corners and — unlike the old single argmax|d| face — an oblique
 *  wind (φ = 45°, or any elevated wind) is seeded on *all* its inflow faces, so
 *  no half of the flow is dropped. Faces meeting along a shared edge contribute
 *  a few duplicate seeds on that 1-D edge line (identical streamlines), which
 *  is invisible; the seed extent matches the quiver (Phase 1.11 S2). */
export function entryFaceSeeds(
  d: Vec3,
  bbox: BBox,
  grid: GridBox,
  spacing: number,
  region: BBox
): Vec3[] {
  const seeds: Vec3[] = [];
  for (const f of entryFaces(d, region)) {
    seeds.push(...axisSeedPlane(f.axis, bbox, grid, spacing, { position: f.pos, region }));
  }
  return seeds;
}

/** Seed grid on an axis-aligned plane at a constant coordinate on `axis`,
 *  spanning the other two axes over the building's projected extent (via the
 *  shared `growAxis` = the regionBox footprint), clipped to the domain extent.
 *  Axis 0 = constant x (YZ), 1 = constant y (XZ), 2 = constant z (XY).
 *  `opts.position` sets the held coordinate (the sweep); default = the bbox
 *  centre. `opts.region` (the ROI) makes the two in-plane axes span the
 *  region's extent (clipped to the domain) instead of the grown building
 *  footprint, so the seed grid covers exactly where the user is looking —
 *  matching the quiver. The plane modes (XY/YZ/XZ) and the 3D flow-entry face
 *  (via `entryFaceSeeds`) both ride on this. The seed **count** is derived
 *  per-axis from the span / `spacing` (gridCount): a rectangular grid at
 *  constant spacing, so a sub-spacing span keeps one seed at its midpoint. */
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

/** The in-plane extents of a `region` (ROI) box projected onto an arbitrary
 *  plane's basis `u`/`v`: the [uLo,uHi] × [vLo,vHi] rectangle the plane's
 *  footprint spans, measured RELATIVE to `point` (so the rectangle is centred
 *  on the anchor). The extreme u/v of a box under a linear map sit at its 8
 *  corners, so each corner is projected and the min/max taken. Shared by the
 *  arbitrary-plane seeder and the drag-handle quad so the seed footprint and the
 *  drawn plane agree by construction. */
export function planeExtent(
  point: Vec3,
  u: Vec3,
  v: Vec3,
  region: BBox
): { uLo: number; uHi: number; vLo: number; vHi: number } {
  const dot = (a: Vec3, b: Vec3): number => a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]!;
  let uLo = Infinity,
    uHi = -Infinity,
    vLo = Infinity,
    vHi = -Infinity;
  const pu0 = dot(point, u),
    pv0 = dot(point, v);
  for (const mx of [region.min[0]!, region.max[0]!])
    for (const my of [region.min[1]!, region.max[1]!])
      for (const mz of [region.min[2]!, region.max[2]!]) {
        const c: Vec3 = [mx, my, mz];
        const pu = dot(c, u) - pu0;
        const pv = dot(c, v) - pv0;
        if (pu < uLo) uLo = pu;
        if (pu > uHi) uHi = pu;
        if (pv < vLo) vLo = pv;
        if (pv > vHi) vHi = pv;
      }
  return { uLo, uHi, vLo, vHi };
}

/** Seed grid on an ARBITRARY plane: `point` + a constant-spacing rectangular
 *  grid along the in-plane basis `u`/`v`, spanning the `region` (ROI)'s
 *  projection onto those axes (`planeExtent`). The per-axis count comes from
 *  `gridCount`, so the seed density stays seeds-per-metre exactly like
 *  `axisSeedPlane`. Generalizes `axisSeedPlane`'s region path to a slanted
 *  plane; the caller's `inRegion` seed filter + the integrator's region/domain
 *  stops drop any seed that falls outside the (axis-aligned) ROI in the normal
 *  direction. */
export function planeSeedGrid(
  point: Vec3,
  u: Vec3,
  v: Vec3,
  spacing: number,
  region: BBox
): Vec3[] {
  const { uLo, uHi, vLo, vHi } = planeExtent(point, u, v, region);
  const uPos = gridPositions(uLo, uHi, spacing);
  const vPos = gridPositions(vLo, vHi, spacing);
  const pts: Vec3[] = [];
  for (const pv of vPos)
    for (const pu of uPos)
      pts.push([
        point[0]! + pu * u[0]! + pv * v[0]!,
        point[1]! + pu * u[1]! + pv * v[1]!,
        point[2]! + pu * u[2]! + pv * v[2]!,
      ]);
  return pts;
}

/** The flow's noise/solid floor (m/s) for a result solved at freestream
 *  `uInf` — 1% of |U∞|, expressed RELATIVE to the flow instead of absolute.
 *  The flow renderers (the streamline integrator's `minSpeed`, the quiver's
 *  solid test, the particle stuck rule) used absolute defaults (0.1 / 0.15
 *  m/s) that were silently tuned for a ~10 m/s freestream: any result solved
 *  slower than that — e.g. a 0.001 m/s test run — read below the floor
 *  everywhere and drew ZERO lines/vectors. The 1e-9 guard keeps a degenerate
 *  U∞ = 0 from producing a zero floor; the truly-zero voxels (the solid
 *  interior sample_grid zeroes) still stop a line via the integrator's
 *  null-direction check, not this floor. At U∞ = 10 m/s this is exactly the
 *  old streamline default (0.1 m/s), so typical views are unchanged. */
export function flowMinSpeed(uInf: number): number {
  return Math.max(1e-9, 0.01 * Math.abs(uInf));
}

/** The distance (m) a freestream particle travels through `region` along the
 *  unit wind direction `dir` — the domain's extent projected onto the flow
 *  (Σ dim_i·|dir_i|): the path a freestream particle takes from one face of
 *  the box to the other, whatever the wind's angle. */
export function domainPath(region: BBox, dir: Vec3): number {
  return (
    (region.max[0]! - region.min[0]!) * Math.abs(dir[0]!) +
    (region.max[1]! - region.min[1]!) * Math.abs(dir[1]!) +
    (region.max[2]! - region.min[2]!) * Math.abs(dir[2]!)
  );
}

/** The particle-life band (SIM-seconds): the time a freestream particle takes
 *  to cross the WHOLE domain along the flow — `domainPath / uInf` — with a
 *  +0–25 % jitter tacked on so age-reseeded particles don't blink in unison.
 *  The lower bound IS the traverse time, so no particle is age-reseeded before
 *  it has had a full pass to make. `null` when there is no freestream
 *  (uInf ≈ 0) — callers keep the seam's default band.
 *
 * Particle `age` accumulates in SIM-seconds, and the Viewer's particle Speed
 * slider scales sim-seconds per real second (dt = realDt × speed), so the
 * REAL lifespan = traverse / speed — inversely proportional to the slider: at
 * any speed each particle lives exactly long enough to cross the whole domain
 * once (2026-11-15 fix for the 0.001 m/s @ 100× case: the old fixed 1.5–4
 * sim-s band re-seeded every particle after ~20 ms of real life there, before
 * any motion was visible). */
export function particleLifeBand(
  region: BBox,
  dir: Vec3,
  uInf: number
): [number, number] | null {
  if (!(uInf > 1e-9)) return null;
  const traverse = domainPath(region, dir) / uInf;
  return [traverse, 1.25 * traverse];
}

export interface StreamlineOpts {
  /** arc-length step in meters (default 0.5, per .claude/archive/PHASE-1-VIEWER.md) */
  step?: number;
  /** stop when |U| falls below this (m/s, default 0.1 — whole-flow callers
   *  pass `flowMinSpeed(uInf)` so slow-solved results still render) */
  minSpeed?: number;
  /** max RK2 steps (default 2000) */
  maxSteps?: number;
  /** building bbox (FOAM space), with a VELOCITY-AWARE stop (2026-11-06): a
   *  path point that would land strictly inside it is kept only if the field
   *  there reads |U| ≥ minSpeed — that is air passing through a HOLE in the
   *  object, and its solved flow is real data the viewer must show. A point
   *  at the noise floor (true solid interior — the grid zeroes voxels with no
   *  CFD cell — or the one-cell wall band, where trilinear sampling still
   *  blends in outside fluid) ends the line without being appended. The old
   *  purely-geometric stop clipped every line at the bbox face and erased the
   *  hole flow. */
  solid?: BBox;
  /** region (the ROI, FOAM space): a path point that would land outside it is
   *  not appended and integration stops — the streamline ends at the box edge.
   *  At the full-domain region this coincides with the sampleable-box stop. */
  region?: BBox;
  /** when set (a unit normal), the path is pinned to the plane with that
   *  normal: each integration step advances along the velocity's IN-PLANE
   *  components only (the normal component is zeroed, w −= (w·n)·n), so a cut
   *  plane shows a clean 2D slice for ANY wind direction — a wind-perpendicular
   *  cut's out-of-plane freestream simply has no in-plane motion and the line
   *  stays put. An axis-aligned plane is the special case normal = ±axis, so
   *  this one code path covers both the XY/YZ/XZ presets and an arbitrary
   *  (self-defined) plane. The recorded `speeds`/`dirs` still use the TRUE 3D
   *  field at each point, so the |U| colour and the emphasis fade stay
   *  physically correct (a head-on freestream point reads U∞ even though it is
   *  stationary in the plane). */
  planeNormal?: Vec3;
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
 *  maxSteps. With `planeNormal` set, the path is pinned to that plane (only the
 *  in-plane velocity components advance the point) — see
 *  StreamlineOpts.planeNormal. */
export function integrateStreamline(
  f: UniformField,
  seed: Vec3,
  opts: StreamlineOpts = {}
): Streamline {
  const step = opts.step ?? 0.5;
  const minSpeed = opts.minSpeed ?? 0.1;
  const maxSteps = opts.maxSteps ?? 2000;
  const solid = opts.solid;
  const inSolid = (q: Vec3): boolean => solid !== undefined && strictlyInside(q, solid);
  const region = opts.region;
  // stop when the next point leaves the region: the complement of the inclusive
  // inRegion test — the same box + bounds the quiver and the seed filter use.
  const outOfRegion = (q: Vec3): boolean => region !== undefined && !inRegion(q, region);
  const points: Vec3[] = [[seed[0], seed[1], seed[2]]];
  const speeds: number[] = [];
  const dirs: Vec3[] = [];
  const sp = (a: number[]) => Math.hypot(a[0]!, a[1]!, a[2]!);
  // Unit direction used to ADVANCE the path: the full velocity, or its in-plane
  // projection (normal component zeroed) when pinned to a plane, so a cut stays
  // a clean 2D slice for any wind direction. Null when the (in-plane) speed is
  // ~0 — a head-on freestream has no motion within the plane, so the line stays
  // put.
  const pin = opts.planeNormal;
  const advance = (vv: number[]): Vec3 | null => {
    const w = [vv[0]!, vv[1]!, vv[2]!];
    if (pin !== undefined) {
      // w -= (w·n)·n : drop the component along the plane normal.
      const d = w[0]! * pin[0]! + w[1]! * pin[1]! + w[2]! * pin[2]!;
      w[0] = w[0]! - d * pin[0]!;
      w[1] = w[1]! - d * pin[1]!;
      w[2] = w[2]! - d * pin[2]!;
    }
    const m = Math.hypot(w[0]!, w[1]!, w[2]!);
    return m > 1e-9 ? [w[0]! / m, w[1]! / m, w[2]! / m] : null;
  };
  let v = sampleField(f, seed);
  if (!v) return { points, speeds: [0], dirs: [[0, 0, 0]] };
  speeds.push(sp(v));
  dirs.push(normalize(v) ?? [0, 0, 0]);
  if (speeds[0]! < minSpeed) return { points, speeds, dirs };
  let p: Vec3 = [seed[0], seed[1], seed[2]];
  for (let s = 0; s < maxSteps; s++) {
    const v1 = advance(v);
    if (!v1) break;
    const mid = sampleField(f, [
      p[0]! + (step / 2) * v1[0]!,
      p[1]! + (step / 2) * v1[1]!,
      p[2]! + (step / 2) * v1[2]!,
    ]);
    if (!mid) break;
    const v2 = advance(mid);
    if (!v2) break;
    const p2: Vec3 = [
      p[0]! + step * v2[0]!,
      p[1]! + step * v2[1]!,
      p[2]! + step * v2[2]!,
    ];
    const v2s = sampleField(f, p2);
    if (!v2s) break;
    const s2 = sp(v2s);
    // The ROI edge always stops. Inside the object bbox the FIELD decides
    // (velocity-aware solid stop, 2026-11-06): a point reading real flow
    // (|U| ≥ minSpeed) is air passing through a HOLE in the object — keep it
    // and continue; a point at the noise floor (true solid interior, or the
    // one-cell wall band where trilinear sampling still blends in outside
    // fluid) ends the line WITHOUT appending, so no point is drawn inside the
    // building. The old purely-geometric stop here clipped every line at the
    // bbox face and erased the solved hole flow.
    if (outOfRegion(p2) || (inSolid(p2) && s2 < minSpeed)) break;
    points.push(p2);
    // TRUE 3D field at each point: |U| colour + emphasis fade stay correct even
    // on a wind-perpendicular cut (where the path is stationary but |U| is U∞).
    speeds.push(s2);
    dirs.push(normalize(v2s) ?? [0, 0, 0]);
    if (s2 < minSpeed) break;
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
