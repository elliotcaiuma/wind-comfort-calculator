// The Setup page's live "Solve" block: a progress bar, a per-equation
// convergence graph (log-y), a Cd stat readout, and a status line, all driven
// by one SSE stream. It is a thin, re-rendering view over the pure seams —
// `uiState` folds the contract events into `SolveUiState`, and `convergenceData`
// maps points → pixels; this file only strokes the canvas and updates the DOM.
//
// Scene (three-free, but DOM + canvas + EventSource + ResizeObserver):
// fact-checked on :5174, not node-tested. The SSE *contract* is the single seam
// to a solver — the mock server (vite.config.ts) speaks it now, the real
// simpleFoam runner will later, and this block never changes.
//
// `mount(el, cb)` builds the block inside `el` and returns `{ start, dispose }`.
// `start(jobId)` opens the job's event stream and renders it live; the caller
// (setup.ts) owns job *creation* (the POST) — this module only observes a job.
import {
  EQ_KEYS,
  type EqKey,
  type SolveEvent,
  type SolveEventName,
  type SolvePoint,
} from "../solve/contract";
import {
  convergenceDomain,
  decollideEndLabels,
  iterToX,
  maxResidual,
  plotConvergence,
  residualToY,
  type ConvergencePlot,
  type LogYDomain,
} from "../solve/convergenceData";
import { applySolveEvent, initialSolveState, isTerminalPhase, type SolveUiState } from "../solve/uiState";

/** Terminal-state callbacks, so the caller can re-enable its Solve button. */
export interface SolveProgressCallbacks {
  onDone: () => void;
  onFailed: (error: string) => void;
}

export interface SolveProgressHandle {
  /** Open the job's SSE stream and render it live (resets any prior state). */
  start: (jobId: string) => void;
  /** Close the stream, cancel the render loop, and remove the block's DOM. */
  dispose: () => void;
}

// ---- chart palette (validated: dataviz/validate_palette.js, dark, CVD ΔE≥8) ----
// The four equations are categorical identity → 4 fixed-order hues. Series 1 (U,
// the star of the plot) is the app accent, nudged into the dark lightness band
// (L 0.48–0.67) so it reads as "the accent" without popping as the loud outlier.
const SERIES_COLOR: Record<EqKey, string> = {
  U: "#2a95e6",
  p: "#d95926",
  k: "#199e70",
  omega: "#c98500",
};
// Display names (the contract key "omega" shows as the ω symbol).
const EQ_LABEL: Record<EqKey, string> = { U: "U", p: "p", k: "k", omega: "ω" };

// ---- chart ink + geometry (token-sourced where a token exists) ----
const INK_TEXT = "#e6edf3";
const INK_MUTED = "rgba(230, 237, 243, 0.45)";
const GRID = "rgba(230, 237, 243, 0.10)";
const TOOLTIP_BG = "rgba(20, 35, 47, 0.96)"; // panel-alt, faintly translucent
const BORDER = "#3d4f61";
const PAD_L = 30; // y-axis decade labels
const PAD_R = 22; // end-of-line labels
const PAD_T = 10;
const PAD_B = 14; // baseline + iteration labels
const CANVAS_CSS_H = 150;
const EVENT_NAMES: readonly SolveEventName[] = ["start", "stage", "iter", "done", "failed"];

function fmtResidual(r: number | undefined): string {
  return r !== undefined && r > 0 ? r.toExponential(1) : "—";
}

function makeEl<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className: string
): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  e.className = className;
  return e;
}

export function mountSolveProgress(
  el: HTMLElement,
  cb: SolveProgressCallbacks
): SolveProgressHandle {
  // ---- DOM (order = visual order in the panel) ----
  const progTrack = makeEl("div", "solve-progress");
  const progFill = makeEl("div", "solve-progress-fill");
  progTrack.appendChild(progFill);

  const progMeta = makeEl("div", "solve-progmeta");
  const progLeft = makeEl("span", "solve-progmeta-num");
  const progRight = makeEl("span", "solve-progmeta-stage");
  progMeta.append(progLeft, progRight);

  const legend = makeEl("div", "solve-legend");
  for (const eq of EQ_KEYS) {
    const item = makeEl("span", "solve-legend-item");
    const swatch = document.createElement("i");
    swatch.style.background = SERIES_COLOR[eq];
    item.appendChild(swatch);
    item.appendChild(document.createTextNode(EQ_LABEL[eq]));
    legend.appendChild(item);
  }

  const canvas = makeEl("canvas", "solve-canvas");
  canvas.height = CANVAS_CSS_H; // CSS height; width is 100% (set via CSS)
  const ctx = canvas.getContext("2d");

  const cdRow = makeEl("div", "solve-cd");
  const cdLabel = makeEl("span", "solve-cd-label");
  cdLabel.textContent = "Cd";
  const cdValue = makeEl("span", "solve-cd-value");
  cdValue.textContent = "—";
  cdRow.append(cdLabel, cdValue);

  const status = makeEl("div", "solve-status");
  el.append(progTrack, progMeta, legend, canvas, cdRow, status);

  // ---- state (the pure seams drive it; this file only renders) ----
  let state: SolveUiState = initialSolveState();
  let domain: LogYDomain | null = null;
  let es: EventSource | null = null;
  let disposed = false;
  let canvasW = 0;
  let canvasH = 0;
  let raf = 0;
  let dirty = false;
  let hoverPoint: SolvePoint | null = null;

  // ---- sizing: the canvas fills the block; ResizeObserver handles the panel
  // becoming visible (the Setup page starts display:none, so the first size is
  // 0 until showPage reveals it). devicePixelRatio scaling keeps it crisp. ----
  function sizeCanvas(): void {
    const w = canvas.clientWidth || el.clientWidth;
    const h = canvas.clientHeight || CANVAS_CSS_H;
    const dpr = window.devicePixelRatio || 1;
    canvasW = w;
    canvasH = h;
    canvas.width = Math.max(1, Math.round(w * dpr));
    canvas.height = Math.max(1, Math.round(h * dpr));
    ctx?.setTransform(dpr, 0, 0, dpr, 0, 0);
    markDirty();
  }
  const ro = new ResizeObserver(sizeCanvas);
  ro.observe(canvas);

  // ---- render loop: event-driven rAF. Each stream event sets `dirty`; a
  // pending frame is coalesced so a burst of events redraws once per frame ----
  function schedule(): void {
    if (disposed || raf) return;
    raf = requestAnimationFrame(() => {
      raf = 0;
      if (dirty) {
        dirty = false;
        draw();
      }
    });
  }
  function markDirty(): void {
    dirty = true;
    schedule();
  }

  // ---- non-canvas DOM (cheap; updated on every event) ----
  function renderDom(): void {
    const frac = state.iters > 0 ? state.iter / state.iters : 0;
    progFill.style.width = `${(Math.min(1, frac) * 100).toFixed(1)}%`;
    progLeft.textContent = state.iters > 0 ? `${state.iter} / ${state.iters} iters` : "";
    progRight.textContent =
      state.phase === "done" ? "done" : state.phase === "failed" ? "failed" : (state.stage ?? "");
    cdValue.textContent = state.cd !== null ? state.cd.toFixed(3) : "—";
    status.classList.toggle("fail", state.phase === "failed");
    if (state.phase === "done") status.textContent = "Converged — solve complete.";
    else if (state.phase === "failed")
      status.textContent = `Failed (${state.stage ?? "error"}): ${state.error ?? ""}`;
    else if (state.phase === "running") status.textContent = "";
    else status.textContent = "Ready.";
  }

  // ---- event → state (the pure reducer), fixing the decade domain once ----
  function onSolveEvent(ev: SolveEvent): void {
    const next = applySolveEvent(state, ev);
    if (next === state) return; // terminal + a late event → absorbed, no change
    state = next;
    // Fix the decade domain once, at the first iter event that reports a
    // residual — read from THIS event, not points[0], so a leading event whose
    // subset is empty can't leave the band unset for the whole solve.
    if (!domain && ev.name === "iter") {
      const max = maxResidual(ev.payload.residuals);
      if (max > 0) domain = convergenceDomain(max);
    }
    if (ev.name === "done") {
      closeStream();
      cb.onDone();
    } else if (ev.name === "failed") {
      closeStream();
      cb.onFailed(ev.payload.error);
    }
    renderDom();
    markDirty();
  }

  function closeStream(): void {
    if (es) {
      es.close();
      es = null;
    }
  }

  // ---- the canvas ----
  function draw(): void {
    if (!ctx || canvasW <= 0 || canvasH <= 0) return;
    ctx.clearRect(0, 0, canvasW, canvasH);
    const plotW = canvasW - PAD_L - PAD_R;
    const plotH = canvasH - PAD_T - PAD_B;
    if (plotW <= 1 || plotH <= 1) return;

    if (!domain) {
      // idle / meshing: a centered hint (no decade band until the first iter).
      ctx.fillStyle = INK_MUTED;
      ctx.font = "11px system-ui, sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(
        state.phase === "running" ? "meshing…" : "Solve to see convergence",
        PAD_L + plotW / 2,
        PAD_T + plotH / 2
      );
      return;
    }

    const plot = plotConvergence(state.points, state.iters, domain, plotW, plotH);
    const dom = domain;

    // grid: one recessive line + label per decade (log-y), top (1e^yMax) down.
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
    // baseline + the 0 / total iteration labels (fixed x-domain, no rescale).
    ctx.textBaseline = "middle";
    ctx.fillStyle = INK_MUTED;
    ctx.textAlign = "left";
    ctx.fillText("0", PAD_L, canvasH - PAD_B / 2);
    ctx.textAlign = "right";
    ctx.fillText(String(state.iters), PAD_L + plotW, canvasH - PAD_B / 2);

    // the four polylines: 2px, rounded, one hue per equation, no per-point marks.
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

    drawEndLabels(plot);
    if (hoverPoint) drawCrosshair(plot, dom, plotW, plotH);
  }

  // direct end-of-line labels (≤4 series → direct-labeled), sitting just past
  // each line's current tip (so they ride the tip as the line grows, and meet at
  // the right edge only when it reaches it). decollideEndLabels (convergenceData)
  // has already sorted top-to-bottom and pushed apart any two that would overlap
  // — the four lines can end at the same residual (U and k do in the mock) — so
  // the canvas here just strokes the result.
  function drawEndLabels(plot: ConvergencePlot): void {
    if (!ctx) return;
    const items = decollideEndLabels(plot.endLabels);
    if (items.length === 0) return;
    ctx.font = "10px system-ui, sans-serif";
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.fillStyle = INK_TEXT;
    for (const it of items) ctx.fillText(EQ_LABEL[it.eq], PAD_L + it.x + 4, PAD_T + it.y);
  }

  // crosshair + tooltip: the dataviz default for a line chart. Hover snaps to
  // the nearest received point (points are sequential, so O(1)).
  function drawCrosshair(plot: ConvergencePlot, dom: LogYDomain, plotW: number, plotH: number): void {
    if (!ctx || !hoverPoint) return;
    const pt = hoverPoint;
    const x = PAD_L + iterToX(pt.iter, state.iters, plotW);
    ctx.strokeStyle = INK_MUTED;
    ctx.lineWidth = 1;
    ctx.setLineDash([3, 3]);
    ctx.beginPath();
    ctx.moveTo(x, PAD_T);
    ctx.lineTo(x, PAD_T + plotH);
    ctx.stroke();
    ctx.setLineDash([]);
    // a dot on each present line at this iteration.
    for (const eq of EQ_KEYS) {
      const r = pt.residuals[eq];
      if (r === undefined) continue;
      const y = PAD_T + residualToY(r, dom, plotH);
      ctx.fillStyle = SERIES_COLOR[eq];
      ctx.beginPath();
      ctx.arc(x, y, 2.5, 0, Math.PI * 2);
      ctx.fill();
    }
    drawTooltip(pt, x);
  }

  function drawTooltip(pt: SolvePoint, x: number): void {
    if (!ctx) return;
    const rows: string[] = [
      "iter " + pt.iter,
      `${EQ_LABEL.U} ${fmtResidual(pt.residuals.U)}   ${EQ_LABEL.p} ${fmtResidual(pt.residuals.p)}`,
      `${EQ_LABEL.k} ${fmtResidual(pt.residuals.k)}   ${EQ_LABEL.omega} ${fmtResidual(pt.residuals.omega)}`,
    ];
    if (pt.cd !== undefined) rows.push("Cd " + pt.cd.toFixed(3));
    ctx.font = "10px system-ui, sans-serif";
    const bw = Math.max(...rows.map((r) => ctx.measureText(r).width)) + 12;
    const bh = rows.length * 13 + 8;
    let bx = x + 8;
    if (bx + bw > canvasW - 2) bx = x - bw - 8;
    const by = PAD_T + 4;
    ctx.fillStyle = TOOLTIP_BG;
    ctx.fillRect(bx, by, bw, bh);
    ctx.strokeStyle = BORDER;
    ctx.lineWidth = 1;
    ctx.strokeRect(bx + 0.5, by + 0.5, bw, bh);
    ctx.fillStyle = INK_TEXT;
    ctx.textAlign = "left";
    ctx.textBaseline = "top";
    rows.forEach((r, i) => ctx.fillText(r, bx + 6, by + 5 + i * 13));
  }

  // ---- hover (mouse → nearest received point) ----
  function onMove(e: MouseEvent): void {
    if (!domain || state.points.length === 0) {
      hoverPoint = null;
      markDirty();
      return;
    }
    const rect = canvas.getBoundingClientRect();
    const px = e.clientX - rect.left - PAD_L;
    const plotW = canvasW - PAD_L - PAD_R;
    const iterFloat = plotW > 0 ? (px / plotW) * state.iters : 0;
    const k = Math.max(1, Math.min(state.points.length, Math.round(iterFloat)));
    const pt = state.points[k - 1];
    hoverPoint = pt ?? null;
    markDirty();
  }
  function onLeave(): void {
    hoverPoint = null;
    markDirty();
  }
  canvas.addEventListener("mousemove", onMove);
  canvas.addEventListener("mouseleave", onLeave);

  // ---- public handle ----
  function start(jobId: string): void {
    if (disposed) return;
    closeStream();
    state = initialSolveState();
    domain = null;
    hoverPoint = null;
    renderDom();
    markDirty();
    es = new EventSource(`/api/jobs/${jobId}/events`);
    for (const name of EVENT_NAMES) {
      es.addEventListener(name, (e: Event) => {
        const me = e as MessageEvent;
        if (typeof me.data !== "string") return;
        let payload: unknown;
        try {
          payload = JSON.parse(me.data);
        } catch {
          return; // a malformed frame is dropped, not fatal
        }
        onSolveEvent({ name, payload } as SolveEvent);
      });
    }
    es.onerror = () => {
      // EventSource auto-reconnects; a terminal event already closed us. If the
      // stream dies without a terminal (server gone, 404), surface a failure so
      // the caller's button re-enables instead of hanging.
      if (!isTerminalPhase(state.phase)) {
        const err = "event stream closed before completion";
        state = { ...state, phase: "failed", stage: "stream", error: err };
        closeStream();
        renderDom();
        markDirty();
        cb.onFailed(err);
      }
    };
  }

  function dispose(): void {
    if (disposed) return;
    disposed = true;
    closeStream();
    ro.disconnect();
    canvas.removeEventListener("mousemove", onMove);
    canvas.removeEventListener("mouseleave", onLeave);
    if (raf) cancelAnimationFrame(raf);
    el.innerHTML = "";
  }

  sizeCanvas();
  return { start, dispose };
}
