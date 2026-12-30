import { MarkupOpSchema, type MarkupOp } from "./collabProtocol";

export interface PersistedCollabQueue {
  key: string;
  ops: MarkupOp[];
  lamport: number;
  lastClock?: number;
  updatedAt: number;
}

const DB_NAME = "amalgative-collab-queues";
const DB_VERSION = 1;
const STORE_NAME = "queues";

const memoryStore = new Map<string, PersistedCollabQueue>();

export function serializeQueueEntry(
  key: string,
  ops: readonly MarkupOp[],
  lamport: number,
  lastClock?: number,
): PersistedCollabQueue {
  return {
    key,
    ops: ops.map((o) => ({ ...o })),
    lamport,
    ...(lastClock !== undefined ? { lastClock } : {}),
    updatedAt: Date.now(),
  };
}

let sharedDbPromise: Promise<IDBDatabase | null> | null = null;
let lastPersistError: string | null = null;

export function lastCollabQueueError(): string | null {
  return lastPersistError;
}

export function deserializeQueueEntry(raw: unknown): PersistedCollabQueue | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.key !== "string" || !Array.isArray(r.ops)) return null;
  const ops: MarkupOp[] = [];
  for (const candidate of r.ops) {
    const parsed = MarkupOpSchema.safeParse(candidate);
    if (parsed.success) ops.push(parsed.data);
  }
  const lamport = typeof r.lamport === "number" && Number.isFinite(r.lamport) ? r.lamport : 0;
  const lastClock = typeof r.lastClock === "number" && Number.isFinite(r.lastClock) ? r.lastClock : undefined;
  const updatedAt = typeof r.updatedAt === "number" ? r.updatedAt : Date.now();
  return {
    key: r.key,
    ops,
    lamport,
    ...(lastClock !== undefined ? { lastClock } : {}),
    updatedAt,
  };
}

function openQueueDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === "undefined") return Promise.resolve(null);
  if (sharedDbPromise) return sharedDbPromise;
  sharedDbPromise = new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME, { keyPath: "key" });
        }
      };
      req.onsuccess = () => {
        const db = req.result;
        db.onclose = () => {
          sharedDbPromise = null;
        };
        db.onversionchange = () => {
          try {
            db.close();
          } catch {
            /* ignore */
          }
          sharedDbPromise = null;
        };
        resolve(db);
      };
      req.onerror = () => {
        lastPersistError = req.error?.message ?? "IndexedDB unavailable";
        sharedDbPromise = null;
        resolve(null);
      };
    } catch (err) {
      lastPersistError = err instanceof Error ? err.message : "IndexedDB unavailable";
      sharedDbPromise = null;
      resolve(null);
    }
  });
  return sharedDbPromise;
}

export async function loadCollabQueue(key: string): Promise<PersistedCollabQueue | null> {
  const db = await openQueueDb();
  if (!db) return memoryStore.get(key) ?? null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, "readonly");
      const req = tx.objectStore(STORE_NAME).get(key);
      req.onsuccess = () => resolve(deserializeQueueEntry(req.result) ?? memoryStore.get(key) ?? null);
      req.onerror = () => resolve(memoryStore.get(key) ?? null);
    } catch {
      resolve(memoryStore.get(key) ?? null);
    }
  });
}

export async function saveCollabQueue(
  key: string,
  ops: readonly MarkupOp[],
  lamport: number,
  lastClock?: number,
): Promise<void> {
  if (ops.length === 0) {
    await clearCollabQueue(key);
    return;
  }
  const entry = serializeQueueEntry(key, ops, lamport, lastClock);
  memoryStore.set(key, entry);
  const db = await openQueueDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, "readwrite");
      tx.objectStore(STORE_NAME).put(entry);
      tx.oncomplete = () => {
        lastPersistError = null;
        resolve();
      };
      tx.onerror = () => {
        lastPersistError = tx.error?.message ?? "Failed to persist offline markup queue";
        resolve();
      };
    } catch (err) {
      lastPersistError = err instanceof Error ? err.message : "Failed to persist offline markup queue";
      resolve();
    }
  });
}

export async function clearCollabQueue(key: string): Promise<void> {
  memoryStore.delete(key);
  const db = await openQueueDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, "readwrite");
      tx.objectStore(STORE_NAME).delete(key);
      tx.oncomplete = () => {
        lastPersistError = null;
        resolve();
      };
      tx.onerror = () => {
        lastPersistError = tx.error?.message ?? "Failed to persist offline markup queue";
        resolve();
      };
    } catch (err) {
      lastPersistError = err instanceof Error ? err.message : "Failed to persist offline markup queue";
      resolve();
    }
  });
}

export function resetMemoryCollabQueuesForTests(): void {
  memoryStore.clear();
}
