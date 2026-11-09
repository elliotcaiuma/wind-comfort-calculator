// The Viewer's "Wind climate" section (Phase 6 §4.1): a site wind-rose picker +
// a 16-sector POLAR wind rose (bar length ∝ share of time the wind comes from
// that direction) + a Weibull k/A + dominant-direction readout.
//
// A PERSISTENT sibling block in the #metrics aside: main.ts appends it once
// (after the point inspector) and renderMetricsPanel — which rebuilds only
// .metrics-body — never touches it, so the chosen city survives case reloads.
//
// The chart is an inline SVG. Form = "compare magnitude, one hue" (dataviz): a
// single-series radial bar chart, so it is CVD-immune by construction and needs
// no legend. Bars = the accent (wind/flow) hue; rings + compass labels are
// recessive text/border tokens (text wears text tokens, never the series color).
// Per-sector hover tooltip is a native SVG <title>.
//
// HONEST: the datasets are approximate annual direction profiles (demo, not site
// studies) — the caption says so.

import {
  SECTOR_COUNT,
  SECTOR_LABELS,
  WIND_ROSES,
  dominantSector,
  probabilities,
  sectorCenterAzimuth,
  type WindRose,
} from "../data/windRose";

const NS = "http://www.w3.org/2000/svg";
const SIZE = 176; // square viewBox (the SVG scales to the aside via CSS)
const R = 62; // max bar radius from centre
const HUB = 9; // inner clear radius — bars start here, leaving an open centre

function svgEl<K extends keyof SVGElementTagNameMap>(tag: K): SVGElementTagNameMap[K] {
  return document.createElementNS(NS, tag) as SVGElementTagNameMap[K];
}

/** Screen point at compass azimuth azDeg, radius r, about the SVG centre (N up, E right). */
function polar(azDeg: number, r: number): [number, number] {
  const a = (azDeg * Math.PI) / 180;
  return [SIZE / 2 + r * Math.sin(a), SIZE / 2 - r * Math.cos(a)];
}

function renderRose(svg: SVGSVGElement, rose: WindRose): void {
  const probs = probabilities(rose);
  const peak = Math.max(...probs, 1e-6); // bars scale to the most-frequent sector
  svg.replaceChildren();

  // recessive concentric rings (the radial grid) at 50% + 100% of the peak
  for (const f of [0.5, 1.0]) {
    const ring = svgEl("circle");
    ring.setAttribute("cx", String(SIZE / 2));
    ring.setAttribute("cy", String(SIZE / 2));
    ring.setAttribute("r", String(R * f));
    ring.setAttribute("class", "wr-ring");
    svg.appendChild(ring);
  }

  // the 16 bars — thin radial spokes in the accent hue, rounded data-ends
  for (let i = 0; i < SECTOR_COUNT; i++) {
    const az = sectorCenterAzimuth(i);
    const len = ((probs[i] ?? 0) / peak) * R;
    const [x1, y1] = polar(az, HUB);
    const [x2, y2] = polar(az, HUB + len);
    const bar = svgEl("line");
    bar.setAttribute("x1", String(x1));
    bar.setAttribute("y1", String(y1));
    bar.setAttribute("x2", String(x2));
    bar.setAttribute("y2", String(y2));
    bar.setAttribute("class", "wr-bar");
    const title = svgEl("title");
    title.textContent = `${SECTOR_LABELS[i]} · ${((probs[i] ?? 0) * 100).toFixed(1)}% of time`;
    bar.appendChild(title);
    svg.appendChild(bar);
  }

  // compass labels at the 8 cardinal / ordinal points (N NE E SE S SW W NW)
  for (let i = 0; i < SECTOR_COUNT; i += 2) {
    const [x, y] = polar(sectorCenterAzimuth(i), R + 14);
    const t = svgEl("text");
    t.setAttribute("x", String(x));
    t.setAttribute("y", String(y));
    t.setAttribute("class", "wr-label");
    t.setAttribute("text-anchor", "middle");
    t.setAttribute("dominant-baseline", "central");
    t.textContent = SECTOR_LABELS[i]!;
    svg.appendChild(t);
  }
}

/**
 * Build + append the persistent "Wind climate" block to the metrics aside.
 * Returns the container (main.ts need not keep it). The chosen city is session
 * state held in a closure — it is not persisted (a display choice, like the
 * Grid toggle), and re-rendering the aside never resets it.
 */
export function mountWindClimate(el: HTMLElement): HTMLElement {
  const wrap = document.createElement("div");
  wrap.className = "wind-climate";

  const header = document.createElement("div");
  header.className = "wind-climate-head";
  const hlabel = document.createElement("span");
  hlabel.className = "coord-label";
  hlabel.textContent = "Wind climate";
  header.appendChild(hlabel);
  wrap.appendChild(header);

  const sel = document.createElement("select");
  sel.title = "site wind climate — approximate annual direction profile (demo)";
  for (const r of WIND_ROSES) {
    const o = document.createElement("option");
    o.textContent = r.name;
    sel.appendChild(o);
  }
  wrap.appendChild(sel);

  const chartWrap = document.createElement("div");
  chartWrap.className = "wr-rose";
  const svg = svgEl("svg");
  svg.setAttribute("viewBox", `0 0 ${SIZE} ${SIZE}`);
  svg.setAttribute("role", "img");
  svg.setAttribute("aria-label", "wind rose — direction frequencies");
  const cap = document.createElement("div");
  cap.className = "wr-cap";
  cap.textContent =
    "bar length ∝ share of time wind comes from that direction · outer ring = most frequent · " +
    "approximate demo profiles, not site studies";
  chartWrap.append(svg, cap);
  wrap.appendChild(chartWrap);

  const dl = document.createElement("dl");
  dl.className = "metrics";
  const row = (label: string): HTMLElement => {
    const dt = document.createElement("dt");
    dt.textContent = label;
    const dd = document.createElement("dd");
    dl.append(dt, dd);
    return dd;
  };
  const ddK = row("Weibull k");
  const ddA = row("Weibull A");
  const ddDom = row("Dominant");
  wrap.appendChild(dl);

  el.appendChild(wrap);

  let cur = 0; // the chosen city (session state)
  const render = (): void => {
    const rose = WIND_ROSES[cur]!;
    renderRose(svg, rose);
    const d = dominantSector(rose);
    ddK.textContent = rose.weibull.k.toFixed(2);
    ddA.textContent = `${rose.weibull.A.toFixed(1)} m/s`;
    ddDom.textContent = `${d.label} · ${(d.prob * 100).toFixed(0)}%`;
  };
  sel.addEventListener("change", () => {
    cur = sel.selectedIndex < 0 ? 0 : sel.selectedIndex;
    render();
  });
  render();
  return wrap;
}
