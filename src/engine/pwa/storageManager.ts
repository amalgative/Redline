import { diskCopies } from "../../ui/huddles/diskCopies";
import {
  clearOfflineFieldPacks,
  evictOfflinePacksToBudget,
  listOfflineFieldPacks,
  type OfflineFieldPack,
} from "./offlineFieldPack";
import {
  clearOfflineModels,
  evictOfflineModelsToBudget,
  listOfflineModels,
  type OfflineModelEntry,
} from "./offlineModelCache";

/** LocalStorage keys required for licensing and digital signing identity — never cleared automatically. */
export const CRITICAL_LOCAL_KEYS = [
  "amalgative-editor-license",
  "amalgative-web-digital-ids",
  "amalgative-web-trusted-certs",
] as const;

export interface StorageBreakdown {
  supported: boolean;
  usageBytes: number;
  quotaBytes: number;
  persisted: boolean | null;
  huddleCopiesCount: number;
  huddleCopiesBytes: number;
  offlinePacksCount: number;
  offlinePacksBytes: number;
  offlinePackItems: OfflineFieldPack[];
  offlineModelsCount: number;
  offlineModelsBytes: number;
  offlineModelItems: OfflineModelEntry[];
  sidecarEntryCount: number;
  sidecarApproxBytes: number;
  collabQueueCount: number;
  cacheKeys: string[];
  localStorageKeys: number;
  localStorageBytes: number;
  preservedKeyCount: number;
}

export interface StorageEnvOverrides {
  storage?: Pick<StorageManager, "estimate" | "persisted" | "persist">;
  indexedDB?: IDBFactory;
  caches?: Pick<CacheStorage, "keys" | "delete">;
  localStorage?: Pick<Storage, "length" | "key" | "getItem" | "removeItem">;
  huddleUsage?: () => Promise<{ count: number; bytes: number }>;
  huddleClear?: () => Promise<void>;
  offlinePacksUsage?: () => Promise<{ count: number; bytes: number }>;
  offlinePacksClear?: () => Promise<void>;
  offlineModelsUsage?: () => Promise<{ count: number; bytes: number }>;
  offlineModelsClear?: () => Promise<void>;
}

const CRITICAL_SET = new Set<string>(CRITICAL_LOCAL_KEYS);

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let idx = 0;
  let v = bytes;
  while (v >= 1024 && idx < units.length - 1) {
    v /= 1024;
    idx++;
  }
  return idx === 0 ? `${Math.round(v)} B` : `${v.toFixed(v >= 100 ? 0 : 1)} ${units[idx]}`;
}

async function readIdbStats(
  idb: IDBFactory | undefined,
  dbName: string,
  storeName: string,
): Promise<{ count: number; approxBytes: number }> {
  if (!idb) return { count: 0, approxBytes: 0 };
  return await new Promise((resolve) => {
    try {
      const req = idb.open(dbName);
      req.onupgradeneeded = () => {
        // Never create schemas during read-only inspection; abort cleanly.
        try {
          req.transaction?.abort();
        } catch {
          /* ignore */
        }
      };
      req.onerror = () => resolve({ count: 0, approxBytes: 0 });
      req.onsuccess = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(storeName)) {
          db.close();
          resolve({ count: 0, approxBytes: 0 });
          return;
        }
        try {
          const tx = db.transaction(storeName, "readonly");
          const store = tx.objectStore(storeName);
          const allReq = store.getAll();
          allReq.onerror = () => {
            db.close();
            resolve({ count: 0, approxBytes: 0 });
          };
          allReq.onsuccess = () => {
            const rows = Array.isArray(allReq.result) ? allReq.result : [];
            let approxBytes = 0;
            for (const row of rows) {
              if (typeof row === "string") approxBytes += row.length * 2;
              else if (row instanceof ArrayBuffer) approxBytes += row.byteLength;
              else if (row instanceof Uint8Array) approxBytes += row.byteLength;
              else if (row && typeof row === "object") {
                try {
                  approxBytes += JSON.stringify(row).length * 2;
                } catch {
                  /* ignore */
                }
              }
            }
            db.close();
            resolve({ count: rows.length, approxBytes });
          };
        } catch {
          db.close();
          resolve({ count: 0, approxBytes: 0 });
        }
      };
    } catch {
      resolve({ count: 0, approxBytes: 0 });
    }
  });
}

/**
 * Inspect browser quota, persistence status, IndexedDB sidecar/queue/huddle stores,
 * Service Worker caches, and localStorage usage cleanly across desktop & web builds.
 */
export async function inspectStorageUsage(env?: StorageEnvOverrides): Promise<StorageBreakdown> {
  const storage = env?.storage ?? (typeof navigator !== "undefined" ? navigator.storage : undefined);
  const idb = env?.indexedDB ?? (typeof indexedDB !== "undefined" ? indexedDB : undefined);
  const cacheApi = env?.caches ?? (typeof caches !== "undefined" ? caches : undefined);
  const ls = env?.localStorage ?? (typeof localStorage !== "undefined" ? localStorage : undefined);

  let usageBytes = 0;
  let quotaBytes = 0;
  let persisted: boolean | null = null;
  let supported = Boolean(storage?.estimate);

  if (storage?.estimate) {
    try {
      const est = await storage.estimate();
      usageBytes = est.usage ?? 0;
      quotaBytes = est.quota ?? 0;
    } catch {
      supported = false;
    }
  }
  if (storage?.persisted) {
    try {
      persisted = await storage.persisted();
    } catch {
      persisted = null;
    }
  }

  const huddle = env?.huddleUsage ? await env.huddleUsage() : await diskCopies.usage();
  const offlinePackItems = env?.offlinePacksUsage ? [] : await listOfflineFieldPacks();
  const offlinePacks = env?.offlinePacksUsage
    ? await env.offlinePacksUsage()
    : {
        count: offlinePackItems.length,
        bytes: offlinePackItems.reduce((sum, r) => sum + r.byteLength, 0),
      };
  const offlineModelItems = env?.offlineModelsUsage ? [] : await listOfflineModels();
  const offlineModels = env?.offlineModelsUsage
    ? await env.offlineModelsUsage()
    : {
        count: offlineModelItems.length,
        bytes: offlineModelItems.reduce((sum, r) => sum + r.byteLength, 0),
      };
  const sidecarStats = await readIdbStats(idb, "amalgative-redline", "sidecar");
  const queueStats = await readIdbStats(idb, "amalgative-collab-queues", "queues");

  let cacheKeys: string[] = [];
  if (cacheApi?.keys) {
    try {
      cacheKeys = [...(await cacheApi.keys())];
    } catch {
      cacheKeys = [];
    }
  }

  let localStorageKeys = 0;
  let localStorageBytes = 0;
  let preservedKeyCount = 0;
  if (ls) {
    try {
      localStorageKeys = ls.length;
      for (let i = 0; i < ls.length; i++) {
        const k = ls.key(i);
        if (!k) continue;
        if (CRITICAL_SET.has(k)) preservedKeyCount++;
        const v = ls.getItem(k) ?? "";
        localStorageBytes += (k.length + v.length) * 2;
      }
    } catch {
      /* ignore */
    }
  }

  return {
    supported,
    usageBytes,
    quotaBytes,
    persisted,
    huddleCopiesCount: huddle.count,
    huddleCopiesBytes: huddle.bytes,
    offlinePacksCount: offlinePacks.count,
    offlinePacksBytes: offlinePacks.bytes,
    offlinePackItems,
    offlineModelsCount: offlineModels.count,
    offlineModelsBytes: offlineModels.bytes,
    offlineModelItems,
    sidecarEntryCount: sidecarStats.count,
    sidecarApproxBytes: sidecarStats.approxBytes,
    collabQueueCount: queueStats.count,
    cacheKeys,
    localStorageKeys,
    localStorageBytes,
    preservedKeyCount,
  };
}

export async function requestPersistentStorage(
  storageArg?: Pick<StorageManager, "persist">,
): Promise<boolean> {
  const storage = storageArg ?? (typeof navigator !== "undefined" ? navigator.storage : undefined);
  if (!storage?.persist) return false;
  try {
    return await storage.persist();
  } catch {
    return false;
  }
}

export async function clearHuddleCache(env?: StorageEnvOverrides): Promise<void> {
  if (env?.huddleClear) {
    await env.huddleClear();
    return;
  }
  await diskCopies.clear();
}

export async function clearOfflinePacksCache(env?: StorageEnvOverrides): Promise<void> {
  if (env?.offlinePacksClear) {
    await env.offlinePacksClear();
    return;
  }
  await clearOfflineFieldPacks();
}

export async function clearOfflineModelsCache(env?: StorageEnvOverrides): Promise<void> {
  if (env?.offlineModelsClear) {
    await env.offlineModelsClear();
    return;
  }
  await clearOfflineModels();
}

/** Evict oldest cached offline field packs and 3D models down to `keepFraction` of current usage. */
export async function evictOldestOfflineItems(
  keepFraction = 0.5,
): Promise<{ removedPacks: number; removedModels: number; freedBytes: number }> {
  const frac = Math.max(0, Math.min(1, keepFraction));
  const [packs, models] = await Promise.all([listOfflineFieldPacks(), listOfflineModels()]);
  const packBudget = Math.floor(packs.reduce((s, x) => s + x.byteLength, 0) * frac);
  const modelBudget = Math.floor(models.reduce((s, x) => s + x.byteLength, 0) * frac);
  const [pRes, mRes] = await Promise.all([
    evictOfflinePacksToBudget(packBudget),
    evictOfflineModelsToBudget(modelBudget),
  ]);
  return {
    removedPacks: pRes.removed,
    removedModels: mRes.removed,
    freedBytes: pRes.freedBytes + mRes.freedBytes,
  };
}

export async function clearShellCache(
  cachesArg?: Pick<CacheStorage, "keys" | "delete">,
): Promise<number> {
  const cacheApi = cachesArg ?? (typeof caches !== "undefined" ? caches : undefined);
  if (!cacheApi) return 0;
  let deleted = 0;
  const keys = await cacheApi.keys();
  for (const key of keys) {
    if (key.startsWith("redline-shell")) {
      if (await cacheApi.delete(key)) deleted++;
    }
  }
  return deleted;
}

/**
 * Remove non-critical local preferences/caches while strictly preserving license,
 * digital ID, trusted certificate, and pending collaboration queue stores.
 */
export function clearNonCriticalLocalData(
  lsArg?: Pick<Storage, "length" | "key" | "removeItem">,
): { removedCount: number; keptKeys: string[] } {
  const ls = lsArg ?? (typeof localStorage !== "undefined" ? localStorage : undefined);
  if (!ls) return { removedCount: 0, keptKeys: [] };
  const removeKeys: string[] = [];
  const keptKeys: string[] = [];
  for (let i = 0; i < ls.length; i++) {
    const k = ls.key(i);
    if (!k) continue;
    if (CRITICAL_SET.has(k)) keptKeys.push(k);
    else removeKeys.push(k);
  }
  for (const k of removeKeys) ls.removeItem(k);
  return { removedCount: removeKeys.length, keptKeys };
}
