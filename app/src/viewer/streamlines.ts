// Streamline rendering: one THREE.LineSegments for all paths, per-vertex color
// from the speed LUT (blue slow -> red fast), each vertex's colour BAKED by a
// per-point draw weight against the background (fake alpha over a known bg).
//
// The weight comes from flowEmphasis: faint in the undisturbed freestream, full
// where the building disturbs the flow. That is what makes the view read as
// "flow around the building" instead of a rigid comb of long parallel lines —
// the freestream tails fade to a whisper and only the separation + wake near the
// tower stands out. Each 0.5 m integrated segment is also Catmull-Rom-resampled
// so the paths are smooth rather than faceted.

import * as THREE from "three";
import { speedLut } from "./color";
import { flowEmphasis } from "./flowEmphasis";
import { catmullRomPoint, foamToThree, type Streamline, type Vec3 } from "./geometry";

const DEFAULT_BG: [number, number, number] = [16, 20, 24]; // #101418
/** extra Catmull-Rom points per integrated segment (2 -> ~0.17 m spacing). */
const RESAMPLE = 2;

export function buildStreamlines(
  lines: Streamline[],
  uInf: number,
  dInf: Vec3,
  bg: [number, number, number] = DEFAULT_BG
): THREE.LineSegments {
  const positions: number[] = [];
  const colors: number[] = [];
  // draw weight at streamline point k: freestream (right speed, along the wind)
  // -> faint; building-disturbed (accelerated / deflected / wake) -> full.
  const weightAt = (sl: Streamline, k: number): number => {
    const d = sl.dirs[k]!;
    return flowEmphasis(
      sl.speeds[k]!,
      uInf,
      d[0]! * dInf[0]! + d[1]! * dInf[1]! + d[2]! * dInf[2]!
    );
  };
  // bake a 0-255 LUT colour by `w` against the bg: w=1 keeps it, w->0 washes it
  // out to the background (the fake-alpha trick the material doesn't natively do
  // per vertex).
  const bake = (c: [number, number, number], w: number): [number, number, number] => [
    bg[0]! + w * (c[0]! - bg[0]!),
    bg[1]! + w * (c[1]! - bg[1]!),
    bg[2]! + w * (c[2]! - bg[2]!),
  ];
  const pushVertex = (p: Vec3, c: [number, number, number]): void => {
    const t = foamToThree(p);
    positions.push(t[0]!, t[1]!, t[2]!);
    colors.push(c[0]! / 255, c[1]! / 255, c[2]! / 255);
  };

  for (const sl of lines) {
    const m = sl.points.length;
    if (m < 2) continue;
    const w: number[] = new Array(m);
    for (let k = 0; k < m; k++) w[k]! = weightAt(sl, k);

    // one line segment between two consecutive (possibly resampled) points
    const seg = (a: Vec3, sa: number, wa: number, b: Vec3, sb: number, wb: number): void => {
      pushVertex(a, bake(speedLut(sa, uInf), wa));
      pushVertex(b, bake(speedLut(sb, uInf), wb));
    };

    for (let i = 0; i < m - 1; i++) {
      const s1 = sl.speeds[i]!,
        s2 = sl.speeds[i + 1]!;
      const w1 = w[i]!,
        w2 = w[i + 1]!;
      if (RESAMPLE < 1) {
        seg(sl.points[i]!, s1, w1, sl.points[i + 1]!, s2, w2);
        continue;
      }
      // Catmull-Rom across segment i -> i+1; speed + weight lerp with t so the
      // colour/opacity stay in step with the smoothed geometry.
      const p0 = sl.points[Math.max(0, i - 1)]!;
      const p1 = sl.points[i]!;
      const p2 = sl.points[i + 1]!;
      const p3 = sl.points[Math.min(m - 1, i + 2)]!;
      let prev = p1,
        prevS = s1,
        prevW = w1;
      for (let s = 1; s <= RESAMPLE; s++) {
        const t = s / (RESAMPLE + 1);
        const q = catmullRomPoint(p0, p1, p2, p3, t);
        const qs = s1 + t * (s2 - s1);
        const qw = w1 + t * (w2 - w1);
        seg(prev, prevS, prevW, q, qs, qw);
        prev = q;
        prevS = qs;
        prevW = qw;
      }
      seg(prev, prevS, prevW, p2, s2, w2);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute("color", new THREE.Float32BufferAttribute(colors, 3));
  return new THREE.LineSegments(
    geo,
    new THREE.LineBasicMaterial({ vertexColors: true, transparent: false })
  );
}
