// The ⤓ Data zip (report/reportData.ts) — round-tripped through fflate's
// own unzipSync (same library both sides, so the test proves the layout and
// the byte content survive the compress/decompress cycle, not just fflate's
// internal consistency).
import { describe, expect, it } from "vitest";
import { unzipSync } from "fflate";
import { dataZipFiles, zipBytes } from "../src/report/reportData";

const KEY = "44114ac26e30dddc";
const SIDECAR_TEXT = '{"prim_path":"/World/Inference","created":"2026-11-15T16:08:33+00:00"}';
const NPZ_BYTES = new Uint8Array([1, 2, 3, 4, 5, 255]);
const PLY_BYTES = new Uint8Array([80, 75, 89, 0, 7, 0, 0, 0]); // "PKY\0" + junk
const README = "wind-comfort-calculator — result data\nobject: my object";

const sameBytes = (a: Uint8Array, b: Uint8Array): boolean =>
  a.length === b.length && a.every((v, i) => v === b[i]);

describe("dataZipFiles + zipBytes — the round trip", () => {
  it("zips all four pieces, and unzips them byte-identical", () => {
    const files = dataZipFiles(KEY, "my object", SIDECAR_TEXT, NPZ_BYTES, PLY_BYTES, README);
    expect(files.map((f) => f.name)).toEqual([
      `${KEY}.json`,
      `${KEY}.npz`,
      "my object.ply",
      "README.txt",
    ]);

    const back = unzipSync(zipBytes(files));
    // lexicographic: digits sort before letters, uppercase before lowercase
    expect(Object.keys(back).sort()).toEqual([
      `${KEY}.json`,
      `${KEY}.npz`,
      "README.txt",
      "my object.ply",
    ]);
    expect(sameBytes(back[`${KEY}.json`]!, new TextEncoder().encode(SIDECAR_TEXT))).toBe(true);
    expect(sameBytes(back[`${KEY}.npz`]!, NPZ_BYTES)).toBe(true);
    expect(sameBytes(back["my object.ply"]!, PLY_BYTES)).toBe(true);
    expect(new TextDecoder().decode(back["README.txt"]!)).toBe(README);
  });

  it("a baked case (no object) drops only the .ply", () => {
    const files = dataZipFiles(KEY, null, SIDECAR_TEXT, NPZ_BYTES, null, README);
    expect(files.map((f) => f.name)).toEqual([`${KEY}.json`, `${KEY}.npz`, "README.txt"]);
    const back = unzipSync(zipBytes(files));
    expect(Object.keys(back).sort()).toEqual([`${KEY}.json`, `${KEY}.npz`, "README.txt"]);
  });

  it("missing pieces are omitted, never stubbed (empty zip = README only)", () => {
    const files = dataZipFiles(KEY, "my object", null, null, PLY_BYTES, README);
    expect(files.map((f) => f.name)).toEqual(["my object.ply", "README.txt"]);

    const bare = dataZipFiles(KEY, null, null, null, null, README);
    expect(bare.map((f) => f.name)).toEqual(["README.txt"]);
    expect(Object.keys(unzipSync(zipBytes(bare)))).toEqual(["README.txt"]);
  });

  it("sanitises the object name the zip path sees", () => {
    const files = dataZipFiles(KEY, "tower: facade/one", null, NPZ_BYTES, PLY_BYTES, README);
    expect(files.map((f) => f.name)).toContain("tower_ facade_one.ply");
    const back = unzipSync(zipBytes(files));
    expect(Object.keys(back)).toContain("tower_ facade_one.ply");
  });
});
