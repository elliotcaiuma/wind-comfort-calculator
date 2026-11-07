// The shared byte-count readout (data/format.ts) — the Workbench save status
// (a portable `.wcc` is many MB) and the gallery card's Size stat both print
// it, so the rounding is pinned in one seam instead of two drifting copies.
import { describe, expect, it } from "vitest";
import { formatBytes } from "../src/data/format";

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
