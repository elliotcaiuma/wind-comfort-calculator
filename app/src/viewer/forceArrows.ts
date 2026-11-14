// Force arrows (Phase 1 S7): three ArrowHelpers at the centre of rotation
// (CofR) along the sidecar's dragDir/liftDir/sideDir, log-scaled so the wide
// force range (a 134 kN drag beside a 0.16 kN side force) stays readable.
// The pure spec/length functions work in FOAM coordinates (the single source
// of truth is geometry.ts); the three.js builder maps every vector through
// foamToThree. Sprite labels are created only when a DOM is available, so the
// Group still constructs headlessly (node) for the unit tests.

import * as THREE from "three";
import { foamToThree, type Vec3 } from "./geometry";
import type { ForcesInfo } from "../data/cases";
import { formatForce } from "../data/format";

export const FORCE_COLORS = {
  drag: 0xd62728,
  lift: 0x1f77b4,
  side: 0x9467bd,
} as const;

export interface ForceArrowSpec {
  origin: Vec3; // FOAM — the CofR
  dir: Vec3; // FOAM — the sidecar basis vector (dragDir/liftDir/sideDir)
  lengthM: number;
  color: number;
  label: string;
  forceN: number; // signed force along `dir`
}

/** The tower-tuned (42 m object) metre sizes — every one is multiplied by the
 *  object-relative display scale in {@link buildForceArrows}, so a small
 *  object gets small arrows (the 24 m / 4 m window was ~0.57× / 0.095× the
 *  tower's max dim; the ratios, not the metres, are the design). */
export const FORCE_ARROW_LEN_M = {
  max: 24, // dominant arrow length
  min: 4, // floor so tiny components stay visible
  head: 4, // per-arrow head-length cap
  labelGap: 3, // label offset past the arrow tip
  labelW: 11, // label sprite width (three units)
  labelH: 3.5, // label sprite height (three units)
} as const;

export interface LengthOpts {
  maxLen?: number; // dominant arrow length in m (default FORCE_ARROW_LEN_M.max)
  minLen?: number; // floor so tiny components stay visible (default FORCE_ARROW_LEN_M.min)
}

/** Log-scaled arrow lengths in metres. k = max(|Ftotal|, 1) normalises so the
 *  dominant arrow reaches maxLen and small components sit at minLen; a
 *  component's length is monotonic in |F| and independent of its sign. */
export function forceArrowLengths(
  Fd: number,
  Fl: number,
  Fs: number,
  Ftotal: number,
  opts: LengthOpts = {}
): { drag: number; lift: number; side: number } {
  const maxLen = opts.maxLen ?? FORCE_ARROW_LEN_M.max;
  const minLen = opts.minLen ?? FORCE_ARROW_LEN_M.min;
  const k = Math.max(Math.abs(Ftotal), 1);
  const len = (F: number): number => {
    if (Ftotal <= 0) return minLen;
    const t = Math.log10(1 + Math.abs(F) / k) / Math.log10(2);
    const c = Math.min(1, Math.max(0, t));
    return minLen + (maxLen - minLen) * c;
  };
  return { drag: len(Fd), lift: len(Fl), side: len(Fs) };
}

/** One spec per force component: at the CofR, along the sidecar basis vector,
 *  log-scaled. `dir` is the raw basis (already unit); the sign of the force
 *  lives in `forceN` (shown in the label), so the arrow marks the frame axis.
 *  `opts` overrides the length window (the caller passes
 *  {@link FORCE_ARROW_LEN_M}·displayScale for an object-relative window). */
export function forceArrowSpecs(f: ForcesInfo, opts: LengthOpts = {}): ForceArrowSpec[] {
  const L = forceArrowLengths(f.Fd_N, f.Fl_N, f.Fside_N, f.Ftotal_N, opts);
  return [
    { origin: f.CofR, dir: f.dragDir, lengthM: L.drag, color: FORCE_COLORS.drag, label: "drag", forceN: f.Fd_N },
    { origin: f.CofR, dir: f.liftDir, lengthM: L.lift, color: FORCE_COLORS.lift, label: "lift", forceN: f.Fl_N },
    { origin: f.CofR, dir: f.sideDir, lengthM: L.side, color: FORCE_COLORS.side, label: "side", forceN: f.Fside_N },
  ];
}

function roundRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
): void {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

/** A canvas-backed text sprite; null when no DOM/canvas 2D context is
 *  available (headless node), so callers can construct the Group without it. */
function makeLabelSprite(text: string, color: number): THREE.Sprite | null {
  if (typeof document === "undefined") return null;
  const canvas = document.createElement("canvas");
  const ss = 2; // 2× for crisp text
  canvas.width = 140 * ss;
  canvas.height = 44 * ss;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  ctx.scale(ss, ss);
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  // The pill (3..137 px) leaves ~120 px of usable text width. A long label —
  // "drag 1.00e-6 N" on a tiny sphere, or "drag 134.4 kN" on the tower — overflows
  // the fixed 24 px bold font and clips the word ("drag" → "rag"). Measure and
  // shrink the font until it fits, so the whole label always renders.
  const MAX_TEXT_W = 120;
  let fontPx = 24;
  ctx.font = `600 ${fontPx}px system-ui, sans-serif`;
  while (ctx.measureText(text).width > MAX_TEXT_W && fontPx > 12) {
    fontPx -= 1;
    ctx.font = `600 ${fontPx}px system-ui, sans-serif`;
  }
  ctx.fillStyle = "rgba(16, 20, 24, 0.78)";
  roundRect(ctx, 3, 5, 134, 34, 7);
  ctx.fill();
  ctx.fillStyle = `#${color.toString(16).padStart(6, "0")}`;
  ctx.fillText(text, 70, 23);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthTest: false }));
  sprite.scale.set(11, 3.5, 1);
  return sprite;
}

export interface BuildOpts {
  /** draw the canvas labels (default true; auto-skipped without a DOM) */
  showLabels?: boolean;
  /** the object-relative display scale (geometry.ts `displayScale`, 1 = the
   *  42 m tower the lengths were tuned for): every metre-sized part — the
   *  length window, the head cap, the label sprite + gap — multiplies by it,
   *  so the arrows track the object instead of dwarfing a small one. */
  scale?: number;
}

/** Build the three force arrows as a THREE.Group. Every vector is mapped
 *  FOAM -> three via foamToThree; `dir` is normalised here (the specs keep the
 *  raw basis for the pure tests). `opts.scale` (default 1) rescales every
 *  tower-tuned metre size (see FORCE_ARROW_LEN_M). */
export function buildForceArrows(f: ForcesInfo, opts: BuildOpts = {}): THREE.Group {
  const group = new THREE.Group();
  const k = opts.scale ?? 1;
  for (const s of forceArrowSpecs(f, {
    maxLen: FORCE_ARROW_LEN_M.max * k,
    minLen: FORCE_ARROW_LEN_M.min * k,
  })) {
    const origin = new THREE.Vector3(...foamToThree(s.origin));
    const dir = new THREE.Vector3(...foamToThree(s.dir));
    if (dir.lengthSq() < 1e-12) continue;
    dir.normalize();
    const head = Math.min(FORCE_ARROW_LEN_M.head * k, s.lengthM * 0.35);
    group.add(
      new THREE.ArrowHelper(dir, origin, s.lengthM, s.color, head, head * 0.7)
    );
    if (opts.showLabels !== false) {
      const spr = makeLabelSprite(`${s.label} ${formatForce(s.forceN, 1)}`, s.color);
      if (spr) {
        spr.scale.set(FORCE_ARROW_LEN_M.labelW * k, FORCE_ARROW_LEN_M.labelH * k, 1);
        spr.position.copy(
          origin.clone().add(dir.clone().multiplyScalar(s.lengthM + FORCE_ARROW_LEN_M.labelGap * k))
        );
        group.add(spr);
      }
    }
  }
  return group;
}
