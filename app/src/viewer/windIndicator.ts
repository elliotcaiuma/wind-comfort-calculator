// Wind-direction indicator (Phase 1 S6): a freestream arrow upstream of the
// building pointing along the flow, plus a ground compass ring with 45° ticks
// and a marker at the current azimuth. All pure geometry is in FOAM
// coordinates (the single source of truth is `geometry.ts`); the three.js
// builder maps every point through `foamToThree`.
//
// Convention (geometry.ts): azimuth is the direction the wind blows TOWARD
// (0° = +x), elevation positive up; d = (cos(el)cos(az), cos(el)sin(az), sin(el)).
// Azimuth/elevation are the WIND frame — distinct from the camera/point polar
// frame's θ/φ. Full words here, no θ/φ (Phase 1.12 D4: two frames).

import * as THREE from "three";
import { flowDirection, foamToThree, type Vec3 } from "./geometry";

const ACCENT = 0x2a9df4; // flow accent (arrow + azimuth marker)
const RING = 0x55677a; // compass ring + ticks

/** Freestream arrow geometry in FOAM coordinates: the base sits `upstreamM`
 *  against the flow from `center`, and the arrow points along `d`. */
export function arrowSpec(
  d: Vec3,
  center: Vec3,
  upstreamM: number
): { base: Vec3; dir: Vec3 } {
  return {
    base: [
      center[0]! - upstreamM * d[0]!,
      center[1]! - upstreamM * d[1]!,
      center[2]! - upstreamM * d[2]!,
    ],
    dir: d,
  };
}

/** The 8 compass tick azimuths (deg) — the wind's TOWARD convention, 0 = +x. */
export function compassTicks(): number[] {
  return [0, 45, 90, 135, 180, 225, 270, 315];
}

/** A short radial compass tick (FOAM, on the ground z=0) at azimuth `azDeg`,
 *  from radius `rIn` to `rOut` around `center`. */
export function compassTick(
  azDeg: number,
  center: Vec3,
  rIn: number,
  rOut: number
): [Vec3, Vec3] {
  const a = (azDeg * Math.PI) / 180;
  const ux = Math.cos(a);
  const uy = Math.sin(a);
  const z = center[2]!;
  return [
    [center[0]! + rIn * ux, center[1]! + rIn * uy, z],
    [center[0]! + rOut * ux, center[1]! + rOut * uy, z],
  ];
}

/** The current-azimuth marker position (FOAM, on the ground z=0). */
export function azimuthMarker(
  azDeg: number,
  center: Vec3,
  r: number
): Vec3 {
  const a = (azDeg * Math.PI) / 180;
  return [center[0]! + r * Math.cos(a), center[1]! + r * Math.sin(a), center[2]!];
}

/** `n` points of a closed circle at radius `r` around `center` (FOAM, ground). */
export function ringPoints(center: Vec3, r: number, n: number): Vec3[] {
  const pts: Vec3[] = [];
  for (let i = 0; i < n; i++) {
    const a = (i / n) * 2 * Math.PI;
    pts.push([center[0]! + r * Math.cos(a), center[1]! + r * Math.sin(a), center[2]!]);
  }
  return pts;
}

/** The tower-tuned (42 m object) compass radii + marker size — each is
 *  multiplied by {@link WindIndicatorOpts.scale} in {@link buildWindIndicator}.
 */
export const COMPASS_M = {
  ring: 22, // outer radius
  tickInner: 19, // tick inner radius
  dot: 1.2, // azimuth-marker sphere radius
} as const;

export interface WindIndicatorOpts {
  /** arrow base offset against the flow, in m (default 30) */
  upstreamM?: number;
  /** arrow shaft+head length, in m (default 15) — the caller sizes both from
   *  the OBJECT via geometry.ts `windArrowSpec` (already object-relative). */
  arrowLengthM?: number;
  /** compass outer radius, in m (default COMPASS_M.ring, before scaling) */
  ringRadiusM?: number;
  /** compass tick inner radius, in m (default COMPASS_M.tickInner, before scaling) */
  tickInnerM?: number;
  /** the object-relative display scale (geometry.ts `displayScale`, 1 = the
   *  42 m tower the compass radii were tuned for): the ring, ticks and the
   *  azimuth dot multiply by it, so a small object gets a small compass
   *  instead of a ring 10× its size. */
  scale?: number;
}

/** Build the indicator as a THREE.Group. `center` is the building's bbox
 *  center (FOAM); the arrow sits at that height, the compass ring on the
 *  ground (z=0) under the building's x/y center. Repositions purely from
 *  the case's azimuth/elevation — static per case in Phase 1 (live controls = Phase 3). */
export function buildWindIndicator(
  azDeg: number,
  elDeg: number,
  center: Vec3,
  opts: WindIndicatorOpts = {}
): THREE.Group {
  const upstreamM = opts.upstreamM ?? 30;
  const arrowLen = opts.arrowLengthM ?? 15;
  const k = opts.scale ?? 1;
  const rOut = (opts.ringRadiusM ?? COMPASS_M.ring) * k;
  const rIn = (opts.tickInnerM ?? COMPASS_M.tickInner) * k;
  const d = flowDirection(azDeg, elDeg);
  const group = new THREE.Group();
  const t3 = (p: Vec3) => new THREE.Vector3(...foamToThree(p));

  // freestream arrow — head proportions match the Setup preview's arrow
  // (ui/preview.ts): 0.25× / 0.12× the length, so the two tabs read the same
  // at any object scale (the caller sizes `arrowLen` via geometry's
  // `windArrowSpec` — the shared object-scaled placement).
  const { base, dir } = arrowSpec(d, center, upstreamM);
  const arrow = new THREE.ArrowHelper(
    t3(dir).normalize(),
    t3(base),
    arrowLen,
    ACCENT,
    arrowLen * 0.25, // head length
    arrowLen * 0.12 // head width
  );
  group.add(arrow);

  // compass ring + ticks (ground under the building)
  const ringCenter: Vec3 = [center[0]!, center[1]!, 0];
  const ringGeo = new THREE.BufferGeometry().setFromPoints(
    ringPoints(ringCenter, rOut, 64).map(t3)
  );
  group.add(new THREE.LineLoop(ringGeo, new THREE.LineBasicMaterial({ color: RING })));

  const tickPts: THREE.Vector3[] = [];
  for (const az of compassTicks()) {
    const [a, b] = compassTick(az, ringCenter, rIn, rOut);
    tickPts.push(t3(a), t3(b));
  }
  const tickGeo = new THREE.BufferGeometry().setFromPoints(tickPts);
  group.add(new THREE.LineSegments(tickGeo, new THREE.LineBasicMaterial({ color: RING })));

  // current-azimuth marker: an accent tick (extended past the ring) + a dot
  const mk = azimuthMarker(azDeg, ringCenter, rOut);
  const mkInner = azimuthMarker(azDeg, ringCenter, rIn);
  const mkTick = new THREE.BufferGeometry().setFromPoints([t3(mkInner), t3(mk)]);
  group.add(
    new THREE.Line(mkTick, new THREE.LineBasicMaterial({ color: ACCENT, linewidth: 2 }))
  );
  const dotGeo = new THREE.SphereGeometry(COMPASS_M.dot * k, 12, 12);
  const dot = new THREE.Mesh(dotGeo, new THREE.MeshBasicMaterial({ color: ACCENT }));
  dot.position.copy(t3(mk));
  group.add(dot);

  return group;
}
