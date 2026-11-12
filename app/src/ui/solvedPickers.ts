// The Viewer top-bar quick-scrub for a LIVE-SOLVED object — the solved-mode
// counterpart of the baked case picker. Three labelled `<select>`s (Speed / φ /
// θ), one option per distinct SOLVED value, built on the SAME labelled-select
// shape the solved-mode Object dropdown uses (the shared `<select>` skin —
// chips were tried in C8 and replaced at the user's request, 2026-11-12).
// Changing a select applies that one axis, keeps the others where still solved,
// else cascades down (speed → az → el — the pure `resolveScrub` in
// ui/galleryCard.ts) and loads the resulting job's field immediately (no View
// button). The values come from the same pure cascade the gallery hover panel
// uses (`solvedVariations` + speedsOf/azimuthsOf/elevationsOf), so the three
// can't drift. The θ/φ display conversion (label = θ = 90 − el, value = el)
// mirrors ui/gallery.ts. Thin DOM over the pure seam — fact-checked on :5174.
import { thetaDeg } from "../data/cases";
import {
  azimuthsOf,
  elevationsOf,
  resolveScrub,
  resolveVariation,
  speedsOf,
  type CaseVariation,
} from "./galleryCard";

export interface SolvedPickersCallbacks {
  /** A solved combo was picked — load that job's field (key = its resultKey). */
  onPick: (key: string) => void;
}

/** Append a labelled `<select>` (label then select) to `host` and return the
 *  bare select — the shared shape of the solved-mode pickers AND the Viewer's
 *  solved-mode object dropdown, so the two can't drift (UI-GUIDE §7's one
 *  shared `<select>` skin). */
export function makeLabelledSelect(host: HTMLElement, label: string): HTMLSelectElement {
  const lab = document.createElement("label");
  lab.textContent = label;
  const s = document.createElement("select");
  host.append(lab, s);
  return s;
}

/** Replace `s`'s options with `entries` (value, label, optional title) and
 *  select `current` — the shared option-fill both picker groups use. */
export function fillSelect(
  s: HTMLSelectElement,
  entries: [string, string, string?][],
  current: string
): void {
  s.replaceChildren();
  for (const [value, label, title] of entries) {
    const o = document.createElement("option");
    o.value = value;
    o.textContent = label;
    if (title !== undefined) o.title = title;
    s.appendChild(o);
  }
  s.value = current;
}

/** Fill `host` with the Speed / φ / θ `<select>` dropdowns over `variations` —
 *  the same labelled-select shape the solved-mode Object dropdown uses. No
 *  variations → host is emptied and left empty (a solved object with no
 *  loadable result). `currentKey` seeds the selected options so the dropdowns
 *  reflect the field on screen. Changing a dropdown applies that one axis and
 *  reloads — the other two axes are kept where still solved, else cascaded (the
 *  pure `resolveScrub`); all three dropdowns are re-filled on every pick (a new
 *  speed narrows the φ + θ sets). */
export function makeSolvedPickers(
  host: HTMLElement,
  variations: CaseVariation[],
  currentKey: string | null,
  cbs: SolvedPickersCallbacks
): void {
  host.replaceChildren();
  if (variations.length === 0) return;

  // seed the active combo from the field currently on screen (fall back to the
  // cascade's firsts when the key isn't in the set — e.g. a keyless object)
  const onScreen = variations.find((v) => v.key === currentKey) ?? null;
  const seed = resolveScrub(
    variations,
    { speed: onScreen?.speed ?? 0, az: onScreen?.az ?? 0, el: onScreen?.el ?? 0 },
    {}
  )!;
  let speed = seed.speed;
  let az = seed.az;
  let el = seed.el;

  const speedSel = makeLabelledSelect(host, "Speed");
  const phiSel = makeLabelledSelect(host, "φ");
  const thetaSel = makeLabelledSelect(host, "θ");

  function render(): void {
    fillSelect(
      speedSel,
      speedsOf(variations).map((s) => [String(s), `${s}`]),
      String(speed)
    );
    fillSelect(
      phiSel,
      azimuthsOf(variations, speed).map((a) => [String(a), `${a}°`]),
      String(az)
    );
    // θ option: value = el (data), label = θ = 90 − el (display)
    fillSelect(
      thetaSel,
      elevationsOf(variations, speed, az).map((e) => [String(e), `${thetaDeg(e)}°`]),
      String(el)
    );
  }

  function pick(next: { speed?: number; az?: number; el?: number }): void {
    const r = resolveScrub(variations, { speed, az, el }, next);
    if (!r) return;
    speed = r.speed;
    az = r.az;
    el = r.el;
    render();
    const v = resolveVariation(variations, speed, az, el);
    // immediate-load, but never reload the field that is already on screen
    if (v && v.key !== currentKey) cbs.onPick(v.key);
  }

  speedSel.addEventListener("change", () => pick({ speed: Number(speedSel.value) }));
  phiSel.addEventListener("change", () => pick({ az: Number(phiSel.value) }));
  thetaSel.addEventListener("change", () => pick({ el: Number(thetaSel.value) }));

  render();
}
