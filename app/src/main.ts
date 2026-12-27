// Entry point: scene + case load. The top-bar control UI (case picker + the
// Display ▾ menu) lives in ui/controls.ts; the legend (top-right) and the
// axes/direction gizmo (bottom-left) are viewport overlays. Applying a display
// state to the scene (show/hide) is inlined here, since it needs the per-case
// field data.
import * as THREE from "three";
import { caseMode, type CaseEntry, type Manifest, type Sidecar } from "./data/cases";
import type { CaseNpz } from "./data/npz";
import {
  facadeCpStats,
  freestreamPRef,
  gridCoordArrays,
  pedestrianZoneStats,
  RHO,
} from "./data/metrics";
import { caseLabel, loadCase, loadManifest, loadSolvedCase } from "./ui/casePicker";
import { buildControls, type Controls } from "./ui/controls";
import { buildPointInspector, type PointInspector } from "./ui/pointInspector";
import { buildRoiControls, type RoiControls } from "./ui/roiControls";
import type { DisplayState } from "./ui/displayConfig";
import {
  particleCount,
  planeToAxis,
  quiverStep,
  seedSpacing,
  type FlowPlane,
} from "./ui/flowConfig";
import { planeLayer, planeReach, resolveFlowPlane, roiBox, roiDefaults, resolvePlane } from "./ui/flowPlane";
import { computeMetrics, renderMetricsPanel } from "./ui/metricsPanel";
import { mountProfileChart } from "./ui/profileChart";
import { probeProfiles } from "./data/profiles";
import { loadBuildingPly, parseBuildingPly, type BuildingMesh } from "./viewer/building";
import { makeNav } from "./ui/nav";
import {
  DEFAULT_PAGE,
  PAGES,
  targetPage,
  topbarVisibility,
  type Page,
  type ViewerMode,
} from "./ui/pages";
import { makeGallery } from "./ui/gallery";
import { solvedVariations } from "./ui/galleryCard";
import { fillSelect, makeLabelledSelect, makeSolvedPickers } from "./ui/solvedPickers";
import { makeWorkbench, type SolvedView } from "./ui/workbench";
import { bakeConfigStore } from "./data/bakeConfigStore";
import {
  bakeTransform,
  coalesceBakeConfig,
  defaultBakeConfig,
  placeFlipped,
  scaleBox,
  scaleVertices,
  transformThreeVertices,
  FLUID_PRESETS,
  type BakeConfig,
  type FluidPhase,
} from "./data/bakeConfig";
import { objectStore } from "./data/objectStore";
import type { SolvedJob } from "./data/workbenchModel";
import { workbenchStore } from "./data/workbenchStore";
import { forgetWorkbenchFields, getEmbeddedField } from "./solve/embeddedFields";
import { jobToUiState } from "./solve/uiState";
import { renderConvergence } from "./ui/solveProgress";
import {
  dataFileName,
  dataReadme,
  fieldStats,
  reportSections,
  type ReportInput,
} from "./report/reportContent";
import { dataZipFiles, zipBytes } from "./report/reportData";
import { buildReportHtml, printReport, saveBlob } from "./report/reportHtml";
import {
  axisSeedPlane,
  bboxCenter,
  bboxMaxDim,
  displayScale,
  entryFaceSeeds,
  foamToThree,
  flowDirection,
  flowMinSpeed,
  inRegion,
  integrateStreamline,
  particleLifeBand,
  planeSeedGrid,
  windArrowSpec,
  type BBox,
  type GridBox,
  type UniformField,
  type Vec3,
} from "./viewer/geometry";
import { planeBasis, planeOffset, type Plane } from "./viewer/plane";
import { buildPlaneHandle, type PlaneHandle } from "./viewer/planeHandle";
import { attachProbe, type ProbeHandles } from "./viewer/probe";
import { buildForceArrows } from "./viewer/forceArrows";
import {
  buildAxisGizmo,
  gizmoLocalPosition,
} from "./viewer/axisGizmo";
import { formatReadout, type CoordMode } from "./viewer/cameraSpherical";
import { shouldReframe } from "./viewer/cameraView";
import { createLegend, renderLegend, scaleForMode } from "./viewer/legend";
import { applyDefaultView, createScene } from "./viewer/scene";
import { buildStreamlines } from "./viewer/streamlines";
import { buildVectorQuiver, planeQuiverSamples, quiverSamples } from "./viewer/vectors";
import {
  buildScalarPlaneMesh,
  planeScalarGrid,
} from "./viewer/planeScalar";
import {
  advanceParticles,
  makeParticles,
  type Particle,
  type ParticleOpts,
} from "./viewer/particles";
import { makeParticleField, type ParticleField } from "./viewer/particlesScene";
import { flowEmphasis } from "./viewer/flowEmphasis";
import { SCENE_BG, speedLut } from "./viewer/color";
import { buildWindIndicator } from "./viewer/windIndicator";

// ── SECTION: module scope — DOM handles, module state, small helpers (setStatus / disposeGroup) ──

const app = document.getElementById("app");

// Unit normals of the three axis-aligned planes, indexed by held axis
// (0=YZ/x, 1=XZ/y, 2=XY/z). The plane pinning zeroes the component along ±n,
// so the sign is irrelevant — one shared mapping for the XY/YZ/XZ presets until
// the arbitrary (self-defined) plane supplies its own normal.
const AXIS_NORMAL: Vec3[] = [
  [1, 0, 0],
  [0, 1, 0],
  [0, 0, 1],
];
const viewportEl = document.getElementById("viewport");
const statusEl = document.getElementById("status");
const metricsEl = document.getElementById("metrics");
// wake-profiles chart (Phase 6 C2): a persistent aside block, mounted once at
// init and updated per load in renderCase (null until the aside exists).
let profileChart: ReturnType<typeof mountProfileChart> | null = null;
// three-page routing (P3.8): the nav slot, the viewer's case picker, the
// object-mode block, and the three page bodies. main.ts shows/hides these.
const navEl = document.getElementById("nav");
const controlsEl = document.getElementById("controls");
const objectModeEl = document.getElementById("object-mode");
const pageGalleryEl = document.getElementById("page-gallery");
const pageWorkbenchEl = document.getElementById("page-workbench");
const pageViewerEl = document.getElementById("page-viewer");
// the top-bar nav + case picker + object-mode block, and the three page bodies,
// are all required — the app can't function without them, so guard-and-throw
// (like #app/#viewport above) and use them directly from here on.
if (
  !app ||
  !viewportEl ||
  !navEl ||
  !controlsEl ||
  !objectModeEl ||
  !pageGalleryEl ||
  !pageWorkbenchEl ||
  !pageViewerEl
)
  throw new Error("#app/#viewport/#topbar/#pages element missing");
// The `throw` guard above narrows these at module scope, but that narrowing does
// not cross into main()'s nested closures — so bind each required element to a
// non-null const here (the same idiom as `viewport` below) and use those from
// inside main. The nullable *El lookups exist only to feed the guard.
const viewport: HTMLElement = viewportEl;
const navBar: HTMLElement = navEl;
const controlBar: HTMLElement = controlsEl;
const objectMode: HTMLElement = objectModeEl;
const galleryPage: HTMLElement = pageGalleryEl;
const workbenchPage: HTMLElement = pageWorkbenchEl;
const viewerPage: HTMLElement = pageViewerEl;

function setStatus(t: string): void {
  if (statusEl) statusEl.textContent = t;
}

/** Dispose a group's geometry + materials (arrows/sprites/lines). */
function disposeGroup(g: THREE.Group): void {
  g.traverse((o) => {
    const obj = o as THREE.Mesh & {
      instanceColor?: THREE.InstancedBufferAttribute | null;
    };
    if (obj.geometry) obj.geometry.dispose();
    obj.instanceColor?.dispose();
    const mat = obj.material as
      | THREE.Material
      | THREE.Material[]
      | undefined;
    if (mat)
      (Array.isArray(mat) ? mat : [mat]).forEach((m) => {
        const sm = m as THREE.Material & { map?: THREE.Texture | null };
        sm.map?.dispose();
        m.dispose();
      });
  });
}

// ── SECTION: main() — boot + the whole viewer (one big closure; TOC below) ──

async function main(): Promise<void> {
  const handles = createScene(viewport);

  // ── § boot — scene, legend, axis gizmo, coord readout, ROI + point inspector ──
  // colour legend (top-right); the streamline/vector LUT is |U| (speed)
  const legendEl = createLegend();
  legendEl.style.display = "none";
  viewport.appendChild(legendEl);

  // axes/direction gizmo (bottom-left): camera-parented triad + camera readout
  const gizmo = buildAxisGizmo();
  handles.camera.add(gizmo);
  handles.scene.add(handles.camera); // required for camera-parented children
  const gizmoReadout = document.createElement("div");
  gizmoReadout.className = "gizmo-readout";
  viewport.appendChild(gizmoReadout);

  // coordinate readout mode (Cartesian / Spherical) + its dropdown. The dropdown
  // lives in the metrics aside, below the metrics sections. renderMetricsPanel
  // rebuilds only its .metrics-body child, so this block (appended once here)
  // is left untouched across case reloads.
  let coordMode: CoordMode = "spherical";
  const coordControl = document.createElement("div");
  coordControl.className = "coord-control";
  const coordLabel = document.createElement("span");
  coordLabel.className = "coord-label";
  coordLabel.textContent = "Coordinates";
  const coordSelect = document.createElement("select");
  for (const [val, lab] of [
    ["spherical", "Spherical"],
    ["cartesian", "Cartesian"],
  ] as const) {
    const o = document.createElement("option");
    o.value = val;
    o.textContent = lab;
    coordSelect.appendChild(o);
  }
  coordSelect.value = coordMode;
  coordSelect.addEventListener("change", () => {
    coordMode = coordSelect.value as CoordMode;
    pointInspector?.setMode(coordMode); // the point inspector shares this mode
  });
  coordControl.append(coordLabel, coordSelect);
  metricsEl?.appendChild(coordControl);

  // Region-of-interest block (above the point inspector): six X−/X+/… sliders
  // that narrow the box both flow renderers honour. Appended before the point
  // inspector so it sits "just above" it. onRoi rebuilds the flow (the hoisted
  // rebuilders + controls are set before any user interaction fires this — the
  // same deferred-read pattern as the point-inspector's shared-mode closure).
  let roiControls: RoiControls | null = null;
  if (metricsEl) {
    roiControls = buildRoiControls(metricsEl, () => {
      rebuildStreamlines();
      rebuildVectors();
      rebuildContour(); // the contour's footprint is the ROI projection
      rebuildParticles(); // the particles seed inside the ROI — reseed on change
      applyFlowVisibility(controls.state());
      syncPlaneHandle(); // the handle footprint is the ROI projection
    });
  }

  // point-inspection block (below the coordinate readout): enter a point in
  // Cartesian or spherical coords and read Ux/Uy/Uz/|U|/p/Cp there. Built once
  // and appended to the aside here; renderMetricsPanel never touches it, so it
  // persists across case reloads. null when there is no #metrics aside.
  let pointInspector: PointInspector | null = null;
  if (metricsEl) {
    pointInspector = buildPointInspector(metricsEl);
    pointInspector.setMode(coordMode); // follow the shared coordinate mode
  }

  // wake-profiles block (Phase 6 C2): vertical |U|-vs-height probe lines — a
  // persistent sibling like the point-inspector block; renderCase updates it
  // per load.
  if (metricsEl) profileChart = mountProfileChart(metricsEl);

  // click-to-probe readout (tooltip; hidden until the first successful probe)
  const probeEl = document.createElement("div");
  probeEl.className = "probe-readout";
  probeEl.style.display = "none";
  viewport.appendChild(probeEl);
  handles.onFrame = () => {
    // recompute the corner each frame so it stays pinned across resizes, and
    // counter-rotate the camera-parented triad so it tracks WORLD axes (not the
    // screen): worldQuaternion = camera.quaternion · gizmo.quaternion = identity.
    gizmo.position.copy(gizmoLocalPosition(handles.camera, -0.78, -0.78, 20));
    gizmo.quaternion.copy(handles.camera.quaternion).invert();
    const pos = handles.camera.position.toArray() as Vec3;
    gizmoReadout.textContent = formatReadout(coordMode, pos);
    stepParticlesFrame(); // C4: advance the particle field + rewrite its buffers
    probe?.frame(); // keep the probe tooltip paired with its (moving) dot
  };

  // per-case scene objects
  // ── § viewer state — scene refs, per-case field state, viewerMode, camera framing ──
  let building: BuildingMesh | null = null;
  let stream: THREE.LineSegments | null = null;
  let vectors: THREE.Group | null = null;
  // scalar-contour plane (C3): the |U|-textured quad grid on the active plane.
  // Present only when the toggle is on AND a plane (not "3d") is active —
  // created/disposed by rebuildContour.
  let contour: THREE.Mesh | null = null;
  // Lagrangian particle field (C4): the pure advection state + its THREE.Points,
  // + the per-case inputs cached so the per-frame step doesn't re-derive them.
  // Present only when a field is loaded AND the toggle is on — created/disposed
  // by rebuildParticles, stepped every frame by stepParticlesFrame.
  let particles: Particle[] | null = null;
  let particleField: ParticleField | null = null;
  let particleRegion: BBox | null = null;
  // the cut plane the field is confined to (null in "3d" = the 3-D volume);
  // set by rebuildParticles, read by stepParticlesFrame each frame.
  let particlePlane: Plane | null = null;
  let particleUInf = 0;
  let particleDInf: Vec3 = [0, 1, 0];
  let particleSolid: BBox | null = null;
  // the life band (SIM-seconds) = the domain traverse time at this U∞ (the
  // pure `particleLifeBand`), so a particle always lives long enough to cross
  // the whole domain once; null = no freestream → the seam's default band.
  let particleLife: [number, number] | null = null;
  let particleLastNow = 0;
  // the position/colour buffers need (re)writing: set by rebuildParticles and
  // by every advancing step; stepParticlesFrame writes them only when dirty, so
  // a frozen field (speed 0) does not re-upload unchanged buffers every frame.
  let particleDirty = false;
  let windInd: THREE.Group | null = null;
  let forces: THREE.Group | null = null;
  let probe: ProbeHandles | null = null;
  // the self-defined ("custom") plane's drag handle — present only when
  // Plane = Custom; created/disposed/updated by syncPlaneHandle.
  let planeHandle: PlaneHandle | null = null;
  // case-load generation: a load is superseded if a newer one started after it
  let gen = 0;
  // the currently-loaded case (read by the Ground/Float toggle handler)
  let currentEntry: CaseEntry | null = null;
  // the currently-viewed uploaded object (set in viewSolvedResult, read by
  // resyncObjectMode to keep the object-mode block in sync on rename/delete).
  let currentObjectId: string | null = null;
  // the cache key of the live-solved result on screen (null for a baked case
  // or a mesh-only object) — the solved pickers seed their cascade from it so
  // they reflect the field being viewed.
  let currentSolvedKey: string | null = null;
  // the workbench that OWNS the solved result on screen (null = no archived
  // workbench carries it, or a baked/mesh-only view) — the solved-mode top-bar
  // pickers offer the OWNER's solved objects + combos, so a result opened from
  // another workbench's gallery card doesn't show the active workbench's.
  let solvedView: SolvedView | null = null;
  // the decoded field currently on screen (set in renderCase, cleared in
  // clearFieldAndOverlays) — the ⤓ Report field statistics and the ⤓ Data
  // zip's .npz reuse it instead of re-fetching + re-decoding.
  let currentNpz: CaseNpz | null = null;
  // the viewed object's PLACED bbox (post scale/flip/float — the solve's FOAM
  // frame; `b.bbox` in renderCase) — the report's object dimensions.
  let currentPlaced: BBox | null = null;

  // per-case field state (set in load)
  let slVel: UniformField | null = null;
  let slPres: UniformField | null = null;
  let slPRef = 0;
  let slQ = 1;
  let slVMax: number | null = null;
  let slBBox: BBox | null = null;
  let slGrid: GridBox | null = null;
  // The adaptive default framing (camera target + distance AND the clip-plane/
  // fog rescale that goes with it) is re-applied whenever the loaded object's
  // placed bbox is materially different from the one the camera is framed to —
  // a new object, a rescaled re-solve, or a different float/ground position.
  // A speed/θ/φ switch of the SAME object (identical bbox) keeps the user's
  // orbited camera. Without this, framing a small object first and then
  // loading a big one leaves the fog far + clip far sized for the small object
  // — the big one fades into the fog (or clips) instead of fitting the view.
  let framedBBox: BBox | null = null;

  // Which thing the Viewer page is showing right now: nothing yet (empty cache),
  // a baked CFD case (full field), or a SOLVED uploaded object (mesh + the
  // solve's field). Drives the top bar: the case picker shows only in "case"
  // mode, the object-mode block only in "solved" mode, and the metrics aside
  // only when a field is loaded.
  let viewerMode: ViewerMode = "empty";

  let man: Manifest;
  try {
    man = await loadManifest();
  } catch (e) {
    setStatus(`no cache yet (run scripts/stage_public.py): ${(e as Error).message}`);
    return;
  }
  // No baked cases isn't fatal: the viewer can still show uploaded objects and
  // the upload page is always available, so don't bail here — just note it.
  // (The old early-return made a fresh clone with no cache show a blank app.)
  if (man.cases.length === 0) {
    setStatus("no pre-baked cases yet — upload a PLY to get started");
  }

  // ── SECTION: legend + display state — refreshLegend / applyFlowVisibility / applyDisplay / flowView ──
  function refreshLegend(): void {
    if (slVMax == null) return; // no case loaded yet
    renderLegend(legendEl, scaleForMode("speed", slVMax), "|U| (m/s)");
    legendEl.style.display = "";
  }

  // flow-object visibility only (stream/vectors). onFlow rebuilds those two and
  // needs their .visible set, but a flow sub-control affects neither the legend
  // nor any other overlay — so onFlow calls THIS, not the full applyDisplay.
  function applyFlowVisibility(state: DisplayState): void {
    if (stream) stream.visible = state.flowVisible && state.flow === "streamlines";
    if (vectors) vectors.visible = state.flowVisible && state.flow === "vectors";
    // the contour is a plane texture, not a mode — it shows whenever the flow is
    // visible, independent of streamlines/vectors (its own on/off + "3d" guard
    // live in rebuildContour).
    if (contour) contour.visible = state.flowVisible;
    // the particle field is a volume overlay like the contour — it shows whenever
    // the flow is visible, independent of the streamlines/vectors mode (its own
    // on/off guard lives in rebuildParticles).
    if (particleField) particleField.points.visible = state.flowVisible;
  }

  // ---- apply a full display state to the scene ----
  function applyDisplay(state: DisplayState): void {
    applyFlowVisibility(state);
    if (windInd) windInd.visible = state.windIndicator;
    if (forces) forces.visible = state.forceArrows;
    handles.grid.visible = state.groundPlane;
    refreshLegend();
  }

  // ── SECTION: flow rebuild — streamlines / vectors / contour / particles + flowPlaneOf (one physical plane) ──
  // Shared flow-plane view, resolved ONCE per rebuild so the streamline seeder
  // and the vector quiver draw the SAME neighbourhood and the SAME held
  // coordinate (they must not drift apart). Reads `controls`/`currentEntry`/`sl*`
  // — set before these are ever called. Returns null when no field is loaded;
  // rebuilders re-apply visibility via `applyDisplay`.
  function flowView() {
    const vel = slVel;
    const bbox = slBBox;
    const grid = slGrid;
    const entry = currentEntry;
    if (!vel || !bbox || !grid || !entry) return null;
    const f = controls.flow();
    // held coordinate: the Position slider's world-metre value, rescaled by
    // syncPlaneDomain on case load / plane change and defaulted to the building
    // centre along the held axis. resolvePlane (the pure, unit-tested seam) maps
    // plane+pos to a spec; the layer is snapped so BOTH renderers sit on the same
    // physical layer (not one exact + one snapped).
    const spec = resolvePlane(f.plane, f.position);
    const layer = spec ? planeLayer(spec, grid) : null;
    // The region both flow renderers honour = the ROI (the single BBox that keeps
    // the arrows and the streamlines in step). Building-centre-relative offsets
    // from the bbox centre; the ROI panel's live sliders drive it, defaulting to
    // the FULL domain the CFD was solved on (roiDefaults) when the user hasn't
    // narrowed it — or when there is no aside to read the panel from.
    const centre = bboxCenter(bbox);
    const off = roiControls ? roiControls.read() : roiDefaults(centre, grid);
    const region = roiBox(centre, grid, off);
    // the canonical { normal, point } plane (null for "3d"): for a self-defined
    // plane it is `centre + offset·normal`; for the XY/YZ/XZ presets it is the
    // axis-aligned plane through the held coordinate. The custom seeder + drag
    // handle read this; the axis-aligned renderers keep their own snapped-layer
    // path (unchanged).
    const plane = resolveFlowPlane(f.plane, f.position, f.normal, f.offset, centre);
    return {
      vel, bbox, grid, entry, f,
      axis: spec?.axis ?? null, spec, layer, region, centre, plane,
    };
  }

  function rebuildStreamlines(): void {
    const v = flowView();
    if (!v) return;
    // object-relative display scale (1 = the 42 m tower the sizes were tuned
    // for): the seed spacing AND the integration step both multiply by it, so
    // a small object gets closely-spaced, finely-stepped lines (seeds-per-
    // object-width + smoothness-per-object stay constant) and a big one the
    // tower-tuned spacing.
    const k = displayScale(v.bbox);
    const spacing = seedSpacing(v.f.density, k);
    const dInf = flowDirection(v.entry.az, v.entry.el);
    let baseSeeds: Vec3[];
    let planeNormal: Vec3 | undefined;
    if (v.f.plane === "custom") {
      // self-defined plane: seed a constant-spacing grid ON it within the ROI's
      // in-plane footprint (planeSeedGrid), pinned to its normal (not a voxel
      // layer — the plane is trilinearly sampled at arbitrary orientation).
      const plane = v.plane!;
      const { u: uAxis, v: vAxis } = planeBasis(plane.normal);
      baseSeeds = planeSeedGrid(plane.point, uAxis, vAxis, spacing, v.region);
      planeNormal = v.f.pinToPlane ? plane.normal : undefined;
    } else if (v.spec) {
      // axis-aligned preset: seed ON the snapped layer (v.layer.pos) so the
      // streamlines sit on the same plane as the vector quiver, not half a voxel
      // off it; span the region's in-plane extent (unchanged behaviour).
      baseSeeds = axisSeedPlane(v.spec.axis, v.bbox, v.grid, spacing, {
        position: v.layer!.pos,
        region: v.region,
      });
      planeNormal = v.f.pinToPlane ? AXIS_NORMAL[v.spec.axis] : undefined;
    } else {
      // 3D mode: seed the region's flow-entry face (argmax|d| axis, at the face
      // the wind enters) over the full in-plane cross-section, so the whole domain
      // — not just a building-sized upstream rake — is covered.
      baseSeeds = entryFaceSeeds(dInf, v.bbox, v.grid, spacing, v.region);
    }
    // The 3D seeder places every seed on a region face (its in-plane spans are
    // clipped to the region), so for it this filter is a no-op; the plane seeder
    // keeps a single held coordinate that a narrowed ROI can push outside the
    // region, in which case the filter drops those seeds (a slanted custom plane
    // likewise loses the seeds its normal-direction span leaves outside the
    // axis-aligned ROI). Kept so a future seeding change can't draw outside the ROI.
    const seeds = baseSeeds.filter((s) => inRegion(s, v.region));
    // Pinned (default, v.f.pinToPlane): hold the cut plane (the axis-aligned
    // normal for the XY/YZ/XZ presets, or the custom plane's normal) so a plane
    // mode draws a clean 2D slice for any wind direction. Free: omit it — integrate
    // the full 3D velocity so the path may leave the plane (only the seed stays on
    // it). 3D mode (no plane) integrates the full 3D velocity either way.
    // Colour/emphasis stay on the true |U| (see integrateStreamline).
    const lines = seeds.map((s) =>
      integrateStreamline(v.vel, s, {
        // arc-length step scaled with the object (the 0.5 m tower-tuned value):
        // a 2 m object integrates at 0.024 m/step so the paths read smooth at
        // its size; maxSteps 2000 keeps the same relative max path length.
        step: 0.5 * k,
        // the noise floor RELATIVE to this flow's U∞ (1%): the old absolute
        // 0.1 default was a 10 m/s number and silently drew nothing for any
        // result solved slower (the 0.001 m/s sphere ran all 1-point lines).
        minSpeed: flowMinSpeed(v.entry.speed),
        solid: v.bbox,
        region: v.region,
        ...(planeNormal ? { planeNormal } : {}),
      })
    );
    if (stream) {
      handles.scene.remove(stream);
      stream.geometry.dispose();
    }
    stream = buildStreamlines(lines, v.entry.speed, dInf);
    handles.scene.add(stream);
  }

  function rebuildVectors(): void {
    const v = flowView();
    if (!v) return;
    const vsamples =
      v.f.plane === "custom"
        // self-defined plane: sample ON it via trilinear interpolation (no voxel
        // layer exists to read — planeQuiverSamples seeds a grid on the plane).
        ? planeQuiverSamples(v.vel, v.plane!, {
            step: quiverStep(v.f.density),
            // solid test RELATIVE to this flow's U∞ (1%) — the old absolute
            // 0.15 default assumed a ~10 m/s flow and dropped every vector in
            // a slower-solved result (same blind spot as the streamline floor).
            minSpeed: flowMinSpeed(v.entry.speed),
            region: v.region,
          })
        : quiverSamples(v.vel, {
            step: quiverStep(v.f.density),
            minSpeed: flowMinSpeed(v.entry.speed),
            // bound to the ROI (full domain by default — where the streamlines
            // reach); on a plane, pin the held axis to the snapped layer.
            region: v.region,
            ...(v.spec && v.layer
              ? { planeAxis: v.spec.axis, planeIndex: v.layer.index }
              : {}),
          });
    if (vectors) {
      handles.scene.remove(vectors);
      disposeGroup(vectors);
    }
    vectors = buildVectorQuiver(
      vsamples,
      v.entry.speed,
      v.f.vectorScale,
      flowDirection(v.entry.az, v.entry.el),
      SCENE_BG,
      displayScale(v.bbox)
    );
    handles.scene.add(vectors);
  }

  // The ONE physical plane the flow draws: the custom plane itself, or — for
  // the XY/YZ/XZ presets — the flow's SNAPPED voxel layer (the held coordinate
  // replaced by `v.layer.pos`), so a consumer sits on the same physical plane
  // the streamlines/vectors draw, never half a voxel off. Null for "3d". The
  // contour texture and the plane-confined particles both read THIS, so they
  // can't drift from each other or from the flow.
  function flowPlaneOf(v: {
    plane: Plane | null;
    spec: { axis: 0 | 1 | 2 } | null;
    layer: { pos: number } | null;
    f: { plane: string };
  }): Plane | null {
    if (!v.plane) return null;
    if (v.f.plane !== "custom" && v.spec && v.layer) {
      const point: Vec3 = [v.plane.point[0]!, v.plane.point[1]!, v.plane.point[2]!];
      point[v.spec.axis] = v.layer.pos;
      return { normal: v.plane.normal, point };
    }
    return v.plane;
  }

  // Scalar-contour plane (C3): a semi-transparent vertex-colored quad grid on the
  // active flow plane, textured by |U| through the SAME speed LUT the legend +
  // quiver use (slVMax = U∞), so the on-plane color reads exactly like the
  // on-screen colorbar. It sits on the SAME physical plane the flow draws
  // (flowPlaneOf) within the same ROI footprint (flowView's `region`), so it is
  // additive — it coexists with the mode + path rather than competing with them.
  // A static |U| texture: it is NEVER rebuilt by a Pinned/Free toggle (pin only
  // changes the streamline integrator). No field, a "3d" plane (no plane to
  // contour — flowView returns plane null), or the toggle off all dispose + skip.
  function rebuildContour(): void {
    if (contour) {
      handles.scene.remove(contour);
      contour.geometry.dispose();
      (contour.material as THREE.Material).dispose();
      contour = null;
    }
    const v = flowView();
    if (!v || !v.f.contour) return;
    const contourPlane = flowPlaneOf(v);
    if (!contourPlane) return;
    const grid = planeScalarGrid(v.vel, contourPlane, v.region, {
      step: quiverStep(v.f.density),
    });
    contour = buildScalarPlaneMesh(grid, slVMax ?? 0);
    contour.visible = controls.state().flowVisible;
    handles.scene.add(contour);
  }

  // Lagrangian particle field (C4): seed points advected client-side by the
  // trilinear velocity field, drawn as a THREE.Points of dust that the flow
  // carries through the corner jets + wake. Created/disposed here (mirrors
  // rebuildContour); the per-frame motion lives in stepParticlesFrame. Off by
  // default; coexists with the streamlines/vectors + contour. A 3-D VOLUME
  // effect in "3d" mode, but when a specific plane is selected (XY/YZ/XZ/
  // Custom) the dust is CONFINED to that plane — seeded on the flow's plane
  // (flowPlaneOf, the same physical plane the contour + flow draw) and advanced
  // along the in-plane component of the field — never the whole volume. Either
  // way it is limited to the ROI (flowView's `region`). The three particle
  // sub-controls are its OWN: the count tracks `particleDensity` (NOT the
  // flow's density), the dot size is `particleSize`, the advection rate
  // `particleSpeed` (× real time, read live by stepParticlesFrame).
  // The particle seam options, read from the per-case state — the ONE place
  // they're assembled, so seed / warmup / per-frame reseed can't drift apart.
  function particleOpts(): ParticleOpts {
    return {
      solid: particleSolid ?? undefined,
      minSolidSpeed: flowMinSpeed(particleUInf),
      ...(particleLife ? { life: particleLife } : {}),
      ...(particlePlane ? { plane: particlePlane } : {}),
    };
  }

  function rebuildParticles(): void {
    if (particleField) {
      handles.scene.remove(particleField.points);
      particleField.dispose();
      particleField = null;
    }
    particles = null;
    particleRegion = null;
    particlePlane = null;
    particleLife = null;
    particleDirty = false;
    const v = flowView();
    if (!v || !v.f.particles) return;
    // count tracks the particle Density sub-control, in a range that reads as
    // fine dust without overloading the point shader (particleCount is the one
    // derivation, so the slider and the field can't disagree).
    const n = particleCount(v.f.particleDensity);
    particleRegion = v.region;
    particleUInf = slVMax ?? v.entry.speed;
    particleDInf = flowDirection(v.entry.az, v.entry.el);
    particleSolid = v.bbox;
    // a specific plane confines the dust to it; "3d" keeps the 3-D volume.
    const plane = flowPlaneOf(v);
    particlePlane = plane;
    // minSolidSpeed RELATIVE to the particle U∞ (1%): the old absolute 0.1
    // default would count a slow-flow particle passing through a HOLE as
    // stuck and reseed it. ONE floor for the whole particle life — the
    // warmup/seed stuck rule and the per-frame stuck rule (stepParticlesFrame)
    // both use flowMinSpeed(particleUInf), so reseeding behaviour can't change
    // between the first frame and the next.
    // The life band is the DOMAIN TRAVERSE TIME at this U∞ (pure
    // `particleLifeBand`, +0–25 % jitter): age accumulates in SIM-seconds and
    // the Speed slider scales sim-seconds per real second, so the REAL
    // lifespan = traverse / speed — inversely proportional to the slider, and
    // every particle always lives exactly long enough to cross the whole
    // domain once (a 0.001 m/s flow at 100× was re-seeding every ~20 ms of
    // real life under the old fixed 1.5–4 sim-s band — before any motion was
    // visible). null for a no-freestream field → the seam's default band.
    // ONE band for the whole particle life: seed (makeParticles), the warmup
    // reseed and every per-frame reseed (stepParticlesFrame) all draw from
    // the same particleOpts(), so lifespans can't drift between them.
    particleLife = particleLifeBand(v.region, particleDInf, particleUInf);
    const opts = particleOpts();
    particles = makeParticles(n, v.region, Math.random, opts);
    // warmup read (dt 0): populate each particle's speed/dir from the field so
    // the first draw is coloured (not a blue flash) + reseed any that landed in
    // the building solid (the field is zeroed there).
    advanceParticles(particles, v.vel, 0, v.region, Math.random, opts);
    particleField = makeParticleField(n, v.f.particleSize);
    particleField.points.visible = controls.state().flowVisible;
    handles.scene.add(particleField.points);
    // the fresh buffers are unwritten — stepParticlesFrame must write them once
    // (even if the field is frozen at speed 0, so a rebuild-while-paused shows
    // the seeded dust rather than an empty buffer at the origin).
    particleDirty = true;
  }

  // Step every particle one frame and (when dirty) rewrite its buffer
  // attributes in place. Runs each frame from onFrame (the setAnimationLoop
  // frame); no-op while the field is off/hidden or no case is loaded. `dt` =
  // clamped real elapsed time × the particle Speed sub-control, so at 1× a
  // freestream particle crosses the domain at its physical speed and at 0× the
  // dust freezes in place; a stall (tab switch) can't teleport the field. The
  // speed is read LIVE from controls each frame (the slider is particle-only,
  // so no rebuild is needed to take effect).
  function stepParticlesFrame(): void {
    if (!particleField || !particles || !particleRegion || !slVel) return;
    if (!particleField.points.visible) return;
    const now = performance.now();
    const realDt = particleLastNow ? Math.min((now - particleLastNow) / 1000, 0.05) : 0;
    particleLastNow = now;
    if (realDt <= 0) return;
    const dt = realDt * controls.flow().particleSpeed;
    if (dt > 0) {
      advanceParticles(particles, slVel, dt, particleRegion, Math.random, particleOpts());
      particleDirty = true;
    }
    // write the buffers only when something changed — a fresh rebuild (the
    // warmup seeds) or an advancing step; a frozen field keeps its last frame.
    if (!particleDirty) return;
    const pos = particleField.positions;
    const col = particleField.colors;
    const uInf = particleUInf;
    const dx = particleDInf[0]!,
      dy = particleDInf[1]!,
      dz = particleDInf[2]!;
    const bg0 = SCENE_BG[0]!,
      bg1 = SCENE_BG[1]!,
      bg2 = SCENE_BG[2]!;
    for (let i = 0; i < particles.length; i++) {
      const p = particles[i]!;
      const t = foamToThree(p.pos);
      pos.setXYZ(i, t[0]!, t[1]!, t[2]!);
      // bake the speed-LUT colour by the SAME flowEmphasis the streamlines use
      // (faint upwind, full in the wake) so the dust reads like the lines.
      const w = flowEmphasis(p.speed, uInf, p.dir[0]! * dx + p.dir[1]! * dy + p.dir[2]! * dz);
      const c = speedLut(p.speed, uInf);
      col.setXYZ(i, (bg0 + w * (c[0]! - bg0)) / 255, (bg1 + w * (c[1]! - bg1)) / 255, (bg2 + w * (c[2]! - bg2)) / 255);
    }
    particleField.commit();
    particleDirty = false;
  }

  // The self-defined-plane drag handle, kept in lockstep with the flow state:
  // present only when Plane = Custom, repositioned when the equation/ROI/case
  // changes, and removed otherwise. On a drag it emits the new plane, which is
  // folded back into the equation readouts (setCustomPlane) and re-rendered —
  // the pure state is the single source of truth; the handle + inputs are thin
  // adapters. During a drag it also parks OrbitControls so the two don't fight.
  // ── § plane handle + domain sync — the custom-plane UI adapter + the plane-domain push into controls ──
  function syncPlaneHandle(): void {
    const v = flowView();
    if (!v || v.f.plane !== "custom" || !v.plane) {
      planeHandle?.dispose();
      planeHandle = null;
      return;
    }
    const plane: Plane = v.plane;
    // the handle's tip + normal arrow are tower-tuned metres — scale them with
    // the (possibly different) object of the loaded case.
    const k = displayScale(v.bbox);
    if (planeHandle) {
      planeHandle.update(plane, v.centre, v.region, k);
      return;
    }
    planeHandle = buildPlaneHandle({
      scene: handles.scene,
      camera: handles.camera,
      canvas: handles.renderer.domElement,
      plane,
      center: v.centre,
      region: v.region,
      scale: k,
      onPlaneChange: (p) => {
        // Read the CURRENT centre (not the handle-creation `v.centre`): a case
        // reload while still on Custom reuses this handle via `update()` and never
        // rebinds onPlaneChange, so the offset must be measured against the loaded
        // building's centre. flowView()'s centre is stable across a drag (only the
        // plane moves), so re-reading it here is always correct.
        const cur = flowView();
        if (!cur) return;
        controls.setCustomPlane(p.normal, planeOffset(p, cur.centre));
        rebuildStreamlines();
        rebuildVectors();
        rebuildContour();
        applyFlowVisibility(controls.state());
      },
      setInteracting: (busy) => {
        handles.controls.enabled = !busy;
      },
    });
  }

  // the world-metre domain of one grid axis (origin … last layer, in spacing
  // steps) + a default value at the building centre (domain mid when no bbox).
  // Used by the flow-plane Position slider so its domain policy (and the
  // no-bbox fallback) lives in one place.
  function axisDomain(axis: number): {
    min: number;
    max: number;
    step: number;
    centre: number;
  } | null {
    const grid = slGrid;
    if (!grid) return null;
    const o = grid.origin[axis]!;
    const sp = grid.spacing[axis]!;
    const n = grid.dims[axis]!;
    const centre = slBBox
      ? 0.5 * (slBBox.min[axis]! + slBBox.max[axis]!)
      : o + ((n - 1) / 2) * sp;
    return { min: o, max: o + (n - 1) * sp, step: sp, centre };
  }

  // scale the flow-plane Position slider to the case's world metres along the
  // held axis (rescaled on case load + on plane change), centred on the building.
  // No-op for "3d" (no held axis — the row is hidden by the controls) and until
  // a case is loaded (no grid yet).
  function syncPlaneDomain(plane: FlowPlane): void {
    const axis = planeToAxis(plane);
    const d = axis == null ? null : axisDomain(axis);
    if (!d) return;
    controls.setPlaneDomain(d.min, d.max, d.step, d.centre);
  }

  // ── SECTION: top-bar controls — the flow sub-controls wiring (DOM in ui/controls.ts) ──
  // The hoisted functions above and `load` read `controls`; that is safe — a
  // function body only runs once `controls` is set.
  const controls: Controls = buildControls(controlBar, {
    onCaseSelect: (key) => void load(key),
    onDisplay: (state) => applyDisplay(state),
    onFlow: (f, changed) => {
      // the three particle sub-controls are PARTICLE-ONLY — they must not
      // reseed the streamlines / vectors / contour (the flow's Density + Vector
      // rows own those; re-seeding them on a particle drag would blink the flow).
      const particleOnly =
        changed === "particleSize" ||
        changed === "particleSpeed" ||
        changed === "particleDensity";
      // a plane change rescales + recentres the Position slider for the new held
      // axis BEFORE the rebuild, so flowView reads the centred value. (A density /
      // size / position drag keeps the plane, so it must not rescale.)
      if (changed === "plane") syncPlaneDomain(f.plane);
      if (!particleOnly) {
        rebuildStreamlines();
        // a pin/free toggle only re-runs the streamline integrator — the vector
        // quiver (and the contour, a static |U| texture) don't depend on pin, so
        // skip their (unneeded) rebuilds.
        if (changed !== "pin") {
          rebuildVectors();
          rebuildContour();
        }
      }
      // the particle count tracks its OWN particleDensity (the flow's density no
      // longer sizes the field) and the toggle creates/disposes the field;
      // plane/equation/position MOVE the confinement plane a plane-confined
      // field is seeded on — all need a rebuild. pin doesn't: the dust is
      // confined to the plane either way (it is a mode of the STREAMLINES, not
      // of the particles). size doesn't (in-place below), speed never (read live
      // per frame).
      if (
        changed === "particleDensity" ||
        changed === "particles" ||
        changed === "plane" ||
        changed === "equation" ||
        changed === "position"
      )
        rebuildParticles();
      // size is applied in place — the dust keeps its positions (no reseed).
      if (changed === "particleSize") particleField?.setSize(f.particleSize);
      applyFlowVisibility(controls.state());
      // the drag handle follows the plane kind + its equation (not density/size/
      // position/pin, which don't move the plane).
      if (changed === "plane" || changed === "equation") syncPlaneHandle();
    },
    onResetView: () => {
      // "Back to default view": re-apply the geometry-driven default framing to
      // the currently-loaded building (no-op until a case is loaded). Record it
      // as the framed bbox too, so a later same-size object switch isn't
      // re-framed on top of the view the user just reset to.
      if (slBBox) {
        applyDefaultView(handles.camera, handles.controls, slBBox, handles.scene.fog);
        framedBBox = slBBox;
      }
    },
  });
  controls.setCases(man.cases);

  // ── SECTION: page routing — Gallery / Workbench / Viewer (P3.8) + syncTopbar + scene lifecycle ──
  // The nav (ui/nav.ts) drives which page is shown. `viewerMode` decides what
  // the Viewer page shows — a baked CFD case (full field) vs an uploaded mesh-
  // only object (no field until Phase 3B) — and, via syncTopbar, which top-bar
  // block is visible (the case picker vs the object-mode block). The pure
  // routing decisions (which page an action lands on) live in ui/pages.ts;
  // this block is the thin DOM adapter over them.
  let currentPage: Page = DEFAULT_PAGE;
  const nav = makeNav(DEFAULT_PAGE, (p) => showPage(p));
  navBar.appendChild(nav.el);
  // Phase 5: the Workbench replaces the Upload + Setup TABS — it is now the
  // only routable page between Gallery and Viewer.
  const pageEls: Record<Page, HTMLElement> = {
    gallery: galleryPage,
    workbench: workbenchPage,
    viewer: viewerPage,
  };
  // the Workbench page (Phase 5): the card overview + full-screen details
  // (Object / Conditions / Solve) + the top-left header (name + archive + New).
  // Created here (before the first showPage) so its DOM exists; showPage calls
  // refresh() when it's shown. onObjectsChanged fires after an upload/rename/
  // delete so the gallery + the Viewer's object-mode block resync (the same
  // callbacks the gallery page gets — both fire post-startup only).
  const workbench = makeWorkbench(workbenchPage, {
    onObjectsChanged: () => {
      void gallery.refresh();
      void resyncObjectMode();
    },
    onViewResult: (objectId, key) => {
      viewerMode = "solved";
      showPage(targetPage({ type: "view-object" }));
      void viewSolvedResult(objectId, key);
    },
  });

  // Show/hide the three top-bar blocks for the current (page, viewerMode) pair.
  // The mapping is the pure topbarVisibility() in ui/pages.ts (node-tested); this
  // is the thin DOM adapter that applies its three booleans. metricsEl is the
  // only optional element (the app degrades without a #metrics aside).
  function syncTopbar(): void {
    const vis = topbarVisibility(currentPage, viewerMode);
    controlBar.style.display = vis.casePicker ? "flex" : "none";
    objectMode.style.display = vis.objectMode ? "flex" : "none";
    if (metricsEl) metricsEl.style.display = vis.metrics ? "" : "none";
    // the bottom status bar carries the *loaded case* label (+ voxels + Cd) —
    // a Viewer readout. Hide it off the Viewer page so it doesn't linger under
    // the gallery / upload / setup pages.
    if (statusEl) statusEl.style.display = currentPage === "viewer" ? "" : "none";
  }

  function showPage(page: Page): void {
    currentPage = page;
    for (const p of PAGES) pageEls[p].classList.toggle("active", p === page);
    nav.setActive(page);
    syncTopbar();
    // Only the visible page's scene renders: the Viewer and Setup each own a
    // three.js scene, and a hidden WebGL canvas spinning at 60fps is wasted work
    // (on headless software-GL it starves the main thread). Pause whichever
    // scene's page is hidden; resume the one now shown.
    if (page === "viewer") {
      handles.resume();
      // the canvas was first sized while #page-viewer was display:none (so the
      // scene fell back to an 800px width); re-measure now that it's visible so
      // the viewport fills the row and #metrics isn't pushed off-screen.
      handles.resize();
    } else handles.pause();
    // the Workbench page reloads its object list on show (a fresh upload
    // appears without a page reload; a no-op on the W1 shell).
    if (page === "workbench") void workbench.refresh();
    // the Gallery recomputes its cards on show — a workbench that just gained
    // its first done solve (or a .wcc imported elsewhere) appears, one whose
    // last done result was removed disappears (GALLERY-REQUIREMENTS §20).
    if (page === "gallery") void gallery.refresh();
  }

  // Swap the scene's building mesh for `next` (disposing the old one's geometry
  // + material). Shared by load (case mesh) and viewSolvedResult (uploaded
  // mesh) so the disposal lives in one place.
  function setBuilding(next: BuildingMesh | null): void {
    if (building) {
      handles.scene.remove(building.mesh);
      building.mesh.geometry.dispose();
      const bm = building.mesh.material as THREE.Material | THREE.Material[];
      (Array.isArray(bm) ? bm : [bm]).forEach((m) => m.dispose());
    }
    building = next;
    if (next) handles.scene.add(next.mesh);
  }

  // Rebuild the wind-direction arrow (freestream arrow + ground compass) at the
  // given az/el, centred on `centre` — the case's own wind (renderCase, for a
  // baked or a solved upload). `bbox` is the building's placed bbox: the arrow
  // is sized off the OBJECT, not a fixed metre offset — the shared
  // object-scaled placement (geometry.ts `windArrowSpec`, the same rule the
  // SETUP preview uses): the head stops 0.5·maxDim upwind of the upwind face
  // and the length grows with the object, so it clears the object at any scale
  // (the old fixed 30 m tail offset hugged big objects).
  function rebuildWindIndicator(az: number, el: number, centre: Vec3, bbox: BBox): void {
    if (windInd) {
      handles.scene.remove(windInd);
      disposeGroup(windInd);
    }
    const spec = windArrowSpec(bbox, centre, flowDirection(az, el));
    windInd = buildWindIndicator(az, el, centre, {
      upstreamM: spec.upstream,
      arrowLengthM: spec.length,
      // the compass ring/ticks/azimuth dot are tower-tuned metres — scale them
      // with the object (the arrow itself is already object-scaled via the
      // windArrowSpec placement).
      scale: displayScale(bbox),
    });
    handles.scene.add(windInd);
  }

  // Tear down a loaded CFD field + every per-case scene object back to the empty
  // state. resyncObjectMode uses it when the viewed object is deleted (the
  // Viewer goes back to the empty state).
  function clearFieldAndOverlays(): void {
    slVel = null;
    slPres = null;
    slPRef = 0;
    slQ = 1;
    slVMax = null;
    slGrid = null;
    slBBox = null;
    currentEntry = null;
    currentSolvedKey = null;
    solvedView = null;
    currentObjectId = null;
    currentNpz = null;
    currentPlaced = null;
    setBuilding(null);
    if (windInd) {
      handles.scene.remove(windInd);
      disposeGroup(windInd);
      windInd = null;
    }
    if (stream) {
      handles.scene.remove(stream);
      stream.geometry.dispose();
      stream = null;
    }
    if (vectors) {
      handles.scene.remove(vectors);
      disposeGroup(vectors);
      vectors = null;
    }
    if (contour) {
      handles.scene.remove(contour);
      contour.geometry.dispose();
      (contour.material as THREE.Material).dispose();
      contour = null;
    }
    if (particleField) {
      handles.scene.remove(particleField.points);
      particleField.dispose();
      particleField = null;
    }
    particles = null;
    particleRegion = null;
    particleLastNow = 0;
    if (forces) {
      handles.scene.remove(forces);
      disposeGroup(forces);
      forces = null;
    }
    planeHandle?.dispose();
    planeHandle = null;
    probe?.dispose();
    probe = null;
    probeEl.style.display = "none";
    legendEl.style.display = "none";
  }

  // Apply an uploaded object's saved pre-bake config (flip + scale + float) to its
  // parsed mesh, in place: scale the mesh uniformly (raw PLY units → metres), then
  // re-orient + re-seat it at the configured float height — the same pure path the
  // Setup preview uses, so the Viewer shows the object as the solve bakes it. No
  // config → the raw mesh, untransformed. Returns the (mutated) mesh + the placed
  // (post-flip/float) bbox, which matches the solved field's FOAM coordinates.
  function transformUploadedMesh(
    mesh: THREE.Mesh,
    bbox: BBox,
    cfg: BakeConfig | undefined
  ): { mesh: THREE.Mesh; placed: BBox } {
    let placed: BBox = bbox;
    if (cfg) {
      const scaled = scaleBox(bbox, cfg.scale);
      // free-air (ground off) centres the object on the origin; grounded seats
      // it at floatHeight — `placeFlipped`/`bakeTransform` carry that rule.
      const t = bakeTransform(scaled, cfg.flip, cfg.floatHeight, cfg.ground);
      const pos = mesh.geometry.attributes.position as THREE.BufferAttribute;
      const src = pos.array as Float32Array;
      pos.array.set(transformThreeVertices(scaleVertices(src, cfg.scale), t));
      pos.needsUpdate = true;
      placed = placeFlipped(scaled, cfg.flip, cfg.floatHeight, cfg.ground);
    }
    return { mesh, placed };
  }

  // The object-mode top-bar block (solved views only — the mesh-only "object"
  // mode was retired with the per-object gallery cards): the object's name + a
  // "Re-solve" button that routes to the Workbench's SOLVING view with this
  // object pre-selected (the batch solve runs there — the Solve panel,
  // streamed over the SSE contract, e.g. under different conditions).
  // ── § object-mode block — the upload / preview / select UI + Re-solve routing (objectMode DOM) ──
  function setObjectModeBlock(name: string): void {
    objectMode.replaceChildren();
    const label = document.createElement("span");
    label.className = "obj-viewing";
    label.textContent = "Solved:";
    const nameEl = document.createElement("span");
    nameEl.className = "obj-name";
    nameEl.textContent = name;
    nameEl.title = name; // full name on hover — the span ellipsises when narrow
    const sim = document.createElement("button");
    sim.type = "button";
    sim.className = "reset-view";
    sim.textContent = "Re-solve";
    sim.addEventListener("click", () => {
      const id = currentObjectId;
      if (!id) return;
      workbench.select(id, "solve");
      showPage(targetPage({ type: "simulate-object" }));
    });
    objectMode.append(label, nameEl);
    const id = currentObjectId;
    // Object dropdown — switch between the OWNER workbench's solved objects
    // (each with its newest done key). The owner is the workbench that
    // carries the result on screen (solvedView) — not always the ACTIVE one:
    // a result opened from another workbench's gallery card must offer
    // THAT workbench's solved set. A solved view implies the current object
    // has a done result, so it's in the list; if the owner changed
    // underneath it isn't — keep it selectable (keyless, already on screen)
    // rather than silently jumping to another object.
    const solvedObjs = (solvedView ? solvedView.objects : workbench.solvedObjects()).slice();
    if (id && solvedObjs.length > 0 && !solvedObjs.some((o) => o.id === id)) {
      solvedObjs.push({ id, name, key: "" });
    }
    if (id && solvedObjs.length > 0) {
      const objPicks = document.createElement("div");
      objPicks.className = "obj-picks";
      // the same labelled-select shape the Speed/φ/θ pickers use (solvedPickers)
      const objSelect = makeLabelledSelect(objPicks, "Object");
      fillSelect(objSelect, solvedObjs.map((o) => [o.id, o.name, o.name]), id);
      objSelect.addEventListener("change", () => {
        const o = solvedObjs.find((x) => x.id === objSelect.value);
        if (o && o.key) void viewSolvedResult(o.id, o.key);
      });
      objectMode.append(objPicks);
    }
    // The baked top-bar's wind-configuration pickers, cascading over this
    // object's FINISHED solves (its SolvedJobs as variations): Speed → φ → θ.
    // Picking a combo loads that job's field — the same key path as the
    // job-row View button (viewSolvedResult).
    const picks = document.createElement("div");
    picks.className = "obj-picks";
    objectMode.append(picks);
    if (id) {
      // the owner's finished jobs for THIS object — same source rule as the
      // dropdown above (a non-active owner must not leak into the cascade).
      const jobs = solvedView ? solvedView.results : workbench.results(id);
      makeSolvedPickers(picks, solvedVariations(jobs), currentSolvedKey, {
        onPick: (key) => void viewSolvedResult(id, key),
      });
    }
    objectMode.append(sim);
    // ⤓ Report / ⤓ Data — the result as a shareable artifact (solved-mode
    // top bar only): a full PDF report (setup · mesh · convergence · forces ·
    // field + the honest limitations) and the raw data zip (sidecar .json +
    // field .npz + the object's .ply + README).
    const rep = document.createElement("button");
    rep.type = "button";
    rep.className = "reset-view";
    rep.textContent = "⤓ Report";
    rep.title =
      "Download a PDF report of this result: setup, mesh quality, convergence, forces, field statistics, and the honest limitations";
    rep.addEventListener("click", () => void downloadReport());
    const dat = document.createElement("button");
    dat.type = "button";
    dat.className = "reset-view";
    dat.textContent = "⤓ Data";
    dat.title =
      "Download the result's data as a .zip: the sidecar .json, the field .npz, the object's imported .ply, and a README";
    dat.addEventListener("click", () => void downloadData());
    objectMode.append(rep, dat);
  }

  // Keep the object-mode block in sync when the gallery's object set changes
  // (rename / delete) while we're viewing a solved object: a rename refreshes
  // the name, a delete (the object is gone) clears the Viewer back to the empty
  // state.
  const isObjectView = (m: ViewerMode) => m === "solved";
  async function resyncObjectMode(): Promise<void> {
    if (!isObjectView(viewerMode)) return;
    const id = currentObjectId;
    if (!id) return;
    const obj = await objectStore.get(id);
    // the viewed object / mode changed while the read was in flight — give up.
    if (!isObjectView(viewerMode) || currentObjectId !== id) return;
    if (!obj) {
      clearFieldAndOverlays();
      viewerMode = "empty";
      showPage(currentPage);
      return;
    }
    // rename → refresh (idempotent if unchanged)
    setObjectModeBlock(obj.name);
  }

  // gallery page: baked cards (hover → pick a solved case) + workbench cards
  // (hover → job rows, Open → the Workbench tab, Upload workbench → a .wcc
  // imported into the archive in place, no navigation — GALLERY-
  // REQUIREMENTS.md).
  const gallery = makeGallery(galleryPage, man.cases, {
    onViewCase: (key) => {
      viewerMode = "case";
      showPage(targetPage({ type: "view-object" }));
      void load(key);
    },
    // a workbench card's job row: open that job's solved field (the resultKey
    // pins the exact solved config, even if the setup changed since).
    onViewJob: (objectId, resultKey) => {
      viewerMode = "solved";
      showPage(targetPage({ type: "view-object" }));
      void viewSolvedResult(objectId, resultKey);
    },
    // the card's Open: load that workbench (by record id) in the Workbench tab.
    onOpenWorkbench: (card) => {
      void workbench.openById(card.id).then((ok) => {
        if (ok) showPage(targetPage({ type: "nav", page: "workbench" }));
      });
    },
    // the card's Delete: drop the workbench from the archive (confirm first —
    // the same guard as the Workbench tab's archive Delete; its objects stay in
    // the library). Forgets its remembered embedded fields (the bytes are only
    // in that file, now gone). The Workbench tab self-heals a now-stale active
    // on its next refresh (showPage "workbench"), so only the gallery re-renders.
    onDeleteWorkbench: (card) =>
      void (async () => {
        const name = card.title || "(untitled)";
        if (!window.confirm(`Delete workbench "${name}" from the archive? Its objects stay in the library.`))
          return;
        await workbenchStore.remove(card.id);
        forgetWorkbenchFields(card.id); // its remembered fields are gone with it
        await gallery.refresh();
      })(),
    // the gallery's own .wcc import: the SHARED picker + import core
    // (workbench.pickFile / importWorkbench) — no active-workbench switch,
    // the card appears iff the file has ≥1 done result.
    onUploadWorkbench: async () => {
      const f = await workbench.pickFile();
      if (!f) return ""; // the user cancelled — no status
      const res = await workbench.importWorkbench(f.text, f.handle);
      if (!res.ok) return `${res.reason} — no card added`;
      const done = res.project.results.filter((r) => r.status === "done").length;
      if (done === 0) return "no solved results in that workbench file — no card added";
      return (
        `imported "${res.project.name || "(untitled)"}" — ${done} solved result${done === 1 ? "" : "s"}` +
        (res.imported > 0 ? ` — imported ${res.imported} object(s)` : "")
      );
    },
  });

  // ── SECTION: startup — land on the gallery + auto-load the first baked case ──
  // (the old single-page default; runs even while the gallery is shown — a
  //  fresh clone with no cases skips it, viewerMode stays "empty")
  showPage(DEFAULT_PAGE);
  viewerMode = man.cases.length > 0 ? "case" : "empty";
  if (man.cases.length > 0) await load(man.cases[0]!.key);

  // ── SECTION: load + renderCase — build every scene object for a combo, then apply the display state ──
  async function load(key: string): Promise<void> {
    const myGen = ++gen;
    const current = () => myGen === gen; // false once a newer load starts
    // stale-read guard: the Ground/Float toggle reads currentEntry to resolve
    // the paired key; clear it while this load is in flight so a toggle click
    // mid-load can't act on the previous case (repopulated on resolve). A baked
    // case load also ends any object view, so clear currentObjectId too.
    currentEntry = null;
    currentObjectId = null;
    try {
      setStatus(`loading ${key} …`);
      const { entry, npz } = await loadCase(man, key);
      if (!current()) return; // superseded by a newer case
      currentEntry = entry;
      const b = await loadBuildingPly(
        `meshes/${entry.building}_${entry.facade}.ply`,
        entry.floatHeight ?? 0
      );
      if (!current()) return; // superseded by a newer case
      setBuilding(b);
      // baked cases pre-baked in standard air (the case template's fluid)
      renderCase(entry, npz, b, { ...FLUID_PRESETS.air });
    } catch (e) {
      if (!current()) return; // superseded; don't report a stale failure
      setStatus(`load failed: ${(e as Error).message}`);
    }
  }

  // Render a loaded case's full field into the Viewer — the shared body behind
  // both `load` (a baked case) and `viewSolvedResult` (a live-solved upload). The
  // building mesh must already be in the scene (setBuilding) and aligned to the
  // field's FOAM coordinates. The camera re-frames to the adaptive default when
  // this load's object is materially different from the one it's framed to
  // (`shouldReframe` on `framedBBox` — a new object / rescaled re-solve / new
  // float height); a speed/θ/φ switch of the same object keeps the user's
  // orbited camera. The ground grid + origin axes always follow the object's
  // scale, independent of the camera. "Back to default view" re-frames on
  // demand. `fluid` feeds the metrics panel's "Fluid phase" section (under Flow
  // conditions): standard air for baked cases (what the pre-bake solved), the
  // viewed object's own recorded fluid for a solved upload.
  function renderCase(
    entry: CaseEntry,
    npz: CaseNpz,
    b: BuildingMesh,
    fluid?: FluidPhase
  ): void {
    const f = entry.forces;
    // shared per-voxel coordinates (feed the metrics panel + the Cp pRef)
    const { x, y, z } = gridCoordArrays(entry.grid);
    const uInf = f?.U_inf_mps ?? entry.speed;

    const field: UniformField = {
      origin: entry.grid.origin,
      spacing: entry.grid.spacing,
      dims: entry.grid.dims,
      values: npz.velocity,
      channels: 3,
    };
    slVel = field;
    slPres = { ...field, values: npz.pressure, channels: 1 };
    slGrid = {
      origin: entry.grid.origin,
      spacing: entry.grid.spacing,
      dims: entry.grid.dims,
    };
    slBBox = b.bbox;
    currentNpz = npz; // the ⤓ Report / ⤓ Data exports reuse the decoded field
    currentPlaced = b.bbox;
    // the object-relative display scale for every metre-sized scene element in
    // this case (force arrows, probe marker, plane handle — the flow rebuilds
    // below compute the same value from slBBox): 1 = the 42 m tower the sizes
    // were tuned for.
    const caseScale = displayScale(b.bbox);
    // the self-defined plane's offset + equation `d` measure from this centre;
    // hand it over (with the d slider's reach + step) so the equation readouts
    // are correct before the first draw.
    const reach = planeReach(bboxCenter(slBBox), slGrid);
    controls.setPlaneCenter(bboxCenter(slBBox), reach.radius, reach.step);
    // the ground grid + origin axes follow the object's scale on EVERY load — a
    // differently-scaled object needs a matching grid, whether or not the camera
    // re-frames. sizeGround is a no-op when the object's scale is unchanged
    // (speed/θ/φ switches reuse the same bbox), and it preserves the Ground-plane
    // visibility across a real recreate.
    handles.sizeGround(bboxMaxDim(b.bbox));
    // frame the camera on the building's geometry (the adaptive default) when
    // this load's object differs materially from the one the camera is framed
    // to (shouldReframe — a new object / rescaled re-solve / new float height).
    // Same-object speed/θ/φ switches keep the user's orbited camera; "Back to
    // default view" re-frames on demand. applyDefaultView also rescales the
    // clip planes + fog to THIS object — stale planes from a smaller object
    // would fade a bigger one into the fog far (or clip it at the far plane).
    if (shouldReframe(framedBBox, b.bbox)) {
      applyDefaultView(handles.camera, handles.controls, b.bbox, handles.scene.fog);
      framedBBox = b.bbox;
    }
    slQ = 0.5 * RHO * uInf * uInf;
    slVMax = entry.speed;
    slPRef = freestreamPRef(npz.pressure, x, y, z);

    // point-inspection: sample the same fields. Keeps the user's chosen point
    // across the reload, so |U| at one spot can be compared across speeds.
    pointInspector?.setField(
      slVel,
      slPres,
      slPRef,
      slQ,
      flowDirection(entry.az, entry.el)
    );

    // scale the flow-plane Position slider to this case's held axis, centred
    // on the building, BEFORE the flow rebuild so the first draw sits on the
    // right layer.
    syncPlaneDomain(controls.flow().plane);

    // rescale the ROI sliders to this case's domain extents (reset to full),
    // BEFORE the flow rebuild so flowView reads the full-domain region. Also
    // hand over the building bbox + wind direction so the "shrink to object"
    // preset knows what to hug and which face is windward vs the wake.
    if (slBBox && slGrid)
      roiControls?.setDomain(
        bboxCenter(slBBox),
        slGrid,
        slBBox,
        flowDirection(entry.az, entry.el)
      );

    // streamlines: seed on the chosen plane (or upstream rake) + vector quiver +
    // the |U|-textured contour plane (off by default — a no-op until toggled on)
    rebuildStreamlines();
    rebuildVectors();
    rebuildContour();
    rebuildParticles(); // off by default — a no-op until the toggle is on
    // (re)build the drag handle if the current plane is Custom (the new case's
    // centre + ROI); a no-op that disposes it when the plane is a preset / 3D.
    syncPlaneHandle();

    // wind indicator: freestream arrow upstream + ground compass at az/el,
    // centred on the building (bc is reused as the probe's raycast target below).
    const bc: Vec3 = bboxCenter(b.bbox);
    rebuildWindIndicator(entry.az, entry.el, bc, b.bbox);

    // force arrows at the CofR (only for cases with a forces block)
    if (f) {
      if (forces) {
        handles.scene.remove(forces);
        disposeGroup(forces);
      }
      forces = buildForceArrows(f, { scale: caseScale });
      handles.scene.add(forces);
      controls.setForcesAvailable(true);
    } else {
      if (forces) {
        handles.scene.remove(forces);
        disposeGroup(forces);
        forces = null;
      }
      controls.setForcesAvailable(false);
    }

    // click-to-probe: raycast to the view plane through the building center
    probe?.dispose();
    probe = attachProbe({
      canvas: handles.renderer.domElement,
      camera: handles.camera,
      scene: handles.scene,
      field: slVel!,
      target: foamToThree(bc),
      readout: probeEl,
      onProbe: (f) => pointInspector?.setFromFoam(f[0]!, f[1]!, f[2]!),
      scale: caseScale,
    });

    // apply the current display state (visibility + legend)
    applyDisplay(controls.state());

    // grouped selector: reflect the loaded case's selection (no emit). A solved
    // upload has building "uploaded" — no real picker value — and its picker is
    // hidden in "solved" mode; skipping this keeps populate() from silently
    // resolving "uploaded" to the first baked building and leaving stale state.
    if (entry.building !== "uploaded") {
      controls.setCurrentCase({
        building: entry.building,
        facade: entry.facade,
        speed: entry.speed,
        az: entry.az,
        el: entry.el,
        mode: caseMode(entry),
      });
    }

    // metrics panel: forces + Lawson badge + facade Cp + convergence
    if (metricsEl) {
      const ped = pedestrianZoneStats(npz.mag, x, y, z);
      const bBbox: [[number, number], [number, number], [number, number]] = [
        [b.bbox.min[0]!, b.bbox.max[0]!],
        [b.bbox.min[1]!, b.bbox.max[1]!],
        [b.bbox.min[2]!, b.bbox.max[2]!],
      ];
      const cp = facadeCpStats(npz.pressure, x, y, z, entry.grid, bBbox, uInf);
      // renderMetricsPanel rebuilds only its .metrics-body child, so the
      // coordinate + point-inspection blocks (appended to the aside at init)
      // are left untouched — no re-append needed.
      renderMetricsPanel(metricsEl, computeMetrics(entry, ped, cp, fluid));
      // The Display menu (built detached in controls.ts) is the aside's
      // topmost collapsible, above .metrics-body (badge + FORCES + …). Re-
      // inserted after every render: a .metrics-body rebuild re-prepends that
      // child, so pinning Display before it each load keeps it on top. Idempotent.
      metricsEl.insertBefore(
        controls.displayMenu,
        metricsEl.querySelector(".metrics-body") ?? null
      );
      // C2: vertical |U|-vs-height probe profiles (the upwind-vs-wake figure) —
      // sample the loaded field on the downwind station columns and hand the
      // persistent aside chart its curves.
      if (profileChart) {
        const c = bboxCenter(b.bbox);
        const prof = probeProfiles({
          field,
          center: [c[0]!, c[1]!],
          height: b.bbox.max[2]! - b.bbox.min[2]!,
          baseZ: b.bbox.min[2]!,
          azDeg: entry.az,
          elDeg: entry.el,
        });
        profileChart.update({
          lines: prof.lines,
          zMin: prof.zMin,
          zMax: prof.zMax,
          uInf,
          buildingTop: b.bbox.max[2]!,
        });
      }
    }

    setStatus(
      `${caseLabel(entry)} — ${npz.velocity.length / 3} voxels` +
        (f ? ` — Cd ${f.Cd.toFixed(3)}` : "")
    );
  }

  // Load a LIVE-SOLVED result (a Phase 3B solve's cache key) around its uploaded
  // object: fetch the sidecar + field by key (no manifest entry), parse the
  // object's PLY, apply its saved pre-bake transform so the mesh aligns to the
  // field, then render the full field via renderCase. Lands the Viewer in "solved"
  // mode (object block + metrics, no case picker).
  // ── SECTION: solved mode — viewSolvedResult: the uploaded-mesh + solved-field hand-off ──
  async function viewSolvedResult(objectId: string, key: string): Promise<void> {
    const myGen = ++gen;
    const current = () => myGen === gen;
    currentEntry = null;
    currentObjectId = null;
    try {
      setStatus(`loading solved ${key} …`);
      // Resolve the owning workbench BEFORE the load: it re-serves that
      // workbench's embedded fields into the active map (a workbench switch —
      // or a fresh session — cleared it, and a gallery job-row click on a
      // NON-ACTIVE workbench would otherwise 404 the local cache on a machine
      // that never solved it), and hands the solved-mode pickers the owner's
      // solved set. Committed only on a successful load — a failed one leaves
      // the previous view's pickers intact.
      // The object dropdown's labels come from the workbench's in-memory
      // object list, which only refreshes when the Workbench tab renders —
      // a straight Gallery → Viewer jump (own or the demo workbench's card)
      // would label every solved object with its raw id.
      await workbench.ensureObjects();
      if (!current()) return;
      const owner = await workbench.solvedViewFor(objectId, key);
      if (!current()) return;
      const { entry, npz } = await loadSolvedCase(key);
      if (!current()) return;
      // the object's OWN recorded fluid (its BakeConfig — coalesced so a
      // pre-fluid record falls back to standard air) feeds the "Fluid phase"
      // section under Flow conditions
      let fluid: FluidPhase = { ...FLUID_PRESETS.air };
      const ocfg = await bakeConfigStore.get(objectId);
      if (ocfg) fluid = coalesceBakeConfig(ocfg, defaultBakeConfig(objectId, 0, 0)).fluid;
      const obj = await objectStore.get(objectId);
      if (!current()) return;
      if (!obj) {
        setStatus(`object not found (${objectId})`);
        return;
      }
      const { mesh, bbox } = parseBuildingPly(obj.ply);
      const cfg = await bakeConfigStore.get(objectId);
      if (!current()) return;
      const { mesh: placedMesh, placed } = transformUploadedMesh(mesh, bbox, cfg);
      currentEntry = entry;
      setBuilding({ mesh: placedMesh, bbox: placed });
      // the camera re-frames iff this object is materially different from the
      // one framed (shouldReframe in renderCase) — a later speed/angle switch
      // of the same object keeps the user's orbited camera, "Back to default
      // view" re-frames on demand.
      renderCase(entry, npz, { mesh: placedMesh, bbox: placed }, fluid);
      currentObjectId = objectId;
      currentSolvedKey = key; // the solved pickers seed from this
      solvedView = owner; // the pickers offer this workbench's solved set
      setObjectModeBlock(obj.name);
    } catch (e) {
      if (!current()) return; // superseded; don't report a stale failure
      setStatus(`load failed: ${(e as Error).message}`);
    }
  }

  // ── SECTION: report/data export — the solved top bar's ⤓ Report / ⤓ Data ──
  // The result as a shareable artifact: everything the report claims is data
  // the Viewer already holds (sidecar + workbench record + config + the
  // decoded field) — the pure model in report/reportContent.ts, rendered by
  // report/reportHtml.ts (HTML the browser prints to PDF).

  /** The workbench record for the result on screen (the per-iteration series
   *  + the job's speed/θ/φ/fluid) — the owner's results when a workbench owns
   *  the view, the active workbench's otherwise (the top bar's own source). */
  function currentJob(): SolvedJob | null {
    const key = currentSolvedKey;
    if (!key) return null;
    const jobs = solvedView
      ? solvedView.results
      : currentObjectId
        ? workbench.results(currentObjectId)
        : [];
    return jobs.find((j) => j.resultKey === key) ?? null;
  }

  /** The coalesced bake config of the viewed object (a stored record is
   *  loaded leniently — pre-migration shapes fill their defaults). */
  async function currentCfg(): Promise<BakeConfig | null> {
    const id = currentObjectId;
    if (!id) return null;
    const raw = await bakeConfigStore.get(id);
    return raw ? coalesceBakeConfig(raw, defaultBakeConfig(id, 0, 0)) : null;
  }

  /** The raw sidecar of the result (embedded-first, like the load path) —
   *  the report needs the `app_state` terrain + `created` fields that
   *  CaseEntry drops. */
  async function currentSidecar(): Promise<Sidecar | null> {
    const key = currentSolvedKey;
    if (!key) return null;
    let text: string | null = getEmbeddedField(key)?.sidecar ?? null;
    if (text === null) {
      const res = await fetch(`/cache/${key}.json`);
      if (!res.ok) return null;
      text = await res.text();
    }
    try {
      return JSON.parse(text) as Sidecar;
    } catch {
      return null;
    }
  }

  // The full PDF report on the result on screen: a snapshot of the CURRENT
  // 3D view, the convergence chart (when the record carries a series), and
  // every number the Viewer already shows — plus the honest limitations.
  async function downloadReport(): Promise<void> {
    const entry = currentEntry;
    const key = currentSolvedKey;
    if (!entry || !key) {
      setStatus("nothing is loaded to report on");
      return;
    }
    setStatus("generating report…");
    try {
      const job = currentJob();
      const [side, obj, cfg] = await Promise.all([
        currentSidecar(),
        currentObjectId ? objectStore.get(currentObjectId) : Promise.resolve(null),
        currentCfg(),
      ]);
      const field = currentNpz
        ? fieldStats(currentNpz, entry.grid, entry.forces?.U_inf_mps ?? entry.speed)
        : null;

      // the convergence chart: renderConvergence sizes off clientWidth, so an
      // UNATTACHED canvas (width 0) would early-return with nothing drawn —
      // mount a hidden, sized one, draw, and read the pixels back.
      let chart: { data: string; w: number; h: number } | undefined;
      if (job?.series && job.series.length > 0) {
        const host = document.createElement("div");
        host.style.cssText = "position:fixed;left:-10000px;top:0;width:640px;height:220px;";
        const cv = document.createElement("canvas");
        cv.style.cssText = "display:block;width:100%;height:100%;";
        host.appendChild(cv);
        document.body.appendChild(host);
        renderConvergence(cv, jobToUiState(job));
        chart = { data: cv.toDataURL("image/png"), w: cv.width, h: cv.height };
        host.remove();
      }

      const inp: ReportInput = {
        entry,
        job: job ?? null,
        object: obj ? { name: obj.name, bbox: currentPlaced ?? undefined } : null,
        cfg: cfg ?? null,
        field,
        terrain: side?.app_state?.["omni:rtwt:app_state:terrainType"] ?? null,
        created: side?.created ?? null,
      };
      const model = reportSections(inp);
      const name = (obj?.name ?? entry.building) || key;
      printReport(buildReportHtml(model, { chart }));
      setStatus(`report ready to print (${name})`);
    } catch (e) {
      setStatus(`report failed: ${(e as Error).message}`);
    }
  }

  // The raw data of the result on screen, as one .zip: its sidecar .json +
  // field .npz (embedded-first — a portable-file result has no local cache
  // entry), the object's imported .ply, and a README that stands alone.
  async function downloadData(): Promise<void> {
    const entry = currentEntry;
    const key = currentSolvedKey;
    if (!entry || !key) {
      setStatus("nothing is loaded to export");
      return;
    }
    setStatus("packing data…");
    try {
      let sidecarText: string | null = null;
      let npzBytes: Uint8Array | null = null;
      const embedded = getEmbeddedField(key);
      if (embedded) {
        sidecarText = embedded.sidecar;
        npzBytes = embedded.npz;
      }
      if (sidecarText === null || npzBytes === null) {
        const [js, np] = await Promise.all([
          fetch(`/cache/${key}.json`),
          fetch(`/cache/${key}.npz`),
        ]);
        if (!js.ok || !np.ok)
          throw new Error(`result ${key} is not in the local cache (${js.status}/${np.status})`);
        sidecarText = sidecarText ?? (await js.text());
        npzBytes = npzBytes ?? new Uint8Array(await np.arrayBuffer());
      }
      const [obj, side, cfg] = await Promise.all([
        currentObjectId ? objectStore.get(currentObjectId) : Promise.resolve(null),
        currentSidecar(),
        currentCfg(),
      ]);
      const job = currentJob();
      const model = reportSections({
        entry,
        job: job ?? null,
        object: obj ? { name: obj.name, bbox: currentPlaced ?? undefined } : null,
        cfg: cfg ?? null,
        field: currentNpz
          ? fieldStats(currentNpz, entry.grid, entry.forces?.U_inf_mps ?? entry.speed)
          : null,
        terrain: side?.app_state?.["omni:rtwt:app_state:terrainType"] ?? null,
        created: side?.created ?? null,
      });
      const files = dataZipFiles(
        key,
        obj?.name ?? null,
        sidecarText,
        npzBytes,
        obj ? new Uint8Array(obj.ply) : null,
        dataReadme(model, key, obj?.name ?? null, side?.created ?? null)
      );
      // copy into a fresh ArrayBuffer-backed array: fflate's Uint8Array is
      // typed over ArrayBufferLike, which the Blob constructor won't take.
      const zip = zipBytes(files);
      saveBlob(dataFileName(obj?.name ?? key, job ?? undefined), new Blob([new Uint8Array(zip)]));
      setStatus("data downloaded");
    } catch (e) {
      setStatus(`data export failed: ${(e as Error).message}`);
    }
  }
}

// ── SECTION: entry — kick off (the whole app is main()) ──
void main();
