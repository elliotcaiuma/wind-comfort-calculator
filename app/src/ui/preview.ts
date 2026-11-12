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
import { meshConfigOf, objectAndDomainEqual } from "../data/meshConfig";
import { wakeBoxOf } from "../data/meshPreview";
import { meshCells } from "../data/meshEstimate";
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

/** Which of the three INDEPENDENT mesh wireframe layers the SETUP preview can
 *  draw (the workbench's three display toggles — each toggled on its own, no
 *  "none", the layers no longer compete). `surface` = the BUILT refined wall mesh
 *  (server-extracted, shown only when one exists); `wake` = the refined wake-box
 *  lattice; `background` = the base lattice (both client-side regular grids). */
export type MeshLayer = "surface" | "wake" | "background";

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
  /** Show / hide ONE mesh wireframe layer independently (the workbench's three
   *  display toggles — session display state, not part of the `BakeConfig`, so
   *  it never persists). The layers no longer compete: `surface` (the built wall
   *  mesh — shows nothing until one has been set), `wake` (the refined wake-box
   *  lattice) and `background` (the base lattice) each keep their own flag. */
  setMeshLayer: (layer: MeshLayer, on: boolean) => void;
  /** Show / hide the predicted near-building refinement REGION as a plain amber
   *  box outline (the workbench's "Wake region" toggle). A PREDICTION drawn from
   *  `wakeBoxOf` — it tracks the object and never needs a built mesh, so it is
   *  not gated on one (unlike the three wireframe toggles). */
  setWakeRegionBox: (on: boolean) => void;
  /** Set (or clear) the refined-surface wireframe from a built surface PLY.
   *  `null` removes it. The PLY is the placed FOAM surface (already scaled /
   *  flipped / seated by make_case.py), so its vertices map straight through
   *  `foamToThree` — no `bakeTransform` — and sit exactly on the object mesh.
   *  Visibility is its own flag (the `surface` display layer). */
  setSurfaceMesh: (plyBytes: ArrayBuffer | null) => void;
  /** Whether a refined-surface wireframe is currently in the scene (a built
   *  surface PLY was successfully set). The workbench's Surface display toggle
   *  gates on this AND the mesh matching — a surface PLY can 404 (its staged
   *  artifact was cleared while the IndexedDB record persists), and gating on
   *  the mesh-match alone would leave an enabled toggle that silently no-ops. */
  hasSurfaceMesh: () => boolean;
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
    // Double-sided so the object's underside renders from any angle — a free-air
    // (ground-off) object floats and its bottom is visible; FrontSide would cull
    // the downward-facing bottom triangles (or leave them lit only by the dark
    // hemisphere ground), reading as a black underside.
    side: THREE.DoubleSide,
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
  let wakeLattice: THREE.LineSegments | null = null;
  let backgroundLattice: THREE.LineSegments | null = null;
  let surfaceMesh: THREE.LineSegments | null = null;
  let windArrow: THREE.ArrowHelper | null = null;
  let wakeRegionBox: THREE.Box3Helper | null = null;
  // Independent per-layer display flags (workbench session state, never
  // persisted). Each of the three wireframe layers — the built surface, the wake
  // lattice, the background lattice — has its own on/off flag, and the predicted
  // wake-region box a fourth. All start OFF: the preview stays clean (object +
  // domain box + arrow) until the user opts a layer in. The three wireframe
  // toggles are gated on a built mesh (the workbench disables them otherwise);
  // the wake-region box is a prediction and is always available.
  let surfaceOn = false;
  let wakeOn = false;
  let backgroundOn = false;
  let wakeRegionOn = false;

  // The refined-surface wireframe colour: the palette's light `text` (#e6edf3)
  // — a crisp CAD-style edge over the grey solid, distinct from the blue
  // (accent) domain box. The wake lattice is the warning-amber (0xe8b45a) the
  // UI-GUIDE assigns the near-building refinement region; the background lattice
  // is a dimmed accent-blue (distinct from the solid 0x2a9df4 domain box).
  const SURFACE_EDGE_COLOR = 0xe6edf3;
  const WAKE_COLOR = 0xe8b45a;
  const BACKGROUND_LATTICE_COLOR = 0x3a78b0;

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
  // The placed bbox + its computed domain (the six per-axis clearances) in one
  // shot — the shared prologue the domain-box wireframe + both lattice rebuilds
  // route through, so the wake/background lattices can't drift from the domain box.
  const placedAndDomain = (s: St): { placed: BBox; dom: BBox } => {
    const placed = placedBox(s);
    const offsets = multiplierOffsets(placed, s.config.domainMult, s.config.domainInc, s.config.ground);
    return { placed, dom: domainBox(placed, offsets, s.config.ground) };
  };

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
    const { dom } = placedAndDomain(st);
    domBox = new THREE.Box3Helper(threeBox3(dom), new THREE.Color(0x2a9df4));
    handles.scene.add(domBox);
  }

  // A regular grid drawn on the 6 faces of a box at `cell` spacing — the
  // schematic "lattice" for the wake + background meshes. Grid-line count per
  // axis is capped (~120 divisions) so a small cell over a big box doesn't emit
  // hundreds of thousands of line segments.
  function boxLatticeGeometry(box: THREE.Box3, cell: number): THREE.BufferGeometry {
    type XYZ = { x: number; y: number; z: number };
    const min: XYZ = { x: box.min.x, y: box.min.y, z: box.min.z };
    const max: XYZ = { x: box.max.x, y: box.max.y, z: box.max.z };
    const axes = ["x", "y", "z"] as const;
    type Axis = (typeof axes)[number];
    // The two in-plane axes for a given face axis — a fixed 2-tuple (no `.filter`
    // + destructure, which TypeScript types as possibly-undefined and can't index).
    const others: Record<Axis, [Axis, Axis]> = {
      x: ["y", "z"],
      y: ["x", "z"],
      z: ["x", "y"],
    };
    const pts: number[] = [];
    const seg = (a: XYZ, b: XYZ): void => {
      pts.push(a.x, a.y, a.z, b.x, b.y, b.z);
    };
    for (const faceAxis of axes) {
      for (const hi of [false, true]) {
        const c: XYZ = hi ? max : min;
        const [u, v] = others[faceAxis];
        const uSpan = max[u] - min[u];
        const vSpan = max[v] - min[v];
        const un = Math.max(1, Math.min(Math.round(uSpan / cell), 120));
        const vn = Math.max(1, Math.min(Math.round(vSpan / cell), 120));
        const at = (uVal: number, vVal: number): XYZ => {
          const p: XYZ = { x: 0, y: 0, z: 0 };
          p[faceAxis] = c[faceAxis];
          p[u] = uVal;
          p[v] = vVal;
          return p;
        };
        // lines along u (constant v), then along v (constant u)
        for (let j = 0; j <= vn; j++) {
          const vVal = min[v] + (j * vSpan) / vn;
          seg(at(min[u], vVal), at(max[u], vVal));
        }
        for (let i = 0; i <= un; i++) {
          const uVal = min[u] + (i * uSpan) / un;
          seg(at(uVal, min[v]), at(uVal, max[v]));
        }
      }
    }
    const geom = new THREE.BufferGeometry();
    geom.setAttribute("position", new THREE.BufferAttribute(new Float32Array(pts), 3));
    return geom;
  }

  function makeLattice(foamBox: BBox, cell: number, color: number): THREE.LineSegments {
    return new THREE.LineSegments(
      boxLatticeGeometry(threeBox3(foamBox), cell),
      new THREE.LineBasicMaterial({ color })
    );
  }

  // The wake lattice — the predicted near-building refinement box (the placed
  // bbox padded by WAKE_MARGIN_FACTOR × the object dim, clamped to the domain —
  // the pure `wakeBoxOf` seam; the SAME region the cell estimate's wake term +
  // make_case.py's `wake_box` cover, so it scales in lockstep with the object),
  // drawn as a regular grid at the WAKE cell. Amber, nested inside the blue
  // domain box; visibility is its own flag (the "Wake" display toggle), rebuilt
  // on every config change so it tracks the object.
  function rebuildWakeLattice(): void {
    if (!st) return;
    if (wakeLattice) {
      handles.scene.remove(wakeLattice);
      disposeLine(wakeLattice);
      wakeLattice = null;
    }
    const { placed, dom } = placedAndDomain(st);
    wakeLattice = makeLattice(wakeBoxOf(placed, dom), meshCells(st.config.meshZones).wake, WAKE_COLOR);
    wakeLattice.visible = wakeOn;
    handles.scene.add(wakeLattice);
  }

  // The background lattice — the domain box drawn as a regular grid at the BASE
  // cell. A dimmed accent-blue, distinct from the solid domain-box wireframe;
  // visibility is its own flag (the "Background" display toggle).
  function rebuildBackgroundLattice(): void {
    if (!st) return;
    if (backgroundLattice) {
      handles.scene.remove(backgroundLattice);
      disposeLine(backgroundLattice);
      backgroundLattice = null;
    }
    const { dom } = placedAndDomain(st);
    backgroundLattice = makeLattice(dom, meshCells(st.config.meshZones).base, BACKGROUND_LATTICE_COLOR);
    backgroundLattice.visible = backgroundOn;
    handles.scene.add(backgroundLattice);
  }

  // The predicted near-building REFINEMENT REGION as a plain amber box outline
  // (the "Wake region" toggle) — the SAME `wakeBoxOf` region the wake lattice,
  // the cell estimate, and make_case.py's `wake_box` all describe, drawn as a
  // `Box3Helper` (the box edges only, no lattice) so the region's footprint reads
  // at a glance. A PREDICTION: it rebuilds with the object on every config change
  // and needs no built mesh, which is why its toggle is not gated on one. Shares
  // the warning-amber the wake lattice uses (same region, two encodings).
  function rebuildWakeRegionBox(): void {
    if (!st) return;
    if (wakeRegionBox) {
      handles.scene.remove(wakeRegionBox);
      wakeRegionBox.geometry.dispose();
      (wakeRegionBox.material as THREE.Material).dispose();
      wakeRegionBox = null;
    }
    const { placed, dom } = placedAndDomain(st);
    wakeRegionBox = new THREE.Box3Helper(threeBox3(wakeBoxOf(placed, dom)), WAKE_COLOR);
    wakeRegionBox.visible = wakeRegionOn;
    handles.scene.add(wakeRegionBox);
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
    rebuildWakeLattice();
    rebuildBackgroundLattice();
    rebuildWakeRegionBox();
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
    if (wakeLattice) {
      handles.scene.remove(wakeLattice);
      disposeLine(wakeLattice);
      wakeLattice = null;
    }
    if (backgroundLattice) {
      handles.scene.remove(backgroundLattice);
      disposeLine(backgroundLattice);
      backgroundLattice = null;
    }
    if (wakeRegionBox) {
      handles.scene.remove(wakeRegionBox);
      wakeRegionBox.geometry.dispose();
      (wakeRegionBox.material as THREE.Material).dispose();
      wakeRegionBox = null;
    }
    disposeSurface();
    if (windArrow) {
      handles.scene.remove(windArrow);
      windArrow.dispose();
      windArrow = null;
    }
  }

  // Set (or clear) the refined-surface wireframe: parse the built surface PLY
  // (already three-remapped by parseBuildingPly), take its wireframe, and
  // dispose the parsed mesh (only the LineSegments live on). `null` tears it
  // down.
  //
  // NOTE: `WireframeGeometry`, not `EdgesGeometry`. The refined snappy surface
  // is smooth (adjacent triangles near-coplanar), so `EdgesGeometry` (default
  // 1° crease threshold) collapses it to the handful of sharp silhouette/
  // corner edges — "only a small portion shown as white frames". The user wants
  // the *mesh*, so every triangle edge is drawn.
  function setSurfaceMesh(plyBytes: ArrayBuffer | null): void {
    disposeSurface();
    if (!plyBytes) return;
    const { mesh } = parseBuildingPly(plyBytes);
    const edges = new THREE.WireframeGeometry(mesh.geometry);
    mesh.geometry.dispose();
    (mesh.material as THREE.Material).dispose();
    surfaceMesh = new THREE.LineSegments(
      edges,
      // The refined surface is coplanar with the object's own solid faces, so
      // depth-testing would occlude it (the solid face wins the z-fight) — the
      // user sees nothing. Draw it OVER the solid: depth-test off + a high
      // renderOrder so it renders last and stays on top. (The Wake/Background
      // lattices are bigger boxes whose outer edges clear the object, so they
      // don't need this.)
      new THREE.LineBasicMaterial({ color: SURFACE_EDGE_COLOR, depthTest: false })
    );
    surfaceMesh.renderOrder = 100; // after the object + the two lattices (renderOrder 0)
    surfaceMesh.visible = surfaceOn;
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

    // A re-load of the SAME object (a config commit → refreshPreview, or a Save →
    // render → refreshPreview) re-parses + rebuilds the object. Two cases:
    //   • the object/domain MOVED (scale / flip / ground / float / domain changed)
    //     → re-frame to it (fitView); the "Wake region" box tracks it.
    //   • nothing moved (a Save, or a field-only wind/sweep/fluid edit) → the
    //     user's camera pose + wake box are THEIR view choices, not object data —
    //     preserve them (2026-11-12: "the save should not reset any camera angle
    //     nor display"). Only sizeGround keeps the grid sized.
    // Only an object SWITCH re-frames and re-hides the per-object box (its toggle
    // lives in the Wake zone and resets off on a switch — otherwise a box left on
    // for the previous object would linger while the new toggle reads off). The
    // three wireframe-layer flags (surface / wake / background) are panel-level
    // (their toggles survive the switch) and are deliberately NOT reset.
    const prev = st;
    const sameObject = !!prev && prev.id === objectId;
    const objectOrDomainChanged =
      sameObject && !objectAndDomainEqual(meshConfigOf(prev.config), meshConfigOf(config));
    st = { id: objectId, foamSrc, indices, bbox, config, conditions };
    if (!sameObject) wakeRegionOn = false; // per-object display choice — off on a switch
    disposeSurface(); // a new object has no built surface until the caller sets one
    rebuildAll(); // rebuildWakeRegionBox reads the (preserved) wakeRegionOn flag
    if (sameObject && !objectOrDomainChanged) {
      handles.sizeGround(scaledMaxDim(st)); // keep the grid sized; no-op when maxDim unchanged
    } else {
      fitView(); // a switch, or the object moved: re-frame + sizeGround
    }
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
    setMeshLayer: (layer, on) => {
      // one layer's own flag; the layer object may not exist yet (the surface
      // before a build, or before `load` has run) — flip the flag either way so
      // a later rebuild / setSurfaceMesh picks it up.
      if (layer === "surface") {
        surfaceOn = on;
        if (surfaceMesh) surfaceMesh.visible = on;
      } else if (layer === "wake") {
        wakeOn = on;
        if (wakeLattice) wakeLattice.visible = on;
      } else {
        backgroundOn = on;
        if (backgroundLattice) backgroundLattice.visible = on;
      }
    },
    setWakeRegionBox: (on) => {
      wakeRegionOn = on;
      if (wakeRegionBox) wakeRegionBox.visible = on;
    },
    setSurfaceMesh,
    hasSurfaceMesh: () => surfaceMesh !== null,
  };
}
