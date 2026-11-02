// The client-side "uploaded object" model (Phase 3 P3.2). Pure — no DOM, no
// IndexedDB, no three.js — so the name/id logic is node-testable. The IndexedDB
// store (data/objectStore.ts, P3.3) is a thin browser adapter over this: it owns
// the persistence, this module owns what an object IS and how its name behaves.

/** Max display-name length for an uploaded object. Both `defaultName`
 *  (filename-derived) and `cleanName` (user rename) cap names here, so the stored
 *  `name` is always ≤ this — the rename input also carries a matching `maxlength`. */
export const MAX_NAME_LEN = 60;

/** An uploaded building object, held in the browser (IndexedDB). `ply` is the raw
 *  PLY `ArrayBuffer` (parsed on demand via `parseBuildingPly`, P3.1); `id` is the
 *  store key. */
export interface UploadedObject {
  id: string;
  /** display name — editable in the gallery (see `cleanName`) */
  name: string;
  /** the uploaded PLY bytes */
  ply: ArrayBuffer;
  /** epoch ms — the gallery lists newest-first on this */
  createdAt: number;
}

/** Derive a display name from an uploaded file: take the basename (a `File`'s
 *  `.name` is already one, but a full path is handled too), strip the last
 *  extension, trim, cap at `MAX_NAME_LEN` — falling back to "Object" when that
 *  leaves nothing. */
export function defaultName(fileName: string): string {
  const base = fileName.replace(/\\/g, "/").split("/").pop() ?? "";
  const noExt = base.includes(".") ? base.slice(0, base.lastIndexOf(".")) : base;
  const name = noExt.trim().slice(0, MAX_NAME_LEN);
  return name === "" ? "Object" : name;
}

/** Sanitize a user-entered name: trim, then cap at `MAX_NAME_LEN`. Returns `null`
 *  when the trimmed result is empty (the caller keeps the current name). */
export function cleanName(raw: string): string | null {
  const name = raw.trim();
  if (name === "") return null;
  return name.slice(0, MAX_NAME_LEN);
}

/** The display name for an uploaded object (P3.7): the user's override when
 *  non-empty (`cleanName`), else derived from the file name (`defaultName`). The
 *  record itself is built by the upload form, which owns the browser bits (a
 *  `crypto.randomUUID()` id + `Date.now()`). */
export function uploadName(fileName: string, nameOverride: string): string {
  return cleanName(nameOverride) ?? defaultName(fileName);
}
