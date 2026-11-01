// The shared "value readout" for a slider (Phase 1.10, ask 3): a `.display-val`
// span that mirrors `slider.value` (via `fmt`) AND is editable by double-click
// — type a number, Enter/blur commits, Esc cancels. One helper for every value
// readout (Position, Slice, Density, Vector size, Opacity, and the six ROI
// sliders), so "double-click a number and type it" is consistent across the UI.
//
// The commit math (parse → clamp → snap-to-step) is PURE (`commitReadout`),
// node-unit-tested. The DOM swap is thin (fact-checked on :5174 — node has no DOM).
// min/max/step are read from the slider's own attributes at edit time, so a
// later `scaleSlider` rescale still clamps correctly (the next edit uses the new
// domain).

/** Parse a typed readout value into the slider's value: trim, parse to a
 *  finite number, clamp to [min, max], snap to the step grid (relative to min,
 *  mirroring `<input type=range>`), and round off float noise. Returns null for
 *  a blank / non-numeric input (the caller keeps the current value). */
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

/** Build an editable readout span for `slider`, appended to `slot`. Mirrors
 *  `slider.value` on `input`; on **dblclick** swaps to a number `<input>`
 *  (pre-filled from `slider.value`, min/max/step from the slider). Enter/blur
 *  commit (via `commitReadout`, writing `slider.value` + dispatching `input` so
 *  the existing listener re-renders); Esc cancels. Returns the span so callers
 *  can still refresh/blank it after a programmatic value change. */
export function makeEditableReadout(
  slot: HTMLElement,
  slider: HTMLInputElement,
  fmt: (v: string) => string
): HTMLElement {
  const v = document.createElement("span");
  v.className = "display-val";
  v.title = "double-click to type a value";
  v.textContent = fmt(slider.value);
  slider.addEventListener("input", () => (v.textContent = fmt(slider.value)));
  v.addEventListener("dblclick", () => beginEdit(v, slider, fmt));
  slot.appendChild(v);
  return v;
}

function beginEdit(
  v: HTMLElement,
  slider: HTMLInputElement,
  fmt: (v: string) => string
): void {
  if (v.querySelector("input")) return; // already editing
  const input = document.createElement("input");
  input.type = "number";
  input.min = slider.min;
  input.max = slider.max;
  input.step = slider.step;
  // pre-fill from the slider's NUMERIC value, not the span text (which may be
  // blanked before a rescale), so editing before a setSliceDomain is safe.
  input.value = slider.value;
  v.replaceChildren(input);
  input.focus();
  input.select();

  let done = false;
  const finish = (commit: boolean): void => {
    if (done) return;
    done = true;
    if (commit) {
      const val = commitReadout(
        input.value,
        Number(slider.min),
        Number(slider.max),
        Number(slider.step)
      );
      if (val != null) {
        slider.value = String(val);
        slider.dispatchEvent(new Event("input"));
      }
    }
    // restore the span (a committed `input` event already refreshed it)
    v.textContent = fmt(slider.value);
  };
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      finish(true);
    } else if (e.key === "Escape") {
      finish(false);
    }
  });
  input.addEventListener("blur", () => finish(true));
}
