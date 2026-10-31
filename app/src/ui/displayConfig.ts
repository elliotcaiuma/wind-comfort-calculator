// Pure display/overlay state for the Display dropdown (Phase 1.5 A.4). The UI
// layer reads this to decide which scene objects are visible; the functions are
// pure so the state transitions are unit-testable under vitest's node env.

export type FlowMode = "streamlines" | "vectors";

export interface DisplayState {
  /** which flow visualization is active */
  flow: FlowMode;
  /** whether the active flow visualization is shown at all */
  flowVisible: boolean;
  slice: boolean;
  forceArrows: boolean;
  windIndicator: boolean;
  groundPlane: boolean;
}

/** The boolean overlays toggleable in the Display dropdown. */
export type OverlayKey =
  | "slice"
  | "forceArrows"
  | "windIndicator"
  | "groundPlane";

/** The defaults the shipped S1–S8 viewer opens with. `slice` is on by default:
 *  S8 shipped with a slice visible on load, so the Display menu preserves that. */
export function defaultDisplayState(): DisplayState {
  return {
    flow: "streamlines",
    flowVisible: true,
    slice: true,
    forceArrows: true,
    windIndicator: true,
    groundPlane: true,
  };
}

/** Return a new state with the given boolean overlay flipped (immutable). */
export function toggleOverlay(s: DisplayState, k: OverlayKey): DisplayState {
  return { ...s, [k]: !s[k] };
}

/** Return a new state with the flow mode set (immutable). */
export function setFlow(s: DisplayState, mode: FlowMode): DisplayState {
  return { ...s, flow: mode };
}
