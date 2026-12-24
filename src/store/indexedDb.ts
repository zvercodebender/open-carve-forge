import {
  parseProjectFromObject,
  PROJECT_FILE_FORMAT,
  PROJECT_FILE_VERSION,
  ProjectSnapshot,
} from '../cam/project';

const DB_NAME = 'open-carve-forge';
const DB_VERSION = 1;
const STORE_NAME = 'projects';
const AUTOSAVE_KEY = 'autosave-current';

interface StoredIndexedDbRecord extends ProjectSnapshot {
  format: typeof PROJECT_FILE_FORMAT;
  version: typeof PROJECT_FILE_VERSION;
}

/**
 * Checks whether browser IndexedDB is available in the current runtime.
 * Returns `false` in pure Node.js / Vitest environments or restricted contexts.
 */
export function isIndexedDbAvailable(): boolean {
  try {
    return typeof globalThis.indexedDB !== 'undefined' && globalThis.indexedDB !== null;
  } catch {
    return false;
  }
}

function openProjectDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = globalThis.indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('Failed to open IndexedDB.'));
  });
}

/**
 * Persists a complete `ProjectSnapshot` into IndexedDB using native structured cloning
 * (storing `Float32Array` heightmaps directly without Base64 expansion).
 * @param snapshot In-memory project snapshot in millimeters (`mm`).
 * @returns `true` if persisted, `false` if IndexedDB is unavailable or blocked.
 */
export async function saveProjectToIndexedDb(
  snapshot: ProjectSnapshot
): Promise<boolean> {
  if (!isIndexedDbAvailable()) return false;
  let db: IDBDatabase | null = null;
  try {
    db = await openProjectDb();
    const record: StoredIndexedDbRecord = {
      ...snapshot,
      format: PROJECT_FILE_FORMAT,
      version: PROJECT_FILE_VERSION,
    };
    await new Promise<void>((resolve, reject) => {
      const tx = db!.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      store.put(record, AUTOSAVE_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('IndexedDB write failed.'));
      tx.onabort = () => reject(tx.error ?? new Error('IndexedDB write aborted.'));
    });
    return true;
  } catch {
    return false;
  } finally {
    db?.close();
  }
}

/**
 * Loads and validates the autosaved `ProjectSnapshot` from IndexedDB, if present.
 * @returns Validated `ProjectSnapshot` in millimeters (`mm`), or `null` if none exists.
 */
export async function loadProjectFromIndexedDb(): Promise<ProjectSnapshot | null> {
  if (!isIndexedDbAvailable()) return null;
  let db: IDBDatabase | null = null;
  try {
    db = await openProjectDb();
    const raw = await new Promise<unknown>((resolve, reject) => {
      const tx = db!.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const req = store.get(AUTOSAVE_KEY);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error ?? new Error('IndexedDB read failed.'));
    });
    if (!raw) return null;
    return parseProjectFromObject(raw);
  } catch {
    return null;
  } finally {
    db?.close();
  }
}

/**
 * Deletes the autosaved project record from IndexedDB.
 */
export async function clearProjectFromIndexedDb(): Promise<void> {
  if (!isIndexedDbAvailable()) return;
  let db: IDBDatabase | null = null;
  try {
    db = await openProjectDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db!.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      store.delete(AUTOSAVE_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('IndexedDB delete failed.'));
      tx.onabort = () => reject(tx.error ?? new Error('IndexedDB delete aborted.'));
    });
  } catch {
    // Ignore storage errors in restricted environments
  } finally {
    db?.close();
  }
}
