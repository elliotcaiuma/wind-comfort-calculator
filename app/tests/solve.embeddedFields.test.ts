// The runtime embedded-field map (solve/embeddedFields.ts) — the in-memory
// store a portable .wcc's fields land in on open, consulted by loadSolvedCase
// before a fetch. Pure (a plain Map) — node-tested.
import { beforeEach, describe, expect, it } from "vitest";
import {
  clearEmbeddedFields,
  forgetEmbeddedField,
  forgetWorkbenchFields,
  getEmbeddedField,
  rememberWorkbenchFields,
  restoreWorkbenchFields,
  setEmbeddedField,
} from "../src/solve/embeddedFields";

const entry = (key: string) => ({ sidecar: `sidecar:${key}`, npz: new Uint8Array([1, 2, 3]) });

// The registry is a second module-level map — a beforeEach can't reach it, so
// each test that populates it forgets its own workbench ids at the end.
describe("embedded field map", () => {
  beforeEach(() => clearEmbeddedFields());

  it("starts empty", () => {
    expect(getEmbeddedField("k")).toBeUndefined();
  });

  it("set + get round-trips an entry", () => {
    setEmbeddedField("k", entry("k"));
    expect(getEmbeddedField("k")).toEqual(entry("k"));
  });

  it("set replaces an existing entry for the same key", () => {
    setEmbeddedField("k", entry("a"));
    setEmbeddedField("k", entry("b"));
    expect(getEmbeddedField("k")?.sidecar).toBe("sidecar:b");
  });

  it("holds independent entries per key", () => {
    setEmbeddedField("k1", entry("k1"));
    setEmbeddedField("k2", entry("k2"));
    expect(getEmbeddedField("k1")?.sidecar).toBe("sidecar:k1");
    expect(getEmbeddedField("k2")?.sidecar).toBe("sidecar:k2");
  });

  it("clearEmbeddedFields drops everything (a workbench switch)", () => {
    setEmbeddedField("k1", entry("k1"));
    setEmbeddedField("k2", entry("k2"));
    clearEmbeddedFields();
    expect(getEmbeddedField("k1")).toBeUndefined();
    expect(getEmbeddedField("k2")).toBeUndefined();
  });
});

describe("per-workbench field registry (survives a workbench switch)", () => {
  beforeEach(() => clearEmbeddedFields());

  it("remember + clear + restore re-serves the workbench's fields after a switch", () => {
    rememberWorkbenchFields("wb-a", [["k1", entry("k1")], ["k2", entry("k2")]]);
    clearEmbeddedFields(); // switch to another workbench
    expect(getEmbeddedField("k1")).toBeUndefined();
    restoreWorkbenchFields("wb-a"); // Load brings it back
    expect(getEmbeddedField("k1")?.sidecar).toBe("sidecar:k1");
    expect(getEmbeddedField("k2")?.sidecar).toBe("sidecar:k2");
    forgetWorkbenchFields("wb-a"); // the record was deleted from the archive
  });

  it("restore for an unknown workbench is a no-op", () => {
    restoreWorkbenchFields("nope");
    expect(getEmbeddedField("k1")).toBeUndefined();
  });

  it("forget stops later restores (the record is gone)", () => {
    rememberWorkbenchFields("wb-b", [["k9", entry("k9")]]);
    forgetWorkbenchFields("wb-b");
    clearEmbeddedFields();
    restoreWorkbenchFields("wb-b");
    expect(getEmbeddedField("k9")).toBeUndefined();
    forgetWorkbenchFields("wb-b");
  });

  it("re-remembering merges (re-opening the same file)", () => {
    rememberWorkbenchFields("wb-c", [["k1", entry("a")]]);
    rememberWorkbenchFields("wb-c", [["k2", entry("b")]]);
    clearEmbeddedFields();
    restoreWorkbenchFields("wb-c");
    expect(getEmbeddedField("k1")).toBeDefined();
    expect(getEmbeddedField("k2")?.sidecar).toBe("sidecar:b");
    forgetWorkbenchFields("wb-c");
  });
});

describe("forgetEmbeddedField (a deleted result releases its bytes)", () => {
  beforeEach(() => clearEmbeddedFields());

  it("drops the key from the active map, leaving siblings alone", () => {
    setEmbeddedField("k1", entry("k1"));
    setEmbeddedField("k2", entry("k2"));
    forgetEmbeddedField("k1");
    expect(getEmbeddedField("k1")).toBeUndefined();
    expect(getEmbeddedField("k2")?.sidecar).toBe("sidecar:k2");
  });

  it("also drops it from every per-workbench registry (a re-open can't re-serve it)", () => {
    rememberWorkbenchFields("wb-a", [["k1", entry("k1")]]);
    rememberWorkbenchFields("wb-b", [["k1", entry("k1")], ["k3", entry("k3")]]);
    setEmbeddedField("k1", entry("k1"));
    forgetEmbeddedField("k1");
    expect(getEmbeddedField("k1")).toBeUndefined();
    clearEmbeddedFields(); // a workbench switch
    restoreWorkbenchFields("wb-a");
    restoreWorkbenchFields("wb-b");
    expect(getEmbeddedField("k1")).toBeUndefined(); // gone from both registries
    expect(getEmbeddedField("k3")?.sidecar).toBe("sidecar:k3"); // sibling kept
    forgetWorkbenchFields("wb-a");
    forgetWorkbenchFields("wb-b");
  });

  it("is a no-op for a key that was never registered (a locally-solved field)", () => {
    setEmbeddedField("k1", entry("k1"));
    forgetEmbeddedField("nope");
    expect(getEmbeddedField("k1")?.sidecar).toBe("sidecar:k1");
  });
});
