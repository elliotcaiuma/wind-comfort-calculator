// Pure flow-visualization config (Phase 1.6 F.1): the plane the streamlines /
// vectors live on, their density, and the vector arrow size. Mirrors
// `displayConfig.ts` — pure state + converters so the mappings are unit-testable
// under vitest's node env; the DOM layer (controls.ts) reads/writes it.

export type FlowPlane = "3d" | "xy" | "yz" | "xz";

export interface FlowChange {
  /** which plane the flow lives on: "3d" = full volume, else an axis-aligned
   *  plane (xy = horizontal, yz/xz = vertical). */
  plane: FlowPlane;
  /** normalized density 0..1 (maps to streamline seed count / quiver step). */
  density: number;
  /** arrow length scale for the vector quiver (dimensionless). */
  vectorScale: number;
}

/** The defaults the viewer opens with. Density 0.4 (≈ n=10 seeds / step=7
 *  quiver) — a touch sparser than the old 0.5 so the freestream stays airy; the
 *  emphasis fade already hides the far field, so less combing reads cleaner. */
export function defaultFlow(): FlowChange {
  return { plane: "3d", density: 0.4, vectorScale: 1.0 };
}

/** Streamline seed count from the normalized density: 4 at 0 → 20 at 1. */
export function seedCount(density: number): number {
  return 4 + Math.round(density * 16);
}

/** Quiver subsample step from the normalized density: 10 at 0 → 2 at 1 (more
 *  dense = smaller step). */
export function quiverStep(density: number): number {
  return Math.max(2, Math.round(10 - density * 8));
}

/** The fixed axis of a plane, or null for full 3D. FOAM axes: xy = horizontal
 *  (constant z → axis 2), yz = constant x (axis 0), xz = constant y (axis 1). */
export function planeToAxis(p: FlowPlane): 0 | 1 | 2 | null {
  switch (p) {
    case "yz":
      return 0;
    case "xz":
      return 1;
    case "xy":
      return 2;
    default:
      return null;
  }
}
