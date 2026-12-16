import { markupBounds, type Markup } from "../scene/markup";
import { COMPARE_SUBJECT } from "./compareMarkups";

export type CompareDiffKind = "added" | "removed" | "changed";

export interface CompareDiffItem {
  markupId: string;
  page: number;
  kind: CompareDiffKind;
  label: string;
  bounds: { minX: number; minY: number; maxX: number; maxY: number };
}

export interface CompareDiffCounts {
  total: number;
  added: number;
  removed: number;
  changed: number;
}

/** Determine whether a markup is a Compare Documents revision cloud and return its diff kind. */
export function compareKindOf(m: Markup): CompareDiffKind | null {
  if (m.subject === COMPARE_SUBJECT.added) return "added";
  if (m.subject === COMPARE_SUBJECT.removed) return "removed";
  if (m.subject === COMPARE_SUBJECT.changed) return "changed";
  return null;
}

/** Collect and filter Compare Documents revision clouds from a scene's markups. */
export function collectCompareDiffs(
  markups: readonly Markup[],
  filter: "all" | CompareDiffKind = "all",
): { items: CompareDiffItem[]; counts: CompareDiffCounts } {
  const counts: CompareDiffCounts = { total: 0, added: 0, removed: 0, changed: 0 };
  const raw: CompareDiffItem[] = [];

  for (const m of markups) {
    const kind = compareKindOf(m);
    if (!kind) continue;
    counts.total++;
    counts[kind]++;
    if (filter !== "all" && filter !== kind) continue;
    const b = markupBounds(m);
    const label = m.comments?.trim() || `${m.subject} · p.${m.page + 1}`;
    raw.push({
      markupId: m.id,
      page: m.page,
      kind,
      label,
      bounds: { minX: b.minX, minY: b.minY, maxX: b.maxX, maxY: b.maxY },
    });
  }

  raw.sort((a, b) => a.page - b.page || b.bounds.maxY - a.bounds.maxY || a.bounds.minX - b.bounds.minX);
  return { items: raw, counts };
}
