import { sha256Hex } from "../../ipc/huddleClient";

/**
 * Huddle documents kept ACROSS RESTARTS — the disk half of `localCopy.ts`'s held copies.
 *
 * Owner, 2026-10-03: a disk cache, in the web build as well — closing `localCopy.ts`'s stated
 * gap ("nothing is kept across a restart"), capped, clearable from Settings, in the desktop
 * app AND the browser build.
 *
 * ## ⚠ Where it lives: IndexedDB, in both builds — on purpose
 *
 * The desktop app's webview keeps IndexedDB on disk in the app's own data folder, so ONE
 * store serves both builds. The alternative — files in the OS cache folder — needs a cache-dir
 * command and a delete command this build does not have, i.e. Rust on every host for the same
 * behaviour. Its own database (`amalgative-huddle-copies`), never a store inside the sidecar's:
 * adding a store there means a version bump, and `browserSidecar.ts` records what a stuck
 * upgrade does to every markup read in another tab.
 *
 * ## ⛔⛔ The server still decides — and a copy read from disk is RE-HASHED first
 *
 * `localCopy.ts`'s rule holds unchanged: a copy is only OFFERED by its hash, and used only on
 * the server's `304`. But a held copy in memory is the bytes that were hashed; one read back
 * from disk is not — storage can truncate or corrupt it. If it were offered under its KEY, the
 * server would confirm the key and the damaged bytes would open as the Huddle's document. So
 * {@link DiskCopies.get} hashes what it read and drops an entry that no longer matches.
 *
 * ## ⚠ Best effort, never in the way
 *
 * Every read and write swallows its own failure (quota, a private window, a browser with no
 * IndexedDB): a cache that cannot keep a copy costs one download, while one that throws would
 * fail opening a Huddle document over a convenience. Only {@link DiskCopies.clear} reports,
 * because the person pressed a button and is owed the answer.
 */

/** What is recorded about a kept copy, beside its bytes. */
export interface CopyMeta {
  sha256: string;
  bytes: number;
  /** Last opened or stored (ms) — the eviction order. */
  used: number;
}

/** Where copies are kept. IndexedDB in the app; a Map in tests (`engine/testing/memoryCopyBackend.ts`). */
export interface CopyBackend {
  list(): Promise<CopyMeta[]>;
  read(sha256: string): Promise<Uint8Array | undefined>;
  /** ⚠ May throw — a quota error is how a full disk answers. */
  write(meta: CopyMeta, pdf: Uint8Array): Promise<void>;
  touch(sha256: string, used: number): Promise<void>;
  remove(sha256s: readonly string[]): Promise<void>;
  clear(): Promise<void>;
}

/** 1 GB — the cap the owner was offered. A few dozen full drawing sets. */
export const DISK_BUDGET_BYTES = 1024 * 1024 * 1024;

export class DiskCopies {
  constructor(
    private backend: CopyBackend | null,
    private readonly maxBytes: number,
    private readonly sha256Of: (bytes: Uint8Array) => Promise<string>,
    private readonly now: () => number = Date.now,
  ) {}

  /** Swap the backend — the app installs IndexedDB once it knows it has one; tests a Map. */
  useBackend(b: CopyBackend | null): void {
    this.backend = b;
  }

  /** The copy with this hash, verified, or undefined. Never throws. */
  async get(sha256: string): Promise<Uint8Array | undefined> {
    const b = this.backend;
    if (!b) return undefined;
    try {
      const pdf = await b.read(sha256);
      if (!pdf) return undefined;
      if ((await this.sha256Of(pdf)) !== sha256) {
        // ⛔ Damaged on disk: never offered, and removed so it is not re-read every time.
        await b.remove([sha256]).catch(() => undefined);
        return undefined;
      }
      await b.touch(sha256, this.now()).catch(() => undefined);
      return pdf;
    } catch {
      return undefined;
    }
  }

  /**
   * Keep a copy, then drop the least recently used until the total fits. Returns whether it
   * was kept. Never throws.
   * ⚠ A copy bigger than the whole budget is not kept at all — `HeldCopies`' rule, for the
   * same reason: evicting everything to hold one the next put evicts.
   */
  async put(sha256: string, pdf: Uint8Array): Promise<boolean> {
    const b = this.backend;
    if (!b || pdf.byteLength > this.maxBytes || !/^[0-9a-f]{64}$/.test(sha256)) return false;
    try {
      const metas = await b.list();
      const already = metas.find((m) => m.sha256 === sha256);
      if (already) {
        await b.touch(sha256, this.now());
        return true;
      }
      // Make room BEFORE writing, so the write is not the thing a full quota refuses.
      const doomed = evictionFor(metas, pdf.byteLength, this.maxBytes);
      if (doomed.length) await b.remove(doomed);
      await b.write({ sha256, bytes: pdf.byteLength, used: this.now() }, pdf);
      return true;
    } catch {
      return false;
    }
  }

  /** How much is kept. Zeros when nothing can be (no backend, or it fails). */
  async usage(): Promise<{ count: number; bytes: number }> {
    try {
      const metas = this.backend ? await this.backend.list() : [];
      return { count: metas.length, bytes: metas.reduce((s, m) => s + m.bytes, 0) };
    } catch {
      return { count: 0, bytes: 0 };
    }
  }

  /** Forget every kept copy. ⚠ Throws — Settings shows the person whether it worked. */
  async clear(): Promise<void> {
    if (this.backend) await this.backend.clear();
  }
}

/**
 * Which kept copies to remove so `incoming` more bytes fit in `max` — least recently used
 * first, and no more than needed.
 */
export function evictionFor(metas: readonly CopyMeta[], incoming: number, max: number): string[] {
  let total = metas.reduce((s, m) => s + m.bytes, 0) + incoming;
  const out: string[] = [];
  for (const m of [...metas].sort((a, b) => a.used - b.used)) {
    if (total <= max) break;
    out.push(m.sha256);
    total -= m.bytes;
  }
  return out;
}

// ── IndexedDB ────────────────────────────────────────────────────────────────

const DB_NAME = "amalgative-huddle-copies";
const DB_VERSION = 1;
const PDF = "pdf";
const META = "meta";

/**
 * The IndexedDB backend, or null where there is no IndexedDB (Node, some private windows).
 * ⚠ The PDF and its record are written in ONE transaction over both stores, so a quota error
 * leaves neither — never a record whose bytes are missing, which would read as a corrupt copy.
 */
export function indexedDbCopies(): CopyBackend | null {
  if (typeof indexedDB === "undefined") return null;
  let opened: Promise<IDBDatabase> | null = null;
  const db = () =>
    (opened ??= new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const d = req.result;
        if (!d.objectStoreNames.contains(PDF)) d.createObjectStore(PDF);
        if (!d.objectStoreNames.contains(META)) d.createObjectStore(META);
      };
      req.onsuccess = () => {
        const d = req.result;
        // `browserSidecar.ts`'s lesson: give way to a newer version in another tab.
        d.onversionchange = () => {
          d.close();
          opened = null;
        };
        resolve(d);
      };
      req.onblocked = () => {
        opened = null;
        reject(new Error("The Huddle copy store is held by an older version in another tab."));
      };
      req.onerror = () => {
        opened = null;
        reject(req.error ?? new Error("IndexedDB could not be opened"));
      };
    }));
  /** Run against the stores; resolve when the TRANSACTION completes (that is when it is durable). */
  const tx = <T>(mode: IDBTransactionMode, run: (pdf: IDBObjectStore, meta: IDBObjectStore) => IDBRequest | void) =>
    db().then(
      (d) =>
        new Promise<T>((resolve, reject) => {
          const t = d.transaction([PDF, META], mode);
          const req = run(t.objectStore(PDF), t.objectStore(META));
          t.oncomplete = () => resolve((req ? req.result : undefined) as T);
          t.onerror = () => reject(t.error ?? new Error("IndexedDB failed"));
          t.onabort = () => reject(t.error ?? new Error("IndexedDB transaction aborted"));
        }),
    );
  return {
    list: () => tx<unknown[]>("readonly", (_p, m) => m.getAll()).then((rows) => (rows ?? []).filter(isMeta)),
    read: (sha) =>
      tx<unknown>("readonly", (p) => p.get(sha)).then((v) =>
        v instanceof ArrayBuffer ? new Uint8Array(v) : v instanceof Uint8Array ? v : undefined,
      ),
    write: (meta, pdf) =>
      tx<void>("readwrite", (p, m) => {
        // ⚠ An ARRAYBUFFER of exactly the PDF: a Uint8Array view onto a larger buffer would
        // store the whole buffer, and older WebKit refused Blobs in IndexedDB outright.
        p.put(pdf.slice().buffer, meta.sha256);
        m.put(meta, meta.sha256);
      }),
    touch: (sha, used) =>
      tx<void>("readwrite", (_p, m) => {
        const r = m.get(sha);
        r.onsuccess = () => {
          if (isMeta(r.result)) m.put({ ...r.result, used }, sha);
        };
      }),
    remove: (shas) =>
      tx<void>("readwrite", (p, m) => {
        for (const s of shas) {
          p.delete(s);
          m.delete(s);
        }
      }),
    clear: () =>
      tx<void>("readwrite", (p, m) => {
        p.clear();
        m.clear();
      }),
  };
}

function isMeta(v: unknown): v is CopyMeta {
  const m = v as CopyMeta;
  return !!m && typeof m.sha256 === "string" && Number.isFinite(m.bytes) && Number.isFinite(m.used);
}

/**
 * This app's kept copies — IndexedDB where there is one. In Node there is none, so every call
 * is a quiet no-op unless a test installs a backend with `useBackend`.
 * ⚠ Verified with `huddleClient`'s hash: the one the server's `pdfHash` and `ETag` are.
 */
export const diskCopies = new DiskCopies(indexedDbCopies(), DISK_BUDGET_BYTES, sha256Hex);
