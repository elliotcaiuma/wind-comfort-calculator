import { describe, expect, it } from "vitest";
import { buildReportHtml } from "../src/report/reportHtml";
import type { ReportModel } from "../src/report/reportContent";

const MODEL: ReportModel = {
  title: "cube",
  subtitle: "result abc123",
  headline: [
    { label: "Cd", value: "1.2045" },
    { label: "Lawson (pedestrian)", value: "p10 0.83 m/s → sitting" },
  ],
  sections: [
    {
      title: "Forces",
      rows: [
        { label: "Drag Fd", value: "12.3 N" },
        { label: "Reference area", value: "Aref = 1.00 m² (bounding-box projected)" },
      ],
      note: "First paragraph.\n\nSecond paragraph.",
    },
    {
      title: "Convergence",
      table: { header: ["equation", "start", "final"], rows: [["Ux", "1.0", "0.01"]] },
      image: "chart",
    },
    { title: "Limitations", note: "• one bullet\n• two bullet" },
  ],
};

describe("buildReportHtml", () => {
  const html = buildReportHtml(MODEL, {
    chart: { data: "data:image/png;base64,BBB", w: 640, h: 220 },
  });

  it("emits a full document with the title and subtitle", () => {
    expect(html).toContain("<!doctype html>");
    expect(html).toContain("<title>cube</title>");
    expect(html).toContain("<h1>cube</h1>");
    expect(html).toContain("result abc123");
  });

  it("renders every section title, row label/value, table, and note", () => {
    expect(html).toContain("<h2>Forces</h2>");
    expect(html).toContain(">Drag Fd</span>");
    expect(html).toContain(">12.3 N</span>");
    expect(html).toContain("<h2>Convergence</h2>");
    expect(html).toContain("<th>equation</th>");
    expect(html).toContain("<td>Ux</td>");
    expect(html).toContain("• one bullet");
    expect(html).toContain("<p>Second paragraph.</p>");
  });

  it("embeds the convergence chart as a data-URL <img> tag", () => {
    expect(html).toContain('src="data:image/png;base64,BBB"');
  });

  it("renders the headline cells", () => {
    expect(html).toContain('class="headline"');
    expect(html).toContain("Lawson (pedestrian)");
  });

  it("escapes HTML special characters in model text", () => {
    const evil: ReportModel = {
      title: 'a<b>&"c',
      subtitle: "s",
      headline: [{ label: "<script>", value: "x&y" }],
      sections: [{ title: "T", rows: [{ label: "l", value: "<b>bold</b>" }] }],
    };
    const h = buildReportHtml(evil);
    expect(h).toContain("a&lt;b&gt;&amp;&quot;c");
    expect(h).not.toContain("<script>");
    expect(h).toContain("&lt;b&gt;bold&lt;/b&gt;");
  });
});
