// The browser-only persistence for uploaded objects (Phase 3, P3.3). A thin
// IndexedDB adapter over the pure objectModel (P3.2): objectModel owns what an
// object IS, this module owns WHERE one lives — the browser's IndexedDB, so a
// visitor's uploads survive a page reload with no server. It is a browser API
// like the other scene modules: fact-checked on :5174, not node-tested (there is
// no IndexedDB under vitest's node env), so it is the one S-kind module in data/.
import type { UploadedObject } from "./objectModel";

const DB_NAME = "wind-comfort-objects";
const DB_VERSION = 1;
const STORE = "objects";

/** The open-DB handshake, cached so it runs once per page load. IndexedDB is
 *  persistent, so the stored objects outlive the (reset-on-reload) promise. */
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

/** Resolve with a request's result on success; reject on error or abort (an
 *  aborted transaction surfaces on the request's `onerror`). Keeps the
 *  promise/event wiring for the single-request ops in one place. */
function reqResult<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

/** The uploaded-object store, keyed by `id`. A browser-only seam (P3.3): the
 *  gallery (P3.6) lists/renames/deletes through it, the upload form (P3.7) adds. */
export const objectStore = {
  /** Add (upsert) an object. Upload ids are fresh, so this is normally a pure
   *  insert; re-adding an existing id overwrites it. */
  async add(obj: UploadedObject): Promise<void> {
    const db = await open();
    await reqResult(db.transaction(STORE, "readwrite").objectStore(STORE).put(obj));
  },
  /** Every stored object, in IDB key order (the gallery sorts newest-first). */
  async list(): Promise<UploadedObject[]> {
    const db = await open();
    return reqResult(db.transaction(STORE, "readonly").objectStore(STORE).getAll());
  },
  /** One object by id, or undefined when absent. */
  async get(id: string): Promise<UploadedObject | undefined> {
    const db = await open();
    return reqResult(db.transaction(STORE, "readonly").objectStore(STORE).get(id));
  },
  /** Set an object's name. Resolves with the updated object, or undefined if the
   *  id was not present. The put is queued inside the get's handler so the
   *  read-modify-write stays inside one transaction. */
  async rename(id: string, name: string): Promise<UploadedObject | undefined> {
    const db = await open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, "readwrite");
      const store = tx.objectStore(STORE);
      let next: UploadedObject | undefined;
      const getReq = store.get(id);
      getReq.onsuccess = () => {
        const obj = getReq.result as UploadedObject | undefined;
        if (obj) {
          next = { ...obj, name };
          store.put(next);
        }
      };
      tx.oncomplete = () => resolve(next);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  },
  /** Delete an object by id. A missing id is a no-op. */
  async remove(id: string): Promise<void> {
    const db = await open();
    await reqResult(db.transaction(STORE, "readwrite").objectStore(STORE).delete(id));
  },
};
