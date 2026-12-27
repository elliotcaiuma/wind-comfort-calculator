// The print layer for the ⤓ Report export: renders the pure ReportModel
// (reportContent.ts) to a self-contained HTML document the browser prints to
// PDF (the user's "save as PDF" in the print dialog). No jsPDF, no manual text
// positioning — the browser's print engine does the typesetting, so there is no
// overlap, ragged kerning, or hand-tuned y-cursor to drift: the whole class of
// layout bugs the old jsPDF layer fought is gone by construction.
//
// Pure/scene split mirrors the rest of the report: `buildReportHtml` is PURE
// (returns a string, no DOM — node-tested for the sections/rows/images and for
// HTML-escaping); `printReport` is the thin DOM layer that opens a hidden
// iframe and fires `window.print()` (fact-checked on :5174, not node-tested).
//
// The convergence chart arrives as an already-cooked PNG data URL (from the
// chart canvas), so it embeds directly as <img>. `saveBlob` (the ⤓ Data zip's
// anchor download) lives here too, since this is now the report/download module.

import type { ReportModel, ReportRow, ReportSection } from "./reportContent";

export interface ReportImage {
  /** a data: URL (a slice image / the chart canvas). */
  data: string;
  /** the source PIXEL size — informational; CSS fits the image by width. */
  w: number;
  h: number;
}

export interface ReportImages {
  /** the convergence chart (placed inside the Convergence section). */
  chart?: ReportImage;
}

/** Trigger a client-side download of `blob` as `fileName` — the anchor
 *  download idiom the workbench's .wcc / convergence-plot / ⤓ Data saves use. */
export function saveBlob(fileName: string, blob: Blob): void {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = fileName;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
}

/** Escape a string for safe interpolation into HTML text content (every
 *  model-provided label/value/note is user-derived data — never trust it). */
function esc(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

const CSS = `
  @page { size: A4; margin: 14mm 14mm 16mm; }
  * { box-sizing: border-box; }
  html, body { margin: 0; padding: 0; }
  body {
    font-family: -apple-system, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
    color: #191e26;
    font-size: 10.5pt;
    line-height: 1.45;
    -webkit-print-color-adjust: exact;
    print-color-adjust: exact;
  }
  h1 { font-size: 17pt; line-height: 1.2; margin: 0 0 2px; }
  .subtitle { color: #606972; font-size: 8.5pt; margin: 0 0 10px; }
  .rule { border: none; border-top: 1px solid #cdd2d8; margin: 8px 0 14px; }

  .headline { display: flex; gap: 6px; margin-bottom: 14px; }
  .cell {
    flex: 1 1 0; min-width: 0; border: 1px solid #dee2e7; border-radius: 3px;
    padding: 6px 8px; break-inside: avoid; page-break-inside: avoid;
  }
  .cell .label {
    font-size: 7pt; text-transform: uppercase; letter-spacing: .04em;
    color: #606972; margin-bottom: 2px;
  }
  .cell .value { font-size: 11pt; font-weight: 600; overflow-wrap: anywhere; }

  section { break-inside: avoid; page-break-inside: avoid; margin-bottom: 14px; }
  h2 {
    font-size: 12pt; margin: 0 0 6px; padding-bottom: 3px;
    border-bottom: 1px solid #cdd2d8;
  }
  .row { display: flex; gap: 12px; padding: 2.5px 0; }
  .row .k { flex: 0 0 52mm; color: #606972; overflow-wrap: anywhere; }
  .row .v { flex: 1 1 0; overflow-wrap: anywhere; }

  table { border-collapse: collapse; width: 100%; margin-top: 4px; }
  th, td { text-align: left; padding: 3px 6px; font-size: 9pt; }
  th { border-bottom: 1px solid #191e26; font-weight: 600; }
  td { border-bottom: 1px solid #e6e9ed; }

  .note { color: #383f47; font-size: 9pt; margin-top: 6px; }
  .note p { margin: 4px 0; }

  .chart { margin-top: 6px; }
  .chart img { display: block; width: 100%; max-height: 90mm; object-fit: contain; }

  .footer { margin-top: 16px; padding-top: 6px; border-top: 1px solid #e6e9ed;
    color: #8a9198; font-size: 7.5pt; }
`;

/** Build the self-contained HTML report from the pure model. Pure — returns a
 *  string; node-tested (sections, rows, table, notes, images, escaping). */
export function buildReportHtml(model: ReportModel, images: ReportImages = {}): string {
  const rows = (rs: ReportRow[]): string =>
    rs
      .map(
        (r) =>
          `<div class="row"><span class="k">${esc(r.label)}</span><span class="v">${esc(r.value)}</span></div>`
      )
      .join("");

  const table = (t: NonNullable<ReportSection["table"]>): string => {
    const head = t.header.map((h) => `<th>${esc(h)}</th>`).join("");
    const body = t.rows
      .map((r) => `<tr>${r.map((c) => `<td>${esc(c)}</td>`).join("")}</tr>`)
      .join("");
    return `<table><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table>`;
  };

  // The note is freeform: bullets ("• …") and blank-line-separated paragraphs
  // are both just lines; each non-empty line becomes its own <p> so the browser
  // wraps it (no manual width to get wrong).
  const note = (n: string): string => {
    const paras = n
      .split("\n")
      .map((s) => s.trim())
      .filter(Boolean);
    return `<div class="note">${paras.map((p) => `<p>${esc(p)}</p>`).join("")}</div>`;
  };

  const sections = model.sections
    .map((s) => {
      const parts: string[] = [`<h2>${esc(s.title)}</h2>`];
      if (s.rows?.length) parts.push(rows(s.rows));
      if (s.table) parts.push(table(s.table));
      if (s.image === "chart" && images.chart)
        parts.push(`<div class="chart"><img src="${images.chart.data}" alt="Convergence chart"></div>`);
      if (s.note) parts.push(note(s.note));
      return `<section>${parts.join("")}</section>`;
    })
    .join("");

  const headline = model.headline.length
    ? `<div class="headline">${model.headline
        .map(
          (h) =>
            `<div class="cell"><div class="label">${esc(h.label)}</div><div class="value">${esc(h.value)}</div></div>`
        )
        .join("")}</div>`
    : "";

  const date = new Date().toISOString().slice(0, 10);

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>${esc(model.title)}</title>
<style>${CSS}</style>
</head>
<body>
  <h1>${esc(model.title)}</h1>
  <p class="subtitle">${esc(model.subtitle)} · generated ${date}</p>
  <hr class="rule">
  ${headline}
  ${sections}
  <div class="footer">Generated by wind-comfort-calculator — OpenFOAM simpleFoam results rendered client-side.</div>
</body>
</html>`;
}

/** Open the print dialog for `html` via a hidden same-origin iframe. Scene —
 *  the iframe + window.print() handshake is fact-checked on :5174. The iframe is
 *  removed after printing (an afterprint handler with a timeout safety net, since
 *  afterprint fires unevenly across browsers). */
export function printReport(html: string): void {
  const iframe = document.createElement("iframe");
  iframe.setAttribute("aria-hidden", "true");
  iframe.style.cssText = "position:fixed;left:0;top:0;width:1px;height:1px;opacity:0;border:0;";
  document.body.appendChild(iframe);

  const win = iframe.contentWindow;
  const doc = iframe.contentDocument;
  if (!win || !doc) {
    iframe.remove();
    return;
  }
  doc.open();
  doc.write(html);
  doc.close();

  const fire = (): void => {
    const cleanup = (): void => {
      setTimeout(() => iframe.remove(), 1000);
    };
    win.onafterprint = cleanup;
    win.focus();
    win.print();
    // safety net if afterprint never fires (headless / odd drivers)
    setTimeout(cleanup, 30_000);
  };

  // Data-URL images usually decode immediately after doc.write; wait for any
  // that are still pending so the printed page isn't missing a slice/chart.
  const imgs = Array.from(doc.images);
  const pending = imgs.filter((i) => !i.complete);
  if (pending.length === 0) {
    fire();
  } else {
    let left = pending.length;
    for (const i of pending) {
      i.addEventListener("load", () => {
        if (--left === 0) fire();
      });
      i.addEventListener("error", () => {
        if (--left === 0) fire();
      });
    }
  }
}
