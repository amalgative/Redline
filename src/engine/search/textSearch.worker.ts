import { matchIndexedPage, type PageIndex, type PageTextMatch } from "./textMatch";

export interface SearchWorkerPageInput {
  docId: string;
  page: number;
  index: PageIndex;
}

export type SearchWorkerRequest =
  | {
      kind?: "batch";
      id: number;
      pattern: string;
      flags: string;
      pages: SearchWorkerPageInput[];
    }
  | {
      kind: "cachePages";
      id: number;
      pages: SearchWorkerPageInput[];
    }
  | {
      kind: "matchCached";
      id: number;
      docId: string;
      pages: number[];
      pattern: string;
      flags: string;
    }
  | {
      kind: "evictDoc";
      id: number;
      docId?: string;
    };

export interface SearchWorkerResponse {
  id: number;
  hits: PageTextMatch[];
}

const cachedPages = new Map<string, PageIndex>();
const MAX_WORKER_CACHE = 4096;
const pageKey = (docId: string, page: number) => `${docId}:${page}`;

const scope = globalThis as unknown as {
  onmessage?: ((ev: MessageEvent<SearchWorkerRequest>) => void) | null;
  postMessage?: (data: SearchWorkerResponse) => void;
};

scope.onmessage = (ev: MessageEvent<SearchWorkerRequest>) => {
  const req = ev.data;
  if (req.kind === "cachePages") {
    for (const p of req.pages) {
      const k = pageKey(p.docId, p.page);
      if (cachedPages.has(k)) cachedPages.delete(k);
      cachedPages.set(k, p.index);
      while (cachedPages.size > MAX_WORKER_CACHE) {
        const oldest = cachedPages.keys().next().value;
        if (oldest === undefined) break;
        cachedPages.delete(oldest);
      }
    }
    scope.postMessage?.({ id: req.id, hits: [] });
    return;
  }
  if (req.kind === "evictDoc") {
    if (!req.docId) cachedPages.clear();
    else {
      const prefix = `${req.docId}:`;
      for (const k of [...cachedPages.keys()]) {
        if (k.startsWith(prefix)) cachedPages.delete(k);
      }
    }
    scope.postMessage?.({ id: req.id, hits: [] });
    return;
  }
  if (req.kind === "matchCached") {
    const hits: PageTextMatch[] = [];
    try {
      const re = new RegExp(req.pattern, req.flags);
      for (const page of req.pages) {
        const idx = cachedPages.get(pageKey(req.docId, page));
        if (!idx) continue;
        hits.push(...matchIndexedPage(req.docId, page, idx, re));
      }
    } catch {
      // Malformed pattern returns empty matches cleanly.
    }
    scope.postMessage?.({ id: req.id, hits });
    return;
  }
  const { id, pattern, flags, pages } = req;
  const hits: PageTextMatch[] = [];
  try {
    const re = new RegExp(pattern, flags);
    for (const p of pages) {
      hits.push(...matchIndexedPage(p.docId, p.page, p.index, re));
    }
  } catch {
    // Malformed pattern returns empty matches cleanly.
  }
  scope.postMessage?.({ id, hits });
};
