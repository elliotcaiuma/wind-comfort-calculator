// Region-of-interest control (Phase 1.10, ask 2): a "Region of interest" block
// in the metrics aside (between the coordinate control and the point inspector).
// Six sliders — X−/X+/Y−/Y+/Z−/Z+ — set how far the viewed box extends from the
// building centre along each side, each clamped to that side's domain extent.
// main.ts turns the six offsets into the ONE `BBox` both flow renderers honour,
// so narrowing the box narrows the arrow quiver AND the streamlines together.
//
// The box math is the pure, unit-tested seam in ui/flowPlane.ts (roiExtent /
// roiBox). This is the thin DOM layer (fact-checked on :5174 — node has no DOM).
// The block defaults OPEN: it is the control that fixes the reported "vectors
// too small" bug, so it should be visible, not buried.

import { roiExtent, roiFocusOffsets, type RoiOffsets } from "./flowPlane";
import { type BBox, type GridBox, type Vec3 } from "../viewer/geometry";
import { makeNumberBox } from "./editableValue";

/** the six per-side extent sliders (the focus/reset button keys are not sides). */
export type SideKey = "xNeg" | "xPos" | "yNeg" | "yPos" | "zNeg" | "zPos";

/** which ROI control fired (a side slider, the focus button, or Reset). */
export type RoiKey = SideKey | "focus" | "reset";

export interface RoiControls {
  /** the block's root element (appended to the aside once; renderMetricsPanel
   *  never touches it, so it survives case reloads) */
  el: HTMLElement;
  /** rescale all six sliders to the case's domain extents and set them to full
   *  (the reset behaviour) — called on every case load, BEFORE the flow rebuild.
   *  `bbox` (building) + `flowDir` (wind) enable the "shrink to object" preset;
   *  omit them (or pass null) and the focus button stays disabled. */
  setDomain(centre: Vec3, grid: GridBox, bbox?: BBox | null, flowDir?: Vec3 | null): void;
  /** the six slider values, in metres from the building centre (>= 0 each) */
  read(): RoiOffsets;
}

const ROWS: { key: SideKey; label: string; axis: 0 | 1 | 2; neg: boolean }[] = [
  { key: "xNeg", label: "X−", axis: 0, neg: true },
  { key: "xPos", label: "X+", axis: 0, neg: false },
  { key: "yNeg", label: "Y−", axis: 1, neg: true },
  { key: "yPos", label: "Y+", axis: 1, neg: false },
  { key: "zNeg", label: "Z−", axis: 2, neg: true },
  { key: "zPos", label: "Z+", axis: 2, neg: false },
];

export function buildRoiControls(
  container: HTMLElement,
  onRoi: (off: RoiOffsets, changed: RoiKey) => void
): RoiControls {
  const details = document.createElement("details");
  details.className = "roi-block";
  details.open = true;
  const summary = document.createElement("summary");
  summary.textContent = "Region of interest";
  details.appendChild(summary);

  const body = document.createElement("div");
  body.className = "roi-body";
  details.appendChild(body);

  const rows = ROWS.map((r) => {
    const row = document.createElement("div");
    row.className = "display-row roi-row";
    const lbl = document.createElement("span");
    lbl.className = "display-rowlabel";
    lbl.textContent = r.label;
    // 0–1 placeholder; setDomain rescales to the case's world metres before the
    // first draw (the same deferred-rescale pattern as the Position slider).
    const slider = document.createElement("input");
    slider.type = "range";
    slider.min = "0";
    slider.max = "1";
    slider.step = "1";
    slider.value = "0";
    slider.title = `region ${r.label} extent from the building centre (metres)`;
    row.append(lbl, slider);
    const box = makeNumberBox(row, slider, { unit: " m", decimals: 1 });
    body.appendChild(row);
    return { r, slider, box };
  });

  const get = (key: RoiKey) => rows.find((x) => x.r.key === key)!;

  const read = (): RoiOffsets => ({
    xNeg: Number(get("xNeg").slider.value),
    xPos: Number(get("xPos").slider.value),
    yNeg: Number(get("yNeg").slider.value),
    yPos: Number(get("yPos").slider.value),
    zNeg: Number(get("zNeg").slider.value),
    zPos: Number(get("zPos").slider.value),
  });

  for (const { r, slider } of rows)
    slider.addEventListener("input", () => onRoi(read(), r.key));

  // the "shrink to object" preset needs the building bbox + wind direction to
  // compute its per-side margins; main.ts supplies both on every case load.
  // (stored as focusBox/focusWind — distinct from setDomain's bbox/flowDir
  // params, which are the incoming values assigned here.)
  let focusBox: BBox | null = null;
  let focusWind: Vec3 | null = null;

  /** Whether the loaded case was solved WITHOUT a ground plane, from the
   *  placed building bbox alone: the solver seats a grounded object's BASE at
   *  z ≥ 0 (floatHeight) but CENTRES a free-air object's z-midpoint at the
   *  origin, so a base below z = 0 is exactly the free-air placement. */
  const freeAir = (box: BBox): boolean => box.min[2]! < 0;

  const reset = (): void => {
    for (const { slider, box } of rows) {
      slider.value = slider.max; // back to the full extent on that side
      box.set(Number(slider.value)); // refresh the box (no input event)
    }
    onRoi(read(), "reset");
  };

  // Set each side to the wind-aware "hug the building" margin (front / wake /
  // side / base — see roiFocusOffsets), clamped to the side's slider domain.
  const focus = (): void => {
    if (!focusBox || !focusWind) return;
    // a free-air case (base below z=0) gets the z-symmetric box (same margin
    // below the base as above the top); grounded keeps the bottom at the base
    const off = roiFocusOffsets(focusBox, focusWind, !freeAir(focusBox));
    for (const { r, slider, box } of rows) {
      const v = Math.min(off[r.key], Number(slider.max));
      slider.value = String(v);
      box.set(Number(slider.value));
    }
    onRoi(read(), "focus");
  };

  const resetBtn = document.createElement("button");
  resetBtn.type = "button";
  resetBtn.className = "roi-reset";
  resetBtn.textContent = "Reset to full domain";
  resetBtn.addEventListener("click", reset);

  const focusBtn = document.createElement("button");
  focusBtn.type = "button";
  focusBtn.className = "roi-focus";
  focusBtn.textContent = "Shrink to object";
  focusBtn.title =
    "hug the building: ~2× its size of clearance on the front/sides/top, the wake side open to the whole domain, down to the base (grounded) or z-symmetric top-to-bottom (free-air) — re-orients to the wind";
  focusBtn.addEventListener("click", focus);
  focusBtn.disabled = true; // enabled by setDomain once a case loads

  const buttons = document.createElement("div");
  buttons.className = "roi-buttons";
  buttons.append(focusBtn, resetBtn);
  body.appendChild(buttons);

  const setDomain = (
    centre: Vec3,
    grid: GridBox,
    bbox: BBox | null = null,
    flowDir: Vec3 | null = null
  ): void => {
    for (const { r, slider, box } of rows) {
      const e = roiExtent(centre, grid, r.axis);
      const max = r.neg ? e.negMax : e.posMax;
      slider.max = String(max);
      slider.step = String(e.step);
      slider.value = String(max); // full extent (the reset behaviour)
      box.set(Number(slider.value));
    }
    focusBox = bbox;
    focusWind = flowDir;
    focusBtn.disabled = !focusBox || !focusWind;
  };

  container.appendChild(details);
  return { el: details, setDomain, read };
}
