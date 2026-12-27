// The ⤓ Data zip: fflate `zipSync` over the caller's files. Pure (fflate is
// isomorphic — the same calls run in node and the browser), node-tested with
// a round-trip through `unzipSync`. The file NAMING (which key/object goes
// where) and the README content live in reportContent (pure model); this file
// only compresses and lays the zip out.

import { zipSync } from "fflate";
import { sanitizeFileName } from "./reportContent";

export interface DataZipFile {
  name: string;
  bytes: Uint8Array;
}

/** Compress `files` into a single .zip payload (the ⤓ Data download). */
export function zipBytes(files: DataZipFile[]): Uint8Array {
  return zipSync(Object.fromEntries(files.map((f) => [f.name, f.bytes])));
}

/** The canonical zip layout for one solved result: its sidecar `<key>.json`,
 *  its field `<key>.npz`, the object's imported `<object>.ply` (absent for a
 *  baked case), and the README. Missing pieces are omitted, not stubbed —
 *  the zip only ever contains data the caller actually has. */
export function dataZipFiles(
  key: string,
  objectName: string | null,
  sidecar: string | null,
  npz: Uint8Array | null,
  ply: Uint8Array | null,
  readme: string
): DataZipFile[] {
  const enc = new TextEncoder();
  const files: DataZipFile[] = [];
  if (sidecar !== null) files.push({ name: `${key}.json`, bytes: enc.encode(sidecar) });
  if (npz !== null) files.push({ name: `${key}.npz`, bytes: npz });
  if (objectName !== null && ply !== null)
    files.push({ name: `${sanitizeFileName(objectName)}.ply`, bytes: ply });
  files.push({ name: "README.txt", bytes: enc.encode(readme) });
  return files;
}
