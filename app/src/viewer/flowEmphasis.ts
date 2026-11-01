// Flow-emphasis policy: how strongly to draw a single flow point.
//
// The physical story is "show the flow where the building disturbs it, not where
// it is just uniform freestream." An undisturbed freestream point has |U| ≈ U∞
// AND points along the wind. Near the building (acceleration over the roof/cor-
// ners, deflection around the sides) or in the wake (slowdown, recirculation) it
// departs from that in speed and/or direction. The weight ramps from a faint
// floor (freestream) up to full (disturbed), so the long parallel freestream
// tails and the far arrow field fade to a whisper while the separation + wake
// near the building read at full strength.
//
// Pure: node-unit-testable (the three.js renderers are the thin layer that bakes
// this weight into a vertex colour).

/** A single smoothstep, clamped to [0,1]. */
function smoothstep(a: number, b: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

export interface EmphasisOpts {
  /** deviation below this reads as "undisturbed" → weight = min. */
  lo?: number;
  /** deviation at/above this reads as "fully disturbed" → weight = 1. */
  hi?: number;
  /** faint floor so nothing is fully invisible (a whisper of context). */
  min?: number;
}

/**
 * Draw weight in [min, 1] for a flow point.
 * @param speed   |U| (m/s) at the point
 * @param uInf    freestream speed (m/s)
 * @param align   dot of the unit local velocity with the unit freestream
 *                direction, clamped to [-1, 1] (1 = exactly along the wind)
 *
 * The "deviation from undisturbed flow" is `max(|1 − speed/uInf|, 1 − align)`:
 * it is 0 in the freestream (right speed, right direction) and grows as the flow
 * is accelerated/slowed or deflected. A smoothstep maps that deviation to a
 * weight, so a small ramp hides the freestream and a steep ramp lights up the
 * disturbed region.
 */
export function flowEmphasis(
  speed: number,
  uInf: number,
  align: number,
  opts: EmphasisOpts = {}
): number {
  const lo = opts.lo ?? 0.12;
  const hi = opts.hi ?? 0.45;
  const min = opts.min ?? 0.1;
  const ratio = uInf > 0 ? speed / uInf : 1;
  const dev = Math.max(Math.abs(1 - ratio), 1 - align);
  return min + (1 - min) * smoothstep(lo, hi, dev);
}
