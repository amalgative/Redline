const DB_NAME = "amalgative-offline-packs";
const STORE_NAME = "packs";

export interface OfflineFieldPack {
  id: string;
  name: string;
  pageCount: number;
  byteLength: number;
  savedAt: number;
  markupsJson?: string;
  punchCount?: number;
}

interface StoredPackRecord extends OfflineFieldPack {
  bytes: ArrayBuffer;
}

const memFallback = new Map<string, StoredPackRecord>();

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
    req.onerror = () => reject(req.error ?? new Error("Failed to open offline field pack store."));
    req.onsuccess = () => resolve(req.result);
  });
}

function toArrayBuffer(bytes: Uint8Array | ArrayBuffer): ArrayBuffer {
  if (bytes instanceof ArrayBuffer) return bytes.slice(0);
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

/** Save or update a PDF document (plus optional markups/punch snapshot) inside IndexedDB Offline Field Pack store. */
export async function saveOfflineFieldPack(entry: {
  id: string;
  name: string;
  pageCount: number;
  bytes: Uint8Array | ArrayBuffer;
  markupsJson?: string;
  punchCount?: number;
}): Promise<OfflineFieldPack> {
  const ab = toArrayBuffer(entry.bytes);
  const record: StoredPackRecord = {
    id: entry.id,
    name: entry.name,
    pageCount: entry.pageCount,
    byteLength: ab.byteLength,
    savedAt: Date.now(),
    ...(entry.markupsJson !== undefined ? { markupsJson: entry.markupsJson } : {}),
    ...(entry.punchCount !== undefined ? { punchCount: entry.punchCount } : {}),
    bytes: ab,
  };
  const metaOf = (r: StoredPackRecord): OfflineFieldPack => ({
    id: r.id,
    name: r.name,
    pageCount: r.pageCount,
    byteLength: r.byteLength,
    savedAt: r.savedAt,
    ...(r.markupsJson !== undefined ? { markupsJson: r.markupsJson } : {}),
    ...(r.punchCount !== undefined ? { punchCount: r.punchCount } : {}),
  });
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
      tx.onerror = () => reject(tx.error ?? new Error("Failed to store offline pack."));
    });
  } finally {
    db.close();
  }
  return metaOf(record);
}

/** List all locally pinned offline field packs (newest first). */
export async function listOfflineFieldPacks(): Promise<OfflineFieldPack[]> {
  const metaOf = ({ id, name, pageCount, byteLength, savedAt, punchCount }: StoredPackRecord): OfflineFieldPack => ({
    id,
    name,
    pageCount,
    byteLength,
    savedAt,
    ...(punchCount !== undefined ? { punchCount } : {}),
  });
  if (!hasIndexedDb()) {
    return [...memFallback.values()]
      .sort((a, b) => b.savedAt - a.savedAt)
      .map(metaOf);
  }
  const db = await openDb();
  try {
    const rows = await new Promise<StoredPackRecord[]>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, "readonly");
      const req = tx.objectStore(STORE_NAME).getAll();
      req.onsuccess = () => resolve(Array.isArray(req.result) ? (req.result as StoredPackRecord[]) : []);
      req.onerror = () => reject(req.error ?? new Error("Failed to read offline packs."));
    });
    return rows
      .sort((a, b) => b.savedAt - a.savedAt)
      .map(metaOf);
  } finally {
    db.close();
  }
}

/** Load raw PDF bytes for an offline field pack, or null if not cached. */
export async function loadOfflineFieldPackBytes(id: string): Promise<ArrayBuffer | null> {
  if (!hasIndexedDb()) {
    return memFallback.get(id)?.bytes.slice(0) ?? null;
  }
  const db = await openDb();
  try {
    const row = await new Promise<StoredPackRecord | undefined>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, "readonly");
      const req = tx.objectStore(STORE_NAME).get(id);
      req.onsuccess = () => resolve(req.result as StoredPackRecord | undefined);
      req.onerror = () => reject(req.error ?? new Error("Failed to load offline pack."));
    });
    return row?.bytes ? row.bytes.slice(0) : null;
  } finally {
    db.close();
  }
}

/** Load saved offline markups JSON snapshot associated with a field pack, if any. */
export async function loadOfflineFieldPackMarkups(id: string): Promise<string | null> {
  if (!hasIndexedDb()) {
    return memFallback.get(id)?.markupsJson ?? null;
  }
  const db = await openDb();
  try {
    const row = await new Promise<StoredPackRecord | undefined>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, "readonly");
      const req = tx.objectStore(STORE_NAME).get(id);
      req.onsuccess = () => resolve(req.result as StoredPackRecord | undefined);
      req.onerror = () => reject(req.error ?? new Error("Failed to load offline pack markups."));
    });
    return row?.markupsJson ?? null;
  } finally {
    db.close();
  }
}

/** Delete one cached offline field pack by id. */
export async function deleteOfflineFieldPack(id: string): Promise<void> {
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
      tx.onerror = () => reject(tx.error ?? new Error("Failed to delete offline pack."));
    });
  } finally {
    db.close();
  }
}

/** Clear all locally cached offline field packs. */
export async function clearOfflineFieldPacks(): Promise<void> {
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
      tx.onerror = () => reject(tx.error ?? new Error("Failed to clear offline packs."));
    });
  } finally {
    db.close();
  }
}

/** Evict oldest cached offline field packs (LRU by `savedAt`) until total bytes <= `maxBytes`. */
export async function evictOfflinePacksToBudget(
  maxBytes: number,
): Promise<{ removed: number; freedBytes: number }> {
  const list = await listOfflineFieldPacks();
  let total = list.reduce((sum, item) => sum + item.byteLength, 0);
  if (total <= maxBytes) return { removed: 0, freedBytes: 0 };
  const oldestFirst = [...list].sort((a, b) => a.savedAt - b.savedAt);
  let removed = 0;
  let freedBytes = 0;
  for (const item of oldestFirst) {
    if (total <= maxBytes) break;
    await deleteOfflineFieldPack(item.id);
    total -= item.byteLength;
    freedBytes += item.byteLength;
    removed++;
  }
  return { removed, freedBytes };
}
