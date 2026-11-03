// The Setup page (Phase 3C S2): configure an uploaded object for a (future)
// OpenFOAM bake. An own lightweight three.js preview - the object mesh, a
// domain-box wireframe, and a wind arrow - beside the pre-bake controls (object
// picker, flip-to-choose-the-ground-face, domain size, wind), all composed from
// the UI-GUIDE primitives. The flip / bounding-box / domain / preview-transform
// math is the pure seam in data/bakeConfig.ts (node-tested); the per-object
// config is persisted by the browser-only data/bakeConfigStore.ts. Scene
// (three.js + DOM): fact-checked on :5174, not node-tested.
//
// The preview mesh and the placed (baked) bbox can't drift apart: both derive
// from the same pure transform. The object's source vertices are recovered in
// FOAM coordinates and re-mapped per flip through bakeTransform/
// transformForBake - the exact closed form placeFlipped re-seats to, so the mesh
// sits where the domain box says the object is, by construction.
import * as THREE from "three";
import { bakeConfigStore } from "../data/bakeConfigStore";
import {
  bakeTransform,
  coalesceBakeConfig,
  defaultBakeConfig,
  domainBox,
  objectMaxDim,
  placeFlipped,
  presetForOffsets,
  presetOffsets,
  scaleBox,
  seatHeight,
  transformForBake,
  unsupportedSolveReason,
  type BakeConfig,
  type DomainOffsets,
  type DomainPreset,
  type MeshRefinement,
  type TurbulenceModel,
} from "../data/bakeConfig";
import { thetaDeg } from "../data/cases";
import { objectStore } from "../data/objectStore";
import { plyBytesToBase64 } from "../data/plyBase64";
import { parseBuildingPly } from "../viewer/building";
import {
  bboxCenter,
  flowDirection,
  foamToThree,
  threeToFoam,
  upwindReach,
  type BBox,
  type Vec3,
} from "../viewer/geometry";
import {
  applyDefaultView,
  createScene,
  type SceneHandles,
} from "../viewer/scene";
import { buildAxisGizmo, gizmoLocalPosition } from "../viewer/axisGizmo";
import { arrowSpec } from "../viewer/windIndicator";
import { makeNumberBox, type NumberBox } from "./editableValue";
import { makeLabelledRow, makeSegGroup } from "./row";
import { mountSolveProgress } from "./solveProgress";

/** What the Setup page holds for the object currently being configured. */
interface SetupState {
  id: string;
  /** the object's source vertices in FOAM coordinates (N*3), recovered exactly
   *  from parseBuildingPly's three-space remap (threeToFoam is its exact
   *  inverse); every preview flip re-derives the mesh from these. */
  foamSrc: Float32Array;
  /** the PLY's face indices (Uint16 for small meshes, Uint32 for large), or null
   *  for a vertex-only (point-cloud) mesh. */
  indices: Uint16Array | Uint32Array | null;
  /** the object's bounding box in FOAM coordinates (parseBuildingPly's bbox). */
  bbox: BBox;
  config: BakeConfig;
}

/** The Setup page handle. main.ts calls `refresh` when the page is shown, so a
 *  fresh upload appears in the picker without a reload; it also starts the
 *  preview's render loop on show and stops it on hide (a hidden canvas spinning
 *  at 60fps is wasted work - see scene.ts's resume/pause). */
export interface SetupHandle {
  refresh: () => Promise<void>;
  /** Pre-select an object for the next `refresh` (a Viewer "Simulate" route uses
   *  it to land on Setup with that object configured, not the default first one). */
  select: (objectId: string) => void;
  /** start the preview's render loop (idempotent) */
  resume: () => void;
  /** stop the preview's render loop (idempotent) */
  pause: () => void;
}

/** A labelled section header (the aside's small-caps `.display-section`). */
function section(label: string): HTMLElement {
  const d = document.createElement("div");
  d.className = "display-section";
  d.textContent = label;
  return d;
}

/** An action button (the UI-GUIDE `.reset-view` shape - not a state toggle). */
function actionBtn(label: string): HTMLButtonElement {
  const b = document.createElement("button");
  b.type = "button";
  b.className = "reset-view";
  b.textContent = label;
  return b;
}

/** A bare range input (min/max/step as strings, value set by the caller). */
function mkRange(min: string, max: string, step: string): HTMLInputElement {
  const s = document.createElement("input");
  s.type = "range";
  s.min = min;
  s.max = max;
  s.step = step;
  return s;
}

/** Dispose a LineSegments' geometry + material(s) (the domain-box wireframe). */
function disposeLine(line: THREE.LineSegments): void {
  line.geometry.dispose();
  const m = line.material;
  (Array.isArray(m) ? m : [m]).forEach((mm) => mm.dispose());
}

export function makeSetup(container: HTMLElement): SetupHandle {
  // two-column layout: own preview (left) + control panel (right)
  const setup = document.createElement("div");
  setup.className = "setup";
  const preview = document.createElement("div");
  preview.className = "setup-preview";
  const panel = document.createElement("div");
  panel.className = "setup-panel";
  setup.append(preview, panel);
  container.appendChild(setup);

  // own lightweight three.js scene (NOT the Viewer's viewport): object + domain
  // box + wind arrow. Created eagerly (like the Viewer's); its ResizeObserver
  // rescales the renderer once the (initially hidden) page becomes visible.
  const handles: SceneHandles = createScene(preview);
  const objMaterial = new THREE.MeshStandardMaterial({
    color: 0x9aa7b3,
    roughness: 0.85,
    metalness: 0.05,
  });

  // bottom-left XYZ triad, counter-rotated each frame to track the WORLD axes —
  // the same gizmo as the Viewer's (see axisGizmo.ts). The Viewer pins it at a
  // fixed depth 20 in front of the camera, but the Setup camera can sit 0.1 m
  // (a mm-scale object) to ~100 km (a km-scale one) from the object, so a fixed
  // 20 lands past the far plane (clipped) for small objects. Pin it just past the
  // near plane instead (d = 2·near, always in front of the clip) and scale the
  // triad by d/20 so its apparent size stays the Viewer's 1/20 rad; the NDC
  // offset gizmoLocalPosition returns is depth-independent, so the corner is fixed.
  const gizmo = buildAxisGizmo();
  handles.camera.add(gizmo);
  handles.scene.add(handles.camera); // required for camera-parented children
  handles.onFrame = () => {
    const d = Math.max(handles.camera.near * 2, 1e-6);
    gizmo.position.copy(gizmoLocalPosition(handles.camera, -0.78, -0.78, d));
    gizmo.quaternion.copy(handles.camera.quaternion).invert();
    gizmo.scale.setScalar(d / 20);
  };

  // Ctrl + left-drag pans (the CAD convention): OrbitControls maps left-drag to
  // ROTATE and pan to right-drag, which a trackpad / one-button mouse can't reach.
  // Holding Ctrl swaps left-drag to PAN for the duration of the key press, so the
  // preview stays navigable on any pointer device.
  const onKeyDown = (e: KeyboardEvent): void => {
    if (e.key === "Control") handles.controls.mouseButtons.LEFT = THREE.MOUSE.PAN;
  };
  const onKeyUp = (e: KeyboardEvent): void => {
    if (e.key === "Control") handles.controls.mouseButtons.LEFT = THREE.MOUSE.ROTATE;
  };
  window.addEventListener("keydown", onKeyDown);
  window.addEventListener("keyup", onKeyUp);

  // per-object preview objects, each recreated by the control that changes it.
  let objMesh: THREE.Mesh | null = null;
  let domBox: THREE.LineSegments | null = null;
  let windArrow: THREE.ArrowHelper | null = null;
  // transient (session-only) visibility for the wind arrow, matching the Viewer's
  // "Wind indicator" overlay toggle — NOT persisted in BakeConfig.
  let showWindArrow = true;
  let st: SetupState | null = null;
  // refresh generation: rapid page toggling re-shows the page and refires
  // refresh(); a slower in-flight read is superseded by the newer one.
  let gen = 0;

  const statusEl = document.createElement("p");
  statusEl.className = "setup-status";
  const setStatus = (msg: string): void => {
    statusEl.textContent = msg;
  };

  // ---- the control panel ----
  const h2 = document.createElement("h2");
  h2.textContent = "Pre-bake setup";
  panel.appendChild(h2);

  // a labelled slider + typeable box row (UI-GUIDE §3d), appended to the panel
  // immediately — used by the scale / height / wind / domain-offset / iteration
  // controls so they all share the same shape.
  const mkSliderRow = (
    label: string,
    min: string,
    max: string,
    step: string,
    unit: string,
    decimals: number
  ): { slider: HTMLInputElement; box: NumberBox } => {
    const slider = mkRange(min, max, step);
    slider.title = `${label.toLowerCase()} (drag or type)`;
    const { row, slot } = makeLabelledRow(label);
    slot.appendChild(slider);
    panel.appendChild(row);
    const box = makeNumberBox(slot, slider, { unit, decimals });
    return { slider, box };
  };

  // the object's largest dimension after its scale is applied — the basis for the
  // domain preset offsets and the domain/height slider ranges.
  const scaledMaxDim = (s: SetupState): number =>
    objectMaxDim(scaleBox(s.bbox, s.config.scale));

  // the object's placed (baked) bbox for the current scale + flip + float — the
  // basis for the domain box, the wind-arrow reach, and the camera framing.
  const placedBox = (s: SetupState): BBox =>
    placeFlipped(
      scaleBox(s.bbox, s.config.scale),
      s.config.flip,
      seatHeight(s.config.ground, s.config.floatHeight)
    );

  // object picker (themed select)
  const objectRow = makeLabelledRow("Object");
  const objectSel = document.createElement("select");
  objectRow.slot.appendChild(objectSel);
  panel.appendChild(objectRow.row);

  // orientation: flip each axis a quarter-turn (the 24 reachable orientations
  // cover any face-down choice) + reset. Independent action buttons (each axis
  // is its own control), not a one-of-N seg.
  panel.appendChild(section("Ground face (flip)"));
  const flipRow = document.createElement("div");
  flipRow.className = "setup-fliprow";
  const flipBtns: Record<"x" | "y" | "z", HTMLButtonElement> = {
    x: actionBtn("Flip X"),
    y: actionBtn("Flip Y"),
    z: actionBtn("Flip Z"),
  };
  const resetBtn = actionBtn("Reset");
  resetBtn.addEventListener("click", () => {
    if (!st) return;
    st.config.flip = { x: 0, y: 0, z: 0 };
    syncFlipState();
    rebuildAll();
  });
  (["x", "y", "z"] as const).forEach((axis) => {
    flipBtns[axis].addEventListener("click", () => {
      if (!st) return;
      st.config.flip[axis] = (st.config.flip[axis] + 1) % 4;
      syncFlipState();
      rebuildAll();
    });
    flipRow.appendChild(flipBtns[axis]);
  });
  flipRow.appendChild(resetBtn);
  panel.appendChild(flipRow);
  const flipState = document.createElement("div");
  flipState.className = "setup-flipstate";
  flipState.title = "quarter-turns about each axis (x, y, z)";
  panel.appendChild(flipState);

  // scale: a uniform multiplier mapping the object's raw PLY units to metres (a
  // millimetre PLY sets 0.001). Scales the object only — the domain offsets and
  // the float height are already world metres. Rebuilding rescales the domain +
  // height sliders' ranges (they track the scaled max dim).
  panel.appendChild(section("Scale"));
  const scale = mkSliderRow("Scale", "0.001", "1000", "0.001", " ×", 3);
  scale.slider.title = "object scale (raw PLY units → metres)";
  scale.slider.addEventListener("input", () => {
    if (!st) return;
    // detect the active preset from the OLD max dim (the offsets were sized off
    // it), then re-derive the offsets at the new scaled size so the S/M/L domain
    // follows the object's scale — a custom (non-preset) domain stays as-is (its
    // clearances are explicit world metres).
    const oldPreset = presetForOffsets(
      objectMaxDim(scaleBox(st.bbox, st.config.scale)),
      st.config.domain,
      st.config.ground
    );
    st.config.scale = Number(scale.slider.value);
    if (oldPreset)
      st.config.domain = presetOffsets(scaledMaxDim(st), oldPreset, st.config.ground);
    loadDomainControls(scaledMaxDim(st));
    rebuildAll();
    fitView(); // scale changes the object's size — reframe so it stays in view
  });

  // a live readout of the object's current size (x × y × z of the placed bbox),
  // so scaling shows the real metres rather than a bare multiplier.
  const dimReadout = document.createElement("div");
  dimReadout.className = "setup-dimension";
  panel.appendChild(dimReadout);

  const fmtM = (v: number): string => {
    const a = Math.abs(v);
    if (a === 0) return "0";
    if (a >= 100) return v.toFixed(0);
    if (a >= 1) return v.toFixed(2);
    if (a >= 0.01) return v.toFixed(3);
    return v.toPrecision(2);
  };

  function updateDims(): void {
    if (!st) {
      dimReadout.textContent = "";
      return;
    }
    const p = placedBox(st);
    const w = p.max[0]! - p.min[0]!;
    const d = p.max[1]! - p.min[1]!;
    const h = p.max[2]! - p.min[2]!;
    dimReadout.textContent = `size ${fmtM(w)} × ${fmtM(d)} × ${fmtM(h)} m`;
  }

  // ground + elevation: whether the solve includes a ground plane, and — only
  // when grounded — how high the object's bottom sits above it. Ground off → the
  // object floats in free air and the elevation is ignored ("no ground → no
  // elevation").
  panel.appendChild(section("Ground & elevation"));
  const groundTgl = document.createElement("button");
  groundTgl.type = "button";
  groundTgl.className = "tgl active";
  groundTgl.textContent = "Ground";
  groundTgl.addEventListener("click", () => {
    if (!st) return;
    const wasGround = st.config.ground;
    st.config.ground = !wasGround;
    // The floor clearance flips with the ground state so the domain visibly
    // changes: a grounded solve floors at z=0 (nz ignored) while a free-air solve
    // needs clearance below the object — the domain then extends through z=0.
    // Re-derive it from the OLD ground's preset (so a preset domain follows), or
    // for a custom domain mirror the top clearance when going free / zero it when
    // grounding.
    const preset = presetForOffsets(scaledMaxDim(st), st.config.domain, wasGround);
    if (preset) {
      st.config.domain = presetOffsets(scaledMaxDim(st), preset, st.config.ground);
    } else {
      st.config.domain.nz = st.config.ground ? 0 : st.config.domain.pz;
    }
    syncGroundControls();
    syncDomainControls();
    loadDomainSliderValues();
    rebuildAll();
  });
  panel.appendChild(groundTgl);
  const height = mkSliderRow("Height", "0", "1000", "0.1", " m", 2);
  height.slider.title = "object bottom elevation above the ground";
  height.slider.addEventListener("input", () => {
    if (!st) return;
    st.config.floatHeight = Number(height.slider.value);
    rebuildAll();
  });

  // domain: six clearances from the object's placed faces (+x/−x/+y/−y/+z/−z),
  // so the domain need not be square. The S/M/L preset seg writes a symmetric
  // set of offsets; editing any slider makes it custom (no preset active). The
  // "−z (floor)" clearance only applies when the ground is off (a grounded
  // solve's floor is the ground plane, z=0).
  panel.appendChild(section("Domain"));
  const presetRow = makeLabelledRow("Preset");
  const { seg: presetGroup, btns: presetBtns } = makeSegGroup<DomainPreset>(
    [
      ["small", "Small"],
      ["medium", "Medium"],
      ["large", "Large"],
    ],
    (preset) => {
      if (!st) return;
      st.config.domain = presetOffsets(scaledMaxDim(st), preset, st.config.ground);
      syncDomainControls();
      loadDomainSliderValues();
      rebuildDomainBox();
    }
  );
  presetRow.slot.appendChild(presetGroup);
  panel.appendChild(presetRow.row);

  const domainSliders: Record<
    keyof DomainOffsets,
    { slider: HTMLInputElement; box: NumberBox }
  > = {
    px: mkSliderRow("+x", "0", "1000", "1", " m", 2),
    nx: mkSliderRow("−x", "0", "1000", "1", " m", 2),
    py: mkSliderRow("+y", "0", "1000", "1", " m", 2),
    ny: mkSliderRow("−y", "0", "1000", "1", " m", 2),
    pz: mkSliderRow("+z (top)", "0", "1000", "1", " m", 2),
    nz: mkSliderRow("−z (floor)", "0", "1000", "1", " m", 2),
  };
  (Object.keys(domainSliders) as (keyof DomainOffsets)[]).forEach((k) => {
    domainSliders[k].slider.addEventListener("input", () => {
      if (!st) return;
      st.config.domain[k] = Number(domainSliders[k].slider.value);
      syncDomainControls();
      rebuildDomainBox();
    });
  });

  // wind: speed + direction in spherical θ/φ (θ = polar from up, φ = azimuth).
  // The config stores windAzimuth (φ) / windElevation (el) — the θ slider is the
  // display frame and converts to elevation on write (el = 90 − θ).
  panel.appendChild(section("Wind"));
  const speed = mkSliderRow("Speed", "1", "30", "0.5", " m/s", 1);
  const az = mkSliderRow("φ", "0", "359", "1", " °", 0);
  const elev = mkSliderRow("θ", "0", "180", "1", " °", 0);
  speed.slider.addEventListener("input", () => {
    if (!st) return;
    st.config.windSpeed = Number(speed.slider.value);
    rebuildWindArrow();
  });
  az.slider.addEventListener("input", () => {
    if (!st) return;
    st.config.windAzimuth = Number(az.slider.value);
    rebuildWindArrow();
  });
  elev.slider.addEventListener("input", () => {
    if (!st) return;
    // θ (polar from up) → elevation: horizontal θ=90° maps to elevation 0°.
    st.config.windElevation = thetaDeg(Number(elev.slider.value));
    rebuildWindArrow();
  });
  // wind-arrow visibility toggle (independent ON/OFF, not persisted). The arrow
  // is clearer now that it can be hidden while inspecting the object/domain box.
  const windArrowTgl = document.createElement("button");
  windArrowTgl.type = "button";
  windArrowTgl.className = "tgl active";
  windArrowTgl.textContent = "Wind arrow";
  windArrowTgl.addEventListener("click", () => {
    showWindArrow = !showWindArrow;
    windArrowTgl.classList.toggle("active", showWindArrow);
    if (windArrow) windArrow.visible = showWindArrow;
  });
  panel.appendChild(windArrowTgl);

  // mesh detail: overall density (one-of-N seg) + near-wall refinement (toggle).
  // These only affect the future solve, not the preview — no scene rebuild.
  panel.appendChild(section("Mesh"));
  const refinementRow = makeLabelledRow("Refinement");
  const { seg: meshSeg, btns: meshBtns } = makeSegGroup<MeshRefinement>(
    [
      ["coarse", "Coarse"],
      ["medium", "Medium"],
      ["fine", "Fine"],
    ],
    (ref) => {
      if (!st) return;
      st.config.meshRefinement = ref;
      syncMeshControls();
    }
  );
  refinementRow.slot.appendChild(meshSeg);
  panel.appendChild(refinementRow.row);

  const blRow = makeLabelledRow("Boundary layer");
  const blTgl = document.createElement("button");
  blTgl.type = "button";
  blTgl.className = "tgl active";
  blTgl.textContent = "Boundary layer";
  blTgl.addEventListener("click", () => {
    if (!st) return;
    st.config.boundaryLayer = !st.config.boundaryLayer;
    syncMeshControls();
  });
  blRow.slot.appendChild(blTgl);
  panel.appendChild(blRow.row);

  // solver settings: turbulence model (one-of-N seg) + iterations (slider row).
  panel.appendChild(section("Solver"));
  const turbRow = makeLabelledRow("Model");
  const { seg: turbSeg, btns: turbBtns } = makeSegGroup<TurbulenceModel>(
    [
      ["kOmegaSST", "k-ω SST"],
      ["kEpsilon", "k-ε"],
    ],
    (model) => {
      if (!st) return;
      st.config.turbulenceModel = model;
      syncSolverControls();
    }
  );
  turbRow.slot.appendChild(turbSeg);
  panel.appendChild(turbRow.row);

  const iters = mkSliderRow("Iterations", "100", "3000", "100", "", 0);
  iters.slider.title = "solver iterations";
  iters.slider.addEventListener("input", () => {
    if (!st) return;
    st.config.iterations = Number(iters.slider.value);
  });

  // actions: Save (persists the config) + Solve (the stubbed Phase 3B hook,
  // mirroring the Viewer's object-mode Simulate).
  const actionsRow = document.createElement("div");
  actionsRow.className = "setup-actions";
  const fitBtn = actionBtn("Fit view");
  fitBtn.title = "zoom the preview to fit the object";
  fitBtn.addEventListener("click", fitView);
  const saveBtn = actionBtn("Save");
  saveBtn.addEventListener("click", () => {
    if (!st) return;
    st.config.updatedAt = Date.now();
    void bakeConfigStore
      .save(st.config)
      .then(() => setStatus("Saved."))
      .catch((e) => setStatus(`save failed: ${(e as Error).message}`));
  });
  const solveBtn = actionBtn("Solve");
  solveBtn.title = "run an OpenFOAM solve and stream its convergence";
  actionsRow.append(fitBtn, saveBtn, solveBtn);
  panel.appendChild(actionsRow);
  panel.appendChild(statusEl);

  // ---- Solve (Phase 3B) ---- the live block: progress bar + convergence graph
  // + Cd + status, driven by the SSE contract. The button POSTs the full
  // { ply, config } job to the real solver (Vite proxies /api → foam:3000), then
  // points the block at the returned jobId. An unsupported config (free-air /
  // k-ε / boundary-layer-off) disables the button with the honest reason first.
  panel.appendChild(section("Solve"));
  const solveBlockEl = document.createElement("div");
  solveBlockEl.className = "solve-block";
  panel.appendChild(solveBlockEl);
  let solving = false;

  // The honest-claims gate: when the config can't be solved yet, disable Solve
  // and surface the one-line reason (never a silent clamp). Re-run on every
  // config change that affects the gate (ground / boundaryLayer / turbulenceModel)
  // via the sync* hooks below, and on load.
  function refreshSolveGate(): void {
    const reason = st ? unsupportedSolveReason(st.config) : null;
    solveBtn.disabled = reason !== null || solving;
    solveBtn.title = reason ?? "run an OpenFOAM solve and stream its convergence";
    if (reason !== null) setStatus(reason);
  }
  // End a solve (converged, failed, or rejected): re-enable the button + status.
  function endSolve(msg: string): void {
    solving = false;
    refreshSolveGate();
    setStatus(msg);
  }
  const solveHandle = mountSolveProgress(solveBlockEl, {
    onDone: () => endSolve("Solve complete."),
    onFailed: (err) => endSolve(`Solve failed: ${err}`),
  });
  solveBtn.addEventListener("click", () => {
    if (!st || solving) return;
    // Defense against a stale gate: if the config became unsupported since the
    // last gate refresh, block here rather than POST (the server would 400 the
    // same reason — this just shows it without a round-trip).
    if (unsupportedSolveReason(st.config) !== null) {
      refreshSolveGate();
      return;
    }
    const jobIters = Math.max(1, Math.round(st.config.iterations));
    solving = true;
    solveBtn.disabled = true;
    setStatus(`Solving (${jobIters} iterations)…`);
    // Fetch the uploaded object's PLY bytes → base64 (chunked; a PLY can be MBs),
    // then POST the full BakeConfig. The server writes the PLY and maps the config
    // to make_case.py argv; extra fields (updatedAt) are ignored server-side.
    void objectStore
      .get(st.config.objectId)
      .then((obj) => {
        if (!obj) throw new Error("uploaded object not found");
        return plyBytesToBase64(obj.ply);
      })
      .then((ply) =>
        fetch("/api/jobs", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ ply, config: st!.config }),
        })
      )
      .then(async (res) => {
        if (!res.ok) {
          const body = (await res.json().catch(() => ({}))) as { error?: string };
          throw new Error(body.error ?? `job rejected (HTTP ${res.status})`);
        }
        const { jobId } = (await res.json()) as { jobId: string };
        solveHandle.start(jobId);
      })
      .catch((e) => endSolve(`Solve failed: ${(e as Error).message}`));
  });
  refreshSolveGate();

  // ---- preview (three.js) ----
  // Re-orient + re-seat the object mesh for the current flip: map every FOAM
  // source vertex through the pure transform (rotate about the bbox centre, then
  // the placeFlipped re-seat offset), then into three. The 8 source corners map
  // exactly onto placeFlipped's corners, so the mesh lines up with the domain box.
  function rebuildMesh(): void {
    if (!st) return;
    if (objMesh) {
      handles.scene.remove(objMesh);
      objMesh.geometry.dispose();
      objMesh = null;
    }
    const s = st.config.scale;
    const t = bakeTransform(scaleBox(st.bbox, s), st.config.flip, seatHeight(st.config.ground, st.config.floatHeight));
    const n = st.foamSrc.length / 3;
    const pos = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) {
      // scale each source vertex by `scale` (uniform, so it commutes with the
      // flip) before the pure re-orient/re-seat, so the mesh tracks scale + float.
      const v: Vec3 = [
        st.foamSrc[i * 3]! * s,
        st.foamSrc[i * 3 + 1]! * s,
        st.foamSrc[i * 3 + 2]! * s,
      ];
      const w = foamToThree(transformForBake(v, t));
      pos[i * 3] = w[0]!;
      pos[i * 3 + 1] = w[1]!;
      pos[i * 3 + 2] = w[2]!;
    }
    const geom = new THREE.BufferGeometry();
    geom.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    if (st.indices) geom.setIndex(new THREE.BufferAttribute(st.indices, 1));
    geom.computeVertexNormals();
    objMesh = new THREE.Mesh(geom, objMaterial);
    handles.scene.add(objMesh);
  }

  // The domain box: a grounded wireframe box of the current side, centred on the
  // placed object in x/y. Remapped to three via foamToThree (the min/max are
  // taken over both remapped corners, since the remap flips the y-axis sign).
  function rebuildDomainBox(): void {
    if (!st) return;
    if (domBox) {
      handles.scene.remove(domBox);
      disposeLine(domBox);
      domBox = null;
    }
    const dom = domainBox(placedBox(st), st.config.domain, st.config.ground);
    const a = foamToThree(dom.min);
    const b = foamToThree(dom.max);
    const tmin = new THREE.Vector3(
      Math.min(a[0]!, b[0]!),
      Math.min(a[1]!, b[1]!),
      Math.min(a[2]!, b[2]!)
    );
    const tmax = new THREE.Vector3(
      Math.max(a[0]!, b[0]!),
      Math.max(a[1]!, b[1]!),
      Math.max(a[2]!, b[2]!)
    );
    domBox = new THREE.Box3Helper(
      new THREE.Box3(tmin, tmax),
      new THREE.Color(0x2a9df4)
    );
    handles.scene.add(domBox);
  }

  // The freestream wind arrow: an arrow whose tail sits a short gap upstream of
  // the OBJECT's upwind face and whose head points AT the object (the flow
  // travels toward it). It scales with the OBJECT, not the domain — a
  // domain-scaled arrow (4–8× the object via the preset clearances) towers over
  // the building and its head dwarfs it, so the size follows the object's own
  // max dim (and the speed is irrelevant to geometry). The tail is rooted
  // OUTSIDE the object (upstream), never inside, so it reads as a direction not
  // a hidden shaft — the earlier centre-rooted arrow sat inside the mesh.
  function rebuildWindArrow(): void {
    if (!st) return;
    if (windArrow) {
      handles.scene.remove(windArrow);
      windArrow.dispose();
      windArrow = null;
    }
    const placed = placedBox(st);
    const c = bboxCenter(placed);
    const d = flowDirection(st.config.windAzimuth, st.config.windElevation);
    const maxDim = scaledMaxDim(st);
    // centre → the object's own upwind face (not the domain's). The arrow floats
    // clear of the object: the head tip stops a `gap` upstream of the upwind face
    // (never inside the mesh), and the shaft runs `len` further upstream from
    // there — so the arrow indicates the freestream without colliding with it.
    const reach = upwindReach(placed, c, d);
    const gap = 0.5 * maxDim;
    const len = reach + 0.6 * maxDim;
    // arrowSpec's upstream distance is centre → tail, so `reach + gap + len`
    // places the head tip at `reach + gap` from the centre (= `gap` clear of the
    // upwind face) and the tail `len` beyond that.
    const { base, dir } = arrowSpec(d, c, reach + gap + len);
    windArrow = new THREE.ArrowHelper(
      new THREE.Vector3(...foamToThree(dir)).normalize(),
      new THREE.Vector3(...foamToThree(base)),
      len,
      0x2a9df4,
      len * 0.25,
      len * 0.12
    );
    windArrow.visible = showWindArrow;
    handles.scene.add(windArrow);
  }

  // Fit the OBJECT to the view (not the domain box): the domain's preset
  // clearances grow it to 4–8× the object, so framing on it zooms way out. Frame
  // on the placed object bbox instead — the domain box + wind arrow extend past
  // it, but the object is the thing to see. Also scales the ground grid + the
  // clip planes/fog to the object's current size (the scale slider spans
  // 0.001–1000×, so a fixed 400 m grid / 3000 m far plane can't cover it).
  // Called automatically when the scale changes (the one control that changes
  // the object's size by orders of magnitude) and by the "Fit view" button.
  function fitView(): void {
    if (!st) return;
    const placed = placedBox(st);
    applyDefaultView(handles.camera, handles.controls, placed, handles.scene.fog);
    handles.sizeGround(scaledMaxDim(st));
  }

  // A flip re-grounds + re-centres the object, so all three preview pieces move.
  function rebuildAll(): void {
    rebuildMesh();
    rebuildDomainBox();
    rebuildWindArrow();
    updateDims();
  }

  // ---- control <-> state sync ----
  function syncFlipState(): void {
    if (!st) {
      flipState.textContent = "";
      return;
    }
    const f = st.config.flip;
    flipState.textContent = `x:${f.x}  y:${f.y}  z:${f.z}`;
  }

  // The S/M/L seg mirrors the active preset (presetForOffsets) — none when the
  // six clearances don't match a preset (the floor clearance nz must equal the
  // preset's own value, 0 grounded / offset free).
  function syncDomainControls(): void {
    if (!st) return;
    const active = presetForOffsets(scaledMaxDim(st), st.config.domain, st.config.ground);
    for (const [preset, b] of presetBtns)
      b.classList.toggle("active", preset === active);
  }

  // Write the six offset sliders + boxes from the config (no re-range).
  function loadDomainSliderValues(): void {
    if (!st) return;
    for (const k of Object.keys(domainSliders) as (keyof DomainOffsets)[]) {
      const v = st.config.domain[k];
      domainSliders[k].slider.value = String(v);
      domainSliders[k].box.set(v);
    }
  }

  // Rescale the six offset sliders to [0, 6×] and the height slider to [0, 10×]
  // the scaled max dim, then show the config's current values. The step =
  // maxDim/10 so the 2×/4×/8× presets land exactly on the grid.
  function loadDomainControls(maxDim: number): void {
    const hi6 = 6 * maxDim;
    const step = maxDim / 10;
    for (const k of Object.keys(domainSliders) as (keyof DomainOffsets)[]) {
      domainSliders[k].slider.min = "0";
      domainSliders[k].slider.max = String(hi6);
      domainSliders[k].slider.step = String(step);
    }
    height.slider.min = "0";
    height.slider.max = String(10 * maxDim);
    height.slider.step = String(step);
    loadDomainSliderValues();
    syncDomainControls();
  }

  // Scale / ground / height controls mirror the config. The Height slider (and
  // the "−z (floor)" clearance) are disabled when the ground is off — no ground →
  // no elevation, and a grounded solve's floor is the ground plane (z=0).
  function loadScaleControls(): void {
    if (!st) return;
    scale.slider.value = String(st.config.scale);
    scale.box.set(st.config.scale);
  }

  function syncGroundControls(): void {
    if (!st) return;
    groundTgl.classList.toggle("active", st.config.ground);
    height.slider.disabled = !st.config.ground;
    height.box.input.disabled = !st.config.ground;
    domainSliders.nz.slider.disabled = st.config.ground;
    domainSliders.nz.box.input.disabled = st.config.ground;
    // no ground plane in the solve → the preview's ground grid vanishes too
    // ("when i choose no ground, the bottom grid should vanish").
    handles.grid.visible = st.config.ground;
    refreshSolveGate();
  }

  function loadGroundControls(): void {
    if (!st) return;
    height.slider.value = String(st.config.floatHeight);
    height.box.set(st.config.floatHeight);
    syncGroundControls();
  }

  function loadWindControls(): void {
    if (!st) return;
    speed.slider.value = String(st.config.windSpeed);
    speed.box.set(st.config.windSpeed);
    az.slider.value = String(st.config.windAzimuth);
    az.box.set(st.config.windAzimuth);
    elev.slider.value = String(thetaDeg(st.config.windElevation));
    elev.box.set(thetaDeg(st.config.windElevation));
  }

  // The Mesh seg + boundary-layer toggle mirror the config's meshRefinement /
  // boundaryLayer (the active seg button is set from the config, not inferred).
  function syncMeshControls(): void {
    if (!st) return;
    for (const [ref, b] of meshBtns)
      b.classList.toggle("active", ref === st.config.meshRefinement);
    blTgl.classList.toggle("active", st.config.boundaryLayer);
    refreshSolveGate();
  }

  // The Solver seg mirrors the config's turbulenceModel.
  function syncSolverControls(): void {
    if (!st) return;
    for (const [model, b] of turbBtns)
      b.classList.toggle("active", model === st.config.turbulenceModel);
    refreshSolveGate();
  }

  function loadSolverControls(): void {
    if (!st) return;
    iters.slider.value = String(st.config.iterations);
    iters.box.set(st.config.iterations);
    syncSolverControls();
  }

  function clearPreview(): void {
    st = null;
    if (objMesh) {
      handles.scene.remove(objMesh);
      objMesh.geometry.dispose();
      objMesh = null;
    }
    if (domBox) {
      handles.scene.remove(domBox);
      disposeLine(domBox);
      domBox = null;
    }
    if (windArrow) {
      handles.scene.remove(windArrow);
      windArrow.dispose();
      windArrow = null;
    }
    scale.box.blank();
    height.box.blank();
    for (const k of Object.keys(domainSliders) as (keyof DomainOffsets)[])
      domainSliders[k].box.blank();
    syncFlipState();
    setStatus("Upload a PLY (Upload tab) to configure a bake.");
  }

  // Load one object for configuration: parse its PLY, recover the FOAM source
  // vertices + indices, load its saved config (or the default), sync every
  // control, and frame the preview on the placed object.
  async function loadObjectIntoSetup(id: string): Promise<void> {
    const obj = await objectStore.get(id);
    if (!obj) {
      clearPreview();
      objectSel.value = "";
      return;
    }
    const { mesh, bbox } = parseBuildingPly(obj.ply);
    const pos = mesh.geometry.attributes.position as THREE.BufferAttribute;
    const foamSrc = new Float32Array(pos.count * 3);
    for (let i = 0; i < pos.count; i++) {
      const f = threeToFoam([pos.getX(i), pos.getY(i), pos.getZ(i)]);
      foamSrc[i * 3] = f[0]!;
      foamSrc[i * 3 + 1] = f[1]!;
      foamSrc[i * 3 + 2] = f[2]!;
    }
    const indexAttr = mesh.geometry.index;
    const indices = indexAttr
      ? (indexAttr.array as Uint16Array | Uint32Array)
      : null;
    // the parsed mesh is already three-remapped + normals-computed; the preview
    // rebuilds its own geometry from foamSrc, so free this one (keep the bbox).
    mesh.geometry.dispose();
    (mesh.material as THREE.Material).dispose();

    const maxDim = objectMaxDim(bbox);
    const saved = await bakeConfigStore.get(id);
    st = {
      id,
      foamSrc,
      indices,
      bbox,
      // coalesce (not ??): a record saved before the mesh/solver fields existed
      // still gets their defaults rather than surfacing `undefined` in the
      // controls (see coalesceBakeConfig).
      config: coalesceBakeConfig(saved, defaultBakeConfig(id, maxDim, Date.now())),
    };
    loadDomainControls(scaledMaxDim(st));
    loadScaleControls();
    loadGroundControls();
    loadWindControls();
    syncMeshControls();
    loadSolverControls();
    syncFlipState();
    rebuildAll();
    fitView();
    setStatus(`Configuring "${obj.name}"`);
  }

  objectSel.addEventListener("change", () => {
    const id = objectSel.value;
    if (id) void loadObjectIntoSetup(id);
    else clearPreview();
  });

  // An object the Viewer's "Simulate" route wants configured on the next refresh,
  // so it lands on Setup with THAT object rather than the default first one.
  // Consumed (and cleared) by refresh().
  let pendingSelect: string | null = null;

  // Reload the object list (newest-first). A pending Select wins; otherwise keep
  // the current selection + unsaved edits when its object still exists; else load
  // the first object (or clear when there are none).
  async function refresh(): Promise<void> {
    const myGen = ++gen;
    const objs = (await objectStore.list()).sort(
      (a, b) => b.createdAt - a.createdAt
    );
    if (myGen !== gen) return; // a newer refresh started while we read the list
    objectSel.replaceChildren();
    for (const o of objs) {
      const opt = document.createElement("option");
      opt.value = o.id;
      opt.textContent = o.name;
      objectSel.appendChild(opt);
    }
    const want = pendingSelect;
    pendingSelect = null;
    if (want && objs.some((o) => o.id === want)) {
      objectSel.value = want;
      await loadObjectIntoSetup(want);
      return;
    }
    // capture in a const so the narrowed (non-null) type survives into the
    // `.some` callback (a `let`'s narrowing resets across a closure boundary).
    const cur = st;
    if (cur && objs.some((o) => o.id === cur.id)) {
      objectSel.value = cur.id; // keep the current object (preserve edits)
      return;
    }
    if (objs.length > 0) {
      const first = objs[0]!;
      objectSel.value = first.id;
      await loadObjectIntoSetup(first.id);
    } else {
      clearPreview();
      objectSel.value = "";
    }
  }

  return {
    refresh,
    select: (objectId) => {
      pendingSelect = objectId;
    },
    resume: () => handles.resume(),
    pause: () => handles.pause(),
  };
}
