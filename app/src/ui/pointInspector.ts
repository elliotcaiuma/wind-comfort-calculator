// Point-inspection control (Phase 1.8): a "Point inspection" block in the
// metrics aside (below the coordinate readout). The user enters a point in the
// flow and reads back the velocity components, |U|, gauge pressure and Cp at
// that point. Out-of-domain points read "-".
//
// The coordinate system (Cartesian x,y,z vs physics-polar spherical r,θ,φ) is
// SHARED with the top "Coordinates" control — there is no per-block dropdown.
// main.ts drives it via setMode, and the input labels relabel per system, so
// the active frame is always visible.
//
// The chosen point is held in ONE canonical FOAM-Cartesian value; the three
// inputs are a view of it in the selected system. So switching systems, or a
// click-probe (setFromFoam), re-populates them, and a case reload keeps the same
// point (compare |U| at one spot across speeds). The pure sampling lives in
// viewer/pointSample.ts; this is the thin DOM layer (fact-checked on :5174, not
// unit-tested — node has no DOM).

import { sampleBounds, type UniformField, type Vec3 } from "../viewer/geometry";
import {
  cartesianToSpherical,
  samplePoint,
  sphericalToCartesian,
} from "../viewer/pointSample";
import { formatFixedOrSci } from "../data/format";

export type PointCoordMode = "cartesian" | "spherical";

interface Slot {
  label: string;
  title: string;
}

/** The three input slots per coordinate system, in display order. */
const SLOTS: Record<PointCoordMode, Slot[]> = {
  cartesian: [
    { label: "x", title: "x — metres" },
    { label: "y", title: "y — metres" },
    { label: "z", title: "z — metres" },
  ],
  spherical: [
    { label: "r", title: "radius from origin — metres" },
    { label: "θ", title: "polar angle from up — degrees" },
    { label: "φ", title: "azimuth from +x — degrees" },
  ],
};

/** Readout rows: label + unit (empty unit = dimensionless). */
const READOUT: [string, string][] = [
  ["Ux", "m/s"],
  ["Uy", "m/s"],
  ["Uz", "m/s"],
  ["|U|", "m/s"],
  ["p", "Pa"],
  ["Cp", ""],
];

export interface PointInspector {
  /** the block's root element (appended to the aside once; renderMetricsPanel
   *  never touches it, so it survives case reloads) */
  el: HTMLElement;
  /** point the sampling at the case's fields (called on every case load);
   *  `flowDir` (unit, FOAM frame) fixes the first-load default to upstream */
  setField(vel: UniformField, pres: UniformField, pRef: number, q: number, flowDir: Vec3): void;
  /** fill the inputs from a FOAM-Cartesian point (e.g. a click-probe) */
  setFromFoam(x: number, y: number, z: number): void;
  /** follow the shared coordinate-system mode (the top "Coordinates" control) */
  setMode(mode: PointCoordMode): void;
}

const DASH = "-";
const round1 = (n: number): number => Math.round(n * 10) / 10;

export function buildPointInspector(root: HTMLElement): PointInspector {
  const block = document.createElement("div");
  block.className = "point-inspector";

  // header: just the block label. The coordinate-system selector is shared with
  // the top "Coordinates" control (main.ts calls setMode), so there is no
  // per-block dropdown here.
  const header = document.createElement("div");
  header.className = "point-header";
  const label = document.createElement("span");
  label.className = "coord-label";
  label.textContent = "Point inspection";
  header.appendChild(label);
  block.appendChild(header);

  // three coordinate inputs (labels relabel per system)
  const inputsRow = document.createElement("div");
  inputsRow.className = "point-inputs";
  const inputs: HTMLInputElement[] = [];
  const labels: HTMLSpanElement[] = [];
  for (let i = 0; i < 3; i++) {
    const wrap = document.createElement("label");
    wrap.className = "point-input";
    const span = document.createElement("span");
    const input = document.createElement("input");
    input.type = "number";
    input.step = "any";
    wrap.append(span, input);
    inputsRow.appendChild(wrap);
    inputs.push(input);
    labels.push(span);
  }
  block.appendChild(inputsRow);

  // readout: Ux / Uy / Uz / |U| / p / Cp
  const readout = document.createElement("dl");
  readout.className = "metrics point-readout";
  const ddEls: HTMLElement[] = [];
  for (const [lab, unit] of READOUT) {
    const dt = document.createElement("dt");
    dt.textContent = lab;
    dt.title = unit ? `${lab} — ${unit}` : lab;
    const dd = document.createElement("dd");
    dd.textContent = DASH;
    readout.append(dt, dd);
    ddEls.push(dd);
  }
  block.appendChild(readout);

  root.appendChild(block);

  // ---- state: one canonical point + the fields to sample ----
  let mode: PointCoordMode = "cartesian";
  let point: Vec3 | null = null;
  let vel: UniformField | null = null;
  let pres: UniformField | null = null;
  let pRef = 0;
  let q = 0;

  function setSlotLabels(): void {
    const slots = SLOTS[mode];
    for (let i = 0; i < 3; i++) {
      labels[i]!.textContent = slots[i]!.label;
      inputs[i]!.title = slots[i]!.title;
    }
  }

  /** Render the canonical `point` into the three inputs (per mode). */
  function writeInputs(): void {
    if (!point) return;
    if (mode === "cartesian") {
      inputs[0]!.value = String(round1(point[0]));
      inputs[1]!.value = String(round1(point[1]));
      inputs[2]!.value = String(round1(point[2]));
    } else {
      const s = cartesianToSpherical(point[0], point[1], point[2]);
      inputs[0]!.value = String(round1(s.r));
      inputs[1]!.value = String(round1(s.thetaDeg));
      inputs[2]!.value = String(round1(s.phiDeg));
    }
  }

  /** Parse the three inputs (per mode) into a canonical FOAM-Cartesian point;
   *  null if any input is blank / not a number (the point is undefined). */
  function readPoint(): Vec3 | null {
    const va = inputs[0]!.value;
    const vb = inputs[1]!.value;
    const vc = inputs[2]!.value;
    // a blank field means "no point" (→ dashes), NOT 0: Number("") === 0 would
    // otherwise sample at the wrong spot (the ground plane / the origin).
    if (va.trim() === "" || vb.trim() === "" || vc.trim() === "") return null;
    const a = Number(va);
    const b = Number(vb);
    const c = Number(vc);
    if (!isFinite(a) || !isFinite(b) || !isFinite(c)) return null;
    if (mode === "cartesian") return [a, b, c];
    return sphericalToCartesian({ r: a, thetaDeg: b, phiDeg: c });
  }

  function writeDashes(): void {
    for (const dd of ddEls) dd.textContent = DASH;
  }

  function update(): void {
    if (!vel || !pres) return;
    const p = readPoint();
    if (!p) {
      writeDashes();
      return;
    }
    const res = samplePoint(vel, pres, p, pRef, q);
    if (!res) {
      writeDashes(); // out of the sampleable domain
      return;
    }
    ddEls[0]!.textContent = formatFixedOrSci(res.ux, 2);
    ddEls[1]!.textContent = formatFixedOrSci(res.uy, 2);
    ddEls[2]!.textContent = formatFixedOrSci(res.uz, 2);
    ddEls[3]!.textContent = formatFixedOrSci(res.speed, 2);
    ddEls[4]!.textContent = formatFixedOrSci(res.p, 3);
    ddEls[5]!.textContent = res.cp.toFixed(3);
  }

  // an input changed: re-derive the canonical point and re-sample (no write-back,
  // so the user's in-progress typing is not fought)
  const onInput = () => {
    point = readPoint();
    update();
  };
  for (const inp of inputs) inp.addEventListener("input", onInput);

  // shared-mode hook (called by main.ts from the top "Coordinates" control):
  // relabel the inputs, re-render the canonical point in the new system, re-sample.
  function setMode(m: PointCoordMode): void {
    if (m === mode) return; // unchanged — skip the re-render
    mode = m;
    setSlotLabels();
    writeInputs();
    update();
  }

  setSlotLabels();

  return {
    el: block,
    setField(v, ps, ref, dynamic, flowDir) {
      vel = v;
      pres = ps;
      pRef = ref;
      q = dynamic;
      // first case: default to a freestream point upstream of the building —
      // the domain center shifted against the flow — so the inputs are filled
      // and |U| ≈ U∞ at first. A component-wise quarter-extent shift stays
      // inside the box for any azimuth (a fixed +x default would sit off to the
      // side once the wind blows along ±y).
      if (!point) {
        const b = sampleBounds(v.origin, v.spacing, v.dims);
        const cx = 0.5 * (b.min[0]! + b.max[0]!);
        const cy = 0.5 * (b.min[1]! + b.max[1]!);
        const cz = 0.5 * (b.min[2]! + b.max[2]!);
        point = [
          cx - 0.25 * (b.max[0]! - b.min[0]!) * flowDir[0]!,
          cy - 0.25 * (b.max[1]! - b.min[1]!) * flowDir[1]!,
          cz - 0.25 * (b.max[2]! - b.min[2]!) * flowDir[2]!,
        ];
        writeInputs();
      }
      update();
    },
    setFromFoam(x, y, z) {
      point = [x, y, z];
      writeInputs();
      update();
    },
    setMode,
  };
}
