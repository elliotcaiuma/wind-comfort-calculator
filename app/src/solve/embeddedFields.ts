// The runtime in-memory map of EMBEDDED solved fields, populated when a portable
// `.wcc` is opened (data/workbenchModel.ts `parseFileBody`) so the Viewer's
// `loadSolvedCase` (ui/casePicker.ts) can serve a field the local server's cache
// does not have — another user's machine has no `cache/<key>.npz`. The map is
// browser session state: it is NOT persisted and holds the decoded npz bytes so
// `loadCaseNpz` runs without a fetch. Pure (a plain Map) — node-tested.
//
// A file workbench's bytes live ONLY in the file (the IDB copy is slim), so a
// plain archive Load of it carries no bytes — the entries it registered on open
// are therefore also kept in a per-workbench REGISTRY (below): a workbench
// switch clears the active map, and Load restores this workbench's entries from
// the registry for the rest of the session.
export interface EmbeddedFieldEntry {
  /** the `<key>.json` sidecar TEXT (parsed by `caseFromSidecar` on load). */
  sidecar: string;
  /** the `<key>.npz` field bytes (parsed by `loadCaseNpz` on load). */
  npz: Uint8Array;
}

const map = new Map<string, EmbeddedFieldEntry>();
// workbench id → the entries its file registered on open (session-lifetime).
const byWorkbench = new Map<string, Map<string, EmbeddedFieldEntry>>();

/** Register (or replace) an embedded field under its 16-hex result key. */
export function setEmbeddedField(key: string, entry: EmbeddedFieldEntry): void {
  map.set(key, entry);
}

/** Look up an embedded field — `loadSolvedCase` consults this BEFORE fetching,
 *  so a portable file's results resolve on a machine with no local cache. */
export function getEmbeddedField(key: string): EmbeddedFieldEntry | undefined {
  return map.get(key);
}

/** Drop all embedded fields — called when a different workbench is adopted, so
 *  a stale field from a previously-opened file can't satisfy a later load.
 *  (A file's own entries stay in the registry; `restoreWorkbenchFields`
 *  re-serves them when that workbench is loaded again.) */
export function clearEmbeddedFields(): void {
  map.clear();
}

/** Remember the entries a workbench's file registered, so a later Load of that
 *  workbench can re-serve them after a switch cleared the active map. Merges
 *  with any existing entry (re-opening the same file). */
export function rememberWorkbenchFields(
  workbenchId: string,
  entries: Array<[string, EmbeddedFieldEntry]>
): void {
  let m = byWorkbench.get(workbenchId);
  if (!m) {
    m = new Map();
    byWorkbench.set(workbenchId, m);
  }
  for (const [key, entry] of entries) m.set(key, entry);
}

/** Re-serve `workbenchId`'s remembered entries into the active map (archive
 *  Load of a file workbench). A no-op when the workbench registered none. */
export function restoreWorkbenchFields(workbenchId: string): void {
  const m = byWorkbench.get(workbenchId);
  if (!m) return;
  for (const [key, entry] of m) map.set(key, entry);
}

/** Drop a workbench's remembered entries (its record was deleted from the
 *  archive) — the bytes are only in that file, which is gone from this app. */
export function forgetWorkbenchFields(workbenchId: string): void {
  byWorkbench.delete(workbenchId);
}

/** Forget ONE embedded field by result key — from the active map AND every
 *  per-workbench registry — called when that key's result is DELETED from the
 *  workbench (the SOLVING row's Delete): the field's bytes are then resident in
 *  memory for the rest of the session on behalf of a result that no longer
 *  exists, and a re-open of a file workbench would re-serve the stale entry.
 *  A no-op when the key was never registered (a locally-solved field has no
 *  embedded entry — its bytes live in the on-disk staged cache, which the
 *  browser can't delete anyway). */
export function forgetEmbeddedField(key: string): void {
  map.delete(key);
  for (const m of byWorkbench.values()) m.delete(key);
}
