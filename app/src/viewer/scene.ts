// three.js scene setup: renderer, camera, OrbitControls, ground grid +
// axes. Domain scale is metres (tower = 30x20x50 m), so near/far are set
// accordingly.

import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { DEFAULT_VIEW_DIR, defaultView } from "./cameraView";
import type { BBox } from "./geometry";

export interface SceneHandles {
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  renderer: THREE.WebGLRenderer;
  controls: OrbitControls;
  /** the ground GridHelper (toggled by the Display "Ground plane" overlay) */
  grid: THREE.GridHelper;
  /** called each frame after controls.update(), before render (the gizmo HUD) */
  onFrame: (() => void) | null;
  resize: () => void;
  dispose: () => void;
  /** start the per-frame render loop (idempotent - a no-op if already running) */
  resume: () => void;
  /** stop the per-frame render loop (idempotent - a no-op if already paused) */
  pause: () => void;
}

export function createScene(container: HTMLElement): SceneHandles {
  const w0 = container.clientWidth || 800;
  const h0 = container.clientHeight || 600;

  const renderer = new THREE.WebGLRenderer({ antialias: true });
  renderer.setPixelRatio(window.devicePixelRatio);
  renderer.setSize(w0, h0);
  container.appendChild(renderer.domElement);

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x101418);
  scene.fog = new THREE.Fog(0x101418, 500, 1500);

  // Pre-first-load placeholder: there is no geometry yet, so the camera sits on
  // the tower's historical framing. The FIRST load() overrides both with the
  // geometry-driven default (applyDefaultView below, from the building bbox).
  const camera = new THREE.PerspectiveCamera(45, w0 / h0, 0.1, 3000);
  camera.position.set(150, 90, 150);

  const controls = new OrbitControls(camera, renderer.domElement);
  controls.target.set(0, 25, 0); // tower mid-height
  controls.maxPolarAngle = Math.PI; // allow orbiting below the horizon (θ > 90°)
  controls.update();

  // ground at three-y = 0 (foam z = 0)
  const grid = new THREE.GridHelper(400, 40, 0x3d4f61, 0x22303c);
  scene.add(grid);
  scene.add(new THREE.AxesHelper(25));

  scene.add(new THREE.HemisphereLight(0xbfd4e6, 0x1a2027, 0.9));
  const sun = new THREE.DirectionalLight(0xffffff, 1.1);
  sun.position.set(120, 220, 80);
  scene.add(sun);

  const resize = () => {
    const w = container.clientWidth;
    const h = container.clientHeight;
    if (!w || !h) return;
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    renderer.setSize(w, h);
  };
  const ro = new ResizeObserver(resize);
  ro.observe(container);

  // The per-frame loop runs only while the scene's page is visible. A hidden
  // WebGL canvas spinning at 60fps is wasted work (and on headless software-GL
  // it starves the main thread), so createScene starts it and the caller pauses
  // it when the page is hidden. `running` keeps resume/pause idempotent.
  let running = false;
  const frame = () => {
    controls.update();
    if (handles.onFrame) handles.onFrame();
    renderer.render(scene, camera);
  };
  const resume = () => {
    if (running) return;
    running = true;
    renderer.setAnimationLoop(frame);
  };
  const pause = () => {
    if (!running) return;
    running = false;
    renderer.setAnimationLoop(null);
  };

  const dispose = () => {
    ro.disconnect();
    pause();
    controls.dispose();
    renderer.dispose();
    container.removeChild(renderer.domElement);
  };

  const handles: SceneHandles = {
    scene,
    camera,
    renderer,
    controls,
    grid,
    onFrame: null,
    resize,
    dispose,
    resume,
    pause,
  };

  resume();
  return handles;
}

/** Move the camera to the building's default framing (see ./cameraView for the
 *  pure math). Target = the building centre; distance ∝ the building's largest
 *  dimension; a fixed 3/4 direction. Called on the first load and by the
 *  "Back to default view" button. Thin three.js layer over the pure
 *  `defaultView`. */
export function applyDefaultView(
  camera: THREE.PerspectiveCamera,
  controls: OrbitControls,
  bbox: BBox,
): void {
  const { target, distance } = defaultView(bbox);
  controls.target.set(target[0]!, target[1]!, target[2]!);
  camera.position.set(
    controls.target.x + DEFAULT_VIEW_DIR[0]! * distance,
    controls.target.y + DEFAULT_VIEW_DIR[1]! * distance,
    controls.target.z + DEFAULT_VIEW_DIR[2]! * distance,
  );
  controls.update();
}
