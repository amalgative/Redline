import type { TextRun } from "../render/PdfRenderer";

export interface MatchRect {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export interface PageTextMatch {
  id: string;
  docId: string;
  page: number;
  source: "page" | "markup";
  markupId?: string;
  match: string;
  snippet: string;
  snippetStart: number;
  snippetEnd: number;
  rects: MatchRect[];
  bounds: MatchRect;
}

/** A page's flat search text plus the mapping back to positioned runs. */
export interface PageIndex {
  text: string;
  runs: TextRun[];
  /** `starts[i]` = offset of `runs[i].str` within `text`. */
  starts: number[];
}

const SNIPPET_PAD = 44;

/** Build a flat text + start-offset index from positioned `TextRun`s. */
export function buildRunIndex(runs: TextRun[]): PageIndex {
  let text = "";
  const starts: number[] = [];
  for (const r of runs) {
    if (text && !/\s$/.test(text) && !/^\s/.test(r.str)) text += " ";
    starts.push(text.length);
    text += r.str;
  }
  return { text, runs, starts };
}

/** A window of `text` around [start, end) with the match's span inside it. */
export function makeMatchSnippet(text: string, start: number, end: number) {
  const from = Math.max(0, start - SNIPPET_PAD);
  const to = Math.min(text.length, end + SNIPPET_PAD);
  const lead = from > 0 ? "…" : "";
  const tail = to < text.length ? "…" : "";
  const snippet = lead + text.slice(from, to).replace(/\s+/g, " ") + tail;
  const raw = text.slice(start, end);
  const at = snippet.indexOf(raw, Math.max(0, start - from - 2));
  const s = at >= 0 ? at : lead.length;
  return { snippet, snippetStart: s, snippetEnd: s + raw.length };
}

/** The canonical rectangles a [start, end) span of a page's text occupies, via binary search over `starts`. */
function rectsForSpan(idx: PageIndex, start: number, end: number): MatchRect[] {
  const out: MatchRect[] = [];
  const { runs, starts } = idx;
  let lo = 0;
  let hi = runs.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (starts[mid]! + runs[mid]!.str.length <= start) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  for (let i = lo; i < runs.length; i++) {
    const rs = starts[i]!;
    if (rs >= end) break;
    const run = runs[i]!;
    const re = rs + run.str.length;
    if (re <= start) continue;
    const from = Math.max(0, start - rs);
    const to = Math.min(run.str.length, end - rs);
    const len = run.str.length || 1;
    const x0 = run.x + (run.width * from) / len;
    const x1 = run.x + (run.width * to) / len;
    out.push({ minX: x0, minY: run.y, maxX: Math.max(x1, x0 + 1), maxY: run.y + run.height });
  }
  return out;
}

const unionMatchRect = (rects: MatchRect[]): MatchRect =>
  rects.length
    ? {
        minX: Math.min(...rects.map((r) => r.minX)),
        minY: Math.min(...rects.map((r) => r.minY)),
        maxX: Math.max(...rects.map((r) => r.maxX)),
        maxY: Math.max(...rects.map((r) => r.maxY)),
      }
    : { minX: 0, minY: 0, maxX: 0, maxY: 0 };

/** Match a compiled RegExp across one indexed page's flat text & positioned runs. */
export function matchIndexedPage(
  docId: string,
  page: number,
  idx: PageIndex,
  re: RegExp,
): PageTextMatch[] {
  if (!idx.text) return [];
  const hits: PageTextMatch[] = [];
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
      ...makeMatchSnippet(idx.text, start, end),
      rects,
      bounds: unionMatchRect(rects),
    });
    if (m[0].length === 0) re.lastIndex++;
  }
  return hits;
}
