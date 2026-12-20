import { PDFDocument } from "pdf-lib";

/**
 * Page-level document operations for the Document menu: Extract Pages and Split
 * Document (Feature_list "Extract Pages" / "Split Document"). Both consume the
 * fully-baked bytes from `exportAnnotatedPdf` (markups drawn, page order +
 * rotation flattened), so a physical page index in those bytes == the logical
 * page index in the live document. Pure pdf-lib; no native deps.
 */

/**
 * Parse a page-range string ("1-3, 5, 8-10", "12-", "-4") into sorted,
 * de-duplicated 0-based indices, clamped to [0, pageCount). Accepts 1-based user
 * input; whitespace and empty segments are ignored. Returns [] for empty/invalid
 * input.
 *
 * ⚠⚠ **The OPEN-ENDED forms were silently dropped until 2026-07-31, and silence
 * is the whole problem.** `"12-"` matched nothing and contributed nothing, so
 * `"1-3,7,12-"` — the syntax `spec_hard.md` §H3.2 gives as its own example —
 * quietly printed pages 1-3 and 7 and stopped. Nothing warned; the user got a
 * short document that looked like a successful print. Extract Pages, Split,
 * Number Pages and Create Page Labels all read this parser and all had it.
 *
 * ⚠ An unparseable segment is still ignored rather than throwing, which is the
 * behaviour every caller was built on — but "12-" is no longer one of them.
 */
/**
 * One segment of a range: `7`, `1-3`, `12-`, `-4`.
 *
 * ⚠ Either bound may be omitted, but not both: a bare "-" names no page and is
 * far more likely to be a typo than a request for the whole document.
 *
 * ⚠ **Hoisted so `pageRangeIsParseable` can share it.** Two copies of this
 * expression would be two answers to "is that a page range" — and the one that
 * decides whether to REFUSE the input must be the one that decides what the
 * input means.
 */
const SEGMENT = /^(\d+)?\s*(-)?\s*(\d+)?$/;

/**
 * Does this string name pages AT ALL — as opposed to naming pages a particular
 * document happens not to have?
 *
 * ⚠⚠ **The difference is the whole point, and it cost three failing tests to
 * see.** `parsePageRange` ignores an unparseable segment, so `"all"`, `"1;3"`
 * and `"page 2"` all resolve to NOTHING — indistinguishable, to every caller,
 * from a range that simply fell past the end of a short file. In a batch that is
 * forty files copied unchanged with a plausible note against each. A caller that
 * can refuse the input must be able to ask this question first.
 *
 * ⚠ Deliberately NOT about a page count: "12-" is a perfectly good range that
 * names nothing in a 4-page file, and that case is a note, not a refusal.
 */
export function pageRangeIsParseable(input: string): boolean {
  return input.split(",").some((seg) => {
    const s = seg.trim();
    if (!s) return false;
    const m = SEGMENT.exec(s);
    return !!m && (!!m[1] || !!m[3]);
  });
}

/**
 * The INVERSE of {@link parsePageRange}: 0-based logical indices → the 1-based
 * range string a user reads and edits.
 *
 * ⚠ Consecutive runs are collapsed (`[1,2,3,7]` → `"2-4,8"`), because that is
 * what a person writes and what the box round-trips. A comma-separated list of
 * every page is technically correct and unreadable on a 200-sheet set.
 *
 * ⚠⚠ **The property that matters is the ROUND TRIP** — anything this produces
 * must parse back to the same pages. A formatter that drifted from the parser
 * would pre-fill a box with a string that means something else the moment the
 * user presses the button, and both sides look right in isolation.
 */
export function pageRangeText(indices: readonly number[]): string {
  const idx = [...new Set(indices)].filter((n) => Number.isInteger(n) && n >= 0).sort((a, b) => a - b);
  if (!idx.length) return "";
  const parts: string[] = [];
  let start = idx[0];
  let prev = idx[0];
  for (let i = 1; i <= idx.length; i++) {
    const n = idx[i];
    if (i < idx.length && n === prev + 1) {
      prev = n;
      continue;
    }
    // ⚠ A run of TWO is written "2,3" rather than "2-3": the dash saves nothing
    // and reads as a range the user did not draw.
    parts.push(
      start === prev ? `${start + 1}` : prev === start + 1 ? `${start + 1},${prev + 1}` : `${start + 1}-${prev + 1}`,
    );
    start = n;
    prev = n;
  }
  return parts.join(",");
}

export function parsePageRange(input: string, pageCount: number): number[] {
  const out = new Set<number>();
  for (const seg of input.split(",")) {
    const s = seg.trim();
    if (!s) continue;
    const m = SEGMENT.exec(s);
    if (!m || (!m[1] && !m[3])) continue;
    const open = !!m[2];
    const from = m[1] ? parseInt(m[1], 10) : undefined;
    const to = m[3] ? parseInt(m[3], 10) : undefined;
    /**
     * ⚠ **An open-ended range keeps its DIRECTION; a two-ended one is
     * normalised.** `"3-1"` is a reversed range and reading it as 1-3 is a
     * kindness. `"20-"` on a 5-page document is not reversed — the user named
     * one bound and it is past the end — so it selects NOTHING. Running
     * min/max over the implied bound instead turns it into `[5, 20]`, which
     * clamps back to "page 5" and prints the last sheet for a range that does
     * not exist.
     */
    let lo: number;
    let hi: number;
    if (from !== undefined && to !== undefined) {
      lo = Math.min(from, to); // "1-3" and "3-1" alike
      hi = Math.max(from, to);
    } else if (!open) {
      lo = hi = from!; // a bare "7"
    } else if (from !== undefined) {
      lo = from; // "12-"
      hi = pageCount;
    } else {
      lo = 1; // "-4"
      hi = to!;
    }
    for (let p = lo; p <= hi; p++) {
      const idx = p - 1; // 1-based → 0-based
      if (idx >= 0 && idx < pageCount) out.add(idx);
    }
  }
  return [...out].sort((x, y) => x - y);
}

/** Build a new PDF containing only `indices` (0-based) copied from `srcBytes`. */
export async function extractPages(srcBytes: Uint8Array, indices: number[]): Promise<Uint8Array> {
  const src = await PDFDocument.load(srcBytes);
  const out = await PDFDocument.create();
  const valid = indices.filter((i) => i >= 0 && i < src.getPageCount());
  if (!valid.length) throw new Error("extractPages: no valid pages selected");
  const copied = await out.copyPages(src, valid);
  for (const p of copied) out.addPage(p);
  return out.save();
}

export interface SplitPart {
  /** 1-based inclusive page range this part covers, for naming. */
  from: number;
  to: number;
  bytes: Uint8Array;
}

export interface NamedSplitGroup {
  /** Desired base name (without `.pdf`). Sanitized and deduplicated before writing. */
  label: string;
  /** 0-based page indices belonging to this output PDF. */
  pages: number[];
}

export interface NamedSplitPart {
  /** Sanitized, deduplicated base filename (without `.pdf`). */
  filename: string;
  /** 1-based inclusive range spanning the group's first and last pages. */
  from: number;
  to: number;
  pages: number[];
  bytes: Uint8Array;
}

/** Sanitize a split output filename so it is safe on Windows, macOS, and Linux. */
export function sanitizeSplitFilename(raw: string, fallback = "sheet"): string {
  const cleaned = raw
    .replace(/\.pdf$/i, "")
    .replace(/[<>:"/\\|?*\u0000-\u001f]+/g, "-")
    .replace(/\s+/g, " ")
    .replace(/^[.\s-]+|[.\s-]+$/g, "")
    .slice(0, 120)
    .trim();
  return cleaned || fallback;
}

/** Deduplicate base filenames case-insensitively by appending ` (2)`, ` (3)`, etc. */
export function dedupeSplitFilenames(names: readonly string[]): string[] {
  const seen = new Map<string, number>();
  return names.map((raw, i) => {
    const base = sanitizeSplitFilename(raw, `part-${i + 1}`);
    const key = base.toLowerCase();
    const count = seen.get(key) ?? 0;
    seen.set(key, count + 1);
    return count === 0 ? base : `${base} (${count + 1})`;
  });
}

/**
 * Split `srcBytes` into named PDFs according to `groups` (each carrying a label
 * and 0-based page indices), preserving valid pages and deduplicating filenames.
 */
export async function splitByNamedGroups(
  srcBytes: Uint8Array,
  groups: readonly NamedSplitGroup[],
): Promise<NamedSplitPart[]> {
  const src = await PDFDocument.load(srcBytes);
  const total = src.getPageCount();
  const validGroups = groups
    .map((g) => ({
      label: g.label,
      pages: g.pages.filter((i) => i >= 0 && i < total),
    }))
    .filter((g) => g.pages.length > 0);
  if (validGroups.length === 0) return [];
  const filenames = dedupeSplitFilenames(validGroups.map((g) => g.label));
  const outParts: NamedSplitPart[] = [];
  for (let i = 0; i < validGroups.length; i++) {
    const g = validGroups[i]!;
    const out = await PDFDocument.create();
    const copied = await out.copyPages(src, g.pages);
    for (const p of copied) out.addPage(p);
    const min = Math.min(...g.pages);
    const max = Math.max(...g.pages);
    outParts.push({
      filename: filenames[i]!,
      from: min + 1,
      to: max + 1,
      pages: g.pages,
      bytes: await out.save(),
    });
  }
  return outParts;
}

/**
 * Split `srcBytes` into consecutive parts of at most `pagesPerFile` pages each.
 * Returns one {from,to,bytes} per part (1-based ranges for filename building).
 */
export async function splitByPageCount(srcBytes: Uint8Array, pagesPerFile: number): Promise<SplitPart[]> {
  const src = await PDFDocument.load(srcBytes);
  const total = src.getPageCount();
  const per = Math.max(1, Math.floor(pagesPerFile));
  const parts: SplitPart[] = [];
  for (let start = 0; start < total; start += per) {
    const end = Math.min(start + per, total); // exclusive
    const out = await PDFDocument.create();
    const idx = Array.from({ length: end - start }, (_, i) => start + i);
    const copied = await out.copyPages(src, idx);
    for (const p of copied) out.addPage(p);
    parts.push({ from: start + 1, to: end, bytes: await out.save() });
  }
  return parts;
}

/**
 * Split `srcBytes` into consecutive parts each at most `maxBytes` when saved,
 * growing a part one page at a time and closing it when the next page would push
 * it over the target. A single page larger than `maxBytes` becomes its own part
 * (never dropped). Returns one {from,to,bytes} per part (1-based ranges).
 */
export async function splitByFileSize(srcBytes: Uint8Array, maxBytes: number): Promise<SplitPart[]> {
  const src = await PDFDocument.load(srcBytes);
  const total = src.getPageCount();
  const limit = Math.max(1, Math.floor(maxBytes));
  const parts: SplitPart[] = [];
  let start = 0;
  while (start < total) {
    let end = start; // exclusive; grow until adding a page would exceed the limit
    let lastBytes: Uint8Array | null = null;
    while (end < total) {
      const out = await PDFDocument.create();
      const idx = Array.from({ length: end - start + 1 }, (_, i) => start + i);
      const copied = await out.copyPages(src, idx);
      for (const p of copied) out.addPage(p);
      const bytes = await out.save();
      // Accept the first page unconditionally; otherwise stop before exceeding.
      if (bytes.length > limit && end > start) break;
      lastBytes = bytes;
      end += 1;
    }
    if (!lastBytes) {
      // Defensive: shouldn't happen (first page is always accepted).
      end = start + 1;
      const out = await PDFDocument.create();
      const [p] = await out.copyPages(src, [start]);
      out.addPage(p);
      lastBytes = await out.save();
    }
    parts.push({ from: start + 1, to: end, bytes: lastBytes });
    start = end;
  }
  return parts;
}

export interface NormalizePdfSheetsOptions {
  targetWidthPt: number;
  targetHeightPt: number;
  /** `"fit"` scales proportionally to fill within the target sheet; `"pad"` keeps 1:1 when smaller and centers. */
  mode: "fit" | "pad";
  /** Swap target dimensions to landscape when `targetWidthPt < targetHeightPt`. */
  forceLandscape?: boolean;
  /** Optional 0-based page indices to normalize; omitted normalizes all pages. */
  pages?: number[];
}

/**
 * Normalize PDF sheets to a uniform target page size using `pdf-lib` `embedPage`.
 * Supports both enlarging and shrinking content while leaving non-selected pages
 * copied verbatim when `pages` is provided.
 */
export async function normalizePdfSheets(
  srcBytes: Uint8Array,
  opts: NormalizePdfSheetsOptions,
): Promise<Uint8Array> {
  const src = await PDFDocument.load(srcBytes);
  const out = await PDFDocument.create();
  const total = src.getPageCount();
  const want = opts.pages ? new Set(opts.pages.filter((i) => i >= 0 && i < total)) : null;

  let tw = Math.max(8, opts.targetWidthPt);
  let th = Math.max(8, opts.targetHeightPt);
  if (opts.forceLandscape && tw < th) {
    [tw, th] = [th, tw];
  }

  for (let i = 0; i < total; i++) {
    if (want && !want.has(i)) {
      const [copied] = await out.copyPages(src, [i]);
      out.addPage(copied);
      continue;
    }
    const srcPage = src.getPage(i);
    const { width: sw, height: sh } = srcPage.getSize();
    const dest = out.addPage([tw, th]);
    if (!srcPage.node.Contents()) {
      continue;
    }
    const embedded = await out.embedPage(srcPage);
    const scaleFit = Math.min(tw / Math.max(1, sw), th / Math.max(1, sh));
    const scale = opts.mode === "pad" ? Math.min(1, scaleFit) : scaleFit;
    const drawW = sw * scale;
    const drawH = sh * scale;
    dest.drawPage(embedded, {
      x: (tw - drawW) / 2,
      y: (th - drawH) / 2,
      width: drawW,
      height: drawH,
    });
  }

  return await out.save();
}
