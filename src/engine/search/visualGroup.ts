import { newId, type CountMarkup, type CountStyle } from "../scene/markup";
import { LABEL_KEY } from "../scene/markupLabel";
import type { VisualHit } from "./visualSearch";

export type VisualSortMode = "page" | "score";

export interface VisualPageGroup {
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
  const byPage = new Map<number, VisualHit[]>();
  for (const h of hits) {
    let list = byPage.get(h.page);
    if (!list) {
      list = [];
      byPage.set(h.page, list);
    }
    list.push(h);
  }
  const pages = [...byPage.keys()].sort((a, b) => a - b);
  return pages.map((page) => {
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
    return { page, hits: pageHits };
  });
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
  const subject = config.subject.trim() || "Visual search";
  const label = config.label?.trim() ?? "";
  const color = config.color || "#e5484d";
  const strokeWidth = config.strokeWidth ?? 2;
  const author = config.author ?? "";
  const sharedGroupId = config.groupAsOne && hits.length > 1 ? (opts?.groupId ?? newId()) : undefined;

  return hits.map((h, i) => {
    const x = (h.bounds.minX + h.bounds.maxX) / 2;
    const y = (h.bounds.minY + h.bounds.maxY) / 2;
    const m: CountMarkup = {
      id: opts?.makeId ? opts.makeId(i) : `vc-${stamp}-${i}`,
      page: h.page,
      layerId: getLayerId(h.page),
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
      createdAt: stamp + i,
      subject,
      ...(config.countStyle ? { countStyle: config.countStyle } : {}),
      ...(sharedGroupId ? { groupId: sharedGroupId } : {}),
      ...(label ? { custom: { [LABEL_KEY]: label } } : {}),
    };
    return m;
  });
}
