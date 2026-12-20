import { matchIndexedPage, type PageIndex, type PageTextMatch } from "./textMatch";
import type { SearchWorkerPageInput, SearchWorkerResponse } from "./textSearch.worker";

let workerInstance: Worker | null = null;
let workerFailed = false;
let nextReqId = 1;
const inflight = new Map<number, (hits: PageTextMatch[]) => void>();
const localFallbackCache = new Map<string, PageIndex>();
const MAX_LOCAL_FALLBACK = 4096;
const cacheKey = (docId: string, page: number) => `${docId}:${page}`;

function storeLocalFallback(pages: readonly SearchWorkerPageInput[]): void {
  for (const p of pages) {
    const k = cacheKey(p.docId, p.page);
    if (localFallbackCache.has(k)) localFallbackCache.delete(k);
    localFallbackCache.set(k, p.index);
    while (localFallbackCache.size > MAX_LOCAL_FALLBACK) {
      const oldest = localFallbackCache.keys().next().value;
      if (oldest === undefined) break;
      localFallbackCache.delete(oldest);
    }
  }
}

function ensureWorker(): Worker | null {
  if (workerFailed || typeof Worker === "undefined") return null;
  if (workerInstance) return workerInstance;
  try {
    const w = new Worker(new URL("./textSearch.worker.ts", import.meta.url), { type: "module" });
    w.onmessage = (ev: MessageEvent<SearchWorkerResponse>) => {
      const resolve = inflight.get(ev.data.id);
      if (resolve) {
        inflight.delete(ev.data.id);
        resolve(ev.data.hits);
      }
    };
    w.onerror = () => {
      workerFailed = true;
      for (const resolve of inflight.values()) resolve([]);
      inflight.clear();
      workerInstance = null;
    };
    workerInstance = w;
    return w;
  } catch {
    workerFailed = true;
    return null;
  }
}

function matchSynchronously(
  pages: readonly { docId: string; page: number; index: PageIndex }[],
  pattern: string,
  flags: string,
): PageTextMatch[] {
  let re: RegExp;
  try {
    re = new RegExp(pattern, flags);
  } catch {
    return [];
  }
  const out: PageTextMatch[] = [];
  for (const p of pages) {
    out.push(...matchIndexedPage(p.docId, p.page, p.index, re));
  }
  return out;
}

/**
 * Execute regex matching across a batch of indexed pages on the dedicated search Web Worker
 * when available, falling back seamlessly to main-thread / Node execution in tests.
 */
export async function matchPagesBatchAsync(
  pages: readonly SearchWorkerPageInput[],
  pattern: string,
  flags: string,
): Promise<PageTextMatch[]> {
  if (pages.length === 0) return [];
  const w = ensureWorker();
  if (!w) {
    return matchSynchronously(pages, pattern, flags);
  }
  const id = nextReqId++;
  return new Promise<PageTextMatch[]>((resolve) => {
    inflight.set(id, resolve);
    try {
      w.postMessage({ kind: "batch", id, pattern, flags, pages });
    } catch {
      inflight.delete(id);
      workerFailed = true;
      resolve(matchSynchronously(pages, pattern, flags));
    }
  });
}

/** Store indexed pages inside the persistent search Web Worker cache (and fallback map). */
export async function cachePagesInSearchWorker(
  pages: readonly SearchWorkerPageInput[],
): Promise<void> {
  if (pages.length === 0) return;
  storeLocalFallback(pages);
  const w = ensureWorker();
  if (!w) return;
  const id = nextReqId++;
  return new Promise<void>((resolve) => {
    inflight.set(id, () => resolve());
    try {
      w.postMessage({ kind: "cachePages", id, pages });
    } catch {
      inflight.delete(id);
      workerFailed = true;
      resolve();
    }
  });
}

/** Match a regex directly against pages already cached inside the search worker. */
export async function matchCachedPagesAsync(
  docId: string,
  pages: readonly number[],
  pattern: string,
  flags: string,
): Promise<PageTextMatch[]> {
  if (pages.length === 0) return [];
  const w = ensureWorker();
  if (!w) {
    const batch: SearchWorkerPageInput[] = [];
    for (const page of pages) {
      const idx = localFallbackCache.get(cacheKey(docId, page));
      if (idx) batch.push({ docId, page, index: idx });
    }
    return matchSynchronously(batch, pattern, flags);
  }
  const id = nextReqId++;
  return new Promise<PageTextMatch[]>((resolve) => {
    inflight.set(id, resolve);
    try {
      w.postMessage({ kind: "matchCached", id, docId, pages: [...pages], pattern, flags });
    } catch {
      inflight.delete(id);
      workerFailed = true;
      const batch: SearchWorkerPageInput[] = [];
      for (const page of pages) {
        const idx = localFallbackCache.get(cacheKey(docId, page));
        if (idx) batch.push({ docId, page, index: idx });
      }
      resolve(matchSynchronously(batch, pattern, flags));
    }
  });
}

/** Evict one document's cached page indexes (or the entire cache) from the search worker. */
export function evictDocFromSearchWorker(docId?: string): void {
  if (!docId) {
    localFallbackCache.clear();
  } else {
    const prefix = `${docId}:`;
    for (const k of [...localFallbackCache.keys()]) {
      if (k.startsWith(prefix)) localFallbackCache.delete(k);
    }
  }
  const w = workerInstance;
  if (!w || workerFailed) return;
  const id = nextReqId++;
  inflight.set(id, () => {});
  try {
    w.postMessage({ kind: "evictDoc", id, docId });
  } catch {
    inflight.delete(id);
    workerFailed = true;
  }
}
