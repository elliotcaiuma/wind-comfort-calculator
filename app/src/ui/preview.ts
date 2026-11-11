// The Workbench Conditions detail's 3D preview (Phase 5 redesign — see
// .claude/plans/before-moving-on-i-stateless-nygaard.md S4). Extracted from the
// old Setup page's preview (ui/setup.ts): a lightweight three.js scene — the
// object mesh, a domain-box wireframe, and a wind arrow — over the pure seams in
// data/bakeConfig.ts + viewer/geometry.ts. The preview is a READ-ONLY view: the
// caller (ui/workbench.ts) owns the config state and re-calls `load` when the
// selected object or the batch conditions change; this module only renders.
//
// Scene (three.js + DOM): fact-checked on :5174, not node-tested. The flip /
// bounding-box / domain / preview-transform math stays pure in data/bakeConfig.ts.
import * as THREE from "three";
import {
  bakeTransform,
  domainBox,
  multiplierOffsets,
  objectMaxDim,
  placeFlipped,
  scaleBox,
  transformForBake,
  type BakeConfig,
} from "../data/bakeConfig";
import { objectStore } from "../data/objectStore";
import { wakeBoxOf } from "../data/meshPreview";
import { parseBuildingPly } from "../viewer/building";
import {
  bboxCenter,
  flowDirection,
  foamToThree,
  threeToFoam,
  windArrowSpec,
  type BBox,
  type Vec3,
} from "../viewer/geometry";
import { applyDefaultView, createScene, type SceneHandles } from "../viewer/scene";
import { buildAxisGizmo, gizmoLocalPosition } from "../viewer/axisGizmo";
import { arrowSpec } from "../viewer/windIndicator";

/** What the preview needs to draw one object under its OWN base wind — the
 *  object's own `BakeConfig` wind (per-object Solving, global to the object
 *  across workbenches). The domain box comes from the SAME config's
 *  `domainMult` + `domainInc` + flip/scale/ground/floatHeight — the domain is
 *  per-object too; there is no shared condition set. */
export interface PreviewConditions {
  windSpeed: number;
  windAzimuth: number;
  windElevation: number;
}

export interface PreviewHandle {
  /** Load (or reload) one object for preview. Re-fetches the PLY each call (a
   *  selected-object or config change) and rebuilds mesh + domain box + arrow. */
  load: (objectId: string, config: BakeConfig, conditions: PreviewConditions) => Promise<void>;
  /** Clear the preview (no object selected). */
  clear: () => void;
  /** start/stop the render loop (the workbench pauses it when not on the view). */
  resume: () => void;
  pause: () => void;
  /** Update the shared conditions without re-parsing the PLY — rebuilds only
   *  the wind arrow (the domain box is per-object — `setConfig` owns it — so a
   *  shared-condition change never touches it), keeping the drag cheap. No-op
   *  until `load` has run once. */
  setConditions: (conditions: PreviewConditions) => void;
  /** Update the OBJECT's own config (flip / scale / ground / floatHeight)
   *  without re-parsing the PLY — rebuilds the mesh + domain box + arrow from
   *  the stored source vertices, so a Setup slider drag stays cheap. Does NOT
   *  re-fit the view (the caller refits on commit via `load`). No-op until
   *  `load` has run once. */
  setConfig: (config: BakeConfig) => void;
  /** Show / hide the preview's ground grid (the workbench's Grid toggle —
   *  session display state, not part of the `BakeConfig`, so it never
   *  persists). `sizeGround` copies the grid's visibility onto any grid it
   *  recreates, so this one-shot set survives resizes + refits. */
  setGrid: (visible: boolean) => void;
  /** Show / hide the built surface wireframe (the workbench's "Mesh preview"
   *  toggle — session display state, not part of the `BakeConfig`, so it never
   *  persists). The wireframe is the refined building surface (the snappy wall
   *  patch) set by `setSurfaceMesh`; toggling only flips its visibility. */
  setMeshPreview: (visible: boolean) => void;
  /** Show / hide the predicted near-building refinement (wake) box — the workbench's
   *  "Wake region" toggle, session display state (off by default, not part of the
   *  `BakeConfig`). The box is the placed bbox ± WAKE_MARGIN_FACTOR × the object
   *  dim clamped to the domain (the same `wakeBoxOf` seam the cell estimate's wake
   *  term uses — so it scales in lockstep with the object), rebuilt on every config
   *  change; toggling only flips its visibility. */
  setWakeBox: (visible: boolean) => void;
  /** Set (or clear) the refined-surface wireframe from a built surface PLY.
   *  `null` removes it. The PLY is the placed FOAM surface (already scaled /
   *  flipped / seated by make_case.py), so its vertices map straight through
   *  `foamToThree` — no `bakeTransform` — and sit exactly on the object mesh. */
  setSurfaceMesh: (plyBytes: ArrayBuffer | null) => void;
}

/** Dispose a LineSegments' geometry + material(s) (the domain-box wireframe). */
function disposeLine(line: THREE.LineSegments): void {
  line.geometry.dispose();
  const m = line.material;
  (Array.isArray(m) ? m : [m]).forEach((mm) => mm.dispose());
}

// A foam box → a three Box3: remap BOTH corners through `foamToThree` (which
// flips the y sign, so the box's own min/max don't survive the remap) and take
// min/max over both. The shared box build for the domain + wake wireframes.
function threeBox3(foamBox: BBox): THREE.Box3 {
  const a = foamToThree(foamBox.min);
  const b = foamToThree(foamBox.max);
  return new THREE.Box3(
    new THREE.Vector3(
      Math.min(a[0]!, b[0]!),
      Math.min(a[1]!, b[1]!),
      Math.min(a[2]!, b[2]!)
    ),
    new THREE.Vector3(
      Math.max(a[0]!, b[0]!),
      Math.max(a[1]!, b[1]!),
      Math.max(a[2]!, b[2]!)
    )
  );
}

export function makePreview(container: HTMLElement): PreviewHandle {
  const preview = document.createElement("div");
  preview.className = "wb-preview";
  container.appendChild(preview);

  // own lightweight three.js scene (NOT the Viewer's viewport): object + domain
  // box + wind arrow. Created eagerly; its ResizeObserver rescales the renderer
  // once the (initially hidden) page becomes visible.
  const handles: SceneHandles = createScene(preview);
  const objMaterial = new THREE.MeshStandardMaterial({
    color: 0x9aa7b3,
    roughness: 0.85,
    metalness: 0.05,
  });

  // bottom-left XYZ triad, counter-rotated each frame to track the WORLD axes —
  // the same gizmo as the Viewer's. Pin it just past the near plane (d = 2·near)
  // and scale by d/20 so its apparent size stays the Viewer's 1/20 rad — a fixed
  // depth 20 would clip past the far plane for mm-scale objects.
  const gizmo = buildAxisGizmo();
  handles.camera.add(gizmo);
  handles.scene.add(handles.camera); // required for camera-parented children
  handles.onFrame = () => {
    const d = Math.max(handles.camera.near * 2, 1e-6);
    gizmo.position.copy(gizmoLocalPosition(handles.camera, -0.78, -0.78, d));
    gizmo.quaternion.copy(handles.camera.quaternion).invert();
    gizmo.scale.setScalar(d / 20);
  };

  // Ctrl + left-drag pans (the CAD convention): OrbitControls maps left-drag to
  // ROTATE and pan to right-drag, unreachable on a one-button mouse. Holding Ctrl
  // swaps left-drag to PAN for the duration of the key press.
  const onKeyDown = (e: KeyboardEvent): void => {
    if (e.key === "Control") handles.controls.mouseButtons.LEFT = THREE.MOUSE.PAN;
  };
  const onKeyUp = (e: KeyboardEvent): void => {
    if (e.key === "Control") handles.controls.mouseButtons.LEFT = THREE.MOUSE.ROTATE;
  };
  window.addEventListener("keydown", onKeyDown);
  window.addEventListener("keyup", onKeyUp);

  // per-object preview objects, each recreated by the control that changes it.
  let objMesh: THREE.Mesh | null = null;
  let domBox: THREE.LineSegments | null = null;
  let wakeBox: THREE.LineSegments | null = null;
  let surfaceMesh: THREE.LineSegments | null = null;
  let windArrow: THREE.ArrowHelper | null = null;
  // the "Mesh preview" toggle (workbench session state) — on by default, so a
  // built surface wireframe shows the moment `setSurfaceMesh` sets it.
  let meshPreviewVisible = true;
  // the "Wake region" toggle (workbench session state) — off by default (opt-in);
  // the predicted near-building refinement box is a highlight, not the object.
  let wakeBoxVisible = false;

  // The refined-surface wireframe colour: the palette's light `text` (#e6edf3)
  // — a crisp CAD-style edge over the grey solid, distinct from the blue
  // (accent) domain box. The wake box is the warning-amber (0xe8b45a) the UI-GUIDE
  // assigns the near-building refinement region (nested inside the blue domain box).
  const SURFACE_EDGE_COLOR = 0xe6edf3;
  const WAKE_COLOR = 0xe8b45a;

  function disposeSurface(): void {
    if (surfaceMesh) {
      handles.scene.remove(surfaceMesh);
      surfaceMesh.geometry.dispose();
      const m = surfaceMesh.material;
      (Array.isArray(m) ? m : [m]).forEach((mm) => mm.dispose());
      surfaceMesh = null;
    }
  }

  // the object's placed (baked) bbox for the current scale + flip + float.
  interface St {
    id: string;
    foamSrc: Float32Array;
    indices: Uint16Array | Uint32Array | null;
    bbox: BBox;
    config: BakeConfig;
    conditions: PreviewConditions;
  }
  let st: St | null = null;

  const scaledMaxDim = (s: St): number => objectMaxDim(scaleBox(s.bbox, s.config.scale));
  const placedBox = (s: St): BBox =>
    placeFlipped(
      scaleBox(s.bbox, s.config.scale),
      s.config.flip,
      s.config.floatHeight,
      s.config.ground
    );

  // Re-orient + re-seat the object mesh for the current flip: map every FOAM
  // source vertex through the pure transform (rotate about the bbox centre, then
  // the placeFlipped re-seat offset), then into three. The 8 source corners map
  // exactly onto placeFlipped's corners, so the mesh lines up with the domain box.
  function rebuildMesh(): void {
    if (!st) return;
    if (objMesh) {
      handles.scene.remove(objMesh);
      objMesh.geometry.dispose();
      objMesh = null;
    }
    const s = st.config.scale;
    const t = bakeTransform(
      scaleBox(st.bbox, s),
      st.config.flip,
      st.config.floatHeight,
      st.config.ground
    );
    const n = st.foamSrc.length / 3;
    const pos = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) {
      const v: Vec3 = [
        st.foamSrc[i * 3]! * s,
        st.foamSrc[i * 3 + 1]! * s,
        st.foamSrc[i * 3 + 2]! * s,
      ];
      const w = foamToThree(transformForBake(v, t));
      pos[i * 3] = w[0]!;
      pos[i * 3 + 1] = w[1]!;
      pos[i * 3 + 2] = w[2]!;
    }
    const geom = new THREE.BufferGeometry();
    geom.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    if (st.indices) geom.setIndex(new THREE.BufferAttribute(st.indices, 1));
    geom.computeVertexNormals();
    objMesh = new THREE.Mesh(geom, objMaterial);
    handles.scene.add(objMesh);
  }

  // The domain box: a wireframe box sized by the object's OWN six per-axis
  // multipliers (`config.domainMult` — each face clears N × the object's
  // dimension along that axis), centred on the placed object in x/y, floored at
  // z=0 when grounded. Remapped to three via foamToThree (the min/max are taken
  // over both remapped corners — the remap flips the y-axis sign).
  function rebuildDomainBox(): void {
    if (!st) return;
    if (domBox) {
      handles.scene.remove(domBox);
      disposeLine(domBox);
      domBox = null;
    }
    const placed = placedBox(st);
    const offsets = multiplierOffsets(placed, st.config.domainMult, st.config.domainInc, st.config.ground);
    const dom = domainBox(placed, offsets, st.config.ground);
    domBox = new THREE.Box3Helper(threeBox3(dom), new THREE.Color(0x2a9df4));
    handles.scene.add(domBox);
  }

  // The predicted near-building refinement (wake) box — the placed bbox padded
  // by WAKE_MARGIN_FACTOR × the object dim per face, clamped to the domain (the
  // pure `wakeBoxOf` seam; the SAME region the cell estimate's wake term +
  // make_case.py's `wake_box` cover — it scales in lockstep with the object).
  // Amber, nested inside the blue domain box; hidden unless the "Wake region"
  // toggle is on (rebuilt on every config change so it tracks the object).
  function rebuildWakeBox(): void {
    if (!st) return;
    if (wakeBox) {
      handles.scene.remove(wakeBox);
      disposeLine(wakeBox);
      wakeBox = null;
    }
    const placed = placedBox(st);
    const offsets = multiplierOffsets(placed, st.config.domainMult, st.config.domainInc, st.config.ground);
    const dom = domainBox(placed, offsets, st.config.ground);
    wakeBox = new THREE.Box3Helper(threeBox3(wakeBoxOf(placed, dom)), new THREE.Color(WAKE_COLOR));
    wakeBox.visible = wakeBoxVisible;
    handles.scene.add(wakeBox);
  }

  // The freestream wind arrow: an arrow whose tail sits a short gap upstream of
  // the OBJECT's upwind face and whose head points AT the object (the flow
  // travels toward it). It scales with the OBJECT, not the domain — a
  // domain-scaled arrow (N× the object via the ratio clearances) towers over
  // the building. The tail is rooted OUTSIDE the object (upstream), never inside.
  function rebuildWindArrow(): void {
    if (!st) return;
    if (windArrow) {
      handles.scene.remove(windArrow);
      windArrow.dispose();
      windArrow = null;
    }
    const placed = placedBox(st);
    const c = bboxCenter(placed);
    const d = flowDirection(st.conditions.windAzimuth, st.conditions.windElevation);
    // the shared object-scaled placement (geometry.ts windArrowSpec — the same
    // rule the Viewer's wind indicator uses): head stops 0.5·maxDim upwind of
    // the upwind face, length grows with the object.
    const { upstream, length: len } = windArrowSpec(placed, c, d);
    const { base, dir } = arrowSpec(d, c, upstream);
    windArrow = new THREE.ArrowHelper(
      new THREE.Vector3(...foamToThree(dir)).normalize(),
      new THREE.Vector3(...foamToThree(base)),
      len,
      0x2a9df4,
      len * 0.25,
      len * 0.12
    );
    handles.scene.add(windArrow);
  }

  function rebuildAll(): void {
    rebuildMesh();
    rebuildDomainBox();
    rebuildWakeBox();
    rebuildWindArrow();
  }

  // Fit the OBJECT to the view (not the domain box): the domain's per-axis
  // clearances grow it to N× the object, so framing on it zooms way out. Frame
  // on the placed object bbox instead. Also scales the ground grid + clip planes
  // to the object's current size (the scale slider spans 0.001–1000×).
  function fitView(): void {
    if (!st) return;
    applyDefaultView(handles.camera, handles.controls, placedBox(st), handles.scene.fog);
    handles.sizeGround(scaledMaxDim(st));
  }

  function clear(): void {
    st = null;
    if (objMesh) {
      handles.scene.remove(objMesh);
      objMesh.geometry.dispose();
      objMesh = null;
    }
    if (domBox) {
      handles.scene.remove(domBox);
      disposeLine(domBox);
      domBox = null;
    }
    if (wakeBox) {
      handles.scene.remove(wakeBox);
      disposeLine(wakeBox);
      wakeBox = null;
    }
    disposeSurface();
    if (windArrow) {
      handles.scene.remove(windArrow);
      windArrow.dispose();
      windArrow = null;
    }
  }

  // Set (or clear) the refined-surface wireframe: parse the built surface PLY
  // (already three-remapped by parseBuildingPly), take its edges, and dispose
  // the parsed mesh (only the LineSegments live on). `null` tears it down.
  function setSurfaceMesh(plyBytes: ArrayBuffer | null): void {
    disposeSurface();
    if (!plyBytes) return;
    const { mesh } = parseBuildingPly(plyBytes);
    const edges = new THREE.EdgesGeometry(mesh.geometry);
    mesh.geometry.dispose();
    (mesh.material as THREE.Material).dispose();
    surfaceMesh = new THREE.LineSegments(
      edges,
      new THREE.LineBasicMaterial({ color: SURFACE_EDGE_COLOR })
    );
    surfaceMesh.visible = meshPreviewVisible;
    handles.scene.add(surfaceMesh);
  }

  async function load(
    objectId: string,
    config: BakeConfig,
    conditions: PreviewConditions
  ): Promise<void> {
    const obj = await objectStore.get(objectId);
    if (!obj) {
      clear();
      return;
    }
    const { mesh, bbox } = parseBuildingPly(obj.ply);
    const pos = mesh.geometry.attributes.position as THREE.BufferAttribute;
    const foamSrc = new Float32Array(pos.count * 3);
    for (let i = 0; i < pos.count; i++) {
      const f = threeToFoam([pos.getX(i), pos.getY(i), pos.getZ(i)]);
      foamSrc[i * 3] = f[0]!;
      foamSrc[i * 3 + 1] = f[1]!;
      foamSrc[i * 3 + 2] = f[2]!;
    }
    const indexAttr = mesh.geometry.index;
    const indices = indexAttr ? (indexAttr.array as Uint16Array | Uint32Array) : null;
    // the parsed mesh is already three-remapped + normals-computed; the preview
    // rebuilds its own geometry from foamSrc, so free this one (keep the bbox).
    mesh.geometry.dispose();
    (mesh.material as THREE.Material).dispose();

    st = { id: objectId, foamSrc, indices, bbox, config, conditions };
    disposeSurface(); // a new object has no built surface until the caller sets one
    rebuildAll();
    fitView();
  }

  return {
    load,
    clear,
    resume: () => handles.resume(),
    pause: () => handles.pause(),
    setConditions: (conditions) => {
      if (!st) return;
      st.conditions = conditions;
      rebuildWindArrow(); // the domain box is per-object (config.domainMult) — setConfig owns it
    },
    setConfig: (config) => {
      if (!st) return;
      st.config = config;
      rebuildAll(); // mesh (flip/scale/float) + domain box (multipliers + ground) + arrow
    },
    setGrid: (visible) => {
      handles.grid.visible = visible; // sizeGround preserves this across recreations
    },
    setMeshPreview: (visible) => {
      meshPreviewVisible = visible;
      if (surfaceMesh) surfaceMesh.visible = visible;
    },
    setWakeBox: (visible) => {
      wakeBoxVisible = visible;
      if (wakeBox) wakeBox.visible = visible;
    },
    setSurfaceMesh,
  };
}
