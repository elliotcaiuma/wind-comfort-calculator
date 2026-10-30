// Entry point: scene + building + case picker (Phase 1 S4). Streamlines
// (S5), indicators, force arrows and slices land in S6-S8.
import * as THREE from "three";
import { caseLabel, loadCase, loadManifest } from "./ui/casePicker";
import { loadBuildingPly, type BuildingMesh } from "./viewer/building";
import {
  flowDirection,
  integrateStreamline,
  seedPlaneForBuilding,
  type UniformField,
} from "./viewer/geometry";
import { createScene } from "./viewer/scene";
import { buildStreamlines } from "./viewer/streamlines";
import { buildWindIndicator } from "./viewer/windIndicator";

const app = document.getElementById("app");
const viewportEl = document.getElementById("viewport");
const statusEl = document.getElementById("status");
if (!app || !viewportEl) throw new Error("#app/#viewport missing");
// capture the narrowed (non-null) element for use inside async closures
const viewport: HTMLElement = viewportEl;

function setStatus(t: string): void {
  if (statusEl) statusEl.textContent = t;
}

async function main(): Promise<void> {
  const handles = createScene(viewport);
  let building: BuildingMesh | null = null;
  let stream: THREE.LineSegments | null = null;
  let windInd: THREE.Group | null = null;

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

  const load = async (key: string) => {
    try {
      setStatus(`loading ${key} …`);
      const { entry, npz } = await loadCase(man, key);
      const b = await loadBuildingPly(
        `meshes/${entry.building}_${entry.facade}.ply`
      );
      if (building) {
        handles.scene.remove(building.mesh);
        building.mesh.geometry.dispose();
      }
      building = b;
      handles.scene.add(b.mesh);

      // streamlines: seed plane 30 m upstream, RK2 through the velocity field
      const field: UniformField = {
        origin: entry.grid.origin,
        spacing: entry.grid.spacing,
        dims: entry.grid.dims,
        values: npz.velocity,
        channels: 3,
      };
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

      // wind indicator: freestream arrow upstream + ground compass at the
      // case's az/el, centered on the building's bbox center (FOAM)
      const bc: [number, number, number] = [
        0.5 * (b.bbox.min[0]! + b.bbox.max[0]!),
        0.5 * (b.bbox.min[1]! + b.bbox.max[1]!),
        0.5 * (b.bbox.min[2]! + b.bbox.max[2]!),
      ];
      if (windInd) {
        handles.scene.remove(windInd);
        windInd.traverse((o) => {
          const obj = o as THREE.Mesh;
          if (obj.geometry) obj.geometry.dispose();
          const mat = obj.material as THREE.Material | THREE.Material[] | undefined;
          if (mat) (Array.isArray(mat) ? mat : [mat]).forEach((m) => m.dispose());
        });
      }
      windInd = buildWindIndicator(entry.az, entry.el, bc);
      handles.scene.add(windInd);

      const f = entry.forces;
      setStatus(
        `${caseLabel(entry)} — ${npz.velocity.length / 3} voxels` +
          (f ? ` — Cd ${f.Cd.toFixed(3)}` : "")
      );
    } catch (e) {
      setStatus(`load failed: ${(e as Error).message}`);
    }
  };

  select.addEventListener("change", () => void load(select.value));
  await load(man.cases[0]!.key);
}

void main();
