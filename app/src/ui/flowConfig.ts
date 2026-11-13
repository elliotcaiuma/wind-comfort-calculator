// Pure flow-visualization config (Phase 1.6 F.1): the plane the streamlines /
// vectors live on, their density, and the vector arrow size. Mirrors
// `displayConfig.ts` — pure state + converters so the mappings are unit-testable
// under vitest's node env; the DOM layer (controls.ts) reads/writes it.
//
// The plane *geometry* (which axis is held, the region of interest, the snapped
// voxel layer) lives in ./flowPlane — `FlowPlane` aliases its `PlaneKind` and
// `planeToAxis` is re-exported from there.

import type { PlaneKind } from "./flowPlane";
import type { Vec3 } from "../viewer/geometry";

export type FlowPlane = PlaneKind;

export interface FlowChange {
  /** which plane the flow lives on: "3d" = full volume, "xy/yz/xz" = an
   *  axis-aligned plane, "custom" = a self-defined plane (normal + offset). */
  plane: FlowPlane;
  /** normalized density 0..1 (maps to streamline seed spacing / quiver step /
   *  contour grid step). FLOW-ONLY — the particle field has its own
   *  `particleDensity`. */
  density: number;
  /** arrow length scale for the vector quiver (dimensionless). */
  vectorScale: number;
  /** the held coordinate of the plane, world metres along the plane's normal
   *  axis (the sweep). Ignored for "3d" and "custom". A placeholder here — the
   *  DOM slider is rescaled to the case's real domain (and defaulted to the
   *  building centre) by controls.setPlaneDomain on load / plane change. */
  position: number;
  /** Streamline path on a cut plane: `true` = PINNED to the plane (the held axis
   *  is zeroed so the path stays a clean 2D slice — the default); `false` = FREE
   *  (integrate the full 3D velocity, so only the seed sits on the plane and the
   *  path may cross out of it). Ignored for "3d" and for the vector quiver. */
  pinToPlane: boolean;
  /** the self-defined plane's UNIT normal (FOAM coords); used only when
   *  `plane === "custom"`. */
  normal: Vec3;
  /** the self-defined plane's signed offset from the building centre along
   *  `normal` (metres) — the plane sits at `centre + offset·normal`. Used only
   *  when `plane === "custom"`. */
  offset: number;
  /** Texture the active flow plane by |U| as a scalar color map (Phase 6 C3) —
   *  a semi-transparent vertex-colored quad grid on the SAME physical plane the
   *  flow draws (custom plane, or the preset's snapped voxel layer), colored by
   *  the speed LUT. Independent + additive (coexists with the mode), inert for
   *  "3d" (no plane to contour). */
  contour: boolean;
  /** Trace Lagrangian particles advected through the velocity field (Phase 6
   *  C4) — a THREE.Points of dust carried through the corner jets + wake,
   *  colored by the speed LUT and emphasized against the freestream like the
   *  streamlines. A volume effect (no plane needed, so unlike the contour it is
   *  NOT gated on "3d"), coexisting with the mode + contour. Off by default. */
  particles: boolean;
  /** Particle dot size in screen pixels (sizeAttenuation off → constant screen
   *  size). PARTICLE-ONLY — independent of the flow's density / vector rows. */
  particleSize: number;
  /** Particle advection time-scale: a multiplier on clamped real elapsed time
   *  (1 = physical real time — a freestream particle crosses the domain at the
   *  real wind speed; 0 = frozen in place). PARTICLE-ONLY. */
  particleSpeed: number;
  /** Normalized particle density 0..1 → the dust count (particleCount).
   *  PARTICLE-ONLY — the flow's `density` no longer sizes the particle field. */
  particleDensity: number;
}

/** The defaults the viewer opens with. Density 0.4 (≈ 11 m seed spacing /
 *  step=7 quiver) — a touch sparser than the old 0.5 so the freestream stays airy; the
 *  emphasis fade already hides the far field, so less combing reads cleaner.
 *  `position` is a placeholder (0) until setPlaneDomain rescales the slider; the
 *  self-defined `normal`/`offset` default to a vertical YZ plane through the
 *  building centre (see `customPlane`) and are inert until `plane === "custom"`. */
export function defaultFlow(): FlowChange {
  return {
    plane: "3d",
    density: 0.4,
    vectorScale: 1.0,
    position: 0,
    pinToPlane: true,
    contour: false,
    particles: false,
    particleSize: 2, // px — the C4 default point size
    particleSpeed: 1, // × real time — physical speed by default
    particleDensity: 0.4, // → 1360 particles (the C4 default at flow density 0.4)
    ...customPlane(),
  };
}

/** The default self-defined plane: a vertical YZ plane (normal +x) through the
 *  building centre — what the "Custom" choice initializes to. */
export function customPlane(): { normal: Vec3; offset: number } {
  return { normal: [1, 0, 0], offset: 0 };
}

/** Streamline seed **spacing** (metres between neighbouring seeds) from the
 *  normalized density: 16 m at 0 (sparse) → 4 m at 1 (dense) — the tower-tuned
 *  values — multiplied by `scale` (the object-relative display scale from
 *  geometry.ts `displayScale`, 1.0 at the 42 m tower) so a small object gets
 *  small spacing (seeds-per-object-width stay constant) and a big one gets
 *  large. A *physical* spacing — not a fixed count — so narrowing the ROI keeps
 *  the same seeds-per-metre and simply drops seeds from the smaller region
 *  (Phase 1.11 S1: density must be invariant under an ROI change). The seed
 *  *count* is derived per-axis from the region's in-plane extent / spacing in
 *  geometry.ts. */
export function seedSpacing(density: number, scale = 1): number {
  return (16 - 12 * density) * scale;
}

/** Quiver subsample step from the normalized density: 10 at 0 → 2 at 1 (more
 *  dense = smaller step). */
export function quiverStep(density: number): number {
  return Math.max(2, Math.round(10 - density * 8));
}

/** Particle dust count from the normalized particle density: 800 at 0 → 2200 at
 *  1 — a range that reads as fine dust without overloading the point shader.
 *  The ONE place the count is derived, so the slider and the field can't
 *  disagree. */
export function particleCount(density: number): number {
  return Math.round(800 + density * 1400);
}

// `planeToAxis` / `planePositionLabel` moved to ./flowPlane (the flow-plane
// seam); re-exported here so existing imports (main.ts, controls.ts,
// flowConfig.test.ts) are unchanged.
export { planeToAxis, planePositionLabel } from "./flowPlane";
