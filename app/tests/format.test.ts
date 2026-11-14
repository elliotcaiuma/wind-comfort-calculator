// The shared byte-count readout (data/format.ts) — the Workbench save status
// (a portable `.wcc` is many MB) and the gallery card's Size stat both print
// it, so the rounding is pinned in one seam instead of two drifting copies.
import { describe, expect, it } from "vitest";
import { formatBytes, formatFixedOrSci, formatForce, formatMetres } from "../src/data/format";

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

describe("formatFixedOrSci (a physical quantity that never reads '0.000')", () => {
  it("keeps fixed decimals while |v| >= 10^-decimals", () => {
    expect(formatFixedOrSci(61.25, 3)).toBe("61.250");
    expect(formatFixedOrSci(10, 1)).toBe("10.0");
    expect(formatFixedOrSci(3.42, 2)).toBe("3.42");
    expect(formatFixedOrSci(0.001, 3)).toBe("0.001");
  });

  it("switches to 3-sig-fig scientific below the fixed band", () => {
    expect(formatFixedOrSci(0.001, 1)).toBe("1.00e-3");
    expect(formatFixedOrSci(1e-6, 3)).toBe("1.00e-6");
    expect(formatFixedOrSci(6.13e-7, 3)).toBe("6.13e-7");
    expect(formatFixedOrSci(-1e-6, 3)).toBe("-1.00e-6");
  });

  it("prints zero and non-finite as '0' / '–'", () => {
    expect(formatFixedOrSci(0, 3)).toBe("0");
    expect(formatFixedOrSci(NaN, 3)).toBe("–");
    expect(formatFixedOrSci(Infinity, 3)).toBe("–");
  });
});

describe("formatForce (a force in N: kN above 1 kN, else N)", () => {
  it("keeps kN above 1 kN at the caller's decimals", () => {
    expect(formatForce(134439.5115)).toBe("134.440 kN");
    expect(formatForce(21585.173)).toBe("21.585 kN");
    expect(formatForce(136161.406)).toBe("136.161 kN");
    expect(formatForce(134439.5115, 1)).toBe("134.4 kN");
  });

  it("switches a sub-kN force to N (the honest unit, not '0.163 kN')", () => {
    expect(formatForce(162.556)).toBe("162.556 N");
    expect(formatForce(-162.556)).toBe("-162.556 N");
    expect(formatForce(-162.556, 1)).toBe("-162.6 N");
  });

  it("goes scientific for a micro-scale force", () => {
    expect(formatForce(1e-6)).toBe("1.00e-6 N");
    expect(formatForce(1e-6, 1)).toBe("1.00e-6 N");
  });
});
