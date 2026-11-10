// The browser-only persistence for built meshes (Phase 7 S3). A thin IndexedDB
// adapter keyed by objectId — the same objectModel/objectStore split: the pure
// data/meshConfig.ts owns WHAT a mesh record IS (the config subset it was built
// for), this owns WHERE one lives (the browser's IndexedDB, so a built mesh's
// key + surface survive a reload with no server). A browser API (no IndexedDB
// under vitest's node env) → scene, fact-checked on :5174.
//
// Its OWN database (like bakeConfigStore): IndexedDB opens a DB at a single
// version, and opening another store's DB at a lower version would throw — an
// independent store avoids coupling schema versions.
import type { MeshResult } from "../solve/contract";
import type { MeshConfigSubset } from "./meshConfig";

const DB_NAME = "wind-comfort-meshes";
const DB_VERSION = 1;
const STORE = "meshes";

/** One built mesh, keyed by objectId. `builtFor` is the mesh-relevant config
 *  subset the mesh was built under (compared by `meshConfigEqual`); `meshKey`
 *  is the server's 16-hex mesh key the solve reuses via `--mesh-from`; `mesh`
 *  is the done event's stats block; `surface` the Vite cache path of the
 *  refined surface PLY. */
export interface MeshRecord {
  objectId: string;
  meshKey: string;
  builtFor: MeshConfigSubset;
  mesh: MeshResult;
  surface: string;
  builtAt: number;
}

/** The open-DB handshake, cached so it runs once per page load. */
let dbPromise: Promise<IDBDatabase> | null = null;

function open(): Promise<IDBDatabase> {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        if (!req.result.objectStoreNames.contains(STORE)) {
          req.result.createObjectStore(STORE, { keyPath: "objectId" });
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

export const meshStore = {
  /** One built-mesh record by objectId, or undefined when none is built yet. */
  async get(objectId: string): Promise<MeshRecord | undefined> {
    const db = await open();
    return reqResult(db.transaction(STORE, "readonly").objectStore(STORE).get(objectId));
  },
  /** Save (upsert) a built-mesh record — a new build replaces the old one. */
  async save(record: MeshRecord): Promise<void> {
    const db = await open();
    await reqResult(db.transaction(STORE, "readwrite").objectStore(STORE).put(record));
  },
  /** Delete an object's built-mesh record. A missing id is a no-op. */
  async remove(objectId: string): Promise<void> {
    const db = await open();
    await reqResult(db.transaction(STORE, "readwrite").objectStore(STORE).delete(objectId));
  },
};
