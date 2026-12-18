import { matchIndexedPage, type PageIndex, type PageTextMatch } from "./textMatch";

export interface SearchWorkerPageInput {
  docId: string;
  page: number;
  index: PageIndex;
}

export interface SearchWorkerRequest {
  id: number;
  pattern: string;
  flags: string;
  pages: SearchWorkerPageInput[];
}

export interface SearchWorkerResponse {
  id: number;
  hits: PageTextMatch[];
}

const scope = globalThis as unknown as {
  onmessage?: ((ev: MessageEvent<SearchWorkerRequest>) => void) | null;
  postMessage?: (data: SearchWorkerResponse) => void;
};

scope.onmessage = (ev: MessageEvent<SearchWorkerRequest>) => {
  const { id, pattern, flags, pages } = ev.data;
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
