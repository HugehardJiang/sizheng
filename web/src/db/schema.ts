export const DB_NAME = 'sizheng_local_v1';
export const DB_VERSION = 1;

export const STORE_NAMES = {
  COURSE_BUNDLES: 'course_bundles',
  COURSE_PATCHES: 'course_patches',
  VAULT_ENVELOPES: 'vault_envelopes',
  KV: 'kv',
  DIRTY_QUEUE: 'dirty_queue',
} as const;

export type StoreName = (typeof STORE_NAMES)[keyof typeof STORE_NAMES];

const memoryStores = new Map<StoreName, Map<string, unknown>>();

function getMemoryStore(storeName: StoreName): Map<string, unknown> {
  let map = memoryStores.get(storeName);
  if (!map) {
    map = new Map<string, unknown>();
    memoryStores.set(storeName, map);
  }
  return map;
}

export function resetMemoryFallbackForTest(): void {
  memoryStores.clear();
}

let dbPromise: Promise<IDBDatabase | null> | null = null;

function hasIndexedDB(): boolean {
  try {
    return typeof indexedDB !== 'undefined' && indexedDB !== null;
  } catch {
    return false;
  }
}

export function openSizhengDB(): Promise<IDBDatabase | null> {
  if (!hasIndexedDB()) {
    return Promise.resolve(null);
  }
  if (dbPromise) return dbPromise;

  dbPromise = new Promise<IDBDatabase | null>((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAMES.COURSE_BUNDLES)) {
          db.createObjectStore(STORE_NAMES.COURSE_BUNDLES, { keyPath: 'courseId' });
        }
        if (!db.objectStoreNames.contains(STORE_NAMES.COURSE_PATCHES)) {
          db.createObjectStore(STORE_NAMES.COURSE_PATCHES, { keyPath: 'courseId' });
        }
        if (!db.objectStoreNames.contains(STORE_NAMES.VAULT_ENVELOPES)) {
          db.createObjectStore(STORE_NAMES.VAULT_ENVELOPES, { keyPath: 'courseId' });
        }
        if (!db.objectStoreNames.contains(STORE_NAMES.KV)) {
          db.createObjectStore(STORE_NAMES.KV, { keyPath: 'key' });
        }
        if (!db.objectStoreNames.contains(STORE_NAMES.DIRTY_QUEUE)) {
          db.createObjectStore(STORE_NAMES.DIRTY_QUEUE, { keyPath: 'key' });
        }
      };
      req.onsuccess = () => {
        const db = req.result;
        db.onversionchange = () => {
          db.close();
          dbPromise = null;
        };
        resolve(db);
      };
      req.onerror = () => {
        dbPromise = null;
        resolve(null);
      };
      req.onblocked = () => {
        resolve(null);
      };
    } catch {
      dbPromise = null;
      resolve(null);
    }
  });

  return dbPromise;
}

function getKeyField(storeName: StoreName): string {
  if (
    storeName === STORE_NAMES.COURSE_BUNDLES ||
    storeName === STORE_NAMES.COURSE_PATCHES ||
    storeName === STORE_NAMES.VAULT_ENVELOPES
  ) {
    return 'courseId';
  }
  return 'key';
}

export async function idbGet<T>(storeName: StoreName, key: string): Promise<T | null> {
  const db = await openSizhengDB();
  if (!db) {
    return (getMemoryStore(storeName).get(key) as T | undefined) ?? null;
  }
  return new Promise<T | null>((resolve) => {
    try {
      const tx = db.transaction(storeName, 'readonly');
      const store = tx.objectStore(storeName);
      const req = store.get(key);
      req.onsuccess = () => resolve((req.result as T | undefined) ?? null);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export async function idbPut<T extends object>(storeName: StoreName, value: T): Promise<void> {
  const keyField = getKeyField(storeName);
  const keyVal = String((value as Record<string, unknown>)[keyField] ?? '');
  const db = await openSizhengDB();
  if (!db) {
    if (keyVal) getMemoryStore(storeName).set(keyVal, value);
    return;
  }
  return new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(storeName, 'readwrite');
      tx.objectStore(storeName).put(value);
      tx.oncomplete = () => resolve();
      tx.onerror = () => {
        if (keyVal) getMemoryStore(storeName).set(keyVal, value);
        resolve();
      };
    } catch {
      if (keyVal) getMemoryStore(storeName).set(keyVal, value);
      resolve();
    }
  });
}

export async function idbDelete(storeName: StoreName, key: string): Promise<void> {
  const db = await openSizhengDB();
  if (!db) {
    getMemoryStore(storeName).delete(key);
    return;
  }
  return new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(storeName, 'readwrite');
      tx.objectStore(storeName).delete(key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

export async function idbDeleteMany(storeName: StoreName, keys: readonly string[]): Promise<void> {
  if (keys.length === 0) return;
  const db = await openSizhengDB();
  if (!db) {
    const store = getMemoryStore(storeName);
    for (const k of keys) store.delete(k);
    return;
  }
  return new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(storeName, 'readwrite');
      const store = tx.objectStore(storeName);
      for (const k of keys) store.delete(k);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

export async function idbGetAll<T>(storeName: StoreName): Promise<T[]> {
  const db = await openSizhengDB();
  if (!db) {
    return Array.from(getMemoryStore(storeName).values()) as T[];
  }
  return new Promise<T[]>((resolve) => {
    try {
      const tx = db.transaction(storeName, 'readonly');
      const req = tx.objectStore(storeName).getAll();
      req.onsuccess = () => resolve((req.result as T[]) ?? []);
      req.onerror = () => resolve([]);
    } catch {
      resolve([]);
    }
  });
}

export async function idbClearStore(storeName: StoreName): Promise<void> {
  const db = await openSizhengDB();
  if (!db) {
    getMemoryStore(storeName).clear();
    return;
  }
  return new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(storeName, 'readwrite');
      tx.objectStore(storeName).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}
