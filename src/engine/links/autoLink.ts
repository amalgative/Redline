import type { SearchHit } from "../search/textSearch";
import type { TextRun } from "../render/PdfRenderer";
import type { FlagAction } from "../flags/flags";
import type { Hyperlink, Place } from "./links";
import { normalizeSheetKey, parseSheetLabel } from "./sheetLinks";
import { normalizeUrl, urlPattern } from "./urlLinks";

/**
 * Auto-Hyperlink PDF — scans page text for sheet references (`A-101`),
 * explicit page/sheet pointers (`Page 5`, `Sheet 12`), Named Places, and
 * web URLs, converting every non-overlapping match into an undoable
 * {@link Hyperlink}.
 */

export interface AutoLinkOptions {
  sheets: boolean;
  pageRefs: boolean;
  places: boolean;
  urls: boolean;
  /** Also match detail/section callout syntax like `3/A-501`, `A4/S-201`, `DETAIL 4/A-301`. */
  detailCallouts?: boolean;
}

export interface SheetTarget {
  /** Uppercase normalized sheet number (e.g. "A-101"). */
  key: string;
  /** Display label from page label or bookmark. */
  label: string;
  /** 0-based destination page index. */
  page: number;
  /** Optional owning document path for cross-file auto-linking. */
  docPath?: string;
}

export interface CrossDocLinkContext {
  currentDocPath: string;
  formatTargetPath?: (targetPath: string) => string;
}

export interface AutoLinkTargets {
  sheets: SheetTarget[];
  places: Place[];
}

export interface AutoLinkResult {
  links: Hyperlink[];
  duplicates: number;
  skippedSelf: number;
  counts: {
    sheets: number;
    pageRefs: number;
    places: number;
    urls: number;
  };
}

export interface OutlineRefNode {
  title: string;
  pageIndex: number | null;
  children?: OutlineRefNode[];
}

const HAS_LETTER = /[A-Z]/i;
const URL_START = /^(?:https?:\/\/|www\.)/i;
const PAGE_REF = /^(?:Page|Sheet|Sht\.?)\s+(\d{1,4})$/i;
const CALLOUT_PREFIX_SRC =
  "(?:(?:INT\\.?\\s*ELEV\\.?|EXT\\.?\\s*ELEV\\.?|BLDG\\.?\\s*ELEV\\.?|ELEV\\.?|EL\\.?|DETAIL|DET\\.?|SEC\\.?|SECTION|SEE)\\s+)";
const CALLOUT_ID_SRC = "(?:[A-Z]{1,2}-[A-Z]{1,2}|[A-Z0-9]{1,5})";
const SHEET_TOKEN_SRC = "[A-Z]{1,3}-?\\d{1,4}(?:\\.\\d{1,3})?[A-Z]?";
const CALLOUT_MOD_SRC = "(?:\\s+(?:SIM|OPP|TYP|REF)\\.?)";
const ELEV_PREFIX_RX = /^(?:INT\.?\s*ELEV\.?|EXT\.?\s*ELEV\.?|BLDG\.?\s*ELEV\.?|ELEV\.?|EL\.?)\s+/i;
const CALLOUT_REF = new RegExp(
  `^(${CALLOUT_PREFIX_SRC})?(${CALLOUT_ID_SRC})\\s*\\/\\s*(${SHEET_TOKEN_SRC})(?:\\s+(SIM|OPP|TYP|REF)\\.?)?$`,
  "i",
);
const STACKED_ID_RX = /^(?:[A-Z]{1,2}-[A-Z]{1,2}|[A-Z0-9]{1,5})$/i;
const STACKED_SHEET_RX = new RegExp(`^${SHEET_TOKEN_SRC}$`, "i");

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function sheetKeyPattern(key: string): string {
  const m = /^([A-Z]{1,3})-?(\d.*)$/i.exec(key.trim());
  if (m) return `${escapeRegex(m[1]!)}-?${escapeRegex(m[2]!)}`;
  return escapeRegex(key);
}

function isValidSheetCode(code: string): boolean {
  // Require at least one letter so plain page numbers ("1", "12") do not turn
  // every isolated number or dimension in a drawing into a hyperlink.
  return code.length >= 2 && HAS_LETTER.test(code);
}

function collectOutlineNodes(nodes: readonly OutlineRefNode[] | null | undefined, out: OutlineRefNode[]): void {
  if (!nodes) return;
  for (const n of nodes) {
    out.push(n);
    if (n.children?.length) collectOutlineNodes(n.children, out);
  }
}

/**
 * Gather navigable sheet-number targets (from page labels first, then PDF
 * bookmarks) and reusable Named Places for auto-linking.
 */
export function collectAutoLinkTargets(args: {
  pageCount: number;
  pageLabels?: readonly (string | null | undefined)[];
  outline?: readonly OutlineRefNode[] | null;
  places?: readonly Place[];
}): AutoLinkTargets {
  const bySheet = new Map<string, SheetTarget>();

  const labels = args.pageLabels ?? [];
  for (let p = 0; p < args.pageCount && p < labels.length; p++) {
    const raw = (labels[p] ?? "").trim();
    if (!raw) continue;
    const { number, title } = parseSheetLabel(raw);
    if (!isValidSheetCode(number)) continue;
    const key = number.toUpperCase();
    if (!bySheet.has(key)) {
      bySheet.set(key, { key, label: title ? `${key} — ${title}` : key, page: p });
    }
  }

  const flatOutline: OutlineRefNode[] = [];
  collectOutlineNodes(args.outline, flatOutline);
  for (const node of flatOutline) {
    if (node.pageIndex === null || node.pageIndex < 0 || node.pageIndex >= args.pageCount) continue;
    const { number, title } = parseSheetLabel(node.title);
    if (!isValidSheetCode(number)) continue;
    const key = number.toUpperCase();
    if (!bySheet.has(key)) {
      bySheet.set(key, { key, label: title ? `${key} — ${title}` : key, page: node.pageIndex });
    }
  }

  const byPlace = new Map<string, Place>();
  for (const pl of args.places ?? []) {
    const trimmed = pl.name.trim();
    if (trimmed.length < 3) continue;
    const k = trimmed.toLowerCase();
    if (!byPlace.has(k)) byPlace.set(k, { ...pl, name: trimmed });
  }

  return {
    sheets: [...bySheet.values()],
    places: [...byPlace.values()],
  };
}

/**
 * Extract normalized {@link SheetTarget} entries from per-page title-block strings
 * when a PDF lacks `/PageLabels` or outline bookmarks.
 */
export function extractTitleBlockTargets(textsByPage: readonly string[]): SheetTarget[] {
  const out: SheetTarget[] = [];
  const seen = new Set<string>();
  for (let p = 0; p < textsByPage.length; p++) {
    const raw = (textsByPage[p] ?? "").trim();
    if (!raw) continue;
    const { number, title } = parseSheetLabel(raw);
    if (!isValidSheetCode(number)) continue;
    const key = number.toUpperCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ key, label: title ? `${key} — ${title}` : key, page: p });
  }
  return out;
}

/**
 * Build a combined case-insensitive regex matching all selected target kinds.
 * Returns `null` when nothing is enabled or there are no targets to match.
 */
export function buildAutoLinkRegex(targets: AutoLinkTargets, opts: AutoLinkOptions): RegExp | null {
  const parts: string[] = [];

  // Match URLs first so sheet-like tokens inside a URL are claimed as a URL.
  if (opts.urls) {
    parts.push(`(?:${urlPattern().source})`);
  }

  if (opts.sheets && targets.sheets.length > 0) {
    const sorted = [...targets.sheets]
      .sort((a, b) => b.key.length - a.key.length)
      .map((s) => sheetKeyPattern(s.key));
    const sheetUnion = `(?:${sorted.join("|")})`;
    if (opts.detailCallouts !== false) {
      parts.push(
        `(?<![A-Za-z0-9_-])${CALLOUT_PREFIX_SRC}?${CALLOUT_ID_SRC}\\s*\\/\\s*${sheetUnion}${CALLOUT_MOD_SRC}?(?![A-Za-z0-9_-]|\\.[A-Za-z0-9])`,
      );
    }
    parts.push(`(?<![A-Za-z0-9_-])${sheetUnion}(?![A-Za-z0-9_-]|\\.[A-Za-z0-9])`);
  }

  if (opts.pageRefs) {
    parts.push(`\\b(?:Page|Sheet|Sht\\.?)\\s+\\d{1,4}\\b`);
  }

  if (opts.places && targets.places.length > 0) {
    const sorted = [...targets.places]
      .sort((a, b) => b.name.length - a.name.length)
      .map((p) => escapeRegex(p.name));
    parts.push(`(?<![A-Za-z0-9_])(?:${sorted.join("|")})(?![A-Za-z0-9_])`);
  }

  if (!parts.length) return null;
  return new RegExp(parts.join("|"), "giu");
}

function rectsOverlap(
  a: { x: number; y: number; width: number; height: number },
  b: { x: number; y: number; width: number; height: number },
): boolean {
  const ox = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const oy = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  return ox > 1 && oy > 1;
}

/**
 * Detect stacked two-line CAD callout bubbles (e.g. `"3"` centered above `"A-401"`
 * or `"A-A"` centered above `"S201"`) from PDF text runs and emit synthetic
 * {@link SearchHit} entries suitable for {@link hyperlinksFromAutoHits}.
 */
export function pairStackedCalloutHits(
  runs: readonly TextRun[],
  docId: string,
  page: number,
  targets: AutoLinkTargets,
  opts?: Pick<AutoLinkOptions, "sheets" | "detailCallouts">,
): SearchHit[] {
  if (opts?.sheets === false || opts?.detailCallouts === false || !targets.sheets.length || runs.length < 2) {
    return [];
  }
  const byNorm = new Map<string, SheetTarget>();
  for (const s of targets.sheets) {
    const nk = normalizeSheetKey(s.key);
    if (!byNorm.has(nk)) byNorm.set(nk, s);
  }
  const hits: SearchHit[] = [];
  const used = new Set<number>();

  for (let bi = 0; bi < runs.length; bi++) {
    const bot = runs[bi]!;
    const botText = bot.str.trim();
    if (!botText || !STACKED_SHEET_RX.test(botText)) continue;
    if (!byNorm.has(normalizeSheetKey(botText))) continue;
    const botCx = bot.x + bot.width / 2;
    const botH = Math.max(4, bot.height);

    let bestTop = -1;
    let bestScore = Infinity;
    for (let ti = 0; ti < runs.length; ti++) {
      if (ti === bi || used.has(ti)) continue;
      const top = runs[ti]!;
      const topText = top.str.trim();
      if (!topText || !STACKED_ID_RX.test(topText)) continue;
      // Avoid pairing two sheet numbers sitting vertically in a drawing index table.
      if (STACKED_SHEET_RX.test(topText) && byNorm.has(normalizeSheetKey(topText))) continue;
      const topCx = top.x + top.width / 2;
      const dx = Math.abs(topCx - botCx);
      const maxDx = Math.max(top.width, bot.width, 16) * 0.65;
      if (dx > maxDx) continue;
      const dy = Math.abs(top.y - bot.y);
      const maxDy = Math.max(botH, Math.max(4, top.height)) * 2.4;
      if (dy < botH * 0.4 || dy > maxDy) continue;
      const score = dx + dy * 0.5;
      if (score < bestScore) {
        bestScore = score;
        bestTop = ti;
      }
    }

    if (bestTop < 0) continue;
    used.add(bi);
    used.add(bestTop);
    const top = runs[bestTop]!;
    const minX = Math.min(top.x, bot.x);
    const minY = Math.min(top.y, bot.y);
    const maxX = Math.max(top.x + top.width, bot.x + bot.width);
    const maxY = Math.max(top.y + top.height, bot.y + bot.height);
    const match = `${top.str.trim()}/${botText}`;
    hits.push({
      id: `stacked-${docId}-${page}-${bi}-${bestTop}`,
      docId,
      page,
      source: "page",
      match,
      snippet: match,
      snippetStart: 0,
      snippetEnd: match.length,
      rects: [{ minX, minY, maxX, maxY }],
      bounds: { minX, minY, maxX, maxY },
    });
  }
  return hits;
}

/**
 * Convert search hits from {@link buildAutoLinkRegex} into deduplicated
 * {@link Hyperlink} records, skipping self-page references and already-linked regions.
 */
export function hyperlinksFromAutoHits(
  hits: readonly SearchHit[],
  targets: AutoLinkTargets,
  pageCount: number,
  existing: readonly Hyperlink[],
  newId: () => string,
  opts: AutoLinkOptions,
  crossDoc?: CrossDocLinkContext,
): AutoLinkResult {
  const sheetMap = new Map<string, SheetTarget>();
  for (const s of targets.sheets) {
    sheetMap.set(s.key.toUpperCase(), s);
    const nk = normalizeSheetKey(s.key);
    if (!sheetMap.has(nk)) sheetMap.set(nk, s);
  }
  const placeMap = new Map(targets.places.map((p) => [p.name.toLowerCase(), p]));

  const resolveSheetAction = (target: SheetTarget, sourcePage: number): FlagAction | null => {
    const isCrossFile = Boolean(crossDoc && target.docPath && target.docPath !== crossDoc.currentDocPath);
    if (!isCrossFile && target.page === sourcePage) return null;
    if (isCrossFile && target.docPath && crossDoc) {
      const path = crossDoc.formatTargetPath ? crossDoc.formatTargetPath(target.docPath) : target.docPath;
      return { kind: "openFile", path, page: target.page };
    }
    return { kind: "jumpPage", page: target.page, zoom: "inherit" };
  };

  const links: Hyperlink[] = [];
  let duplicates = 0;
  let skippedSelf = 0;
  const counts = { sheets: 0, pageRefs: 0, places: 0, urls: 0 };

  for (const hit of hits) {
    if (hit.source !== "page") continue;
    const b = hit.bounds;
    const rect = {
      x: b.minX,
      y: b.minY,
      width: b.maxX - b.minX,
      height: b.maxY - b.minY,
    };
    if (!(rect.width > 0.5) || !(rect.height > 0.5)) continue;

    const raw = hit.match.trim();
    let action: FlagAction | null = null;
    let title = raw;
    let category: keyof AutoLinkResult["counts"] | null = null;

    if (opts.urls && URL_START.test(raw)) {
      action = { kind: "hyperlink", url: normalizeUrl(raw) };
      category = "urls";
    } else if (opts.sheets && opts.detailCallouts !== false && CALLOUT_REF.test(raw)) {
      const m = CALLOUT_REF.exec(raw);
      const prefix = m?.[1] ?? "";
      const detailId = m?.[2]?.toUpperCase();
      const sheetRaw = m?.[3] ?? "";
      const modifier = m?.[4]?.toUpperCase().replace(/\.$/, "");
      const target =
        sheetMap.get(sheetRaw.toUpperCase()) ?? sheetMap.get(normalizeSheetKey(sheetRaw));
      if (target) {
        const resolved = resolveSheetAction(target, hit.page);
        if (!resolved) {
          skippedSelf++;
          continue;
        }
        action = resolved;
        const kindWord = ELEV_PREFIX_RX.test(prefix) ? "Elevation" : "Detail";
        const modTag = modifier ? ` (${modifier})` : "";
        title = detailId ? `${kindWord} ${detailId}${modTag} → ${target.key}` : target.label;
        category = "sheets";
      }
    } else if (opts.sheets && (sheetMap.has(raw.toUpperCase()) || sheetMap.has(normalizeSheetKey(raw)))) {
      const target = sheetMap.get(raw.toUpperCase()) ?? sheetMap.get(normalizeSheetKey(raw))!;
      const resolved = resolveSheetAction(target, hit.page);
      if (!resolved) {
        skippedSelf++;
        continue;
      }
      action = resolved;
      title = target.label;
      category = "sheets";
    } else if (opts.pageRefs && PAGE_REF.test(raw)) {
      const m = PAGE_REF.exec(raw);
      const targetPage = m ? Number(m[1]) - 1 : -1;
      if (targetPage < 0 || targetPage >= pageCount) continue;
      if (targetPage === hit.page) {
        skippedSelf++;
        continue;
      }
      action = { kind: "jumpPage", page: targetPage, zoom: "inherit" };
      title = raw;
      category = "pageRefs";
    } else if (opts.places && placeMap.has(raw.toLowerCase())) {
      const pl = placeMap.get(raw.toLowerCase())!;
      action = { kind: "jumpPlace", place: pl.name };
      title = pl.name;
      category = "places";
    }

    if (!action || !category) continue;

    const already =
      existing.some((h) => h.page === hit.page && rectsOverlap(h, rect)) ||
      links.some((h) => h.page === hit.page && rectsOverlap(h, rect));
    if (already) {
      duplicates++;
      continue;
    }

    links.push({
      id: newId(),
      page: hit.page,
      ...rect,
      action,
      title,
    });
    counts[category]++;
  }

  return { links, duplicates, skippedSelf, counts };
}
