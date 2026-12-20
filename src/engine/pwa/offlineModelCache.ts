const DB_NAME = "amalgative-offline-models";
const STORE_NAME = "models";

export const DEFAULT_MODEL_CACHE_BUDGET_BYTES = 128 * 1024 * 1024;

export interface OfflineModelEntry {
  id: string;
  name: string;
  kind: "ambd" | "gltf" | "ifc";
  byteLength: number;
  savedAt: number;
}

interface StoredModelRecord extends OfflineModelEntry {
  bytes: ArrayBuffer;
}

const memFallback = new Map<string, StoredModelRecord>();

function hasIndexedDb(): boolean {
  return typeof indexedDB !== "undefined";
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: "id" });
      }
    };
    req.onerror = () => reject(req.error ?? new Error("Failed to open offline 3D model store."));
    req.onsuccess = () => resolve(req.result);
  });
}

function toArrayBuffer(bytes: Uint8Array | ArrayBuffer): ArrayBuffer {
  if (bytes instanceof ArrayBuffer) return bytes.slice(0);
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

function metaOf(r: StoredModelRecord): OfflineModelEntry {
  return {
    id: r.id,
    name: r.name,
    kind: r.kind,
    byteLength: r.byteLength,
    savedAt: r.savedAt,
  };
}

/** Save or update a 3D BIM/glTF/IFC model inside the IndexedDB offline model cache. */
export async function saveOfflineModel(entry: {
  id: string;
  name: string;
  kind: "ambd" | "gltf" | "ifc";
  bytes: Uint8Array | ArrayBuffer;
  savedAt?: number;
}): Promise<OfflineModelEntry> {
  const ab = toArrayBuffer(entry.bytes);
  const record: StoredModelRecord = {
    id: entry.id,
    name: entry.name,
    kind: entry.kind,
    byteLength: ab.byteLength,
    savedAt: entry.savedAt ?? Date.now(),
    bytes: ab,
  };
  if (!hasIndexedDb()) {
    memFallback.set(entry.id, record);
    return metaOf(record);
  }
  const db = await openDb();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, "readwrite");
      tx.objectStore(STORE_NAME).put(record);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error("Failed to store offline 3D model."));
    });
  } finally {
    db.close();
  }
  return metaOf(record);
}

/** List all locally cached offline 3D models (newest first). */
export async function listOfflineModels(): Promise<OfflineModelEntry[]> {
  if (!hasIndexedDb()) {
    return [...memFallback.values()]
      .sort((a, b) => b.savedAt - a.savedAt)
      .map(metaOf);
  }
  const db = await openDb();
  try {
    const rows = await new Promise<StoredModelRecord[]>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, "readonly");
      const req = tx.objectStore(STORE_NAME).getAll();
      req.onsuccess = () => resolve(Array.isArray(req.result) ? (req.result as StoredModelRecord[]) : []);
      req.onerror = () => reject(req.error ?? new Error("Failed to list offline 3D models."));
    });
    return rows.sort((a, b) => b.savedAt - a.savedAt).map(metaOf);
  } finally {
    db.close();
  }
}

/** Load raw bytes for a cached offline 3D model, or null if absent. */
export async function loadOfflineModelBytes(id: string): Promise<ArrayBuffer | null> {
  if (!hasIndexedDb()) {
    return memFallback.get(id)?.bytes.slice(0) ?? null;
  }
  const db = await openDb();
  try {
    const row = await new Promise<StoredModelRecord | undefined>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, "readonly");
      const req = tx.objectStore(STORE_NAME).get(id);
      req.onsuccess = () => resolve(req.result as StoredModelRecord | undefined);
      req.onerror = () => reject(req.error ?? new Error("Failed to load offline 3D model."));
    });
    return row?.bytes ? row.bytes.slice(0) : null;
  } finally {
    db.close();
  }
}

/** Delete one cached offline 3D model by id. */
export async function deleteOfflineModel(id: string): Promise<void> {
  if (!hasIndexedDb()) {
    memFallback.delete(id);
    return;
  }
  const db = await openDb();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, "readwrite");
      tx.objectStore(STORE_NAME).delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error("Failed to delete offline 3D model."));
    });
  } finally {
    db.close();
  }
}

/** Clear all locally cached offline 3D models. */
export async function clearOfflineModels(): Promise<void> {
  if (!hasIndexedDb()) {
    memFallback.clear();
    return;
  }
  const db = await openDb();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, "readwrite");
      tx.objectStore(STORE_NAME).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error("Failed to clear offline 3D models."));
    });
  } finally {
    db.close();
  }
}

/** Evict oldest cached 3D models (LRU by `savedAt`) until total size <= `maxBytes`. */
export async function evictOfflineModelsToBudget(
  maxBytes = DEFAULT_MODEL_CACHE_BUDGET_BYTES,
): Promise<{ removed: number; freedBytes: number }> {
  const list = await listOfflineModels();
  let total = list.reduce((sum, item) => sum + item.byteLength, 0);
  if (total <= maxBytes) return { removed: 0, freedBytes: 0 };
  const oldestFirst = [...list].sort((a, b) => a.savedAt - b.savedAt);
  let removed = 0;
  let freedBytes = 0;
  for (const item of oldestFirst) {
    if (total <= maxBytes) break;
    await deleteOfflineModel(item.id);
    total -= item.byteLength;
    freedBytes += item.byteLength;
    removed++;
  }
  return { removed, freedBytes };
}
