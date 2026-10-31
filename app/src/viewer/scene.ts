// three.js scene setup: renderer, camera, OrbitControls, ground grid +
// axes. Domain scale is metres (tower = 30x20x50 m), so near/far are set
// accordingly.

import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";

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

  const dispose = () => {
    ro.disconnect();
    renderer.setAnimationLoop(null);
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
  };

  renderer.setAnimationLoop(() => {
    controls.update();
    if (handles.onFrame) handles.onFrame();
    renderer.render(scene, camera);
  });

  return handles;
}
