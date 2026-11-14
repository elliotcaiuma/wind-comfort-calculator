// The shared "value box" for a slider: a small always-on `<input type=number>`
// (styled like the point-inspector coordinate fields) that mirrors `slider.value`
// AND is typeable directly — type a number, Enter/blur commits, blank/garbage
// reverts. One helper for every value readout (flow Position, Density, Vector
// size, the ROI sliders), so "type a number" is a visible box everywhere, not a
// hidden double-click.
//
// The commit math (parse → clamp → snap-to-step) is PURE (`commitReadout`),
// node-unit-tested, and reads the slider's CURRENT min/max/step at commit time —
// so a later `scaleSlider`/`setDomain` rescale still clamps to the new domain
// even though the box itself is `step="any"`. The DOM wiring is thin
// (fact-checked on :5174 — node has no DOM).

/**
 * A free-typed number box's validity rule. A box with a `freeEntry` validates
 * an entry against its FLOOR only — no ceiling, no snap: the track's min/max
 * are where the thumb parks, not value limits, and a conforming typed value is
 * kept verbatim (the "any value" contract — typed 300 m/s on a 0.1–100 track
 * stores 300, not 100).
 */
export interface FreeEntry {
  /** The validity floor. */
  min: number;
  /**
   * STRICT floor: an entry is valid iff `x > min` (a Setup Speed — 0 m/s
   * divides the Cp normalisation, so a typed 0 must revert). Default
   * INCLUSIVE: valid iff `x >= min` (a Viewer particle speed — 0× = frozen is
   * a documented state, not an error). A non-conforming entry is rejected
   * (null → the box reverts to its current value), never clamped.
   */
  exclusive?: boolean;
}

/** Parse a typed value into the slider's value: trim, parse to a finite number,
 *  clamp to [min, max], snap to the step grid (relative to min, mirroring
 *  `<input type=range>`), and round off float noise. Returns null for a blank /
 *  non-numeric input (the caller keeps the current value).
 *
 *  `freeEntry` = the "any value" mode: a TYPED entry is validated by the
 *  floor rule only (see {@link FreeEntry}) and kept verbatim when it passes —
 *  above the slider's max the thumb parks at the far end, below the min at
 *  the near end, and the box keeps showing the exact typed number. A
 *  non-conforming / blank entry is INVALID (null → the caller reverts to the
 *  current value) rather than clamped. */
export function commitReadout(
  raw: string,
  min: number,
  max: number,
  step: number,
  opts: { freeEntry?: FreeEntry } = {}
): number | null {
  const t = raw.trim();
  if (t === "") return null;
  const x = Number(t);
  if (!Number.isFinite(x)) return null;
  const f = opts.freeEntry;
  if (f) {
    // The typed value IS the value — the track never limits it. The sole test
    // is the floor (strict or inclusive); a miss is null (revert), never a clamp.
    if (f.exclusive ? x <= f.min : x < f.min) return null;
    return Number(x.toFixed(6));
  }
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

// A log-scale value mapping for a range input whose RAW value is an integer
// position in [0, steps] but whose ACTUAL value spans [min, max]
// log-linearly (each step multiplies by a constant factor, not a fixed
// addend). Pure (node-tested).
//
// Needed when a control spans many orders of magnitude — the Workbench Scale
// slider's 0.001–1000 is exactly six decades. A LINEAR slider over that range
// parks a mm-scale object at the far left, where 1% of the track = ×10, so the
// thumb can't be dragged to a sane value (it sticks at 0.001 or jumps to 10);
// the mesh estimate + preview then appear "frozen" or to land at a wrong size.
// A log slider spaces every decade equally, so 0.001 → 0.01 → 0.1 → 1 → … → 1000
// each get an equal run of the track and the thumb reaches any of them.
export function logScaleMap(min: number, max: number, steps: number): {
  toValue: (raw: number) => number;
  toRaw: (value: number) => number;
} {
  const lmin = Math.log10(min);
  const lmax = Math.log10(max);
  const span = lmax - lmin;
  return {
    // raw position → value, clamped to the track so an off-range raw (e.g. a
    // browser reporting a slightly-out-of-bounds thumb) can't produce NaN/∞.
    toValue: (raw) => {
      const t = Math.min(1, Math.max(0, raw / steps));
      return 10 ** (lmin + t * span);
    },
    // value → nearest raw position, clamped to [min, max] first (a typed or
    // stale value outside the range snaps to the nearest endpoint).
    toRaw: (value) => {
      const v = Math.min(max, Math.max(min, value));
      const t = (Math.log10(v) - lmin) / span;
      return Math.round(t * steps);
    },
  };
}

export interface NumberBoxOpts {
  /** a unit suffix rendered after the box (e.g. `" m"`); none for unitless 0–1 values. */
  unit?: string;
  /** decimal places shown in the box (default 1); ignored when `format` is given. */
  decimals?: number;
  /** an explicit value formatter (overrides `decimals`) — e.g. adaptive decimals
   *  for a box that spans orders of magnitude (a log-scale value). */
  format?: (v: number) => string;
  // Log-scale support: when the slider's RAW value is a position (0..steps)
  // rather than the actual value, these map between the two. When absent the
  // slider's value IS the value (every linear slider — unchanged behaviour).
  /** raw position → actual value (default identity). */
  rawToValue?: (raw: number) => number;
  /** actual value → raw position (default identity). */
  valueToRaw?: (value: number) => number;
  /** the actual value range a typed entry is clamped to (default the slider's
   *  own min/max, read at commit time so a rescaled slider still clamps). */
  valueMin?: number;
  valueMax?: number;
  /** the step grid a typed entry snaps to; `0` = clamp only, no snap (a log
   *  value spans orders of magnitude, so a linear step grid is meaningless). */
  valueStep?: number;
  /** "any value" free-typing: the entry is validated by the floor rule only
   *  (see {@link FreeEntry}) and kept verbatim — it may sit above `valueMax`
   *  or below `valueMin` (the track keeps its limits; the thumb just parks at
   *  the nearest end); a non-conforming entry reverts to the current value
   *  (see `commitReadout`). The Workbench Speed box: any m/s > 0, track
   *  0.1–100 (`{ min: 0, exclusive: true }`); the Viewer particle Speed box:
   *  any × ≥ 0, track 0–10 (`{ min: 0 }` — 0 = frozen is valid). */
  freeEntry?: FreeEntry;
}

/** The handle `makeNumberBox` returns: the raw input plus the two writers that
 *  format through the box's own `decimals` / unit (no caller re-derives it). */
export interface NumberBox {
  /** the `<input>` itself (append / style / query it) */
  input: HTMLInputElement;
  /** format `v` with this box's `decimals` and write it, revealing the unit (no events) */
  set: (v: number) => void;
  /** clear the box and hide its unit (the "no domain yet" state) */
  blank: () => void;
  /** the box's AUTHORITATIVE current value: what was last displayed — a typed
   *  entry that exceeds the slider's range (a `freeEntry` box) stays exact here
   *  even though the thumb is parked at the track's end. null only before the
   *  box's initial `set`. */
  current: () => number | null;
}

/** Build an always-on number box for `slider`, appended to `slot` (before any
 *  unit suffix). Mirrors `slider.value` on `input`; typing + Enter/blur commits
 *  via the pure `commitReadout` (parse → clamp → snap to the slider's CURRENT
 *  step grid), writing `slider.value` + dispatching `input` so the existing
 *  listener re-renders, and reverts on a blank/garbage value. `step` is `"any"`
 *  so the browser does no grid math of its own — the slider's own (possibly
 *  rescaled) step is the source of truth at commit time. Returns a `NumberBox`
 *  handle so a caller refreshes the box via `set`/`blank` (formatting stays here,
 *  in the box's own `decimals`/unit) instead of writing the input value. */
export function makeNumberBox(
  slot: HTMLElement,
  slider: HTMLInputElement,
  opts: NumberBoxOpts = {}
): NumberBox {
  const { unit = "", decimals = 1 } = opts;
  // linear sliders: the slider's value IS the value; log sliders map the raw
  // position ↔ the actual value (identity defaults keep linear unchanged).
  const rawToValue = opts.rawToValue ?? ((r: number) => r);
  const valueToRaw = opts.valueToRaw ?? ((v: number) => v);
  // the box shows a fixed number of decimals (a fine step grid like 0.04037 m
  // would otherwise dump a 15-digit value into the box) — or an explicit
  // formatter for a value that spans orders of magnitude.
  const display = (raw: string): string =>
    opts.format ? opts.format(Number(raw)) : Number(raw).toFixed(decimals);
  const input = document.createElement("input");
  input.type = "number";
  input.step = "any";
  input.className = "display-val";
  input.title = "type a value to set it (Enter or click away)";

  // unit suffix, appended after the box; revealed/hidden by set/blank.
  const suffix = unit
    ? (() => {
        const u = document.createElement("span");
        u.className = "display-unit";
        u.textContent = unit;
        return u;
      })()
    : null;

  // The box's authoritative value: what was last displayed. A typed entry that
  // exceeds the slider's range (a `freeEntry` box) lands here exact, even though
  // the thumb parks at the track's end — listeners read it back via `current`
  // instead of re-deriving a clamped value from the thumb position.
  let current: number | null = null;

  // the two writers: format through this box's own decimals + reveal/hide the unit.
  // The slider's `input` (a drag) and every programmatic refresh go through `set`.
  const set = (v: number): void => {
    current = v;
    if (suffix) suffix.style.display = "";
    input.value = display(String(v));
  };
  const blank = (): void => {
    current = null;
    input.value = "";
    if (suffix) suffix.style.display = "none";
  };

  // True while the change handler re-dispatches the slider's `input` for a
  // committed entry — suppresses the box's own mirror (which would read the
  // CLAMPED thumb and clobber a typed value that sits past the track's end).
  let committing = false;

  // the box tracks the slider as it's dragged (kept in lockstep, never stale)
  slider.addEventListener("input", () => {
    if (committing) return;
    set(rawToValue(Number(slider.value)));
  });

  // Enter commits (a number input alone only commits on blur); blur then fires `change`.
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      input.blur();
    }
  });

  input.addEventListener("change", () => {
    // clamp to the value range + snap to the step grid at commit time — the
    // slider's CURRENT domain for linear sliders (so a later rescale still
    // clamps), the explicit value range for a log slider. `freeEntry`: an
    // entry past valueMax is kept verbatim; below the floor it's invalid
    // (revert) — see `commitReadout`.
    const val = commitReadout(
      input.value,
      opts.valueMin ?? Number(slider.min),
      opts.valueMax ?? Number(slider.max),
      opts.valueStep ?? Number(slider.step),
      opts.freeEntry ? { freeEntry: opts.freeEntry } : undefined
    );
    if (val != null) {
      set(val); // the box shows the EXACT typed value (may exceed the track)
      committing = true;
      slider.value = String(valueToRaw(val)); // the thumb clamps to its track
      slider.dispatchEvent(new Event("input")); // listeners commit `current` + re-render
      committing = false;
    } else {
      // blank / invalid → back to the box's last real value (NOT the clamped
      // thumb — for a freeEntry box at 100 m/s the thumb says 30, the value is 100)
      set(current ?? rawToValue(Number(slider.value)));
    }
  });

  slot.appendChild(input);
  if (suffix) slot.appendChild(suffix);
  set(rawToValue(Number(slider.value)));
  return { input, set, blank, current: () => current };
}
