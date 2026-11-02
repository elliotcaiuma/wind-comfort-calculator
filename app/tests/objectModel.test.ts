// P3.2: the client-side "uploaded object" model (data/objectModel.ts) is pure —
// no DOM, no IndexedDB, no three.js — so the name-derivation + rename-sanitizing
// logic is node-testable here, the way the other data/ seams are.
import { describe, expect, it } from "vitest";
import {
  cleanName,
  defaultName,
  MAX_NAME_LEN,
  uploadName,
} from "../src/data/objectModel";

describe("defaultName", () => {
  it("drops the extension and trims", () => {
    expect(defaultName("tower.ply")).toBe("tower");
    expect(defaultName("my building .ply")).toBe("my building");
  });
  it("takes the basename from a full path (unix + windows)", () => {
    expect(defaultName("/home/u/models/block.ply")).toBe("block");
    expect(defaultName("C:\\foo\\bar.ply")).toBe("bar");
  });
  it("keeps a multi-dot name down to the last extension only", () => {
    expect(defaultName("archive.tar.ply")).toBe("archive.tar");
  });
  it("falls back to 'Object' when nothing is left", () => {
    expect(defaultName(".ply")).toBe("Object");
    expect(defaultName("")).toBe("Object");
    expect(defaultName("   ")).toBe("Object");
  });
  it("keeps a name with no extension", () => {
    expect(defaultName("plain")).toBe("plain");
  });
  it("caps a very long name at MAX_NAME_LEN", () => {
    expect(defaultName("x".repeat(MAX_NAME_LEN + 30) + ".ply")).toHaveLength(MAX_NAME_LEN);
  });
});

describe("cleanName", () => {
  it("trims surrounding whitespace", () => {
    expect(cleanName("  renamed tower  ")).toBe("renamed tower");
  });
  it("returns null for blank input (caller keeps the current name)", () => {
    expect(cleanName("")).toBeNull();
    expect(cleanName("   ")).toBeNull();
  });
  it("caps at MAX_NAME_LEN", () => {
    expect(cleanName("x".repeat(MAX_NAME_LEN + 20))).toHaveLength(MAX_NAME_LEN);
    // exactly at the cap stays intact
    expect(cleanName("e".repeat(MAX_NAME_LEN))).toHaveLength(MAX_NAME_LEN);
  });
});

describe("uploadName", () => {
  it("uses the user's name when the override is non-empty (trimmed)", () => {
    expect(uploadName("file.ply", "  My Tower  ")).toBe("My Tower");
  });
  it("falls back to the file's name when the override is blank", () => {
    expect(uploadName("my building.ply", "")).toBe("my building");
    expect(uploadName("my building.ply", "   ")).toBe("my building");
  });
  it("caps a long override at MAX_NAME_LEN", () => {
    expect(uploadName("f.ply", "x".repeat(MAX_NAME_LEN + 5))).toHaveLength(MAX_NAME_LEN);
  });
});
