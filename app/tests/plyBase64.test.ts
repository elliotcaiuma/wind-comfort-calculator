// Phase 3B Stage 5: the pure base64 seam for an uploaded object's PLY bytes
// (data/plyBase64.ts). The solve POST sends `ply` as base64; the server writes
// `Buffer.from(ply, "base64")` back. Node's `Buffer` is the reference encoder —
// the chunked `btoa` loop must reproduce it byte-for-byte, including across the
// 0x8000-byte chunk boundary.
import { describe, expect, it } from "vitest";
import { plyBytesToBase64 } from "../src/data/plyBase64";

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
