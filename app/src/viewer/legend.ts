// Legend / colorbar (Phase 1.5 A.2). The color MATH is pure and lives in
// colorScale.ts (tested under node). This module adds the pure "which scale for
// the active display mode?" mapping (scaleForMode — testable under node) and a
// thin DOM colorbar overlay (createLegend / renderLegend, fact-checked on :5174).

import { rdbuLut, speedLut } from "./color";
import { buildColorScale, type ColorScale, type NormLut } from "./colorScale";

export type LegendMode = "speed" | "cp";

/** Pure: the color scale for the active display mode.
 *  - "speed": |U| from 0..vMax through the blue->red speed LUT
 *  - "cp":    Cp from -1..+1 through the RdBu diverging LUT (vMax unused) */
export function scaleForMode(mode: LegendMode, vMax: number): ColorScale {
  if (mode === "speed") {
    const norm: NormLut = (t) => speedLut(t * vMax, vMax);
    return buildColorScale({ norm, min: 0, max: vMax, unit: "m/s" });
  }
  const norm: NormLut = (t) => rdbuLut(-1 + t * 2);
  return buildColorScale({ norm, min: -1, max: 1, unit: "-" });
}

/** Create an empty legend node (positioned by CSS inside a positioned parent). */
export function createLegend(): HTMLDivElement {
  const el = document.createElement("div");
  el.className = "legend";
  return el;
}

/** (Re)render the colorbar for `scale` with `title`. Cheap to call on every
 *  mode change: it clears and repopulates the already-positioned node, so the
 *  bar stays put and no DOM is added/removed. */
export function renderLegend(el: HTMLDivElement, scale: ColorScale, title: string): void {
  el.className = "legend";
  el.replaceChildren();

  const titleEl = document.createElement("div");
  titleEl.className = "legend-title";
  titleEl.textContent = title;
  el.appendChild(titleEl);

  const bar = document.createElement("div");
  bar.className = "legend-bar";
  bar.style.background = scale.cssGradient; // "linear-gradient(to right, ...)"
  el.appendChild(bar);

  const ticks = document.createElement("div");
  ticks.className = "legend-ticks";
  const n = scale.tickValues.length;
  for (let i = 0; i < n; i++) {
    const s = document.createElement("span");
    s.className = "legend-tick";
    s.style.left = `${(n > 1 ? (i / (n - 1)) * 100 : 50).toFixed(2)}%`;
    s.textContent = scale.tickLabels[i] ?? "";
    ticks.appendChild(s);
  }
  el.appendChild(ticks);
}
