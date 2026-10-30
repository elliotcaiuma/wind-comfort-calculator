// Streamline rendering: one THREE.LineSegments for all paths, per-vertex
// color from the speed LUT (blue slow -> red fast). A line that ends in the
// wake (terminal |U| < 0.5·U∞) fades its last 25% toward the background.

import * as THREE from "three";
import { speedLut } from "./color";
import { foamToThree, type Streamline } from "./geometry";

const DEFAULT_BG: [number, number, number] = [16, 20, 24]; // #101418

export function buildStreamlines(
  lines: Streamline[],
  uInf: number,
  bg: [number, number, number] = DEFAULT_BG
): THREE.LineSegments {
  const positions: number[] = [];
  const colors: number[] = [];
  const pushVertex = (p: [number, number, number], r: number, g: number, b: number) => {
    const t = foamToThree(p);
    positions.push(t[0], t[1], t[2]);
    colors.push(r / 255, g / 255, b / 255);
  };

  for (const sl of lines) {
    const m = sl.points.length;
    if (m < 2) continue;
    const fades = sl.speeds[m - 1]! < 0.5 * uInf;
    for (let i = 0; i < m - 1; i++) {
      for (const end of [0, 1]) {
        const k = i + end;
        const c = speedLut(sl.speeds[k]!, uInf);
        let [r, g, b] = c;
        if (fades) {
          // t = 1 at the line's head, 0 at the tail; fade the last 25%
          const t = (m - 1 - k) / (m - 1);
          if (t < 0.25) {
            const w = 0.75 * ((0.25 - t) / 0.25);
            r = r + (bg[0] - r) * w;
            g = g + (bg[1] - g) * w;
            b = b + (bg[2] - b) * w;
          }
        }
        pushVertex(sl.points[k]!, r, g, b);
      }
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
