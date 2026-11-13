// Drag handle for the self-defined ("custom") flow plane: a translucent quad
// spanning the plane's ROI footprint, a normal arrow with a tip sphere, and a
// perimeter ring. Dragging the quad slides the plane along its normal; dragging
// the arrow tip re-points the normal via a trackball. Both call the pure Stage-3
// math (rayPlaneSlide / trackballNormal) and emit the resulting FOAM Plane to
// main.ts. The math is tested; this is the thin scene layer (fact-checked on
// :5174).
//
// Frames: the handle works in THREE world coords internally (the camera/raycast
// live there), converting the FOAM plane in/out at the boundary via
// foamToThree/threeToFoam — a proper rotation, so the slide/rotate math is
// frame-invariant and the emitted plane is always FOAM.

import * as THREE from "three";
import { foamToThree, planeExtent, threeToFoam, type BBox, type Vec3 } from "./geometry";
import { planeAt, planeBasis, planeOffset, type Plane } from "./plane";
import { rayPlaneSlide, trackballNormal, type Ray } from "./planeDrag";

const ACCENT = 0x2a9df4;
/** Tower-tuned (42 m object) handle sizes — multiplied by the handle's
 *  object-relative display scale in `update()`. */
const TIP_RADIUS = 1.2; // normal-arrow tip sphere
const ARROW_MIN = 8; // normal-arrow length floor
const ARROW_MAX = 30; // normal-arrow length cap
const ARROW_HEAD = 3; // normal-arrow head cap
const ARROW_HEAD_W = 2; // normal-arrow head-width cap

const v3 = (v: Vec3): THREE.Vector3 => new THREE.Vector3(v[0]!, v[1]!, v[2]!);
const toVec3 = (v: THREE.Vector3): Vec3 => [v.x, v.y, v.z];
const toFoam = (v: THREE.Vector3): Vec3 => threeToFoam(toVec3(v));

export interface PlaneHandle {
  /** reposition the handle for a new plane / centre / ROI (called when the
   *  equation inputs change, the ROI changes, or a case reloads). `scale` is
   *  the object-relative display scale (geometry.ts `displayScale`) the tip +
   *  normal arrow size off. */
  update(plane: Plane, center: Vec3, region: BBox, scale?: number): void;
  dispose(): void;
}

export function buildPlaneHandle(opts: {
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  canvas: HTMLCanvasElement;
  plane: Plane;
  center: Vec3;
  region: BBox;
  onPlaneChange: (plane: Plane) => void;
  /** disable the orbit controls during a handle drag (main wires this to
   *  controls.enabled so the two drags don't fight). */
  setInteracting?: (busy: boolean) => void;
  /** the object-relative display scale (geometry.ts `displayScale`, 1 = the
   *  42 m tower the handle sizes were tuned for) — the tip sphere + normal
   *  arrow multiply by it (see update). */
  scale?: number;
}): PlaneHandle {
  const { scene, camera, canvas, onPlaneChange, setInteracting } = opts;

  const group = new THREE.Group();
  const raycaster = new THREE.Raycaster();

  const quadGeo = new THREE.BufferGeometry();
  const quad = new THREE.Mesh(
    quadGeo,
    new THREE.MeshBasicMaterial({
      color: ACCENT,
      transparent: true,
      opacity: 0.12,
      side: THREE.DoubleSide,
      depthWrite: false,
    })
  );
  const ringGeo = new THREE.BufferGeometry();
  const ring = new THREE.LineLoop(ringGeo, new THREE.LineBasicMaterial({ color: ACCENT }));
  const arrow = new THREE.ArrowHelper(new THREE.Vector3(0, 1, 0), new THREE.Vector3(), 1, ACCENT);
  // UNIT sphere — `update()` sets the (scale-dependent) radius via
  // tip.scale.setScalar, so a case reload with a different object scale
  // resizes the tip without rebuilding geometry.
  const tip = new THREE.Mesh(
    new THREE.SphereGeometry(1, 16, 16),
    new THREE.MeshBasicMaterial({ color: 0xffffff })
  );
  group.add(quad, ring, arrow, tip);
  scene.add(group);

  // live geometry state (three coords), plus the FOAM centre/region for the
  // drag-time self-reposition.
  let normal3 = new THREE.Vector3();
  let point3 = new THREE.Vector3();
  let center3 = new THREE.Vector3();
  let lastCenter: Vec3 = opts.center;
  let lastRegion: BBox = opts.region;
  let lastScale = opts.scale ?? 1;

  function update(plane: Plane, center: Vec3, region: BBox, scale = 1): void {
    lastCenter = center;
    lastRegion = region;
    lastScale = scale;
    const n3 = v3(foamToThree(plane.normal));
    const p3 = v3(foamToThree(plane.point));
    normal3 = n3;
    point3 = p3;
    center3 = v3(foamToThree(center));
    // in-plane basis, mapped to three coords (a rotation keeps it orthonormal)
    const { u, v } = planeBasis(plane.normal);
    const u3 = v3(foamToThree(u));
    const v3b = v3(foamToThree(v));
    // ROI → three bbox (foamToThree maps an axis-aligned box to one)
    const rmin = v3(foamToThree(region.min));
    const rmax = v3(foamToThree(region.max));
    const region3: BBox = {
      min: [Math.min(rmin.x, rmax.x), Math.min(rmin.y, rmax.y), Math.min(rmin.z, rmax.z)],
      max: [Math.max(rmin.x, rmax.x), Math.max(rmin.y, rmax.y), Math.max(rmin.z, rmax.z)],
    };
    const { uLo, uHi, vLo, vHi } = planeExtent(toVec3(p3), toVec3(u3), toVec3(v3b), region3);
    const corner = (pu: number, pv: number): THREE.Vector3 =>
      new THREE.Vector3(
        p3.x + pu * u3.x + pv * v3b.x,
        p3.y + pu * u3.y + pv * v3b.y,
        p3.z + pu * u3.z + pv * v3b.z
      );
    const c00 = corner(uLo, vLo);
    const c10 = corner(uHi, vLo);
    const c11 = corner(uHi, vHi);
    const c01 = corner(uLo, vHi);
    quadGeo.setAttribute(
      "position",
      new THREE.Float32BufferAttribute(
        [
          c00.x, c00.y, c00.z, c10.x, c10.y, c10.z, c11.x, c11.y, c11.z,
          c00.x, c00.y, c00.z, c11.x, c11.y, c11.z, c01.x, c01.y, c01.z,
        ],
        3
      )
    );
    quadGeo.computeVertexNormals();
    ringGeo.setFromPoints([c00, c10, c11, c01, c00]);
    // the arrow's BASE length is already object-relative (0.35× the ROI
    // diagonal, and the ROI scales with the object); the floor/cap/head
    // clamps are the tower-tuned metres, scaled like everything else.
    const diag = Math.hypot(uHi - uLo, vHi - vLo);
    const len = Math.max(ARROW_MIN * scale, Math.min(ARROW_MAX * scale, 0.35 * diag));
    arrow.setDirection(n3.clone().normalize());
    arrow.setLength(
      len,
      Math.min(ARROW_HEAD * scale, len * 0.25),
      Math.min(ARROW_HEAD_W * scale, len * 0.18)
    );
    arrow.position.copy(p3);
    tip.scale.setScalar(TIP_RADIUS * scale);
    tip.position.copy(p3.clone().addScaledVector(n3, len));
  }
  update(opts.plane, opts.center, opts.region, opts.scale ?? 1);

  // ---- drag interaction (snapshot the grab-time state so main.ts updating the
  // handle mid-drag can't feed back into the math) ----
  let dragMode: "slide" | "rotate" | null = null;
  // the grab-time snapshot (never reassigned — mutated in place), so const
  const dragNormal = new THREE.Vector3();
  const dragPoint = new THREE.Vector3();
  const dragCenter = new THREE.Vector3();
  const dragFrom = new THREE.Vector3(); // sphere point at grab (rotate)
  let dragSlide = 0; // rayPlaneSlide at grab (slide)

  const ndc = new THREE.Vector2();
  const sphereTmp = new THREE.Vector3();

  const rayFromEvent = (e: PointerEvent): THREE.Ray => {
    const rect = canvas.getBoundingClientRect();
    ndc.set(
      ((e.clientX - rect.left) / rect.width) * 2 - 1,
      -((e.clientY - rect.top) / rect.height) * 2 + 1
    );
    raycaster.setFromCamera(ndc, camera);
    return raycaster.ray;
  };

  const ray3 = (r: THREE.Ray): Ray => ({ origin: toVec3(r.origin), dir: toVec3(r.direction) });

  const spherePoint = (ray: THREE.Ray, center: THREE.Vector3): THREE.Vector3 | null => {
    const hit = ray.intersectSphere(new THREE.Sphere(center, 1), sphereTmp);
    if (!hit) return null;
    return sphereTmp.clone().sub(center).normalize();
  };

  const slidePlane = (ray: THREE.Ray): Plane => {
    const s = rayPlaneSlide(ray3(ray), { normal: toVec3(dragNormal), point: toVec3(dragPoint) });
    if (s == null) return currentFoam();
    const offset =
      planeOffset({ normal: toVec3(dragNormal), point: toVec3(dragPoint) }, toVec3(dragCenter)) +
      (s - dragSlide);
    const p = planeAt(toVec3(dragNormal), offset, toVec3(dragCenter));
    return { normal: toFoam(dragNormal), point: toFoam(v3(p.point)) };
  };

  const rotatePlane = (ray: THREE.Ray): Plane => {
    const to = spherePoint(ray, dragPoint) ?? dragFrom;
    const nn = trackballNormal(toVec3(dragNormal), toVec3(dragFrom), toVec3(to));
    const offset = planeOffset(
      { normal: toVec3(dragNormal), point: toVec3(dragPoint) },
      toVec3(dragCenter)
    );
    const p = planeAt(nn, offset, toVec3(dragCenter));
    return { normal: toFoam(v3(nn)), point: toFoam(v3(p.point)) };
  };

  const currentFoam = (): Plane => ({ normal: toFoam(normal3), point: toFoam(point3) });

  const onPointerDown = (e: PointerEvent) => {
    if (e.button !== 0) return;
    const ray = rayFromEvent(e);
    const hits = raycaster.intersectObjects([tip, quad], false);
    if (hits.length === 0) return; // not the handle — orbit controls handle it
    e.stopPropagation(); // keep OrbitControls from also starting a drag
    dragNormal.copy(normal3);
    dragPoint.copy(point3);
    dragCenter.copy(center3);
    if (hits[0]!.object === tip) {
      dragMode = "rotate";
      dragFrom.copy(spherePoint(ray, dragPoint) ?? dragNormal);
    } else {
      dragMode = "slide";
      dragSlide =
        rayPlaneSlide(ray3(ray), { normal: toVec3(dragNormal), point: toVec3(dragPoint) }) ?? 0;
    }
    setInteracting?.(true);
    canvas.setPointerCapture(e.pointerId);
  };

  const onPointerMove = (e: PointerEvent) => {
    if (!dragMode) return;
    const ray = rayFromEvent(e);
    const next = dragMode === "slide" ? slidePlane(ray) : rotatePlane(ray);
    update(next, lastCenter, lastRegion, lastScale); // follow the cursor live
    onPlaneChange(next);
  };

  const onPointerUp = (e: PointerEvent) => {
    if (!dragMode) return;
    dragMode = null;
    setInteracting?.(false);
    if (canvas.hasPointerCapture(e.pointerId)) canvas.releasePointerCapture(e.pointerId);
  };

  canvas.addEventListener("pointerdown", onPointerDown, true);
  canvas.addEventListener("pointermove", onPointerMove);
  canvas.addEventListener("pointerup", onPointerUp);

  return {
    update,
    dispose() {
      canvas.removeEventListener("pointerdown", onPointerDown, true);
      canvas.removeEventListener("pointermove", onPointerMove);
      canvas.removeEventListener("pointerup", onPointerUp);
      scene.remove(group);
      quadGeo.dispose();
      ringGeo.dispose();
      (quad.material as THREE.Material).dispose();
      (ring.material as THREE.Material).dispose();
      (tip.material as THREE.Material).dispose();
      tip.geometry.dispose();
      arrow.dispose();
    },
  };
}
