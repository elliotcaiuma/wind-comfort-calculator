// three.js scene setup: renderer, camera, OrbitControls, ground grid +
// axes. Domain scale is metres (tower = 30x20x50 m), so near/far are set
// accordingly.

import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { DEFAULT_VIEW_DIR, defaultView } from "./cameraView";
import { bboxMaxDim, type BBox } from "./geometry";
import { buildPhysicsAxes } from "./axisGizmo";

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
  /** resize the ground grid + origin axes to a new object scale (metres) */
  sizeGround: (maxDim: number) => void;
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

  // ground at three-y = 0 (foam z = 0). The grid + axes start at the tower's
  // scale (400 m grid, 25 m axes for a 50 m building) but are recreated by
  // sizeGround to follow whatever object the page loads — a fixed 400 m grid is
  // invisible under a km-scale building and swallows a mm-scale one. The origin
  // axes are the PHYSICS (z-up) frame (buildPhysicsAxes, shared with the corner
  // gizmo) — NOT three's native y-up AxesHelper, which would show green=up and
  // disagree with the gizmo.
  let grid = new THREE.GridHelper(400, 40, 0x3d4f61, 0x22303c);
  scene.add(grid);
  let axes = buildPhysicsAxes(25);
  scene.add(axes);
  // the last object scale sizeGround recreated the helpers for (0 = the initial
  // 400 m / 25 m pair). Speed/θ/φ switches reuse the same object's bbox, so their
  // maxDim is unchanged and the (GPU-allocating) dispose+recreate is skipped —
  // only a differently-scaled object rebuilds the grid + axes.
  let lastGroundSize = 0;

  const sizeGround = (maxDim: number): void => {
    const m = Math.max(maxDim, 1e-6);
    if (m === lastGroundSize) return;
    lastGroundSize = m;
    grid.dispose();
    scene.remove(grid);
    axes.dispose();
    scene.remove(axes);
    // grid = 8× the object (the tower's 400 m / 50 m ratio), axes = 0.5× (25 m / 50 m)
    const nextGrid = new THREE.GridHelper(m * 8, 40, 0x3d4f61, 0x22303c);
    nextGrid.visible = grid.visible;
    scene.add(nextGrid);
    grid = nextGrid;
    const nextAxes = buildPhysicsAxes(m * 0.5);
    nextAxes.visible = axes.visible;
    scene.add(nextAxes);
    axes = nextAxes;
    handles.grid = grid;
  };

  // Ground colour brightened from the near-black 0x1a2027 so an object's
  // underside (visible when it floats free-air / ground-off) reads as a shaded
  // grey rather than pitch black — the directional "sun" above never reaches the
  // bottom, so the hemisphere ground term is its only underside light.
  scene.add(new THREE.HemisphereLight(0xbfd4e6, 0x46525c, 0.9));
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
    sizeGround,
  };

  resume();
  return handles;
}

/** Move the camera to the building's default framing (see ./cameraView for the
 *  pure math). Target = the building centre; distance ∝ the building's largest
 *  dimension; a fixed 3/4 direction. Also scales the clip planes (and, when
 *  given, the fog) to the object — the defaults (near 0.1, far 3000, fog
 *  500–1500) were tuned for the ~50 m tower, so a km-scale upload sits past the
 *  far plane (clipped) and past the fog far (hidden), while a mm-scale one
 *  z-fights at the near plane. Called on the first load, by "Back to default
 *  view", and by the Setup preview's "Fit view". Thin three.js layer over the
 *  pure `defaultView`. */
export function applyDefaultView(
  camera: THREE.PerspectiveCamera,
  controls: OrbitControls,
  bbox: BBox,
  fog?: THREE.Fog | THREE.FogExp2 | null,
): void {
  const { target, distance } = defaultView(bbox);
  const maxDim = bboxMaxDim(bbox);
  controls.target.set(target[0]!, target[1]!, target[2]!);
  camera.position.set(
    controls.target.x + DEFAULT_VIEW_DIR[0]! * distance,
    controls.target.y + DEFAULT_VIEW_DIR[1]! * distance,
    controls.target.z + DEFAULT_VIEW_DIR[2]! * distance,
  );
  // near = a small fraction of the object (so you can zoom in), far = plenty of
  // headroom past the orbit distance (so nothing clips). Both track the object.
  camera.near = Math.max(maxDim / 1000, 1e-3);
  camera.far = Math.max(distance * 20, maxDim * 20);
  camera.updateProjectionMatrix();
  if (fog && "near" in fog) {
    fog.near = distance * 2;
    fog.far = distance * 20;
  }
  controls.update();
}
