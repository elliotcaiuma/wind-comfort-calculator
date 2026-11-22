// C2 — the "Wake profiles" canvas chart: the thin DOM consumer of
// data/profiles.ts. A PERSISTENT sibling block in the #metrics aside — main.ts
// appends it once and calls update() on every load; renderMetricsPanel (which
// rebuilds only .metrics-body) never touches it, so it survives case reloads
// exactly like the point-inspector block. The whole aside hides in empty mode,
// so this section is automatically right.
//
// Form = the classic upwind-vs-wake velocity-deficit figure: |U| (x-axis) vs
// height (y-axis, vertical), one curve per downwind station (−1H / 0H / +1H /
// +4H). Station order is an ORDERED quantity (upwind → downwind), so the
// CVD-correct encoding is a single-hue SEQUENTIAL ramp (light upwind → dark
// downwind) — one hue, so colour-blind-immune. A top LEGEND pairs each swatch
// with its station label (ink text, never the series colour), so identity is
// never colour-alone. A dashed reference marks the freestream U∞. Ink/grid
// tokens mirror ui/solveProgress.ts.

import type { ProbeLine } from "../data/profiles";
import { velocityAxisRange, wakeRecoveryTop } from "../data/profiles";
import { formatFixedOrSci } from "../data/format";

export interface ProfileChartData {
  lines: ProbeLine[];
  zMin: number;
  zMax: number;
  /** Freestream |U| (m/s) — the dashed reference. */
  uInf: number;
  /** Building top height (m) — the adaptive height axis only looks for wake
   *  recovery ABOVE this, so the building itself is never cut off. */
  buildingTop: number;
}

// single-hue sequential ramp (accent blue), light → dark, one step per station.
const RAMP = ["#a9d6ff", "#57b1f2", "#2a95e6", "#1268b4"];
const INK_MUTED = "rgba(230, 237, 243, 0.45)";
const GRID = "rgba(230, 237, 243, 0.10)";
const H = 224; // canvas CSS height (px)

export function mountProfileChart(el: HTMLElement): {
  update(data: ProfileChartData | null): void;
} {
  const wrap = document.createElement("div");
  wrap.className = "wake-profiles";

  const header = document.createElement("div");
  header.className = "wp-head";
  const hlabel = document.createElement("span");
  hlabel.className = "coord-label";
  hlabel.textContent = "Wake profiles";
  header.appendChild(hlabel);
  wrap.appendChild(header);

  const canvas = document.createElement("canvas");
  canvas.className = "wp-canvas";
  const cap = document.createElement("div");
  cap.className = "wp-cap";
  cap.textContent =
    "|U| vs height at downwind stations (building heights H) · dashed = freestream " +
    "U∞ · colour upwind (light) → far wake (dark)";

  const tip = document.createElement("div");
  tip.className = "wp-tip";
  tip.style.display = "none";
  wrap.append(canvas, cap, tip);
  el.appendChild(wrap);

  const ctx = canvas.getContext("2d")!;
  let data: ProfileChartData | null = null;
  // cached plot geometry for hover hit-testing (CSS-px space)
  let plot = { left: 0, right: 0, top: 0, bottom: 0, uMin: 0, uMax: 1, zTop: 1 };

  /** Resize the backing store to the CSS size × dpr; returns the CSS width. */
  function sizeCanvas(): number {
    const cssW = Math.max(160, canvas.clientWidth || wrap.clientWidth || 300);
    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.round(cssW * dpr);
    canvas.height = Math.round(H * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return cssW;
  }

  function draw(): void {
    const W = sizeCanvas();
    ctx.clearRect(0, 0, W, H);
    if (!data || data.lines.length === 0) return;
    const { lines, zMin, uInf } = data;
    // Adaptive height axis: cap at the height where the wake has recovered to
    // freestream (the curves merge), so a fixed 4H top doesn't waste the upper
    // half on flat lines. Falls back to the sampled top if it never recovers.
    const zTop = Math.max(
      wakeRecoveryTop(lines, data.buildingTop, uInf) ?? data.zMax,
      zMin + 1e-6
    );
    const M = { l: 32, r: 10, t: 30, b: 28 };
    const px0 = M.l;
    const px1 = W - M.r;
    const py1 = M.t; // top (small y)
    const py0 = H - M.b; // bottom (large y)
    // Adaptive velocity axis: zoom to the data (not a fixed 0..1.12·U∞ that
    // over-rounds) so the wake deficit stays visible.
    const { uMin, uMax } = velocityAxisRange(lines, uInf);
    const sx = (u: number) => px0 + ((u - uMin) / (uMax - uMin)) * (px1 - px0);
    const sy = (z: number) => py0 - ((z - zMin) / (zTop - zMin)) * (py0 - py1);
    plot = { left: px0, right: px1, top: py1, bottom: py0, uMin, uMax, zTop };

    ctx.font = "11px system-ui, sans-serif";
    ctx.lineWidth = 1;

    // recessive grid: horizontal (height) + vertical (|U|)
    ctx.strokeStyle = GRID;
    ctx.fillStyle = INK_MUTED;
    const zTicks = 4;
    ctx.textAlign = "right";
    ctx.textBaseline = "middle";
    for (let i = 0; i <= zTicks; i++) {
      const z = zMin + (i / zTicks) * (zTop - zMin);
      const y = sy(z);
      ctx.beginPath();
      ctx.moveTo(px0, y);
      ctx.lineTo(px1, y);
      ctx.stroke();
      ctx.fillText(z.toFixed(0), px0 - 5, y);
    }
    const uTicks = 4;
    ctx.textAlign = "center";
    ctx.textBaseline = "top";
    for (let i = 0; i <= uTicks; i++) {
      const u = uMin + (i / uTicks) * (uMax - uMin);
      const x = sx(u);
      ctx.beginPath();
      ctx.moveTo(x, py1);
      ctx.lineTo(x, py0);
      ctx.stroke();
      ctx.fillText(formatFixedOrSci(u, 0), x, py0 + 5);
    }

    // axis titles
    ctx.textAlign = "center";
    ctx.textBaseline = "bottom";
    ctx.fillText("|U| (m/s)", (px0 + px1) / 2, H - 1);
    ctx.save();
    ctx.translate(9, (py0 + py1) / 2);
    ctx.rotate(-Math.PI / 2);
    ctx.fillText("height (m)", 0, 0);
    ctx.restore();

    // U∞ reference: a dashed vertical at x = U∞
    if (uInf > 0) {
      const x = sx(uInf);
      ctx.save();
      ctx.strokeStyle = INK_MUTED;
      ctx.setLineDash([4, 3]);
      ctx.beginPath();
      ctx.moveTo(x, py1);
      ctx.lineTo(x, py0);
      ctx.stroke();
      ctx.restore();
      ctx.fillStyle = INK_MUTED;
      ctx.textAlign = "center";
      ctx.textBaseline = "bottom";
      ctx.fillText(`U∞ ${formatFixedOrSci(uInf, 0)}`, x, py1 - 2);
    }

    // the station curves (one hue, sequential light→dark by downwind distance)
    for (let s = 0; s < lines.length; s++) {
      const ln = lines[s]!;
      ctx.strokeStyle = RAMP[s % RAMP.length]!;
      ctx.lineWidth = 2;
      ctx.lineJoin = "round";
      ctx.beginPath();
      let started = false;
      for (let i = 0; i < ln.zs.length; i++) {
        if (ln.zs[i]! > zTop) break; // the adaptive height axis truncates here
        const x = sx(ln.u[i]!);
        const y = sy(ln.zs[i]!);
        if (!started) {
          ctx.moveTo(x, y);
          started = true;
        } else ctx.lineTo(x, y);
      }
      ctx.stroke();
    }

    // legend (top row): a coloured swatch per station + ink label, so identity
    // is never colour-alone and text never wears the series colour
    const itemW = Math.min(64, (px1 - px0) / lines.length);
    for (let s = 0; s < lines.length; s++) {
      const lx = px0 + s * itemW;
      const ly = 11;
      ctx.strokeStyle = RAMP[s % RAMP.length]!;
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.moveTo(lx, ly);
      ctx.lineTo(lx + 13, ly);
      ctx.stroke();
      ctx.fillStyle = INK_MUTED;
      ctx.font = "10px system-ui, sans-serif";
      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      ctx.fillText(lines[s]!.label, lx + 17, ly);
    }
  }

  // hover: nearest (station, sample) within a hit radius → value tooltip
  canvas.addEventListener("mousemove", (e: MouseEvent) => {
    if (!data) return;
    const rect = canvas.getBoundingClientRect();
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;
    if (mx < plot.left || mx > plot.right || my < plot.top || my > plot.bottom) {
      tip.style.display = "none";
      return;
    }
    const { lines, zMin } = data;
    const zTop = plot.zTop; // the same adaptive top draw() used
    const sx = (u: number) =>
      plot.left + ((u - plot.uMin) / (plot.uMax - plot.uMin)) * (plot.right - plot.left);
    const sy = (z: number) =>
      plot.bottom - ((z - zMin) / (zTop - zMin)) * (plot.bottom - plot.top);
    let bestS = -1;
    let bestI = -1;
    let bestD = 15 * 15; // ~15px hit radius
    for (let s = 0; s < lines.length; s++) {
      const ln = lines[s]!;
      for (let i = 0; i < ln.zs.length; i++) {
        const dx = sx(ln.u[i]!) - mx;
        const dy = sy(ln.zs[i]!) - my;
        const d = dx * dx + dy * dy;
        if (d < bestD) {
          bestD = d;
          bestS = s;
          bestI = i;
        }
      }
    }
    if (bestS < 0) {
      tip.style.display = "none";
      return;
    }
    const ln = lines[bestS]!;
    tip.textContent = `${ln.label} · ${ln.zs[bestI]!.toFixed(1)} m · ${formatFixedOrSci(ln.u[bestI]!, 2)} m/s`;
    tip.style.display = "block";
    tip.style.left = `${Math.min(mx + 10, rect.width - 100)}px`;
    tip.style.top = `${Math.min(my + 10, H - 22)}px`;
  });
  canvas.addEventListener("mouseleave", () => {
    tip.style.display = "none";
  });

  // redraw on aside resize (the canvas scales to the aside width)
  if (typeof ResizeObserver !== "undefined") {
    new ResizeObserver(() => draw()).observe(wrap);
  }

  return {
    update(d: ProfileChartData | null): void {
      data = d;
      tip.style.display = "none";
      draw();
    },
  };
}
