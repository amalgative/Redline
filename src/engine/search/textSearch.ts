import type { TextRun } from "../render/PdfRenderer";
import { docRegistry, sourceRendererFor } from "../documents/registry";
import { resolvePageEntry } from "../../state/pageModelStore";
import { sceneOf, useSceneStore } from "../../state/sceneStore";
import type { Markup } from "../scene/markup";
import { markupBounds } from "../scene/markup";
import { bus } from "../../ipc/bus";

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

/** A page's flat search text plus the mapping back to positioned runs. */
interface PageIndex {
  text: string;
  runs: TextRun[];
  /** `starts[i]` = offset of `runs[i].str` within `text`. */
  starts: number[];
}

const pageCache = new Map<string, PageIndex>();
const key = (docId: string, page: number) => `${docId}:${page}`;

let wired = false;
/** Drop cached page text when a document's page model changes (a logical page
 *  now resolves to a different source sheet) or the doc closes. */
function wireInvalidation(): void {
  if (wired) return;
  wired = true;
  bus.on("pages:changed", ({ docId }) => clearSearchIndex(docId));
}

/** Forget a document's cached page text (all of it when no id is given). */
export function clearSearchIndex(docId?: string): void {
  if (!docId) {
    pageCache.clear();
    return;
  }
  for (const k of [...pageCache.keys()]) if (k.startsWith(`${docId}:`)) pageCache.delete(k);
}

/**
 * Build (or read) a page's flat text + run offsets. Runs are joined with a
 * single space unless the join is already whitespace-separated, so a term never
 * silently fuses two runs ("SHEETA-01"), and every offset still maps back to a
 * run for highlighting.
 */
async function indexPage(docId: string, page: number): Promise<PageIndex | null> {
  wireInvalidation();
  const hit = pageCache.get(key(docId, page));
  if (hit) return hit;

  const rt = docRegistry.get(docId);
  if (!rt) return null;
  // Resolve the LOGICAL page through the page-order model, exactly as rendering
  // does — otherwise search would read the pre-reorder sheet.
  const entry = resolvePageEntry(docId, page);
  if (entry?.blank) {
    const empty: PageIndex = { text: "", runs: [], starts: [] };
    pageCache.set(key(docId, page), empty);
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

  let text = "";
  const starts: number[] = [];
  for (const r of runs) {
    if (text && !/\s$/.test(text) && !/^\s/.test(r.str)) text += " ";
    starts.push(text.length);
    text += r.str;
  }
  const idx: PageIndex = { text, runs, starts };
  pageCache.set(key(docId, page), idx);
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

const SNIPPET_PAD = 44;

/** A window of `text` around [start, end) with the match's span inside it. */
function makeSnippet(text: string, start: number, end: number) {
  const from = Math.max(0, start - SNIPPET_PAD);
  const to = Math.min(text.length, end + SNIPPET_PAD);
  const lead = from > 0 ? "…" : "";
  const tail = to < text.length ? "…" : "";
  const snippet = lead + text.slice(from, to).replace(/\s+/g, " ") + tail;
  // The whitespace collapse can shift offsets, so re-find the match inside the
  // (short) snippet rather than doing offset arithmetic on it.
  const raw = text.slice(start, end);
  const at = snippet.indexOf(raw, Math.max(0, start - from - 2));
  const s = at >= 0 ? at : lead.length;
  return { snippet, snippetStart: s, snippetEnd: s + raw.length };
}

/** The canonical rectangles a [start, end) span of a page's text occupies. */
function rectsForSpan(idx: PageIndex, start: number, end: number): SearchRect[] {
  const out: SearchRect[] = [];
  for (let i = 0; i < idx.runs.length; i++) {
    const run = idx.runs[i];
    const rs = idx.starts[i];
    const re = rs + run.str.length;
    if (re <= start || rs >= end) continue;
    // Portion of THIS run covered by the match, as character indices into it.
    const from = Math.max(0, start - rs);
    const to = Math.min(run.str.length, end - rs);
    const len = run.str.length || 1;
    // Runs carry no per-glyph metrics, so the span is interpolated across the
    // run's width. Exact for the common case (the whole run matches) and within
    // a glyph or two otherwise — plenty for a highlight.
    const x0 = run.x + (run.width * from) / len;
    const x1 = run.x + (run.width * to) / len;
    out.push({ minX: x0, minY: run.y, maxX: Math.max(x1, x0 + 1), maxY: run.y + run.height });
  }
  return out;
}

const unionRect = (rects: SearchRect[]): SearchRect =>
  rects.length
    ? {
        minX: Math.min(...rects.map((r) => r.minX)),
        minY: Math.min(...rects.map((r) => r.minY)),
        maxX: Math.max(...rects.map((r) => r.maxX)),
        maxY: Math.max(...rects.map((r) => r.maxY)),
      }
    : { minX: 0, minY: 0, maxX: 0, maxY: 0 };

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

/** Build a flat text + start-offset index from positioned `TextRun`s. */
function buildRunIndex(runs: TextRun[]): PageIndex {
  let text = "";
  const starts: number[] = [];
  for (const r of runs) {
    if (text && !/\s$/.test(text) && !/^\s/.test(r.str)) text += " ";
    starts.push(text.length);
    text += r.str;
  }
  return { text, runs, starts };
}

/** Match a compiled search regex against positioned text runs on a page. */
export function matchRunsForPage(
  docId: string,
  page: number,
  runs: TextRun[],
  re: RegExp,
): SearchHit[] {
  const idx = buildRunIndex(runs);
  if (!idx.text) return [];
  const hits: SearchHit[] = [];
  re.lastIndex = 0;
  for (let m = re.exec(idx.text); m; m = re.exec(idx.text)) {
    const start = m.index;
    const end = start + m[0].length;
    const rects = rectsForSpan(idx, start, end);
    hits.push({
      id: `${docId}:${page}:p${start}`,
      docId,
      page,
      source: "page",
      match: m[0],
      ...makeSnippet(idx.text, start, end),
      rects,
      bounds: unionRect(rects),
    });
    if (m[0].length === 0) re.lastIndex++;
  }
  return hits;
}

/** Search one page of one document. */
async function searchPage(
  docId: string,
  page: number,
  re: RegExp,
  opts: SearchOptions,
): Promise<SearchHit[]> {
  const hits: SearchHit[] = [];

  if (opts.searchPages) {
    const idx = await indexPage(docId, page);
    if (idx?.text) {
      re.lastIndex = 0;
      for (let m = re.exec(idx.text); m; m = re.exec(idx.text)) {
        const start = m.index;
        const end = start + m[0].length;
        const rects = rectsForSpan(idx, start, end);
        hits.push({
          id: `${docId}:${page}:p${start}`,
          docId,
          page,
          source: "page",
          match: m[0],
          ...makeSnippet(idx.text, start, end),
          rects,
          bounds: unionRect(rects),
        });
        if (m[0].length === 0) re.lastIndex++; // guard a zero-width match
      }
    }
  }

  if (opts.searchMarkups) {
    const scene = sceneOf(useSceneStore.getState(), docId);
    for (const m of scene.markups) {
      if (m.page !== page) continue;
      const text = markupText(m);
      if (!text) continue;
      re.lastIndex = 0;
      const found = re.exec(text);
      if (!found) continue;
      const start = found.index;
      const end = start + found[0].length;
      const b = markupBounds(m);
      hits.push({
        id: `${docId}:${page}:m${m.id}`,
        docId,
        page,
        source: "markup",
        markupId: m.id,
        match: found[0],
        ...makeSnippet(text, start, end),
        rects: [b],
        bounds: b,
      });
    }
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

/**
 * Run a search across `targets`, reporting hits page-by-page so the results list
 * fills in as it goes (§1337's progress behaviour). Yields to the event loop
 * between pages so a long search never freezes the UI, and stops early when
 * cancelled — a fresh query supersedes the one in flight.
 */
export function runSearch(
  /** A literal term (built into a regex via {@link searchRegex}) or a ready-made
   *  pattern. The pattern form is what lets a caller scan for a SHAPE of text
   *  rather than a term — Create Hyperlinks from URLs is the first — while
   *  reusing this runner's page index, rects, progress and cancellation. */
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
    for (const t of targets) {
      for (const page of t.pages) {
        if (cancelled) {
          cb.onDone(true);
          return;
        }
        const hits = await searchPage(t.docId, page, re, opts);
        if (cancelled) {
          cb.onDone(true);
          return;
        }
        if (hits.length) cb.onHits(hits);
        cb.onProgress(++done, total);
        // Breathe between pages; extraction is the slow part and it already
        // happens off the main thread inside pdf.js.
        await new Promise((r) => setTimeout(r, 0));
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
