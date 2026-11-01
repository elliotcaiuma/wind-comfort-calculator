// Click-to-probe velocity (Phase 1.5 B.2): click in the viewport and read the
// flow velocity at that point. The click ray is intersected with the view plane
// through the building center (a ParaView-style "probe"), the 3-D point is
// mapped back to FOAM coordinates, and the velocity field is trilinearly
// sampled there.
//
// `threeToFoam` / `probeAt` are pure (no three.js / DOM) so the coordinate map
// and sampling are node-unit-testable; `attachProbe` is the thin browser layer
// (raycast + marker + readout DOM), fact-checked on :5174.

import * as THREE from "three";
import { sampleField, type UniformField, type Vec3 } from "./geometry";

/** Inverse of foamToThree (x,y,z)_foam -> (x,z,-y)_three. */
export function threeToFoam(t: Vec3): Vec3 {
  return [t[0]!, -t[2]!, t[1]!];
}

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
  dispose(): void;
}

const fmt = (x: number): string => x.toFixed(2);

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
}): ProbeHandles {
  const { canvas, camera, scene, field, target, readout, onProbe } = opts;
  const raycaster = new THREE.Raycaster();
  const plane = new THREE.Plane();
  const marker = new THREE.Mesh(
    new THREE.SphereGeometry(0.7, 16, 16),
    new THREE.MeshBasicMaterial({ color: 0xffffff })
  );
  marker.visible = false;
  scene.add(marker);

  const ndc = new THREE.Vector2();
  const hit = new THREE.Vector3();
  const viewDir = new THREE.Vector3();
  const planeCenter = new THREE.Vector3();
  let downX = 0;
  let downY = 0;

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
    const px = e.clientX - rect.left;
    const py = e.clientY - rect.top;
    readout.style.left = `${Math.min(px + 12, Math.max(0, rect.width - 250))}px`;
    readout.style.top = `${Math.min(py + 12, Math.max(0, rect.height - 30))}px`;
  };

  canvas.addEventListener("mousedown", onDown);
  canvas.addEventListener("click", onClick);
  return {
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
