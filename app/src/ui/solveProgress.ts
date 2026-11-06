// The convergence canvas — the one place the per-equation log-y chart is stroked.
// `renderConvergence(canvas, state)` draws a single job's residuals (U/p/k/ω, one
// hue each) + decade grid + end-of-line labels, over the pure seams: `uiState`
// folds the SSE contract into `SolveUiState`, and `convergenceData` maps points →
// pixels. The caller (ui/workbench.ts Solve detail) owns the canvas element + the
// job's event streaming; this module only strokes.
//
// Scene (canvas + DOM): fact-checked on :5174, not node-tested. The SSE *contract*
// is the single seam to a solver — the mock server (vite.config.ts) speaks it now,
// the real simpleFoam runner will later, and this stroker never changes.
import { EQ_KEYS, type EqKey } from "../solve/contract";
import {
  convergenceDomain,
  decollideEndLabels,
  maxResidual,
  plotConvergence,
  type LogYDomain,
} from "../solve/convergenceData";
import type { SolveUiState } from "../solve/uiState";

// ---- chart palette (validated: dataviz/validate_palette.js, dark, CVD ΔE≥8) ----
// The four equations are categorical identity → 4 fixed-order hues. Series 1 (U,
// the star of the plot) is the app accent, nudged into the dark lightness band
// (L 0.48–0.67) so it reads as "the accent" without popping as the loud outlier.
export const SERIES_COLOR: Record<EqKey, string> = {
  U: "#2a95e6",
  p: "#d95926",
  k: "#199e70",
  omega: "#c98500",
};
// Display names (the contract key "omega" shows as the ω symbol).
export const EQ_LABEL: Record<EqKey, string> = { U: "U", p: "p", k: "k", omega: "ω" };

// ---- chart ink + geometry (token-sourced where a token exists; a compact
//      stroke-only chart — no hover/crosshair, the batch rows don't need them) ----
const INK_TEXT = "#e6edf3";
const INK_MUTED = "rgba(230, 237, 243, 0.45)";
const GRID = "rgba(230, 237, 243, 0.10)";
const CANVAS_H = 140; // CSS height fallback; width is 100% (set via CSS)
const PAD_L = 44; // the rotated "residual" title + the decade labels
const PAD_R = 22; // end-of-line labels
const PAD_T = 10;
const PAD_B = 30; // baseline + iteration labels + the "iteration" title

/** Stroke one job's convergence chart into `canvas` (sized to its clientWidth
 *  × clientHeight — the CSS `.wb-jobcanvas` sets the height, CANVAS_H is only
 *  the fallback when the CSS doesn't apply — DPR-scaled). The decade band is
 *  fixed from the first non-zero residual across the whole stream, so the
 *  y-axis never rescales mid-solve. */
export function renderConvergence(canvas: HTMLCanvasElement, state: SolveUiState): void {
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  const dpr = window.devicePixelRatio || 1;
  const w = canvas.clientWidth || 1;
  const h = canvas.clientHeight || CANVAS_H;
  canvas.width = Math.max(1, Math.round(w * dpr));
  canvas.height = Math.max(1, Math.round(h * dpr));
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  const plotW = w - PAD_L - PAD_R;
  const plotH = h - PAD_T - PAD_B;
  if (plotW <= 1 || plotH <= 1) return;
  let domain: LogYDomain | null = null;
  for (const pt of state.points) {
    const m = maxResidual(pt.residuals);
    if (m > 0) {
      domain = convergenceDomain(m);
      break;
    }
  }
  if (!domain) {
    ctx.fillStyle = INK_MUTED;
    ctx.font = "11px system-ui, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(
      state.phase === "running" ? "meshing…" : "no data yet",
      PAD_L + plotW / 2,
      PAD_T + plotH / 2
    );
    return;
  }
  const plot = plotConvergence(state.points, state.iters, domain, plotW, plotH);
  ctx.lineWidth = 1;
  ctx.font = "9px system-ui, sans-serif";
  ctx.textBaseline = "middle";
  for (const t of plot.ticks) {
    const y = PAD_T + t.y;
    ctx.strokeStyle = GRID;
    ctx.beginPath();
    ctx.moveTo(PAD_L, y);
    ctx.lineTo(PAD_L + plotW, y);
    ctx.stroke();
    ctx.fillStyle = INK_MUTED;
    ctx.textAlign = "right";
    ctx.fillText(t.label, PAD_L - 4, y);
  }
  ctx.fillStyle = INK_MUTED;
  ctx.textAlign = "left";
  ctx.fillText("0", PAD_L, h - PAD_B / 2);
  ctx.textAlign = "right";
  ctx.fillText(String(state.iters), PAD_L + plotW, h - PAD_B / 2);
  // axis titles — the decade ticks alone don't say what is being measured.
  ctx.font = "10px system-ui, sans-serif";
  ctx.textAlign = "center";
  ctx.fillText("iteration", PAD_L + plotW / 2, h - 6);
  ctx.save();
  ctx.translate(10, PAD_T + plotH / 2);
  ctx.rotate(-Math.PI / 2);
  ctx.fillText("residual", 0, 0);
  ctx.restore();
  for (const eq of EQ_KEYS) {
    const pts = plot.lines[eq];
    const first = pts[0];
    if (!first) continue;
    ctx.strokeStyle = SERIES_COLOR[eq];
    ctx.lineWidth = 2;
    ctx.lineJoin = "round";
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(PAD_L + first[0], PAD_T + first[1]);
    for (let i = 1; i < pts.length; i++) {
      const p = pts[i];
      if (p) ctx.lineTo(PAD_L + p[0], PAD_T + p[1]);
    }
    ctx.stroke();
  }
  const items = decollideEndLabels(plot.endLabels);
  if (items.length > 0) {
    ctx.font = "10px system-ui, sans-serif";
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.fillStyle = INK_TEXT;
    for (const it of items) ctx.fillText(EQ_LABEL[it.eq], PAD_L + it.x + 4, PAD_T + it.y);
  }
}
