// The browser-only persistence for per-object pre-bake configs (Phase 3C S2). A
// thin IndexedDB adapter over the pure data/bakeConfig model, keyed by
// objectId — the same objectModel/objectStore split: bakeConfig owns WHAT a
// config is + the flip/domain math, this owns WHERE one lives (the browser's
// IndexedDB, so a visitor's setup survives a reload with no server). A browser
// API (no IndexedDB under vitest's node env) → scene, fact-checked on :5174.
//
// It uses its OWN database rather than the objects DB: IndexedDB opens a DB at a
// single version, and opening `wind-comfort-objects` at a lower version after a
// bump would throw — so a second, independent store avoids coupling the two
// modules' schema versions.
import type { BakeConfig } from "./bakeConfig";

const DB_NAME = "wind-comfort-bake-configs";
const DB_VERSION = 1;
const STORE = "configs";

/** The open-DB handshake, cached so it runs once per page load. IndexedDB is
 *  persistent, so the stored configs outlive the (reset-on-reload) promise. */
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

/** Resolve with a request's result on success; reject on error or abort (an
 *  aborted transaction surfaces on the request's `onerror`). Keeps the
 *  promise/event wiring for the single-request ops in one place. */
function reqResult<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

/** The pre-bake config store, keyed by `objectId`. A browser-only seam (3C S2):
 *  the Setup page reads the saved config on object select and writes it on Save;
 *  a future Phase 3B solver reads the same record to drive make_case.py. */
export const bakeConfigStore = {
  /** One config by objectId, or undefined when none is saved yet. */
  async get(objectId: string): Promise<BakeConfig | undefined> {
    const db = await open();
    return reqResult(db.transaction(STORE, "readonly").objectStore(STORE).get(objectId));
  },
  /** Save (upsert) a config for an object. */
  async save(config: BakeConfig): Promise<void> {
    const db = await open();
    await reqResult(db.transaction(STORE, "readwrite").objectStore(STORE).put(config));
  },
  /** Delete an object's config. A missing id is a no-op. */
  async remove(objectId: string): Promise<void> {
    const db = await open();
    await reqResult(db.transaction(STORE, "readwrite").objectStore(STORE).delete(objectId));
  },
};
