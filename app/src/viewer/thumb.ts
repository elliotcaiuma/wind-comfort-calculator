// A tiny shared offscreen renderer for the gallery's card thumbnails. One
// WebGL context renders every object's mesh to a PNG data URL at a fixed
// three-quarter view, so a card shows its *object* (a baked building or a
// visitor's upload) rather than a text-only stat block. A singleton — a card
// never owns its own context, and the same renderer is reused across the whole
// grid. Scene (WebGL): fact-checked on :5174, not node-tested.
import * as THREE from "three";

const W = 220;
const H = 132;

let renderer: THREE.WebGLRenderer | null = null;
let scene: THREE.Scene | null = null;
let camera: THREE.PerspectiveCamera | null = null;

/** Lazily create the shared renderer + scene + lights + camera (once). */
function ensure(): void {
  if (renderer && scene && camera) return;
  renderer = new THREE.WebGLRenderer({
    antialias: true,
    alpha: true,
    preserveDrawingBuffer: true, // toDataURL needs the back buffer kept
  });
  renderer.setPixelRatio(1);
  renderer.setSize(W, H);
  renderer.setClearColor(0x000000, 0); // transparent — the card bg shows through
  scene = new THREE.Scene();
  scene.add(new THREE.AmbientLight(0xffffff, 0.85));
  const key = new THREE.DirectionalLight(0xffffff, 1.0);
  key.position.set(1.5, 2, 1.2);
  scene.add(key);
  const fill = new THREE.DirectionalLight(0xffffff, 0.35);
  fill.position.set(-1.2, 0.5, -1.5);
  scene.add(fill);
  camera = new THREE.PerspectiveCamera(38, W / H, 0.1, 4000);
}

/** Render a single building mesh to a PNG data URL (transparent background) at
 *  a fixed three-quarter view. The mesh is added, framed on its own bounding
 *  box, rendered, then removed — its geometry and material are left intact (the
 *  caller disposes them). Returns "" for an empty mesh. */
export function renderObjectThumb(mesh: THREE.Mesh): string {
  ensure();
  const box = new THREE.Box3().setFromObject(mesh);
  if (box.isEmpty()) return "";
  const center = box.getCenter(new THREE.Vector3());
  const size = box.getSize(new THREE.Vector3());
  const maxDim = Math.max(size.x, size.y, size.z) || 1;
  const dir = new THREE.Vector3(1, 0.9, 1).normalize();
  camera!.position.copy(center).addScaledVector(dir, maxDim * 2.4);
  camera!.lookAt(center);
  camera!.near = Math.max(0.01, maxDim / 100);
  camera!.far = maxDim * 50;
  camera!.updateProjectionMatrix();

  scene!.add(mesh);
  renderer!.render(scene!, camera!);
  scene!.remove(mesh);
  return renderer!.domElement.toDataURL("image/png");
}
