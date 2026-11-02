// The shared "value box" for a slider: a small always-on `<input type=number>`
// (styled like the point-inspector coordinate fields) that mirrors `slider.value`
// AND is typeable directly — type a number, Enter/blur commits, blank/garbage
// reverts. One helper for every value readout (flow Position, Density, Vector
// size, Slice Position/Opacity, and the six ROI sliders), so "type a number" is
// a visible, click-to-edit box everywhere, not a hidden double-click.
//
// The commit math (parse → clamp → snap-to-step) is PURE (`commitReadout`),
// node-unit-tested, and reads the slider's CURRENT min/max/step at commit time —
// so a later `scaleSlider`/`setDomain` rescale still clamps to the new domain
// even though the box itself is `step="any"`. The DOM wiring is thin
// (fact-checked on :5174 — node has no DOM).

/** Parse a typed value into the slider's value: trim, parse to a finite number,
 *  clamp to [min, max], snap to the step grid (relative to min, mirroring
 *  `<input type=range>`), and round off float noise. Returns null for a blank /
 *  non-numeric input (the caller keeps the current value). */
export function commitReadout(
  raw: string,
  min: number,
  max: number,
  step: number
): number | null {
  const t = raw.trim();
  if (t === "") return null;
  const x = Number(t);
  if (!Number.isFinite(x)) return null;
  const lo = Math.min(min, max);
  const hi = Math.max(min, max);
  const v = Math.min(hi, Math.max(lo, x));
  if (Number.isFinite(step) && step > 0) {
    // an off-grid ENDPOINT stays put (a range input allows value == max even
    // when it isn't min + k·step — true for a full-domain ROI whose building
    // centre sits at a half-voxel offset, so c−lo is 47.5 spacings, not 48).
    // Every interior value snaps to the grid.
    if (v === lo || v === hi) return Number(v.toFixed(stepPrecision(step)));
    const snapped = lo + Math.round((v - lo) / step) * step;
    return Number(Math.min(hi, Math.max(lo, snapped)).toFixed(stepPrecision(step)));
  }
  return Number(v.toFixed(stepPrecision(step)));
}

/** Decimal places of a positive `step` (from its string form), capped at 9 —
 *  used only to strip float noise (e.g. a 2.395833-spacing grid) after snapping. */
function stepPrecision(step: number): number {
  if (!(step > 0) || !Number.isFinite(step)) return 6;
  const s = String(step);
  const i = s.indexOf(".");
  if (i < 0) return 0;
  const exp = s.indexOf("e");
  const frac = exp < 0 ? s.length : exp;
  return Math.min(9, Math.max(0, frac - i - 1));
}

export interface NumberBoxOpts {
  /** a unit suffix rendered after the box (e.g. `" m"`); none for unitless 0–1 values. */
  unit?: string;
  /** decimal places shown in the box (defaults to 2, matching the 0–1 sliders). */
  decimals?: number;
}

/** Build an always-on number box for `slider`, appended to `slot` (before any
 *  unit suffix). Mirrors `slider.value` on `input`; typing + Enter/blur commits
 *  via `commitReadout` (writing `slider.value` + dispatching `input` so the
 *  existing listener re-renders) and reverts on a blank/garbage value. `step` is
 *  `"any"` so the browser does no grid math of its own — the slider's own
 *  (possibly rescaled) step is the source of truth at commit time. Returns the
 *  `<input>` so callers can refresh/blank its value after a programmatic change
 *  (e.g. `setPlaneDomain`). */
export function makeNumberBox(
  slot: HTMLElement,
  slider: HTMLInputElement,
  opts: NumberBoxOpts = {}
): HTMLInputElement {
  const { unit = "", decimals = 2 } = opts;
  // the box shows a fixed number of decimals (a fine step grid like 0.04037 m
  // would otherwise dump a 15-digit value into the box).
  const display = (raw: string): string => Number(raw).toFixed(decimals);
  const input = document.createElement("input");
  input.type = "number";
  input.step = "any";
  input.className = "display-val";
  input.title = "type a value";
  input.value = display(slider.value);

  slider.addEventListener("input", () => (input.value = display(slider.value)));
  input.addEventListener("change", () => {
    const val = commitReadout(
      input.value,
      Number(slider.min),
      Number(slider.max),
      Number(slider.step)
    );
    if (val != null) {
      slider.value = String(val);
      slider.dispatchEvent(new Event("input")); // mirror refreshes the box
    } else {
      input.value = display(slider.value); // revert to the slider's value
    }
  });
  // Enter commits (a number input alone only commits on blur); blur then fires `change`.
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      input.blur();
    }
  });

  slot.appendChild(input);
  if (unit) {
    const u = document.createElement("span");
    u.className = "display-unit";
    u.textContent = unit;
    slot.appendChild(u);
  }
  return input;
}
