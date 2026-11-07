// base64-encode an uploaded object's PLY bytes for the solve POST (Phase 3B
// Stage 5). The Solve handler fetches the object's `ply` ArrayBuffer from the
// IndexedDB object store and sends it as a base64 string in `{ ply, config }` —
// the server writes `Buffer.from(ply, "base64")` back to disk. Pure (no DOM, no
// IndexedDB) so it's node-tested; `btoa` is the shared call in both the browser
// and node ≥16, so the test can pin the output against `Buffer`'s base64.

/** Encode an ArrayBuffer as a base64 string. The binary string is built in
 *  0x8000-byte chunks (`String.fromCharCode` spread over a whole MB-sized array
 *  would exceed the call-stack/argument limit) and `btoa` is called ONCE on the
 *  assembled string — a per-chunk `btoa` would pad every chunk, since 0x8000
 *  isn't a multiple of 3 and base64 only pads at the end. */
export function plyBytesToBase64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  const CHUNK = 0x8000;
  let bin = "";
  for (let i = 0; i < bytes.length; i += CHUNK) {
    bin += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return btoa(bin);
}

/** Decode a base64 string back to raw bytes — the inverse of
 *  `plyBytesToBase64`. Used to rehydrate an embedded object PLY / solved-field
 *  npz from a portable `.wcc` (data/workbenchModel.ts). `atob` is a node ≥16
 *  global too, so the test pins it against `Buffer.from(b64, "base64")`. */
export function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
