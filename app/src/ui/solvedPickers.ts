// The Viewer top-bar quick-scrub for a LIVE-SOLVED object — the solved-mode
// counterpart of the baked case picker. Three `.seg` chip groups (Speed / φ /
// θ), one chip per distinct SOLVED value, the on-screen value's chip
// highlighted. Clicking a chip applies that one axis, keeps the others where
// still solved, else cascades down (speed → az → el — the pure `resolveScrub`
// in ui/galleryCard.ts) and loads the resulting job's field immediately (no
// View button). The values come from the same pure cascade the gallery hover
// panel uses (`solvedVariations` + speedsOf/azimuthsOf/elevationsOf), so the
// three can't drift. The θ/φ display conversion (label = θ = 90 − el, value =
// el) mirrors ui/gallery.ts. Thin DOM over the pure seam — fact-checked on
// :5174. (Upgraded from the 2026-11-06 `<select>` pickers — SOLVING-REQ §19a —
// to quick-scrub chips for the discrete solved set, Phase 6 C8.)
import { thetaDeg } from "../data/cases";
import {
  azimuthsOf,
  elevationsOf,
  resolveScrub,
  resolveVariation,
  speedsOf,
  type CaseVariation,
} from "./galleryCard";
import { makeSegGroup } from "./row";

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

/** Fill `host` with the Speed / φ / θ quick-scrub chip groups over
 *  `variations`. No variations → host is emptied and left empty (a solved
 *  object with no loadable result). `currentKey` seeds the highlighted chip so
 *  the groups reflect the field on screen. Each group is a labelled `.seg`
 *  (the UI-GUIDE §3a segmented primitive): one chip per solved value, the
 *  on-screen value's chip `.active`. Clicking a chip applies that one axis and
 *  reloads — the other two axes are kept where still solved, else cascaded
 *  (the pure `resolveScrub`). */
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

  // one labelled chip group per quantity; all three are rebuilt on every pick
  // (a new speed narrows the φ + θ sets, so the simplest correct rebuild is to
  // redraw all three)
  const speedHost = document.createElement("span");
  const phiHost = document.createElement("span");
  const thetaHost = document.createElement("span");
  speedHost.className = "obj-scrub";
  phiHost.className = "obj-scrub";
  thetaHost.className = "obj-scrub";
  host.append(speedHost, phiHost, thetaHost);

  function buildChips(
    group: HTMLElement,
    label: string,
    values: number[],
    fmt: (v: number) => string,
    active: number,
    onPick: (v: number) => void
  ): void {
    group.replaceChildren();
    const lab = document.createElement("label");
    lab.textContent = label;
    const { seg, btns } = makeSegGroup(
      values.map((v) => [String(v), fmt(v)] as [string, string]),
      (k) => onPick(Number(k))
    );
    btns.get(String(active))?.classList.add("active");
    group.append(lab, seg);
  }

  function render(): void {
    buildChips(speedHost, "Speed", speedsOf(variations), (s) => `${s}`, speed, (v) =>
      pick({ speed: v })
    );
    buildChips(phiHost, "φ", azimuthsOf(variations, speed), (a) => `${a}°`, az, (v) =>
      pick({ az: v })
    );
    // θ chip: value = el (data), label = θ = 90 − el (display)
    buildChips(
      thetaHost,
      "θ",
      elevationsOf(variations, speed, az),
      (e) => `${thetaDeg(e)}°`,
      el,
      (v) => pick({ el: v })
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

  render();
}
