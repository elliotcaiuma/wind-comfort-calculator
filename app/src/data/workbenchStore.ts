// The browser-only persistence for workbench projects (Phase 5, W2 — see
// .claude/PHASE-5-WORKBENCH.md §4). A thin IndexedDB adapter next to
// objectStore.ts: the `workbenches` store IS the archive registry AND the
// working copy (layer 2 in §4.2). The `.wcc` FILE is the save/export/import
// mechanism over it — IndexedDB is the source of truth the archive lists and
// loads from, so a workbench survives a reload in every browser, with or
// without the File System Access API. The PLY BYTES still live in the object
// store (layer 1) — a record's `projectJSON` holds objectIds REFS only.
//
// Browser API like the other scene modules: fact-checked on :5174, not
// node-tested (no IndexedDB under vitest's node env) — the S-kind module in
// data/ next to objectStore.ts.
import { projectFromJSON, type WorkbenchProject } from "./workbenchModel";

const DB_NAME = "wind-comfort-workbenches";
const DB_VERSION = 1;
const STORE = "workbenches";

/** One archive entry (the §4.2 layer-2 record). `source` tells the UI whether
 *  the record came from a file the user picked ("file" — carries the handle)
 *  or from the app itself ("internal"); `fileHandle` is the File System
 *  Access API handle for a file-sourced record, persisted here per MDN
 *  (handles are structured-cloneable into IndexedDB) so Save can re-open the
 *  SAME file after a reload — with the queryPermission/requestPermission
 *  re-grant at save time. `projectJSON` is `projectToJSON(project)` verbatim. */
export interface WorkbenchRecord {
  id: string;
  name: string;
  savedAt: number;
  source: "internal" | "file";
  fileHandle?: FileSystemFileHandle;
  /** The projectJSON as it stood when the last successful file Save ran — the
   *  header's "saved" / "not saved" state compares it to the CURRENT
   *  projectJSON. Absent on records written before the field existed (and on
   *  internal-only workbenches) → "not saved" until the next Save. */
  fileSnapshot?: string;
  projectJSON: string;
}

/** Parse + validate a record's JSON body, null when corrupt (the caller
 *  refuses to load it — the registry row itself still lists). Same pure
 *  check as a `.wcc` open (workbenchModel imports no store, so no cycle). */
export function projectOfRecord(r: WorkbenchRecord): WorkbenchProject | null {
  return projectFromJSON(r.projectJSON);
}

/** The open-DB handshake, cached so it runs once per page load. IndexedDB is
 *  persistent, so stored records outlive the (reset-on-reload) promise. */
let dbPromise: Promise<IDBDatabase> | null = null;

function open(): Promise<IDBDatabase> {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        if (!req.result.objectStoreNames.contains(STORE)) {
          req.result.createObjectStore(STORE, { keyPath: "id" });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }
  return dbPromise;
}

/** Resolve with a request's result on success; reject on error or abort. */
function reqResult<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

/** The workbench registry store, keyed by `id`. The archive (W2) lists/loads/
 *  deletes through it; the active-workbench persistence upserts on each
 *  project replacement. */
export const workbenchStore = {
  /** Upsert a record (save the working copy, or register an imported file). */
  async save(r: WorkbenchRecord): Promise<void> {
    const db = await open();
    await reqResult(db.transaction(STORE, "readwrite").objectStore(STORE).put(r));
  },
  /** Every record, in IDB key order (the archive sorts newest-first). */
  async list(): Promise<WorkbenchRecord[]> {
    const db = await open();
    return reqResult(db.transaction(STORE, "readonly").objectStore(STORE).getAll());
  },
  /** One record by id, or undefined when absent. */
  async get(id: string): Promise<WorkbenchRecord | undefined> {
    const db = await open();
    return reqResult(db.transaction(STORE, "readonly").objectStore(STORE).get(id));
  },
  /** Delete a record by id. A missing id is a no-op. (The OBJECTS it refs
   *  are NOT deleted — the object library is global.) */
  async remove(id: string): Promise<void> {
    const db = await open();
    await reqResult(db.transaction(STORE, "readwrite").objectStore(STORE).delete(id));
  },
};
