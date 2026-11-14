// Click-to-probe velocity (Phase 1.5 B.2): click in the viewport and read the
// flow velocity at that point. The click ray is intersected with the view plane
// through the building center (a ParaView-style "probe"), the 3-D point is
// mapped back to FOAM coordinates, and the velocity field is trilinearly
// sampled there.
//
// `probeAt` is pure (no three.js / DOM) so the sampling is node-unit-testable;
// the coordinate map it uses (`threeToFoam`) lives in ./geometry next to its
// inverse. `attachProbe` is the thin browser layer (raycast + marker + readout
// DOM), fact-checked on :5174.

import * as THREE from "three";
import { sampleField, threeToFoam, type UniformField, type Vec3 } from "./geometry";
import { formatFixedOrSci } from "../data/format";

/** Sample a 3-channel velocity field at `p` (FOAM coords); null outside the
 *  sampleable box. Returns the velocity vector + its magnitude. */
export function probeAt(
  f: UniformField,
  p: Vec3
): { vel: Vec3; speed: number } | null {
  const v = sampleField(f, p);
  if (!v) return null;
  const vel: Vec3 = [v[0]!, v[1]!, v[2]!];
  return { vel, speed: Math.hypot(vel[0]!, vel[1]!, vel[2]!) };
}

export interface ProbeHandles {
  /** Reposition the velocity tooltip onto the marker's CURRENT screen
   *  position — called every frame from the render loop so the readout stays
   *  paired with the white dot while the camera orbits/zooms (a one-shot
   *  placement at click time would be stranded on the old screen spot).
   *  No-op while the marker is hidden. */
  frame(): void;
  dispose(): void;
}

const fmt = (x: number): string => formatFixedOrSci(x, 2);

/** Attach a click probe to `canvas`. A click (not an orbit drag) raycasts to
 *  the plane through `target` (three coords) perpendicular to the view,
 *  samples `field` there, drops a marker, and writes the velocity to `readout`
 *  as a tooltip near the click. Returns a disposer. */
export function attachProbe(opts: {
  canvas: HTMLCanvasElement;
  camera: THREE.PerspectiveCamera;
  scene: THREE.Scene;
  field: UniformField;
  /** three-coords point the probe plane passes through (building center) */
  target: Vec3;
  readout: HTMLElement;
  /** called with the clicked point in FOAM coords (even out of domain) so an
   *  external readout (the point-inspection panel) can fill from the click */
  onProbe?: (foam: Vec3) => void;
  /** the object-relative display scale (geometry.ts `displayScale`, 1 = the
   *  42 m tower the marker size was tuned for): the marker sphere's 0.7 m
   *  radius multiplies by it, so a small object gets a small marker. */
  scale?: number;
}): ProbeHandles {
  const { canvas, camera, scene, field, target, readout, onProbe } = opts;
  const raycaster = new THREE.Raycaster();
  const plane = new THREE.Plane();
  const marker = new THREE.Mesh(
    new THREE.SphereGeometry(0.7 * (opts.scale ?? 1), 16, 16),
    new THREE.MeshBasicMaterial({ color: 0xffffff })
  );
  marker.visible = false;
  scene.add(marker);

  const ndc = new THREE.Vector2();
  const hit = new THREE.Vector3();
  const viewDir = new THREE.Vector3();
  const planeCenter = new THREE.Vector3();
  const toPoint = new THREE.Vector3();
  const projected = new THREE.Vector3();
  let downX = 0;
  let downY = 0;

  /** Screen position of a 3-D point, with the tooltip's +12 px offset and
   *  edge clamping applied — null when the point is behind the camera
   *  (projection would flip it). The click handler AND the per-frame pairing
   *  both route through here, so the tooltip and the dot can't drift. */
  const screenPos = (p3: THREE.Vector3): { x: number; y: number } | null => {
    toPoint.copy(p3).sub(camera.position);
    camera.getWorldDirection(viewDir);
    if (toPoint.dot(viewDir) <= 0) return null;
    const rect = canvas.getBoundingClientRect();
    projected.copy(p3).project(camera);
    return {
      x: Math.min(((projected.x + 1) / 2) * rect.width + 12, Math.max(0, rect.width - 250)),
      y: Math.min(((1 - projected.y) / 2) * rect.height + 12, Math.max(0, rect.height - 30)),
    };
  };

  const placeReadout = (x: number, y: number): void => {
    readout.style.left = `${x}px`;
    readout.style.top = `${y}px`;
  };

  const onDown = (e: MouseEvent) => {
    downX = e.clientX;
    downY = e.clientY;
  };
  const hide = () => {
    marker.visible = false;
    readout.style.display = "none";
  };
  const onClick = (e: MouseEvent) => {
    // a camera drag, not a probe
    if (Math.hypot(e.clientX - downX, e.clientY - downY) > 4) return;
    const rect = canvas.getBoundingClientRect();
    ndc.set(
      ((e.clientX - rect.left) / rect.width) * 2 - 1,
      -((e.clientY - rect.top) / rect.height) * 2 + 1
    );
    raycaster.setFromCamera(ndc, camera);
    camera.getWorldDirection(viewDir);
    planeCenter.set(target[0]!, target[1]!, target[2]!);
    plane.setFromNormalAndCoplanarPoint(viewDir, planeCenter);
    if (!raycaster.ray.intersectPlane(plane, hit)) {
      hide();
      return;
    }
    const foam = threeToFoam([hit.x, hit.y, hit.z]);
    onProbe?.(foam); // the point-inspection panel fills from this clicked point
    const res = probeAt(field, foam);
    if (!res) {
      hide();
      return;
    }
    marker.position.copy(hit);
    marker.visible = true;
    const [ux, uy, uz] = res.vel;
    readout.textContent = `U = (${fmt(ux)}, ${fmt(uy)}, ${fmt(uz)}) m/s   |U| = ${fmt(res.speed)} m/s`;
    readout.style.display = "";
    // `hit` is on the camera ray through the click, so its screen position IS
    // the click — frame() keeps it paired with the dot from here on
    const sp = screenPos(hit);
    if (sp != null) placeReadout(sp.x, sp.y);
  };

  // the per-frame pairing: the dot is 3-D (it moves on screen as the camera
  // orbits/zooms), so the tooltip re-projects the marker every frame
  const frame = (): void => {
    if (!marker.visible) return;
    const sp = screenPos(marker.position);
    if (sp == null) {
      readout.style.display = "none"; // behind the camera — nothing to pair to
      return;
    }
    readout.style.display = "";
    placeReadout(sp.x, sp.y);
  };

  canvas.addEventListener("mousedown", onDown);
  canvas.addEventListener("click", onClick);
  return {
    frame,
    dispose() {
      canvas.removeEventListener("mousedown", onDown);
      canvas.removeEventListener("click", onClick);
      scene.remove(marker);
      marker.geometry.dispose();
      (marker.material as THREE.Material).dispose();
      readout.style.display = "none";
      readout.textContent = "";
    },
  };
}
