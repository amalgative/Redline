/**
 * ## The browser build's `.amed` store — IndexedDB, not `localStorage`
 *
 * ⚠⚠⚠ **`localStorage` HELD A WHOLE PDF PER DOCUMENT, AND NOTHING EVER REMOVED IT.**
 * In a browser, `amedEmbedPdf` wrote `"amed-pdf:<path>"` = the document's bytes as
 * base64 (a third larger than the file) on every open and every Save As, and
 * `amedSaveDoc` wrote `"amed-doc:<path>"` = the markup envelope, which carries image
 * markups' pictures. `localStorage` is ~5-10 MB for the whole origin, so one large
 * drawing — or a few small ones over time — filled it. After that, the SMALL
 * writes sharing the quota failed too: settings, workspace profiles, Open Recent
 * and the session, all as unhandled rejections, with nothing on screen. Found
 * 2026-09-14 by the web-preview inventory (owner's call: a browser preview for
 * everyone, now).
 *
 * ▶ Both kinds of entry live in IndexedDB now, whose quota is a share of the disk
 * rather than a few megabytes, and the small settings keep `localStorage` to
 * themselves. Existing entries are MOVED on first use, never dropped: a document's
 * markups are somebody's work.
 *
 * ⚠ Desktop builds never reach this file — `commands.ts` calls it only when
 * `hasTauri()` is false.
 */

/** The prefixes this store owns. Anything else in `localStorage` is left alone. */
export const SIDECAR_PREFIXES = ["amed-doc:", "amed-pdf:"] as const;

/** The subset of `Storage` the migration needs — injectable, so it is testable in Node. */
export interface StorageLike {
  readonly length: number;
  key(index: number): string | null;
  getItem(key: string): string | null;
  removeItem(key: string): void;
}

/** The key/value surface this store offers. */
export interface SidecarKv {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
}

/**
 * Move every sidecar entry from `ls` into `kv`, then free it from `ls`.
 *
 * ⚠⚠ **An entry already in `kv` WINS, and the `localStorage` copy is only removed
 * after the write succeeded.** `kv` can only hold an entry that was written after
 * the move began, which is newer than anything left behind; and a failed write
 * must leave the old copy where it was rather than lose it.
 * ⚠ Keys are collected BEFORE any removal: removing while walking `key(i)` shifts
 * the indices and skips every other entry.
 */
export async function migrateSidecars(ls: StorageLike, kv: SidecarKv): Promise<{ moved: number; kept: number }> {
  const keys: string[] = [];
  for (let i = 0; i < ls.length; i++) {
    const k = ls.key(i);
    if (k && SIDECAR_PREFIXES.some((p) => k.startsWith(p))) keys.push(k);
  }
  let moved = 0;
  let kept = 0;
  for (const k of keys) {
    const value = ls.getItem(k);
    if (value === null) continue;
    if ((await kv.get(k)) === null) {
      await kv.set(k, value);
      moved++;
    } else {
      kept++;
    }
    ls.removeItem(k);
  }
  return { moved, kept };
}

/* ── IndexedDB ─────────────────────────────────────────────────────────── */

const DB_NAME = "amalgative-redline";
const STORE = "sidecar";
/** File System Access handles for documents opened or saved natively — `browserFiles.ts`. */
export const HANDLE_STORE = "handles";
/* ⚠ Version 2 added HANDLE_STORE. The upgrade creates only what is missing, so a
   version-1 database keeps its sidecar entries. */
const DB_VERSION = 2;

let opened: Promise<IDBDatabase> | null = null;

function database(): Promise<IDBDatabase> {
  if (typeof indexedDB === "undefined") {
    // ⚠ Thrown, not faked with an in-memory map: a store that forgets on reload
    // would report every save as a success. The save-health banner shows this.
    return Promise.reject(new Error("This browser offers no IndexedDB, so markups cannot be kept between visits."));
  }
  opened ??= new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE);
      if (!db.objectStoreNames.contains(HANDLE_STORE)) db.createObjectStore(HANDLE_STORE);
    };
    req.onsuccess = () => {
      const db = req.result;
      /* ⚠⚠ Give way to a NEWER version in another tab. Without this, a tab still
         running the old build holds its connection open, and the new build's
         upgrade (v1 → v2 added HANDLE_STORE, 2026-09-14) waits for ever — every
         markup read and write in the new tab hangs with nothing on screen. */
      db.onversionchange = () => {
        db.close();
        opened = null;
      };
      resolve(db);
    };
    /* ⚠ …and if the other tab is an OLD build that does not give way, say so rather
       than hang: `onblocked` fires, and the open would otherwise never settle. */
    req.onblocked = () => {
      opened = null;
      reject(new Error("Redline is open in another tab running an older version. Close that tab, then reload this one."));
    };
    req.onerror = () => {
      opened = null; // let a later call try again rather than caching the failure
      reject(req.error ?? new Error("IndexedDB could not be opened"));
    };
  });
  return opened;
}

export function request<T>(
  mode: IDBTransactionMode,
  run: (s: IDBObjectStore) => IDBRequest,
  storeName: string = STORE,
): Promise<T> {
  return database().then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        const tx = db.transaction(storeName, mode);
        const req = run(tx.objectStore(storeName));
        // ⚠ Resolve on the TRANSACTION completing, not the request: a write is not
        // durable until `oncomplete`, and a quota error arrives on the transaction.
        tx.oncomplete = () => resolve(req.result as T);
        tx.onerror = () => reject(tx.error ?? req.error ?? new Error("IndexedDB write failed"));
        tx.onabort = () => reject(tx.error ?? new Error("IndexedDB transaction aborted"));
      }),
  );
}

export const indexedDbSidecar: SidecarKv = {
  async get(key) {
    const v = await request<unknown>("readonly", (s) => s.get(key));
    return typeof v === "string" ? v : null;
  },
  async set(key, value) {
    await request<unknown>("readwrite", (s) => s.put(value, key));
  },
};

let migrated: Promise<unknown> | null = null;

/**
 * The store, with any `localStorage` entries moved into it first — once per page.
 * ⚠ A failed migration does not block the store: the old entries stay put and are
 * retried on the next page load.
 */
export async function browserSidecar(): Promise<SidecarKv> {
  migrated ??= migrateSidecars(localStorage, indexedDbSidecar).catch((e) => {
    migrated = null;
    console.warn("amalgative: moving saved markups out of localStorage failed; will retry", e);
  });
  await migrated;
  return indexedDbSidecar;
}
