// The shared byte-count readout (data/format.ts) — the Workbench save status
// (a portable `.wcc` is many MB) and the gallery card's Size stat both print
// it, so the rounding is pinned in one seam instead of two drifting copies.
import { describe, expect, it } from "vitest";
import { formatBytes, formatMetres } from "../src/data/format";

describe("formatBytes (a byte count as a human size)", () => {
  it("prints raw bytes under 1 KB", () => {
    expect(formatBytes(0)).toBe("0 B");
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(1023)).toBe("1023 B");
  });

  it("prints KB (one decimal) from 1 KB to under 1 MB", () => {
    expect(formatBytes(1024)).toBe("1 KB");
    expect(formatBytes(52_429)).toBe("51.2 KB");
    expect(formatBytes(1_048_575)).toBe("1024 KB");
  });

  it("prints MB (one decimal) at 1 MB and up", () => {
    expect(formatBytes(1_048_576)).toBe("1 MB");
    expect(formatBytes(30_716_445)).toBe("29.3 MB");
    expect(formatBytes(2_147_483_648)).toBe("2048 MB");
  });
});

describe("formatMetres (a metre value for the cell-size readouts)", () => {
  it("prints whole metres at 100 m and up", () => {
    expect(formatMetres(100)).toBe("100");
    expect(formatMetres(2100)).toBe("2100");
  });

  it("prints one decimal from 10 m to under 100 m", () => {
    expect(formatMetres(10)).toBe("10.0");
    expect(formatMetres(42)).toBe("42.0");
    expect(formatMetres(99.96)).toBe("100.0");
  });

  it("prints two decimals from 0.01 m to under 10 m", () => {
    expect(formatMetres(2.1)).toBe("2.10");
    expect(formatMetres(1.05)).toBe("1.05");
    expect(formatMetres(0.01)).toBe("0.01");
    expect(formatMetres(0.099)).toBe("0.10");
  });

  it("switches to 3-sig-fig scientific below 0.01 m (never a '0.00')", () => {
    expect(formatMetres(0.009)).toBe("9.00e-3");
    expect(formatMetres(0.004)).toBe("4.00e-3");
    expect(formatMetres(0.0000125)).toBe("1.25e-5");
  });

  it("prints zero as '0' (never '0.00' or 'e')", () => {
    expect(formatMetres(0)).toBe("0");
  });
});
