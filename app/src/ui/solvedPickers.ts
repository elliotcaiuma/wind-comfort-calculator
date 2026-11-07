// The Viewer top-bar pickers for a LIVE-SOLVED object — the solved-mode
// counterpart of the baked case picker. Three <select>s (Speed → φ → θ)
// cascade over the object's FINISHED solve results (its SolvedJobs, mapped to
// CaseVariation by the pure `solvedVariations` in ui/galleryCard.ts — the same
// pure cascade the gallery hover panel uses, so the two can't drift). Picking a
// combo loads that job's field immediately — the baked top-bar's behaviour, no
// View button. The θ/φ display conversion (label = θ = 90 − el, value = el)
// mirrors ui/gallery.ts. Thin DOM over the pure seam — fact-checked on :5174.
import { thetaDeg } from "../data/cases";
import {
  azimuthsOf,
  elevationsOf,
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

/** Fill `host` with the Speed/φ/θ cascade over `variations`. No variations →
 *  host is emptied and left empty (a solved object with no loadable result).
 *  `currentKey` seeds the pickers so they reflect the field on screen. */
export function makeSolvedPickers(
  host: HTMLElement,
  variations: CaseVariation[],
  currentKey: string | null,
  cbs: SolvedPickersCallbacks
): void {
  host.replaceChildren();
  if (variations.length === 0) return;

  const speedSel = makeLabelledSelect(host, "Speed");
  const phiSel = makeLabelledSelect(host, "φ");
  const thetaSel = makeLabelledSelect(host, "θ");

  // seed from the field currently on screen (fall back to the cascade's firsts)
  const cur = variations.find((v) => v.key === currentKey) ?? null;
  let speed = cur?.speed ?? 0;
  let az = cur?.az ?? 0;
  let el = cur?.el ?? 0;

  function populate(): void {
    const speeds = speedsOf(variations);
    speed = speeds.includes(speed) ? speed : (speeds[0] ?? 0);
    fillSelect(speedSel, speeds.map((s) => [String(s), `${s} m/s`]), String(speed));
    const azs = azimuthsOf(variations, speed);
    az = azs.includes(az) ? az : (azs[0] ?? 0);
    fillSelect(phiSel, azs.map((a) => [String(a), `${a}°`]), String(az));
    const els = elevationsOf(variations, speed, az);
    el = els.includes(el) ? el : (els[0] ?? 0);
    // θ select: value = el (data), label = θ = 90 − el (display)
    fillSelect(thetaSel, els.map((e) => [String(e), `${thetaDeg(e)}°`]), String(el));
  }

  const pick = (): void => {
    const v = resolveVariation(variations, speed, az, el);
    // immediate-load, but never reload the field that is already on screen
    if (v && v.key !== currentKey) cbs.onPick(v.key);
  };

  speedSel.addEventListener("change", () => {
    speed = Number(speedSel.value);
    populate();
    pick();
  });
  phiSel.addEventListener("change", () => {
    az = Number(phiSel.value);
    populate();
    pick();
  });
  thetaSel.addEventListener("change", () => {
    el = Number(thetaSel.value);
    populate();
    pick();
  });

  populate();
}
