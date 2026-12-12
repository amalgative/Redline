import type { SearchTarget } from "./textSearch";

/**
 * Which pages a search scope covers (§1330) — the pure half of what the Search
 * panel used to compute inline.
 *
 * ⚠ **Extracted so the conductor and the panel cannot disagree.** This lived in
 * a `useMemo` inside `SearchPanel.tsx`, which meant `search.text` on the
 * conductor had no way to reach it and would have had to reimplement "what does
 * Current Set mean". Two implementations of a scope rule is how "the AI searched
 * fewer pages than the panel did" becomes a bug nobody can reproduce — and it
 * would have been silent, since both would return hits.
 *
 * Everything here is plain data: no stores, no React, no pdf.js. The caller
 * supplies the state.
 */

/** @see SearchScope in `state/searchStore` — kept structural to avoid a cycle. */
export type ScopeName = "document" | "page" | "openDocs" | "set" | "recents" | "folder";

/** The open documents a scope can draw on. */
export interface ScopeDoc {
  id: string;
  pageCount: number;
  /** 0-based. */
  currentPage: number;
}

/** One entry of the open Set: a page of a file, which may not be open. */
export interface ScopeSetEntry {
  /** ⚠ `null` when the Set references a file that is not currently open —
   *  which is the shape `SetEntry` actually uses. `undefined` is accepted too
   *  so a caller building these by hand cannot trip on the difference. */
  docId?: string | null;
  pageIndex: number;
}

export interface ScopeContext {
  documents: ScopeDoc[];
  activeDocId: string | null;
  setEntries: ScopeSetEntry[];
}

const range = (n: number): number[] => Array.from({ length: Math.max(0, n) }, (_, i) => i);

/**
 * The pages `scope` covers, per document, in page order.
 *
 * Returns `[]` when nothing is searchable — no active document, or a Set scope
 * whose entries are all unopened files. ⚠ An empty result is a legitimate
 * answer meaning "nowhere to look", and a caller must tell that apart from
 * "looked everywhere and found nothing": the two are the same hit count and
 * very different facts.
 */
export function searchTargetsForScope(scope: ScopeName, ctx: ScopeContext): SearchTarget[] {
  const activeDoc = ctx.documents.find((d) => d.id === ctx.activeDocId);
  if (!activeDoc) return [];
  switch (scope) {
    case "page":
      return [{ docId: activeDoc.id, pages: [activeDoc.currentPage] }];
    case "openDocs":
      return ctx.documents.map((d) => ({ docId: d.id, pages: range(d.pageCount) }));
    case "set": {
      // §1306 Search Set — every document in the open Set, but only the pages
      // the Set actually includes, and only those whose document is open (a Set
      // references files, so some may not be loaded).
      const byDoc = new Map<string, number[]>();
      for (const e of ctx.setEntries) {
        if (!e.docId) continue;
        const list = byDoc.get(e.docId);
        if (list) list.push(e.pageIndex);
        else byDoc.set(e.docId, [e.pageIndex]);
      }
      return [...byDoc].map(([docId, pages]) => ({
        docId,
        pages: [...new Set(pages)].sort((a, b) => a - b),
      }));
    }
    // `recents` and `folder` are deferred (they need a background index of
    // unopened files — SEARCH_SCOPE_DEFERRED); they fall back to the whole
    // active document rather than silently searching nothing.
    default:
      return [{ docId: activeDoc.id, pages: range(activeDoc.pageCount) }];
  }
}

/** Total pages a target list will visit — the denominator for progress. */
export function countScopePages(targets: SearchTarget[]): number {
  return targets.reduce((n, t) => n + t.pages.length, 0);
}
