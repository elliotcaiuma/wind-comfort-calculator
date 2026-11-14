// Top-bar controls (Phase 1.5 A.4): the case picker plus a "Display ▾" menu
// grouping the visual overlays (flow mode, slice, force arrows, wind indicator,
// ground plane) and the slice sub-controls. Pure DOM + displayConfig state; it
// emits events and main.ts applies them to the scene. The state transitions
// themselves are covered by displayConfig's unit tests; this module is the thin
// DOM layer (fact-checked on :5174).

import {
  caseMode,
  distinctValues,
  filterCases,
  findCaseFor,
  thetaDeg,
  type CaseEntry,
  type GroundFloatMode,
  type GroupedSelection,
} from "../data/cases";
import {
  defaultDisplayState,
  setFlow,
  toggleOverlay,
  type DisplayState,
  type FlowMode,
  type OverlayKey,
} from "./displayConfig";
import {
  customPlane,
  defaultFlow,
  planePositionLabel,
  planeToAxis,
  type FlowChange,
  type FlowPlane,
} from "./flowConfig";
import type { Vec3 } from "../viewer/geometry";
import { normalSpherical } from "../viewer/plane";
import { makeNumberBox, type NumberBox, type NumberBoxOpts } from "./editableValue";
import { makeLabelledRow } from "./row";

/** What changed when a display-state mutation is emitted. */
export type DisplayChange = OverlayKey | "flow" | "flowVisible";

/** Which flow sub-control fired — the DOM layer knows, so it tells main (the
 *  same discriminator idiom as `DisplayChange`); main only branches on "plane". */
export type FlowSubKey =
  | "plane"
  | "density"
  | "size"
  | "position"
  | "pin"
  | "equation"
  | "contour"
  | "particles"
  | "particleSize"
  | "particleSpeed"
  | "particleDensity";

export interface ControlsHandlers {
  onCaseSelect: (key: string) => void;
  /** a display-state overlay / flow-mode change */
  onDisplay: (state: DisplayState, changed: DisplayChange) => void;
  /** a flow sub-control changed; `changed` names which one fired */
  onFlow: (f: FlowChange, changed: FlowSubKey) => void;
  /** "Back to default view" — reset the camera to the geometry-driven default */
  onResetView: () => void;
}

export interface Controls {
  /** the current display state (live) */
  state: () => DisplayState;
  /** the current flow sub-control values (plane/density/vector size/particle
   *  size·speed·density; live) */
  flow: () => FlowChange;
  /** populate the grouped case selector (building/facade/speed/az/placement) */
  setCases: (cases: CaseEntry[]) => void;
  /** reflect the loaded case's selection in the grouped selector (no emit) */
  setCurrentCase: (sel: GroupedSelection) => void;
  /** enable/disable the force-arrows control for the loaded case */
  setForcesAvailable: (ok: boolean) => void;
  /** scale the flow-plane Position slider to the held axis's domain (value = centre).
   *  No-op from main.ts when the plane is "3d" (nothing to sweep). */
  setPlaneDomain: (min: number, max: number, step: number, value: number) => void;
  /** the building centre (FOAM) the self-defined plane's offset + equation `d`
   *  are measured from, plus the `d` slider's reach (`radius` = distance to the
   *  farthest domain corner) and step. Called on load; refreshes the equation
   *  readouts and rescales the `d` slider. */
  setPlaneCenter: (center: Vec3, radius: number, step: number) => void;
  /** mirror a drag-handle change into the self-defined plane state + the equation
   *  readouts (no emit — the handle already drove a rebuild). */
  setCustomPlane: (normal: Vec3, offset: number) => void;
  /** the Display `<details>` menu, built detached. main.ts relocates it into the
   *  right #metrics aside (above .metrics-body); it never sits in the top bar. */
  displayMenu: HTMLElement;
  /** mirror `s` into the DOM (call after an external state change) */
  sync: (s: DisplayState) => void;
}

const OVERLAYS: { key: OverlayKey; label: string }[] = [
  { key: "forceArrows", label: "Force arrows" },
  { key: "windIndicator", label: "Wind indicator" },
  { key: "groundPlane", label: "Ground plane" },
];

export function buildControls(
  container: HTMLElement | null,
  handlers: ControlsHandlers
): Controls {
  // no #controls: a no-op handle so callers needn't branch
  if (!container) {
    const s = defaultDisplayState();
    return {
      state: () => s,
      flow: () => defaultFlow(),
      setCases: () => {},
      setCurrentCase: () => {},
      setForcesAvailable: () => {},
      setPlaneDomain: () => {},
      setPlaneCenter: () => {},
      setCustomPlane: () => {},
      // never relocated (no top bar); main.ts guards against attaching it
      displayMenu: document.createElement("details"),
      sync: () => {},
    };
  }

  let state = defaultDisplayState();
  const emit = (changed: DisplayChange) => handlers.onDisplay(state, changed);

  // the self-defined ("custom") plane's live state: its unit normal + signed
  // offset from the building centre. readFlow emits it; the equation inputs (here)
  // and the drag handle (setCustomPlane from main.ts) both write it, so they stay
  // one source of truth. `planeCenter` is the FOAM centre the offset/`d` measure
  // from (set on load); null until a case loads, so the readouts stay blank.
  const cp = customPlane();
  let customNormal: Vec3 = [cp.normal[0]!, cp.normal[1]!, cp.normal[2]!];
  let customOffset = cp.offset;
  let planeCenter: Vec3 | null = null;
  // the d slider's reach (metres from centre) + step — placeholders until
  // setPlaneCenter rescales them to the case's domain (like the Position slider).
  let planeRadius = 50;
  let planeStep = 0.1;

  // ---- grouped case selector: building → facade → placement → speed → φ → θ ----
  // Each level lists only values that have a cached case for the levels above
  // it (data layer: filterCases + distinctValues), so the full selection always
  // resolves to a baked case. Changing a level clamps the levels below it to the
  // first available value, then resolves. PLACEMENT sits before speed/φ/θ so a
  // float case's selector only offers the wind-configurations that float case
  // actually has (the float isolation fix: a float object no longer drops back
  // to its ground sibling when the angle changes). Wind direction is shown in
  // spherical θ/φ (θ = polar from up, φ = azimuth); the option VALUES stay the
  // data-layer az/el (the cache-key contract), only the labels convert. Thin DOM
  // layer — fact-checked, not unit-tested (data primitives carry the tests).
  let cases: CaseEntry[] = [];
  const sel: GroupedSelection = {
    building: "",
    facade: "",
    speed: 0,
    az: 0,
    el: 0,
    mode: "ground",
  };
  // keep the current value if still offered, else the first option
  const firstOr = <T,>(arr: T[], cur: T): T =>
    arr.includes(cur) ? cur : (arr[0] as T);

  const mkSel = (title: string): HTMLSelectElement => {
    const s = document.createElement("select");
    s.title = title;
    container.appendChild(s);
    return s;
  };
  const bldgSel = mkSel("building");
  const facadeSel = mkSel("facade");
  const placeSel = mkSel("placement (ground / float)");
  const speedSel = mkSel("speed");
  const azSel = mkSel("φ (wind blows toward)");
  const elSel = mkSel("θ (polar angle from up, 90° = horizontal)");

  // option lists for the current parent selection, in dependency order
  const bldgs = () => distinctValues(cases, (c) => c.building);
  const facs = () =>
    distinctValues(filterCases(cases, { building: sel.building }), (c) => c.facade);
  const mdes = () =>
    distinctValues(
      filterCases(cases, { building: sel.building, facade: sel.facade }),
      (c) => caseMode(c)
    );
  const spds = () =>
    distinctValues(
      filterCases(cases, {
        building: sel.building,
        facade: sel.facade,
        mode: sel.mode,
      }),
      (c) => c.speed
    );
  const azs = () =>
    distinctValues(
      filterCases(cases, {
        building: sel.building,
        facade: sel.facade,
        mode: sel.mode,
        speed: sel.speed,
      }),
      (c) => c.az
    );
  const els = () =>
    distinctValues(
      filterCases(cases, {
        building: sel.building,
        facade: sel.facade,
        mode: sel.mode,
        speed: sel.speed,
        az: sel.az,
      }),
      (c) => c.el
    );

  function fill(el: HTMLSelectElement, entries: [string, string][], current: string): void {
    el.replaceChildren();
    for (const [value, label] of entries) {
      const o = document.createElement("option");
      o.value = value;
      o.textContent = label;
      el.appendChild(o);
    }
    el.value = current; // falls back to the first option if `current` is absent
  }

  // re-derive every level from the top, clamping the stored selection to what's
  // available (first valid option if the current value is no longer offered)
  function populate(): void {
    sel.building = firstOr(bldgs(), sel.building);
    fill(bldgSel, bldgs().map((b) => [b, b]), sel.building);
    sel.facade = firstOr(facs(), sel.facade);
    fill(facadeSel, facs().map((f) => [f, f]), sel.facade);
    sel.mode = firstOr(mdes(), sel.mode);
    fill(placeSel, mdes().map((m) => [m, m === "ground" ? "Ground" : "Float"]), sel.mode);
    sel.speed = firstOr(spds(), sel.speed);
    fill(speedSel, spds().map((s) => [String(s), `${s} m/s`]), String(sel.speed));
    sel.az = firstOr(azs(), sel.az);
    fill(azSel, azs().map((a) => [String(a), `${a}°`]), String(sel.az));
    sel.el = firstOr(els(), sel.el ?? 0);
    // the θ select's option VALUES are el (data) but its labels are θ = 90 − el
    // (display), so a horizontal case reads "θ 90°" while resolving to el = 0.
    fill(elSel, els().map((e) => [String(e), `${thetaDeg(e)}°`]), String(sel.el));
  }

  function resolve(): void {
    const c = findCaseFor(cases, sel);
    if (c) handlers.onCaseSelect(c.key);
  }

  const onLevelChange = (apply: () => void) => () => {
    apply();
    populate();
    resolve();
  };
  bldgSel.addEventListener("change", onLevelChange(() => (sel.building = bldgSel.value)));
  facadeSel.addEventListener("change", onLevelChange(() => (sel.facade = facadeSel.value)));
  placeSel.addEventListener("change", onLevelChange(() => (sel.mode = placeSel.value as GroundFloatMode)));
  speedSel.addEventListener("change", onLevelChange(() => (sel.speed = Number(speedSel.value))));
  azSel.addEventListener("change", onLevelChange(() => (sel.az = Number(azSel.value))));
  elSel.addEventListener("change", onLevelChange(() => (sel.el = Number(elSel.value))));

  // ---- Display menu ----
  // Built detached (returned as `displayMenu`, not appended to the top bar):
  // main.ts relocates it into the right #metrics aside, just above FORCES (between
  // the comfort badge and .metrics-body). It carries the `metrics-section` class
  // so it renders with the SAME collapsible UI as FORCES / FLOW / … (small-caps
  // header + default ▸ marker), not a custom toolbar button.
  const details = document.createElement("details");
  details.className = "metrics-section display-menu";
  const summary = document.createElement("summary");
  summary.textContent = "Display";
  details.appendChild(summary);
  const panel = document.createElement("div");
  panel.className = "display-panel";
  details.appendChild(panel);

  // --- layout helpers (parent defaults to the panel) ---
  const section = (title: string, parent: HTMLElement = panel): HTMLElement => {
    const h = document.createElement("div");
    h.className = "display-section";
    h.textContent = title;
    parent.appendChild(h);
    return h;
  };
  // a labelled row: build the shared `.display-row` (ui/row.ts) + append it to
  // `parent` (the display panel by default), returning the row + its control slot
  const labelledRow = (
    label: string,
    parent: HTMLElement = panel
  ): { row: HTMLElement; slot: HTMLElement } => {
    const { row, slot } = makeLabelledRow(label);
    parent.appendChild(row);
    return { row, slot };
  };
  const mkRange = (
    min: string,
    max: string,
    step: string,
    value: string,
    title: string
  ): HTMLInputElement => {
    const s = document.createElement("input");
    s.type = "range";
    s.min = min;
    s.max = max;
    s.step = step;
    s.value = value;
    s.title = title;
    return s;
  };
  // a live value box appended after `slider`; delegates to the shared
  // always-on number box (ui/editableValue.ts) so every value readout is a
  // visible, typeable box as well as a draggable slider. Returns the
  // `NumberBox` handle so callers can refresh/blank it after a programmatic
  // value change (e.g. setPlaneDomain) without re-deriving the formatting.
  const liveValue = (
    slot: HTMLElement,
    slider: HTMLInputElement,
    opts: NumberBoxOpts = {}
  ): NumberBox => makeNumberBox(slot, slider, opts);
  // a labelled row holding a range slider + its live value box (the
  // Density/Vector/Position shape). Returns the box handle so a caller can
  // refresh it after a programmatic value change.
  const liveSliderRow = (
    label: string,
    slider: HTMLInputElement,
    opts: NumberBoxOpts = {},
    parent: HTMLElement = panel
  ): NumberBox => {
    const { slot } = labelledRow(label, parent);
    slot.appendChild(slider);
    return liveValue(slot, slider, opts);
  };

  // ── FLOW ──
  const dfl = defaultFlow();
  // streamline pin/free on a cut plane (the active `.seg-btn` is the source of
  // truth; this mirrors it for readFlow). Default = pinned (clean 2D slice).
  let flowPin = dfl.pinToPlane;
  // scalar-contour plane (C3) — the active `.tgl` button is the source of truth;
  // this mirrors it for readFlow. Default off (the streamlines/vectors view is
  // unchanged until the user opts in). Inert for "3d" (no plane to contour).
  let flowContour = dfl.contour;
  // Lagrangian particles (C4) — the active `.tgl` button is the source of truth;
  // this mirrors it for readFlow. Default off. A VOLUME effect in "3d" but
  // confined to the active plane when a specific plane is selected — NOT gated
  // on the plane kind (unlike the contour, it works in "3d"), so it stays
  // always visible.
  let flowParticles = dfl.particles;
  section("Flow");

  // mode: streamlines (default) or the vector quiver — a segmented button
  // group (one `.active`/filled button at a time) in a single "Mode" row.
  // Replaces the two per-mode radio rows (whose labels misaligned, B1); the
  // group's mutual exclusivity is the `active`-class bookkeeping below.
  const modeRow = labelledRow("Mode");
  const modeGroup = document.createElement("span");
  // `.flow-mode`: the tighter top-bar sizing (index.html) — the default
  // `.seg-btn` padding is wide enough to squeeze the right-hand top-bar blocks
  // out of the row.
  modeGroup.className = "seg flow-mode";
  const flowModeBtns = new Map<FlowMode, HTMLButtonElement>();
  for (const [mode, label] of [
    ["streamlines", "Streamlines"],
    ["vectors", "Vectors"],
  ] as const) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "seg-btn" + (mode === state.flow ? " active" : "");
    b.textContent = label;
    b.addEventListener("click", () => {
      if (b.classList.contains("active")) return;
      for (const x of flowModeBtns.values()) x.classList.toggle("active", x === b);
      state = setFlow(state, mode as FlowMode);
      syncFlowOptions();
      syncPathOptions();
      emit("flow");
    });
    modeGroup.appendChild(b);
    flowModeBtns.set(mode as FlowMode, b);
  }
  modeRow.slot.appendChild(modeGroup);

  // flow plane (3D volume or an axis-aligned slice)
  const planeSel = document.createElement("select");
  planeSel.title = "flow plane (3D = full volume)";
  for (const [val, lab] of [
    ["3d", "3D"],
    ["xy", "XY"],
    ["yz", "YZ"],
    ["xz", "XZ"],
    ["custom", "Custom"],
  ] as const) {
    const o = document.createElement("option");
    o.value = val;
    o.textContent = lab;
    planeSel.appendChild(o);
  }
  planeSel.value = dfl.plane;
  labelledRow("Plane").slot.appendChild(planeSel);

  // flow-plane position (the held coordinate sweep) — the z of the XY plane,
  // etc. Shown only while a plane (not "3d") is selected; syncPlaneOptions
  // toggles the row. setPlaneDomain rescales this 0–1 placeholder to the case's
  // world metres along the held axis and defaults it to the building centre.
  // Kept on labelledRow (not liveSliderRow) because syncPlaneOptions must hide
  // the whole ROW in 3D, so it needs `planePosRow.row`, not just the readout.
  const planePosSlider = mkRange(
    "0",
    "1",
    "0.1",
    "0.5",
    "flow plane position (metres along the plane's normal axis)"
  );
  const planePosRow = labelledRow("Position");
  planePosRow.slot.appendChild(planePosSlider);
  const planePosVal = liveValue(
    planePosRow.slot,
    planePosSlider,
    { unit: " m", decimals: 1 }
  );
  // until setPlaneDomain rescales this slider to the case's world metres, its
  // 0–1 default is meaningless — show nothing (value AND unit) rather than a
  // wrong "0.5 m"; setPlaneDomain's set() reveals the unit once it's real.
  planePosVal.blank();
  // the row's label (the first child the labelledRow helper appends); S3c rewords
  // it per plane so the readout names the physics coordinate it sweeps.
  const planePosLabel = planePosRow.row.firstElementChild as HTMLElement;

  // ── self-defined plane (Custom only) ──
  // Four sliders in the SAME row shape as the Region-of-interest block (a narrow
  // `display-rowlabel` + a full-width range slider + a typeable `makeNumberBox`
  // readout), not the old type-only boxes. a/b/c are the unit normal's xyz
  // components (each −1..1): dragging any re-normalises to a unit direction,
  // KEEPING the offset, so the plane tilts around the building centre. d is the
  // plane's signed distance from the centre along the normal (metres, the offset
  // itself — the intuitive "how far from the building"), rescaled to the case's
  // domain by setPlaneCenter. A read-only derived line names the normal in
  // spherical coordinates (θ from +z, φ from +x) — the panel speaks xyz +
  // spherical now, not azimuth/elevation.
  const eqBlock = document.createElement("div");
  eqBlock.className = "equation-block";
  panel.appendChild(eqBlock);
  section("Plane equation", eqBlock);
  const mkEqRow = (
    label: string,
    min: string,
    max: string,
    step: string,
    opts: NumberBoxOpts = {}
  ): { slider: HTMLInputElement; box: NumberBox } => {
    const { row, slot } = labelledRow(label, eqBlock);
    row.className += " roi-row"; // full-width slider + narrow label (the ROI look)
    const slider = mkRange(min, max, step, "0", "plane equation coefficient");
    slot.appendChild(slider);
    const box = makeNumberBox(slot, slider, opts);
    return { slider, box };
  };
  const aEq = mkEqRow("a", "-1", "1", "0.01", { decimals: 2 });
  const bEq = mkEqRow("b", "-1", "1", "0.01", { decimals: 2 });
  const cEq = mkEqRow("c", "-1", "1", "0.01", { decimals: 2 });
  // d is a distance (metres): a " m" suffix + one decimal, rescaled on load.
  const dEq = mkEqRow("d", "-50", "50", "0.1", { unit: " m", decimals: 1 });
  const dirRow = labelledRow("Normal direction", eqBlock);
  const dirVal = document.createElement("span");
  dirRow.slot.appendChild(dirVal);

  // rewrite the four sliders + boxes + the derived direction line from the live
  // normal/offset/centre. Blanks everything until a case supplies a centre.
  function refreshEquation(): void {
    if (!planeCenter) {
      aEq.slider.value = bEq.slider.value = cEq.slider.value = dEq.slider.value = "0";
      aEq.box.blank();
      bEq.box.blank();
      cEq.box.blank();
      dEq.box.blank();
      dirVal.textContent = "—";
      return;
    }
    aEq.slider.value = String(customNormal[0]);
    bEq.slider.value = String(customNormal[1]);
    cEq.slider.value = String(customNormal[2]);
    aEq.box.set(customNormal[0]!);
    bEq.box.set(customNormal[1]!);
    cEq.box.set(customNormal[2]!);
    // d = the offset (distance from centre): a fixed ±reach range, independent of
    // the normal — tilting the plane never shifts it along the normal.
    dEq.slider.min = String(-planeRadius);
    dEq.slider.max = String(planeRadius);
    dEq.slider.step = String(planeStep);
    dEq.slider.value = String(customOffset);
    dEq.box.set(customOffset);
    const { thetaDeg, phiDeg } = normalSpherical(customNormal);
    dirVal.textContent = `θ = ${thetaDeg.toFixed(0)}° · φ = ${phiDeg.toFixed(0)}°`;
  }
  refreshEquation();

  // a/b/c → tilt the plane: re-normalise the three components to a unit direction
  // (degenerate → revert) and KEEP the offset, so the plane rotates about the
  // centre rather than sliding. d → slide the plane: set the offset directly.
  // Wired to each slider's `input` (live drag) AND each box's `change` (via
  // makeNumberBox, which writes the slider + dispatches `input`), so dragging and
  // typing both drive them.
  function applyDirection(): void {
    const a = Number(aEq.slider.value);
    const b = Number(bEq.slider.value);
    const c = Number(cEq.slider.value);
    const m = Math.hypot(a, b, c);
    if (m < 1e-9) {
      refreshEquation(); // all-zero normal is degenerate — revert
      return;
    }
    customNormal = [a / m, b / m, c / m];
    refreshEquation();
    handlers.onFlow(readFlow(), "equation");
  }
  function applyOffset(): void {
    customOffset = Number(dEq.slider.value);
    refreshEquation();
    handlers.onFlow(readFlow(), "equation");
  }
  for (const { slider } of [aEq, bEq, cEq]) slider.addEventListener("input", applyDirection);
  dEq.slider.addEventListener("input", applyOffset);

  // a function declaration: hoisted, so the planeSel handler below can call it.
  // The Position row is only meaningful for a cut plane (xy/yz/xz), not "3d"; the
  // equation block only for a self-defined ("custom") plane.
  function syncPlaneOptions(): void {
    planePosRow.row.style.display =
      planeToAxis(planeSel.value as FlowPlane) != null ? "" : "none";
    // label the swept axis (Height/Depth/Across) so "which coordinate am I
    // moving" is unambiguous (Phase 1.11 S3c).
    planePosLabel.textContent = planePositionLabel(planeSel.value as FlowPlane);
    eqBlock.style.display = planeSel.value === "custom" ? "" : "none";
  }
  syncPlaneOptions();

  // flow density (normalized 0..1) + live value
  const densitySlider = mkRange(
    "0",
    "1",
    "0.05",
    String(dfl.density),
    "flow density (more = denser)"
  );
  liveSliderRow("Density", densitySlider, { decimals: 2 });

  // vector arrow length (vectors mode only) + live value. Kept on labelledRow
  // (not liveSliderRow) because syncFlowOptions must hide the whole ROW in
  // streamlines mode, so it needs `vectorRow.row`, not just the readout span.
  const sizeSlider = mkRange(
    "0.5",
    "3",
    "0.05",
    String(dfl.vectorScale),
    "vector arrow length"
  );
  const vectorRow = labelledRow("Vector");
  vectorRow.slot.appendChild(sizeSlider);
  liveValue(vectorRow.slot, sizeSlider, { decimals: 2 });

  // A function declaration: hoisted to the top of buildControls, so the
  // flow-mode radio handler above (defined earlier in this function) can call
  // it — that handler runs only after `vectorRow` is initialised.
  function syncFlowOptions(): void {
    vectorRow.row.style.display = state.flow === "vectors" ? "" : "none";
  }
  syncFlowOptions();

  const readFlow = (): FlowChange => ({
    plane: planeSel.value as FlowPlane,
    density: Number(densitySlider.value),
    vectorScale: Number(sizeSlider.value),
    position: Number(planePosSlider.value),
    pinToPlane: flowPin,
    contour: flowContour,
    particles: flowParticles,
    particleSize: Number(pSizeSlider.value),
    // the box's AUTHORITATIVE value: identical to the slider's for a drag,
    // but a typed entry past the track (a freeEntry box — 100× on a 0–10
    // track) stays exact instead of being re-read as the parked thumb (10).
    particleSpeed: pSpeedBox.current() ?? Number(pSpeedSlider.value),
    particleDensity: Number(pDensitySlider.value),
    normal: customNormal,
    offset: customOffset,
  });
  planeSel.addEventListener("change", () => {
    syncPlaneOptions();
    syncPathOptions();
    syncContourOptions();
    handlers.onFlow(readFlow(), "plane");
  });
  densitySlider.addEventListener("input", () => handlers.onFlow(readFlow(), "density"));
  sizeSlider.addEventListener("input", () => handlers.onFlow(readFlow(), "size"));
  planePosSlider.addEventListener("input", () => handlers.onFlow(readFlow(), "position"));

  // ── streamline path on a cut plane: Pinned | Free ──
  // A MODE of the streamlines (not an overlay), so a segmented group (one active).
  // Pinned = the held axis is zeroed and the path stays a clean 2D slice (the
  // default, Phase 1.9). Free = integrate the full 3D velocity, so only the seed
  // sits on the plane and the path may cross out of it ("the scheme before").
  // Shown only for streamlines on a flow plane (axis-aligned OR self-defined):
  // vectors are always sampled on the plane (unaffected), and "3d" has no plane
  // to cross. Sits ABOVE the overlay toggles (a streamline mode, not an overlay).
  const pathRow = labelledRow("Path");
  pathRow.row.title =
    "streamline path on the flow plane — Pinned: held to the plane · Free: continuous, may cross out of it (only the seed stays on the plane)";
  const pathGroup = document.createElement("span");
  pathGroup.className = "seg";
  const pathBtns = new Map<boolean, HTMLButtonElement>();
  for (const [pin, label] of [[true, "Pinned"], [false, "Free"]] as const) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "seg-btn" + (flowPin === pin ? " active" : "");
    b.textContent = label;
    b.addEventListener("click", () => {
      if (b.classList.contains("active")) return;
      for (const x of pathBtns.values()) x.classList.toggle("active", x === b);
      flowPin = pin;
      handlers.onFlow(readFlow(), "pin");
    });
    pathGroup.appendChild(b);
    pathBtns.set(pin, b);
  }
  pathRow.slot.appendChild(pathGroup);

  // Reveal the Pinned/Free row only for streamlines on a flow plane — the
  // axis-aligned presets AND the self-defined ("custom") plane both pin to their
  // normal, so Free is reachable for either. Not vectors (always sampled on the
  // plane), not "3d" (no plane to cross). Hoisted; called after pathRow is built
  // and on every mode/plane change, so it never runs before pathRow exists.
  function syncPathOptions(): void {
    pathRow.row.style.display =
      state.flow === "streamlines" && planeSel.value !== "3d" ? "" : "none";
  }
  syncPathOptions();

  // ── contour plane (C3): texture the active plane by |U| ──
  // A self-labelled full-width `.tgl` (UI-GUIDE §3b) — a FLOW property, not an
  // overlay, so it sits at the end of the Flow section (above Overlays) and is
  // INERT for "3d" (no plane to contour). Additive: it draws on the SAME
  // physical plane the flow draws (see main.ts rebuildContour), so it coexists
  // with the mode + path rather than competing with them. Off by default so the
  // existing view is unchanged until the user opts in.
  const contourBtn = document.createElement("button");
  contourBtn.type = "button";
  contourBtn.className = "tgl" + (flowContour ? " active" : "");
  contourBtn.textContent = "Contour plane";
  contourBtn.title =
    "texture the flow plane by |U| as a color map (the speed colorbar)";
  contourBtn.addEventListener("click", () => {
    flowContour = !flowContour;
    contourBtn.classList.toggle("active", flowContour);
    handlers.onFlow(readFlow(), "contour");
  });
  panel.appendChild(contourBtn);
  // Hoisted function declaration (the plane-change handler above calls it before
  // `contourBtn` is constructed — the handler only fires after build, so this is
  // safe). Reveal the toggle only while a plane (not "3d") is selected.
  function syncContourOptions(): void {
    contourBtn.style.display = planeSel.value === "3d" ? "none" : "";
  }
  syncContourOptions();

  // Lagrangian particle tracing (C4): a self-labelled full-width `.tgl` that
  // advects a THREE.Points of dust through the velocity field (debris/dust
  // carried through the corner jets + wake), colored by the speed LUT and
  // emphasized against the freestream like the streamlines. A VOLUME effect in
  // "3d", but CONFINED to the active plane when a specific plane is selected
  // (seeded on it, advanced along its in-plane flow) — unlike the contour it is
  // NOT gated on the plane kind (it works in "3d"), so no reveal function. Off
  // by default.
  const particlesBtn = document.createElement("button");
  particlesBtn.type = "button";
  particlesBtn.className = "tgl" + (flowParticles ? " active" : "");
  particlesBtn.textContent = "Particles";
  particlesBtn.title =
    "trace dust particles advected through the flow (the corner jets + wake) — " +
    "on a selected plane the dust stays on that plane";
  particlesBtn.addEventListener("click", () => {
    flowParticles = !flowParticles;
    particlesBtn.classList.toggle("active", flowParticles);
    syncParticleOptions();
    handlers.onFlow(readFlow(), "particles");
  });
  panel.appendChild(particlesBtn);

  // ── particle sub-controls: Size / Speed / Density ──
  // Three labelled slider rows in a sub-block (the `equation-block` pattern),
  // revealed only while the Particles toggle is on. All three are
  // PARTICLE-ONLY — they must not touch the flow's Density / Vector rows
  // (the streamlines + contour + quiver keep their own controls): Size = the
  // dust dot size (px), Speed = the advection time-scale (× real time, 0 =
  // frozen), Density = the dust count (independent of the flow density).
  const pBlock = document.createElement("div");
  pBlock.className = "particle-block";
  panel.appendChild(pBlock);
  section("Particles", pBlock);
  const pSizeSlider = mkRange(
    "1",
    "8",
    "0.5",
    String(dfl.particleSize),
    "particle dot size (pixels)"
  );
  liveSliderRow("Size", pSizeSlider, { decimals: 1, unit: " px" }, pBlock);
  const pSpeedSlider = mkRange(
    "0",
    "10",
    "0.1",
    String(dfl.particleSpeed),
    "particle speed (× real time; 0 = frozen, 1 = physical wind speed)"
  );
  // freeEntry (inclusive ≥ 0, the Viewer's "any value" box): a typed entry is
  // valid for ANY value ≥ 0 — a typed 100× stores 100 (the thumb parks at the
  // 10 end), a typed 0 is VALID (frozen is a documented state, unlike the
  // Setup Speed where 0 m/s would divide the Cp normalisation), and a
  // negative / blank entry reverts to the current value. valueStep 0: a typed
  // 2.35 stays 2.35 — no snap to the track's 0.1 grid; `format` shows the
  // exact value (a fixed 1-decimal box would display 2.35 as "2.4").
  const pSpeedBox = liveSliderRow(
    "Speed",
    pSpeedSlider,
    { unit: "×", valueStep: 0, format: (v) => String(v), freeEntry: { min: 0 } },
    pBlock
  );
  const pDensitySlider = mkRange(
    "0",
    "1",
    "0.05",
    String(dfl.particleDensity),
    "particle density (more = more dust)"
  );
  liveSliderRow("Density", pDensitySlider, { decimals: 2 }, pBlock);
  // Reveal the sub-block only while the Particles toggle is on. Hoisted
  // function declaration (the particlesBtn click handler above calls it before
  // this line runs — the handler only fires after build, so this is safe).
  function syncParticleOptions(): void {
    pBlock.style.display = flowParticles ? "" : "none";
  }
  syncParticleOptions();
  // Particle-ONLY changes — main.ts must NOT reseed the streamlines / vectors /
  // contour for these (the flow's Density + Vector rows own those).
  pSizeSlider.addEventListener("input", () => handlers.onFlow(readFlow(), "particleSize"));
  pSpeedSlider.addEventListener("input", () => handlers.onFlow(readFlow(), "particleSpeed"));
  pDensitySlider.addEventListener("input", () => handlers.onFlow(readFlow(), "particleDensity"));

  // ── OVERLAYS ──
  // Independent on/off toggles — full-width toggle BUTTONS (`.tgl`), one per
  // overlay, with a clear ON (blue indicator + border) / OFF (dim) state.
  // Replaces the old checkboxes so every control in the panel is a button,
  // not a mix of radios + checkboxes.
  section("Overlays");
  const overlayButtons = new Map<OverlayKey, HTMLButtonElement>();
  for (const { key, label } of OVERLAYS) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "tgl" + (state[key] ? " active" : "");
    b.textContent = label;
    b.addEventListener("click", () => {
      if (b.disabled) return;
      state = toggleOverlay(state, key);
      for (const [k, btn] of overlayButtons) btn.classList.toggle("active", state[k]);
      emit(key);
    });
    panel.appendChild(b);
    overlayButtons.set(key, b);
  }

  // "Back to default view" — an ACTION button (not a state toggle) at the bottom
  // of the Display panel. It emits onResetView; main.ts applies the adaptive
  // default framing to the loaded building's bbox. Always visible (there is
  // always a loaded case once the panel is shown).
  const resetViewBtn = document.createElement("button");
  resetViewBtn.type = "button";
  resetViewBtn.className = "reset-view";
  resetViewBtn.textContent = "Back to default view";
  resetViewBtn.addEventListener("click", () => handlers.onResetView());
  panel.appendChild(resetViewBtn);

  // rescale a range slider to a world-metre domain and refresh its readout from
  // the SNAPPED value: the browser clamps `value` to the step grid, so the
  // readout must show where the thumb (and hence the drawn layer) actually sits,
  // not the requested centre.
  const scaleSlider = (
    slider: HTMLInputElement,
    readout: NumberBox,
    min: number,
    max: number,
    step: number,
    value: number
  ): void => {
    slider.min = String(min);
    slider.max = String(max);
    slider.step = String(step);
    slider.value = String(value);
    // set() writes the snapped value (and reveals the " m" unit) using the box's
    // own decimals — the caller never re-derives the formatting.
    readout.set(Number(slider.value));
  };

  return {
    displayMenu: details,
    state: () => state,
    flow: readFlow,
    setCases: (list) => {
      cases = list;
      if (cases.length) {
        const f = cases[0]!;
        sel.building = f.building;
        sel.facade = f.facade;
        sel.speed = f.speed;
        sel.az = f.az;
        sel.el = f.el;
        sel.mode = caseMode(f);
      }
      populate();
    },
    setCurrentCase: (s) => {
      sel.building = s.building;
      sel.facade = s.facade;
      sel.speed = s.speed;
      sel.az = s.az;
      sel.el = s.el ?? 0;
      sel.mode = s.mode;
      populate();
    },
    setForcesAvailable: (ok) => {
      const b = overlayButtons.get("forceArrows");
      if (b) b.disabled = !ok;
    },
    setPlaneDomain: (min, max, step, value) =>
      scaleSlider(planePosSlider, planePosVal, min, max, step, value),
    setPlaneCenter: (center, radius, step) => {
      planeCenter = [center[0]!, center[1]!, center[2]!];
      planeRadius = radius;
      planeStep = step;
      refreshEquation();
    },
    setCustomPlane: (normal, offset) => {
      customNormal = [normal[0]!, normal[1]!, normal[2]!];
      customOffset = offset;
      refreshEquation();
    },
    sync: (s) => {
      state = s;
      for (const [k, btn] of overlayButtons) btn.classList.toggle("active", s[k]);
      for (const [m, btn] of flowModeBtns) btn.classList.toggle("active", m === s.flow);
      syncFlowOptions();
      syncPathOptions();
    },
  };
}
