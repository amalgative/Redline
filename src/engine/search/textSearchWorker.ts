import { matchIndexedPage, type PageIndex, type PageTextMatch } from "./textMatch";
import type { SearchWorkerPageInput, SearchWorkerResponse } from "./textSearch.worker";

let workerInstance: Worker | null = null;
let workerFailed = false;
let nextReqId = 1;
const inflight = new Map<number, (hits: PageTextMatch[]) => void>();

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
      w.postMessage({ id, pattern, flags, pages });
    } catch {
      inflight.delete(id);
      workerFailed = true;
      resolve(matchSynchronously(pages, pattern, flags));
    }
  });
}
