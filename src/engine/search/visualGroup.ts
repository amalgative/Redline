import { newId, type CountMarkup, type CountStyle } from "../scene/markup";
import { LABEL_KEY } from "../scene/markupLabel";
import type { VisualHit } from "./visualSearch";

export type VisualSortMode = "page" | "score";

export interface VisualPageGroup {
  docId: string;
  /** 0-based page index. */
  page: number;
  hits: VisualHit[];
}

export interface AutoCountConfig {
  /** Subject written onto every generated count measurement. */
  subject: string;
  /** Optional Markups List label written to `custom["label"]`. */
  label?: string;
  /** Stroke colour for the count markers. */
  color: string;
  /** Glyph shape (`dot`, `checkmark`, `cross`, `star`, `triangle`, `square`). */
  countStyle?: CountStyle;
  /** When true (and ≥2 markups), assign one shared `groupId` to the batch. */
  groupAsOne?: boolean;
  /** Markup author (e.g. from `currentAuthor()`). */
  author?: string;
  strokeWidth?: number;
  /** Optional Takeoff Assembly ID linked to generated Count markups. */
  assemblyId?: string;
}

/** Return visual hits whose ZNCC score is at or above `minScore` (0..1). */
export function filterVisualHitsByMinScore(
  hits: readonly VisualHit[],
  minScore: number,
): VisualHit[] {
  if (minScore <= 0) return [...hits];
  return hits.filter((h) => h.score >= minScore);
}

/**
 * Group visual search hits by logical page (ascending) and sort within each
 * page either top-to-bottom (`"page"`, canonical Y-up) or highest-score-first
 * (`"score"`).
 */
export function groupVisualHits(
  hits: readonly VisualHit[],
  sort: VisualSortMode = "page",
): VisualPageGroup[] {
  const byDoc = new Map<string, Map<number, VisualHit[]>>();
  for (const h of hits) {
    let byPage = byDoc.get(h.docId);
    if (!byPage) {
      byPage = new Map<number, VisualHit[]>();
      byDoc.set(h.docId, byPage);
    }
    let list = byPage.get(h.page);
    if (!list) {
      list = [];
      byPage.set(h.page, list);
    }
    list.push(h);
  }
  const groups: VisualPageGroup[] = [];
  for (const [docId, byPage] of byDoc.entries()) {
    const pages = [...byPage.keys()].sort((a, b) => a - b);
    for (const page of pages) {
      const pageHits = [...byPage.get(page)!];
      pageHits.sort((a, b) => {
        if (sort === "score") {
          if (b.score !== a.score) return b.score - a.score;
        }
        // Top-to-bottom, left-to-right in Y-up PDF canonical coordinates.
        const dy = b.bounds.maxY - a.bounds.maxY;
        if (Math.abs(dy) > 1e-3) return dy;
        const dx = a.bounds.minX - b.bounds.minX;
        if (Math.abs(dx) > 1e-3) return dx;
        return b.score - a.score;
      });
      groups.push({ docId, page, hits: pageHits });
    }
  }
  return groups;
}

function createCountMarkup(
  h: VisualHit,
  config: AutoCountConfig,
  layerId: string | null,
  sharedGroupId: string | undefined,
  id: string,
  createdAt: number,
): CountMarkup {
  const subject = config.subject.trim() || "Visual search";
  const label = config.label?.trim() ?? "";
  const color = config.color || "#e5484d";
  const strokeWidth = config.strokeWidth ?? 2;
  const author = config.author ?? "";
  const x = (h.bounds.minX + h.bounds.maxX) / 2;
  const y = (h.bounds.minY + h.bounds.maxY) / 2;
  return {
    id,
    page: h.page,
    layerId,
    type: "count",
    x,
    y,
    strokeColor: color,
    strokeWidth,
    strokeOpacity: 1,
    fillColor: null,
    fillOpacity: 1,
    lineStyle: "solid",
    author,
    createdAt,
    subject,
    ...(config.countStyle ? { countStyle: config.countStyle } : {}),
    ...(sharedGroupId ? { groupId: sharedGroupId } : {}),
    ...(config.assemblyId ? { assemblyId: config.assemblyId } : {}),
    ...(label ? { custom: { [LABEL_KEY]: label } } : {}),
  };
}

/**
 * Convert checked visual search hits into centred `CountMarkup` items carrying
 * Subject, Label, colour, glyph style, author, and optional shared group ID.
 */
export function buildAutoCountMarkups(
  hits: readonly VisualHit[],
  config: AutoCountConfig,
  getLayerId: (page: number) => string | null,
  opts?: { stamp?: number; groupId?: string; makeId?: (index: number) => string },
): CountMarkup[] {
  if (!hits.length) return [];
  const stamp = opts?.stamp ?? Date.now();
  const sharedGroupId = config.groupAsOne && hits.length > 1 ? (opts?.groupId ?? newId()) : undefined;
  return hits.map((h, i) =>
    createCountMarkup(
      h,
      config,
      getLayerId(h.page),
      sharedGroupId,
      opts?.makeId ? opts.makeId(i) : `vc-${stamp}-${i}`,
      stamp + i,
    ),
  );
}

/**
 * Convert checked multi-symbol visual search hits into per-symbol `CountMarkup` items,
 * applying each symbol's own Subject/Label/Colour/Glyph/Group settings.
 */
export function buildMultiSymbolAutoCountMarkups(
  hits: readonly VisualHit[],
  bySymbol: ReadonlyMap<string, AutoCountConfig>,
  fallback: AutoCountConfig,
  getLayerId: (page: number) => string | null,
  opts?: { stamp?: number },
): CountMarkup[] {
  if (!hits.length) return [];
  const stamp = opts?.stamp ?? Date.now();
  const countsByKey = new Map<string, number>();
  for (const h of hits) {
    const key = h.symbolId ?? "__default";
    countsByKey.set(key, (countsByKey.get(key) ?? 0) + 1);
  }
  const groupIds = new Map<string, string>();
  for (const [key, count] of countsByKey) {
    const cfg = hKeyConfig(key, bySymbol, fallback);
    if (cfg.groupAsOne && count > 1) groupIds.set(key, newId());
  }
  return hits.map((h, i) => {
    const key = h.symbolId ?? "__default";
    const cfg = hKeyConfig(key, bySymbol, fallback);
    return createCountMarkup(
      h,
      cfg,
      getLayerId(h.page),
      groupIds.get(key),
      `vc-${stamp}-${i}`,
      stamp + i,
    );
  });
}

function hKeyConfig(
  key: string,
  bySymbol: ReadonlyMap<string, AutoCountConfig>,
  fallback: AutoCountConfig,
): AutoCountConfig {
  if (key === "__default") return fallback;
  return bySymbol.get(key) ?? fallback;
}

/** Merge newly counted subjects onto a Legend's existing `toolSubjects`, deduplicated. */
export function mergeLegendSubjects(existing: readonly string[], added: readonly string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of [...existing, ...added]) {
    const s = raw.trim();
    if (!s || seen.has(s)) continue;
    seen.add(s);
    out.push(s);
  }
  return out;
}
