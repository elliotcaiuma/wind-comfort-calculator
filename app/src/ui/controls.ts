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
  planeEquation,
  planePositionLabel,
  planeToAxis,
  type FlowChange,
  type FlowPlane,
} from "./flowConfig";
import type { Vec3 } from "../viewer/geometry";
import { normalAzEl, planeFromEquation, planeOffset } from "../viewer/plane";
import { makeNumberBox, type NumberBoxOpts } from "./editableValue";

/** What changed when a display-state mutation is emitted. */
export type DisplayChange = OverlayKey | "flow" | "flowVisible";

/** Which flow sub-control fired — the DOM layer knows, so it tells main (the
 *  same discriminator idiom as `DisplayChange`); main only branches on "plane". */
export type FlowSubKey = "plane" | "density" | "size" | "position" | "pin" | "equation";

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
  /** the current flow sub-control values (plane/density/vector size; live) */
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
   *  are measured from. Called on load; refreshes the equation readouts. */
  setPlaneCenter: (center: Vec3) => void;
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

  // ---- grouped case selector: building → facade → speed → az → placement ----
  // Each level lists only values that have a cached case for the levels above
  // it (data layer: filterCases + distinctValues), so the full selection always
  // resolves to a baked case. Changing a level clamps the levels below it to the
  // first available value, then resolves. Thin DOM layer — fact-checked, not
  // unit-tested (the data primitives carry the unit tests in cases.test.ts).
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
  const speedSel = mkSel("speed");
  const azSel = mkSel("azimuth (wind blows toward)");
  const placeSel = mkSel("placement (ground / float)");

  // option lists for the current parent selection, in dependency order
  const bldgs = () => distinctValues(cases, (c) => c.building);
  const facs = () =>
    distinctValues(filterCases(cases, { building: sel.building }), (c) => c.facade);
  const spds = () =>
    distinctValues(
      filterCases(cases, { building: sel.building, facade: sel.facade }),
      (c) => c.speed
    );
  const azs = () =>
    distinctValues(
      filterCases(cases, { building: sel.building, facade: sel.facade, speed: sel.speed }),
      (c) => c.az
    );
  const mdes = () =>
    distinctValues(
      filterCases(cases, {
        building: sel.building,
        facade: sel.facade,
        speed: sel.speed,
        az: sel.az,
      }),
      (c) => caseMode(c)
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
    sel.speed = firstOr(spds(), sel.speed);
    fill(speedSel, spds().map((s) => [String(s), `${s} m/s`]), String(sel.speed));
    sel.az = firstOr(azs(), sel.az);
    fill(azSel, azs().map((a) => [String(a), `${a}°`]), String(sel.az));
    sel.mode = firstOr(mdes(), sel.mode);
    fill(placeSel, mdes().map((m) => [m, m === "ground" ? "Ground" : "Float"]), sel.mode);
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
  speedSel.addEventListener("change", onLevelChange(() => (sel.speed = Number(speedSel.value))));
  azSel.addEventListener("change", onLevelChange(() => (sel.az = Number(azSel.value))));
  placeSel.addEventListener("change", onLevelChange(() => (sel.mode = placeSel.value as GroundFloatMode)));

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
  // a labelled row: fixed-width label on the left, a `slot` for the control(s)
  const labelledRow = (
    label: string,
    parent: HTMLElement = panel
  ): { row: HTMLElement; slot: HTMLElement } => {
    const row = document.createElement("div");
    row.className = "display-row";
    const lbl = document.createElement("span");
    lbl.className = "display-rowlabel";
    lbl.textContent = label;
    const slot = document.createElement("span");
    slot.className = "display-rowctrl";
    row.append(lbl, slot);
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
  // `<input>` so callers can refresh/blank it after a programmatic value
  // change (e.g. setSliceDomain).
  const liveValue = (
    slot: HTMLElement,
    slider: HTMLInputElement,
    opts: NumberBoxOpts = {}
  ): HTMLInputElement => makeNumberBox(slot, slider, opts);
  // a labelled row holding a range slider + its live value box (the
  // Density/Position/Opacity shape). Returns the box so a caller can refresh
  // it after a programmatic value change.
  const liveSliderRow = (
    label: string,
    slider: HTMLInputElement,
    opts: NumberBoxOpts = {},
    parent: HTMLElement = panel
  ): HTMLInputElement => {
    const { slot } = labelledRow(label, parent);
    slot.appendChild(slider);
    return liveValue(slot, slider, opts);
  };

  // ── FLOW ──
  const dfl = defaultFlow();
  // streamline pin/free on a cut plane (the active `.seg-btn` is the source of
  // truth; this mirrors it for readFlow). Default = pinned (clean 2D slice).
  let flowPin = dfl.pinToPlane;
  section("Flow");

  // mode: streamlines (default) or the vector quiver — a segmented button
  // group (one `.active`/filled button at a time) in a single "Mode" row.
  // Replaces the two per-mode radio rows (whose labels misaligned, B1); the
  // group's mutual exclusivity is the `active`-class bookkeeping below.
  const modeRow = labelledRow("Mode");
  const modeGroup = document.createElement("span");
  modeGroup.className = "seg";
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
  // 0–1 default is meaningless — show nothing rather than a wrong unit.
  planePosVal.value = "";
  // the row's label (the first child the labelledRow helper appends); S3c rewords
  // it per plane so the readout names the physics coordinate it sweeps.
  const planePosLabel = planePosRow.row.firstElementChild as HTMLElement;

  // ── self-defined plane equation (Custom only) ──
  // Four typeable coefficients a·x + b·y + c·z = d (Hessian-normal: editing any of
  // a/b/c re-normalises to a unit (a,b,c) and rescales d), plus a read-only derived
  // line naming the normal's azimuth/elevation (full words, per §5). Shown only for
  // Plane = Custom (syncPlaneOptions); the number inputs are plain `display-val`
  // boxes, NOT the `editableValue` readout used by the slider rows — those are
  // double-click-to-edit *behind a slider*, and these four coefficients have no
  // slider to sit behind (they are pure typed values, not a sweep). This matches
  // the point-inspector precedent (pointInspector.ts:96) for raw typed values.
  const eqBlock = document.createElement("div");
  eqBlock.className = "equation-block";
  panel.appendChild(eqBlock);
  section("Plane equation", eqBlock);
  const mkEqInput = (label: string): HTMLInputElement => {
    const { slot } = labelledRow(label, eqBlock);
    const input = document.createElement("input");
    input.type = "number";
    input.step = "any";
    input.className = "display-val";
    input.title = "plane equation coefficient";
    slot.appendChild(input);
    return input;
  };
  const aInput = mkEqInput("a");
  const bInput = mkEqInput("b");
  const cInput = mkEqInput("c");
  const dInput = mkEqInput("d");
  const dirRow = labelledRow("Normal direction", eqBlock);
  const dirVal = document.createElement("span");
  dirRow.slot.appendChild(dirVal);

  // rewrite the a/b/c/d boxes + the derived direction line from the live
  // normal/offset/centre. Blanks everything until a case supplies a centre.
  function refreshEquation(): void {
    if (!planeCenter) {
      aInput.value = bInput.value = cInput.value = dInput.value = "";
      dirVal.textContent = "—";
      return;
    }
    const eq = planeEquation(customNormal, customOffset, planeCenter);
    aInput.value = eq.a.toFixed(3);
    bInput.value = eq.b.toFixed(3);
    cInput.value = eq.c.toFixed(3);
    dInput.value = eq.d.toFixed(1);
    const { azDeg, elDeg } = normalAzEl(customNormal);
    dirVal.textContent = `azimuth ${azDeg.toFixed(0)}° · elevation ${elDeg.toFixed(0)}°`;
  }
  refreshEquation();

  // commit the four typed coefficients: build the plane (degenerate → revert),
  // fold its normal + offset into the live state, then re-render + emit.
  function applyEquation(): void {
    if (!planeCenter) return;
    const p = planeFromEquation(
      Number(aInput.value),
      Number(bInput.value),
      Number(cInput.value),
      Number(dInput.value),
      planeCenter
    );
    if (!p) {
      refreshEquation();
      return;
    }
    customNormal = p.normal;
    customOffset = planeOffset(p, planeCenter);
    refreshEquation();
    handlers.onFlow(readFlow(), "equation");
  }
  for (const inp of [aInput, bInput, cInput, dInput]) {
    inp.addEventListener("change", applyEquation);
    inp.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        inp.blur();
      }
    });
  }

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
    normal: customNormal,
    offset: customOffset,
  });
  planeSel.addEventListener("change", () => {
    syncPlaneOptions();
    syncPathOptions();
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
    readout: HTMLInputElement,
    min: number,
    max: number,
    step: number,
    value: number
  ): void => {
    slider.min = String(min);
    slider.max = String(max);
    slider.step = String(step);
    slider.value = String(value);
    // the " m" is a separate suffix span (see makeNumberBox), so only the value
    readout.value = Number(slider.value).toFixed(1);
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
    setPlaneCenter: (center) => {
      planeCenter = [center[0]!, center[1]!, center[2]!];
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
