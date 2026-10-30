// Entry point: scene + building + case picker (Phase 1 S4). Streamlines,
// indicators, force arrows and slices land in S5-S8.
import * as THREE from "three";
import { caseLabel, loadCase, loadManifest } from "./ui/casePicker";
import { loadBuildingPly } from "./viewer/building";
import { createScene } from "./viewer/scene";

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
  let building: THREE.Mesh | null = null;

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
      if (building) {
        handles.scene.remove(building);
        building.geometry.dispose();
      }
      building = await loadBuildingPly(
        `meshes/${entry.building}_${entry.facade}.ply`
      );
      handles.scene.add(building);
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
