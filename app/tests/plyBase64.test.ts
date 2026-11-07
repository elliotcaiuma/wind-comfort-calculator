// Phase 3B Stage 5: the pure base64 seam for an uploaded object's PLY bytes
// (data/plyBase64.ts). The solve POST sends `ply` as base64; the server writes
// `Buffer.from(ply, "base64")` back. Node's `Buffer` is the reference encoder —
// the chunked `btoa` loop must reproduce it byte-for-byte, including across the
// 0x8000-byte chunk boundary.
import { describe, expect, it } from "vitest";
import { base64ToBytes, plyBytesToBase64 } from "../src/data/plyBase64";

const ref = (bytes: Uint8Array): string => Buffer.from(bytes).toString("base64");

describe("plyBytesToBase64 (chunked btoa, matches Buffer's base64)", () => {
  it("encodes a small buffer", () => {
    const bytes = new TextEncoder().encode("solid demo\n");
    expect(plyBytesToBase64(bytes.buffer as ArrayBuffer)).toBe(ref(bytes));
  });

  it("encodes an empty buffer to the empty string", () => {
    expect(plyBytesToBase64(new ArrayBuffer(0))).toBe("");
  });

  it("round-trips a buffer larger than the 0x8000 chunk size", () => {
    // three full chunks + a partial — exercises the chunk loop's boundary (a
    // dropped or split byte at a boundary would diverge from Buffer's output).
    const n = 0x8000 * 3 + 7;
    const bytes = new Uint8Array(n);
    for (let i = 0; i < n; i++) bytes[i] = i & 0xff;
    expect(plyBytesToBase64(bytes.buffer as ArrayBuffer)).toBe(ref(bytes));
  });

  it("is exact at a chunk boundary with a non-repeating pattern", () => {
    // a byte pattern that changes right at 0x8000 would expose an off-by-one; the
    // multiplicative pattern makes every byte position distinct.
    const n = 0x8000 + 3;
    const bytes = new Uint8Array(n);
    for (let i = 0; i < n; i++) bytes[i] = (i * 37) & 0xff;
    expect(plyBytesToBase64(bytes.buffer as ArrayBuffer)).toBe(ref(bytes));
  });
});

describe("base64ToBytes (inverse of plyBytesToBase64, matches Buffer)", () => {
  it("decodes back to the exact bytes for a small buffer", () => {
    const bytes = new TextEncoder().encode("solid demo\n");
    expect(base64ToBytes(plyBytesToBase64(bytes.buffer as ArrayBuffer))).toEqual(bytes);
  });

  it("decodes the empty string to an empty buffer", () => {
    expect(base64ToBytes("")).toEqual(new Uint8Array(0));
  });

  it("round-trips a buffer larger than the 0x8000 chunk size", () => {
    const n = 0x8000 * 3 + 7;
    const bytes = new Uint8Array(n);
    for (let i = 0; i < n; i++) bytes[i] = i & 0xff;
    expect(base64ToBytes(plyBytesToBase64(bytes.buffer as ArrayBuffer))).toEqual(bytes);
  });

  it("matches Buffer's base64 decode (the server's reference)", () => {
    const bytes = new TextEncoder().encode("hello, world — a field blob");
    const fromNode = Buffer.from(ref(bytes), "base64");
    expect(Array.from(base64ToBytes(ref(bytes)))).toEqual(Array.from(fromNode));
  });

  it("throws on malformed base64 (a corrupt file's payload)", () => {
    // the adoptOpen guard relies on atob rejecting, so a corrupt embedded
    // payload fails the OPEN with an honest status instead of adopting a
    // half-decoded workbench.
    expect(() => base64ToBytes("not!base64")).toThrow(); // non-alphabet char
    expect(() => base64ToBytes("abcde")).toThrow(); // length % 4 === 1
  });
});
