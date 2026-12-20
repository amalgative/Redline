import type { TextRun } from "../render/PdfRenderer";
import { docRegistry, sourceRendererFor } from "../documents/registry";
import { resolvePageEntry } from "../../state/pageModelStore";
import { sceneOf, useSceneStore } from "../../state/sceneStore";
import type { Markup } from "../scene/markup";
import { markupBounds } from "../scene/markup";
import { bus } from "../../ipc/bus";
import {
  buildRunIndex,
  makeMatchSnippet,
  matchIndexedPage,
  type PageIndex,
} from "./textMatch";
import {
  cachePagesInSearchWorker,
  evictDocFromSearchWorker,
  matchCachedPagesAsync,
  matchPagesBatchAsync,
} from "./textSearchWorker";

/**
 * Text search (Feature_list.md §1311-1375).
 *
 * The index is built lazily per page from POSITIONED text runs
 * (`renderer.getPageTextRuns`), not from the flat page string, so every hit
 * carries the rectangles it occupies on the sheet and can be highlighted and
 * jumped to. A page's runs are cached by the renderer; the flat string + the
 * offset table built on top of them are cached here and dropped when the page
 * MODEL changes (a logical page can then resolve to a different sheet).
 *
 * Only TEXT search lives here. Visual search (CV pattern matching, §1376-1400)
 * is a separate effort and is deliberately not started.
 */

export interface SearchRect {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export interface SearchOptions {
  /** Search the PDF's own text content (§1352). */
  searchPages: boolean;
  /** Search text carried by markups — labels, notes, callouts, subjects (§1356).
   *  These live outside the content layer, so they can't be replaced. */
  searchMarkups: boolean;
  /** Match the exact case typed (§1357). */
  caseSensitive: boolean;
  /** Only whole words (§1358). */
  wholeWords: boolean;
  /** Treat query as a regular expression rather than a literal string. */
  regex?: boolean;
}

export const DEFAULT_SEARCH_OPTIONS: SearchOptions = {
  searchPages: true,
  searchMarkups: true,
  caseSensitive: false,
  wholeWords: false,
  regex: false,
};

export interface SearchHit {
  /** Stable identity for React keys + "which hit is active". */
  id: string;
  docId: string;
  /** 0-based LOGICAL page index. */
  page: number;
  /** Where the hit came from: the PDF content layer, or a markup's text. */
  source: "page" | "markup";
  /** The markup carrying the hit (source === "markup"). */
  markupId?: string;
  /** The matched text, exactly as it appears. */
  match: string;
  /** A short window of surrounding text for the results list. */
  snippet: string;
  /** The match's span within `snippet`, for highlighting the term there (§1360). */
  snippetStart: number;
  snippetEnd: number;
  /** Canonical rectangles the match occupies (one per run it straddles). Empty
   *  only if geometry was unavailable. */
  rects: SearchRect[];
  /** Bounding rect of `rects` — what the viewport reveals. */
  bounds: SearchRect;
}

const MAX_SEARCH_PAGE_CACHE = 4096;
const pageCache = new Map<string, PageIndex>();
const workerCachedKeys = new Set<string>();
const key = (docId: string, page: number) => `${docId}:${page}`;

function cacheIndexedPage(cacheKey: string, idx: PageIndex): void {
  if (pageCache.has(cacheKey)) pageCache.delete(cacheKey);
  pageCache.set(cacheKey, idx);
  while (pageCache.size > MAX_SEARCH_PAGE_CACHE) {
    const oldest = pageCache.keys().next().value;
    if (oldest === undefined) break;
    pageCache.delete(oldest);
    workerCachedKeys.delete(oldest);
  }
}

let wired = false;
/** Drop cached page text when a document's page model changes (a logical page
 *  now resolves to a different source sheet) or the doc closes. */
function wireInvalidation(): void {
  if (wired) return;
  wired = true;
  bus.on("pages:changed", ({ docId }) => clearSearchIndex(docId));
}

/** Return true if a page is already warm in both main-thread and worker caches. */
export function isPagePreindexed(docId: string, page: number): boolean {
  const k = key(docId, page);
  return workerCachedKeys.has(k) && pageCache.has(k);
}

/** Lazily index a single page and push it into the persistent search worker cache. */
export async function preindexPageForSearch(docId: string, page: number): Promise<boolean> {
  const k = key(docId, page);
  if (workerCachedKeys.has(k) && pageCache.has(k)) return false;
  const idx = await indexPage(docId, page);
  if (!idx) return false;
  if (idx.text) {
    await cachePagesInSearchWorker([{ docId, page, index: idx }]);
  }
  workerCachedKeys.add(k);
  return true;
}

/** Forget a document's cached page text (all of it when no id is given). */
export function clearSearchIndex(docId?: string): void {
  if (!docId) {
    pageCache.clear();
    workerCachedKeys.clear();
    evictDocFromSearchWorker();
    return;
  }
  for (const k of [...pageCache.keys()]) if (k.startsWith(`${docId}:`)) pageCache.delete(k);
  for (const k of [...workerCachedKeys]) if (k.startsWith(`${docId}:`)) workerCachedKeys.delete(k);
  evictDocFromSearchWorker(docId);
}

/**
 * Build (or read) a page's flat text + run offsets. Runs are joined with a
 * single space unless the join is already whitespace-separated, so a term never
 * silently fuses two runs ("SHEETA-01"), and every offset still maps back to a
 * run for highlighting.
 */
async function indexPage(docId: string, page: number): Promise<PageIndex | null> {
  wireInvalidation();
  const k = key(docId, page);
  const hit = pageCache.get(k);
  if (hit) {
    pageCache.delete(k);
    pageCache.set(k, hit);
    return hit;
  }

  const rt = docRegistry.get(docId);
  if (!rt) return null;
  // Resolve the LOGICAL page through the page-order model, exactly as rendering
  // does — otherwise search would read the pre-reorder sheet.
  const entry = resolvePageEntry(docId, page);
  if (entry?.blank) {
    const empty: PageIndex = { text: "", runs: [], starts: [] };
    cacheIndexedPage(k, empty);
    return empty;
  }
  const renderer = (entry && sourceRendererFor(rt, entry)) || rt.renderer;
  let runs: TextRun[];
  try {
    runs = await renderer.getPageTextRuns(entry?.sourceIndex ?? page);
  } catch {
    // A malformed content stream must not break the whole search.
    runs = [];
  }

  const idx = buildRunIndex(runs);
  cacheIndexedPage(k, idx);
  return idx;
}

/** Escape a user string for use as a literal inside a RegExp. */
const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The matcher for a query + options. Whole-words uses lookarounds rather than
 *  `\b` so a term with punctuation ("A-01") still anchors correctly. */
export function searchRegex(query: string, opts: SearchOptions): RegExp | null {
  const q = query.trim();
  if (!q) return null;
  const body = opts.regex ? q : escapeRe(q);
  const pattern = opts.wholeWords ? `(?<![\\p{L}\\p{N}_])(?:${body})(?![\\p{L}\\p{N}_])` : body;
  try {
    return new RegExp(pattern, opts.caseSensitive ? "gu" : "giu");
  } catch {
    return null;
  }
}

const nowMs = (): number =>
  typeof performance !== "undefined" ? performance.now() : Date.now();

/** Every piece of user-visible text a markup carries (§1356). */
function markupText(m: Markup): string {
  const parts: string[] = [];
  const any = m as Markup & { content?: string; label?: string; labelComment?: string };
  if (typeof any.content === "string") parts.push(any.content);
  if (typeof any.label === "string") parts.push(any.label);
  if (typeof any.labelComment === "string") parts.push(any.labelComment);
  if (m.subject) parts.push(m.subject);
  if (m.comments) parts.push(m.comments);
  return parts.filter(Boolean).join(" · ");
}

/** Match a compiled search regex against positioned text runs on a page. */
export function matchRunsForPage(
  docId: string,
  page: number,
  runs: TextRun[],
  re: RegExp,
): SearchHit[] {
  const idx = buildRunIndex(runs);
  return matchIndexedPage(docId, page, idx, re);
}

/** Match `re` against all markups (or a single page's markups) for one document. */
export function matchMarkups(
  docId: string,
  markups: readonly Markup[],
  re: RegExp,
  pageFilter?: number,
): SearchHit[] {
  const hits: SearchHit[] = [];
  for (const m of markups) {
    if (pageFilter !== undefined && m.page !== pageFilter) continue;
    const text = markupText(m);
    if (!text) continue;
    re.lastIndex = 0;
    const found = re.exec(text);
    if (!found) continue;
    const start = found.index;
    const end = start + found[0].length;
    const b = markupBounds(m);
    hits.push({
      id: `${docId}:${m.page}:m${m.id}`,
      docId,
      page: m.page,
      source: "markup",
      markupId: m.id,
      match: found[0],
      ...makeMatchSnippet(text, start, end),
      rects: [b],
      bounds: b,
    });
  }
  return hits;
}

/** A cancellable in-flight search. */
export interface SearchRun {
  cancel: () => void;
}

export interface SearchTarget {
  docId: string;
  /** Logical page indices to scan, in order. */
  pages: number[];
}

const SEARCH_BATCH_SIZE = 16;

/**
 * Run a search across `targets`, reporting hits incrementally so large bid sets
 * (500–2,000+ sheets) stream results without blocking the UI thread. Offloads
 * indexed regex matching in batches to the search Worker and yields via
 * 16 ms time-slicing instead of per-page timers.
 */
export function runSearch(
  query: string | RegExp,
  opts: SearchOptions,
  targets: SearchTarget[],
  cb: {
    onHits: (hits: SearchHit[]) => void;
    onProgress: (done: number, total: number) => void;
    onDone: (cancelled: boolean) => void;
  },
): SearchRun {
  const re = typeof query === "string" ? searchRegex(query, opts) : query;
  let cancelled = false;
  const total = targets.reduce((n, t) => n + t.pages.length, 0);

  void (async () => {
    if (!re) {
      cb.onDone(false);
      return;
    }
    let done = 0;
    let lastYield = nowMs();
    const pageBatch: { docId: string; page: number; index: PageIndex }[] = [];
    const cachedBatchByDoc = new Map<string, number[]>();
    const markupHitsBatch: SearchHit[] = [];

    const flushBatch = async (): Promise<boolean> => {
      if (cancelled) return false;
      const pageHits: SearchHit[] = [];
      if (cachedBatchByDoc.size > 0) {
        for (const [docId, pages] of cachedBatchByDoc.entries()) {
          if (cancelled) return false;
          const hits = await matchCachedPagesAsync(docId, pages, re.source, re.flags);
          pageHits.push(...hits);
        }
        cachedBatchByDoc.clear();
      }
      if (pageBatch.length > 0) {
        const toCache = [...pageBatch];
        await cachePagesInSearchWorker(toCache);
        for (const p of toCache) workerCachedKeys.add(key(p.docId, p.page));
        const hits = await matchPagesBatchAsync(pageBatch, re.source, re.flags);
        pageHits.push(...hits);
        pageBatch.length = 0;
      }
      if (cancelled) return false;
      if (markupHitsBatch.length > 0) {
        pageHits.push(...markupHitsBatch);
        markupHitsBatch.length = 0;
      }
      if (pageHits.length) cb.onHits(pageHits);
      cb.onProgress(done, total);
      if (nowMs() - lastYield >= 16) {
        await new Promise((r) => setTimeout(r, 0));
        lastYield = nowMs();
      }
      return !cancelled;
    };

    for (const t of targets) {
      const scene = opts.searchMarkups ? sceneOf(useSceneStore.getState(), t.docId) : null;
      for (const page of t.pages) {
        if (cancelled) {
          cb.onDone(true);
          return;
        }
        if (opts.searchPages) {
          const k = key(t.docId, page);
          if (workerCachedKeys.has(k) && pageCache.has(k)) {
            const list = cachedBatchByDoc.get(t.docId) ?? [];
            list.push(page);
            cachedBatchByDoc.set(t.docId, list);
          } else {
            const idx = await indexPage(t.docId, page);
            if (cancelled) {
              cb.onDone(true);
              return;
            }
            if (idx?.text) {
              pageBatch.push({ docId: t.docId, page, index: idx });
            }
          }
        }
        if (scene) {
          markupHitsBatch.push(...matchMarkups(t.docId, scene.markups, re, page));
        }
        done++;
        const pendingPages = pageBatch.length + [...cachedBatchByDoc.values()].reduce((s, a) => s + a.length, 0);
        if (pendingPages >= SEARCH_BATCH_SIZE || nowMs() - lastYield >= 16) {
          const ok = await flushBatch();
          if (!ok) {
            cb.onDone(true);
            return;
          }
        }
      }
    }

    if (pageBatch.length > 0 || cachedBatchByDoc.size > 0 || markupHitsBatch.length > 0 || done === total) {
      const ok = await flushBatch();
      if (!ok) {
        cb.onDone(true);
        return;
      }
    }
    cb.onDone(false);
  })();

  return {
    cancel: () => {
      cancelled = true;
    },
  };
}
