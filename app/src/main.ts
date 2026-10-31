// Entry point: scene + building + case picker (Phase 1 S4). Streamlines
// (S5), indicators, force arrows and slices land in S6-S8.
import * as THREE from "three";
import {
  facadeCpStats,
  freestreamPRef,
  gridCoordArrays,
  pedestrianZoneStats,
  RHO,
} from "./data/metrics";
import { caseLabel, loadCase, loadManifest } from "./ui/casePicker";
import { computeMetrics, renderMetricsPanel } from "./ui/metricsPanel";
import { loadBuildingPly, type BuildingMesh } from "./viewer/building";
import {
  flowDirection,
  integrateStreamline,
  seedPlaneForBuilding,
  type BBox,
  type UniformField,
  type Vec3,
} from "./viewer/geometry";
import { buildForceArrows } from "./viewer/forceArrows";
import {
  buildAxisGizmo,
  formatSphericalReadout,
  gizmoLocalPosition,
} from "./viewer/axisGizmo";
import { cameraSpherical } from "./viewer/cameraSpherical";
import { createLegend, renderLegend, scaleForMode } from "./viewer/legend";
import { createScene } from "./viewer/scene";
import { sliceField } from "./viewer/slice";
import { buildSlicePlane } from "./viewer/slicePlane";
import { buildStreamlines } from "./viewer/streamlines";
import { buildWindIndicator } from "./viewer/windIndicator";

const app = document.getElementById("app");
const viewportEl = document.getElementById("viewport");
const statusEl = document.getElementById("status");
const metricsEl = document.getElementById("metrics");
if (!app || !viewportEl) throw new Error("#app/#viewport missing");
// capture the narrowed (non-null) element for use inside async closures
const viewport: HTMLElement = viewportEl;

function setStatus(t: string): void {
  if (statusEl) statusEl.textContent = t;
}

/** Dispose a group's geometry + materials (arrows/sprites/lines). */
function disposeGroup(g: THREE.Group): void {
  g.traverse((o) => {
    const obj = o as THREE.Mesh;
    if (obj.geometry) obj.geometry.dispose();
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

async function main(): Promise<void> {
  const handles = createScene(viewport);
  // colorbar overlay (top-right); hidden until a case loads (A.2). The Display
  // dropdown drives the speed<->cp swap and visibility in A.4.
  const legendEl = createLegend();
  legendEl.style.display = "none";
  viewport.appendChild(legendEl);
  // axis/direction gizmo (bottom-left): a view-aligned XYZ triad parented to
  // the camera + a per-frame readout of the camera's spherical position
  const gizmo = buildAxisGizmo();
  handles.camera.add(gizmo);
  handles.scene.add(handles.camera); // required for camera-parented children
  const gizmoReadout = document.createElement("div");
  gizmoReadout.className = "gizmo-readout";
  viewport.appendChild(gizmoReadout);
  handles.onFrame = () => {
    // recompute the corner each frame so it stays pinned across resizes
    gizmo.position.copy(gizmoLocalPosition(handles.camera, -0.78, -0.78, 20));
    const pos = handles.camera.position.toArray() as Vec3;
    const tgt = handles.controls.target.toArray() as Vec3;
    gizmoReadout.textContent = formatSphericalReadout(cameraSpherical(pos, tgt));
  };
  let building: BuildingMesh | null = null;
  let stream: THREE.LineSegments | null = null;
  let windInd: THREE.Group | null = null;
  let forces: THREE.Group | null = null;
  // case-load generation: a load is superseded if a newer one started after it,
  // so a slow earlier fetch can't clobber a newer case's scene
  let gen = 0;

  let man;
  try {
    man = await loadManifest();
  } catch (e) {
    setStatus(`no cache yet (run scripts/stage_public.py): ${(e as Error).message}`);
    return;
  }
  if (man.cases.length === 0) {
    setStatus("cache is empty — no pre-baked cases yet");
    return;
  }

  const controlsDiv = document.getElementById("controls");
  const select = document.createElement("select");
  for (const c of man.cases) {
    const o = document.createElement("option");
    o.value = c.key;
    o.textContent = caseLabel(c);
    select.appendChild(o);
  }
  controlsDiv?.appendChild(select);

  // force-arrow toggle (enabled once a case with a forces block loads)
  const forceToggle = document.createElement("label");
  forceToggle.className = "toggle";
  const forceCb = document.createElement("input");
  forceCb.type = "checkbox";
  forceCb.checked = true;
  forceCb.disabled = true;
  forceCb.addEventListener("change", () => {
    if (forces) forces.visible = forceCb.checked;
  });
  forceToggle.append(forceCb, " Force arrows");
  controlsDiv?.appendChild(forceToggle);

  // ---- slice-plane controls (S8) ----
  let sliceMesh: THREE.Mesh | null = null;
  // per-case state, set in load()
  let slVel: UniformField | null = null;
  let slPres: UniformField | null = null;
  let slPRef = 0;
  let slQ = 1;
  let slVMax = 10;
  let slBBox: BBox | null = null;
  let slGrid:
    | { origin: [number, number, number]; spacing: [number, number, number]; dims: [number, number, number] }
    | null = null;

  const sliceBox = document.createElement("span");
  sliceBox.className = "slice-controls";
  const axisSel = document.createElement("select");
  axisSel.title = "slice axis";
  for (const [a, lab] of [
    [0, "x"],
    [1, "y"],
    [2, "z"],
  ] as const) {
    const o = document.createElement("option");
    o.value = String(a);
    o.textContent = lab;
    axisSel.appendChild(o);
  }
  const posSlider = document.createElement("input");
  posSlider.type = "range";
  const modeSel = document.createElement("select");
  modeSel.title = "slice colour";
  const mSpeed = document.createElement("option");
  mSpeed.value = "speed";
  mSpeed.textContent = "|U|";
  const mCp = document.createElement("option");
  mCp.value = "cp";
  mCp.textContent = "Cp";
  modeSel.append(mSpeed, mCp);
  const opSlider = document.createElement("input");
  opSlider.type = "range";
  opSlider.min = "0.1";
  opSlider.max = "1";
  opSlider.step = "0.05";
  opSlider.value = "0.75";
  opSlider.title = "slice opacity";
  sliceBox.append(" slice ", axisSel, posSlider, modeSel, opSlider);
  controlsDiv?.appendChild(sliceBox);

  /** Scale the position slider to the current axis's domain and centre it on
   *  the building (falls back to the domain mid when no bbox). */
  function setAxis(a: number): void {
    if (!slGrid) return;
    const o = slGrid.origin[a]!;
    const sp = slGrid.spacing[a]!;
    const n = slGrid.dims[a]!;
    posSlider.min = String(o);
    posSlider.max = String(o + (n - 1) * sp);
    posSlider.step = String(sp);
    posSlider.value = String(
      slBBox ? 0.5 * (slBBox.min[a]! + slBBox.max[a]!) : o + ((n - 1) / 2) * sp
    );
  }

  function updateSlice(): void {
    if (!slVel || !slPres || !slGrid) return;
    if (sliceMesh) {
      handles.scene.remove(sliceMesh);
      sliceMesh.geometry.dispose();
      (sliceMesh.material as THREE.Material).dispose();
      sliceMesh = null;
    }
    const axis = Number(axisSel.value) as 0 | 1 | 2;
    const mode = modeSel.value as "speed" | "cp";
    const field = mode === "speed" ? slVel : slPres;
    const s = sliceField(field, { axis, value: Number(posSlider.value) });
    if (!s) return;
    sliceMesh = buildSlicePlane(s, {
      mode,
      opacity: Number(opSlider.value),
      vMax: slVMax,
      q: slQ,
      pRef: slPRef,
      bbox: slBBox ?? undefined,
    });
    handles.scene.add(sliceMesh);
  }

  axisSel.addEventListener("change", () => {
    setAxis(Number(axisSel.value));
    updateSlice();
  });
  posSlider.addEventListener("input", updateSlice);
  modeSel.addEventListener("change", updateSlice);
  opSlider.addEventListener("input", updateSlice);

  const load = async (key: string) => {
    const myGen = ++gen;
    const current = () => myGen === gen; // false once a newer load starts
    try {
      setStatus(`loading ${key} …`);
      const { entry, npz } = await loadCase(man, key);
      if (!current()) return; // superseded by a newer case
      const b = await loadBuildingPly(
        `meshes/${entry.building}_${entry.facade}.ply`
      );
      if (!current()) return; // superseded by a newer case
      if (building) {
        handles.scene.remove(building.mesh);
        building.mesh.geometry.dispose();
        const bm = building.mesh.material as THREE.Material | THREE.Material[];
        (Array.isArray(bm) ? bm : [bm]).forEach((m) => m.dispose());
      }
      building = b;
      handles.scene.add(b.mesh);

      const f = entry.forces;
      // shared per-voxel coordinates (feed the metrics panel + the Cp pRef)
      const { x, y, z } = gridCoordArrays(entry.grid);
      const uInf = f?.U_inf_mps ?? entry.speed;

      // streamlines: seed plane 30 m upstream, RK2 through the velocity field
      const field: UniformField = {
        origin: entry.grid.origin,
        spacing: entry.grid.spacing,
        dims: entry.grid.dims,
        values: npz.velocity,
        channels: 3,
      };
      // slice-plane state (S8): velocity + pressure fields, Cp normalisation
      slVel = field;
      slPres = { ...field, values: npz.pressure, channels: 1 };
      slGrid = {
        origin: entry.grid.origin,
        spacing: entry.grid.spacing,
        dims: entry.grid.dims,
      };
      slBBox = b.bbox;
      slQ = 0.5 * RHO * uInf * uInf;
      slVMax = entry.speed;
      slPRef = freestreamPRef(npz.pressure, x, y, z);
      setAxis(Number(axisSel.value));
      updateSlice();

      const d = flowDirection(entry.az, entry.el);
      const seeds = seedPlaneForBuilding(d, b.bbox, entry.grid, 10);
      // solid=b.bbox stops each path before it can dip through the mesh
      const lines = seeds.map((s) => integrateStreamline(field, s, { solid: b.bbox }));
      if (stream) {
        handles.scene.remove(stream);
        stream.geometry.dispose();
      }
      stream = buildStreamlines(lines, entry.speed);
      handles.scene.add(stream);
      // colorbar for the active (speed) mode — matches the streamline LUT
      // (both normalise |U| by entry.speed); A.4 wires the speed<->cp swap
      renderLegend(legendEl, scaleForMode("speed", entry.speed), "|U| (m/s)");
      legendEl.style.display = "";

      // wind indicator: freestream arrow upstream + ground compass at the
      // case's az/el, centered on the building's bbox center (FOAM)
      const bc: [number, number, number] = [
        0.5 * (b.bbox.min[0]! + b.bbox.max[0]!),
        0.5 * (b.bbox.min[1]! + b.bbox.max[1]!),
        0.5 * (b.bbox.min[2]! + b.bbox.max[2]!),
      ];
      if (windInd) {
        handles.scene.remove(windInd);
        disposeGroup(windInd);
      }
      windInd = buildWindIndicator(entry.az, entry.el, bc);
      handles.scene.add(windInd);

      // force arrows at the CofR (only for cases with a forces block)
      if (f) {
        if (forces) {
          handles.scene.remove(forces);
          disposeGroup(forces);
        }
        forces = buildForceArrows(f);
        handles.scene.add(forces);
        forceCb.checked = true;
        forceCb.disabled = false;
      } else {
        forceCb.disabled = true;
      }

      // metrics panel: forces + Lawson badge + facade Cp + convergence
      if (metricsEl) {
        const ped = pedestrianZoneStats(npz.mag, x, y, z, entry.grid);
        const bBbox: [[number, number], [number, number], [number, number]] = [
          [b.bbox.min[0]!, b.bbox.max[0]!],
          [b.bbox.min[1]!, b.bbox.max[1]!],
          [b.bbox.min[2]!, b.bbox.max[2]!],
        ];
        const cp = facadeCpStats(npz.pressure, x, y, z, entry.grid, bBbox, uInf);
        renderMetricsPanel(metricsEl, computeMetrics(entry, ped, cp));
      }

      setStatus(
        `${caseLabel(entry)} — ${npz.velocity.length / 3} voxels` +
          (f ? ` — Cd ${f.Cd.toFixed(3)}` : "")
      );
    } catch (e) {
      if (!current()) return; // superseded; don't report a stale failure
      setStatus(`load failed: ${(e as Error).message}`);
    }
  };

  select.addEventListener("change", () => void load(select.value));
  await load(man.cases[0]!.key);
}

void main();
