import type { CompareSummary } from "../compare/compareRun";
import { markupBounds, newId, type Bounds, type Markup, type MarkupMeta, type RectangleMarkup } from "../scene/markup";

/**
 * Plan Room Check-in Compare & Slip-Sheet Impact Analysis (`spec.md` §64.8–§64.9).
 *
 * Pure over a `CompareSummary` and the existing scene `Markup[]` so all
 * bounding-box overlap detection, idempotent review-flagging patches, and
 * human-readable impact summaries are unit-testable without a PDF renderer or
 * Plan Room server.
 */

export interface AffectedMarkup {
  id: string;
  page: number;
  overlappingRegions: number;
}

export interface CheckinImpact {
  pagesCompared: number;
  totalChangedRegions: number;
  addedRegions: number;
  removedRegions: number;
  changedRegions: number;
  affected: AffectedMarkup[];
  unaffectedCount: number;
  clouds: RectangleMarkup[];
}

const DEFAULT_MARGIN_PT = 4;

function boundsOverlap(a: Bounds, b: Bounds, marginPt: number): boolean {
  return (
    a.minX <= b.maxX + marginPt &&
    a.maxX >= b.minX - marginPt &&
    a.minY <= b.maxY + marginPt &&
    a.maxY >= b.minY - marginPt
  );
}

function isCompareArtifact(m: Markup): boolean {
  const s = (m.subject ?? "").trim();
  return /^Check-in\b/i.test(s) || /^Compare\b/i.test(s);
}

/**
 * Inspect `summary` against existing `markups`, returning which existing markups
 * overlap changed regions (within `marginPt`), plus cloned check-in revision clouds.
 */
export function analyzeCheckinImpact(
  summary: CompareSummary,
  markups: readonly Markup[],
  opts: { marginPt?: number; versionLabel?: string } = {},
): CheckinImpact {
  const marginPt = opts.marginPt ?? DEFAULT_MARGIN_PT;
  const label = opts.versionLabel ? `Check-in ${opts.versionLabel} change` : "Check-in change";

  const regionsByPage = new Map<number, Bounds[]>();
  const clouds: RectangleMarkup[] = [];
  let addedRegions = 0;
  let removedRegions = 0;
  let changedRegions = 0;

  for (const p of summary.pages) {
    addedRegions += p.added;
    removedRegions += p.removed;
    changedRegions += p.changed;
    const list: Bounds[] = [];
    for (const c of p.markups) {
      list.push(markupBounds(c));
      clouds.push({
        ...c,
        id: newId(),
        page: p.pair.revised,
        subject: label,
      });
    }
    if (list.length > 0) regionsByPage.set(p.pair.revised, list);
  }

  const affected: AffectedMarkup[] = [];
  let unaffectedCount = 0;

  for (const m of markups) {
    if (isCompareArtifact(m)) continue;
    const pageRegions = regionsByPage.get(m.page);
    if (!pageRegions || pageRegions.length === 0) {
      unaffectedCount++;
      continue;
    }
    const mb = markupBounds(m);
    let hits = 0;
    for (const rb of pageRegions) {
      if (boundsOverlap(mb, rb, marginPt)) hits++;
    }
    if (hits > 0) affected.push({ id: m.id, page: m.page, overlappingRegions: hits });
    else unaffectedCount++;
  }

  return {
    pagesCompared: summary.pages.length,
    totalChangedRegions: addedRegions + removedRegions + changedRegions,
    addedRegions,
    removedRegions,
    changedRegions,
    affected,
    unaffectedCount,
    clouds,
  };
}

/**
 * Build idempotent markup patches flagging `affected` markups as `status: "Review"`
 * with an explanatory check-in note appended to `comments`.
 */
export function buildAffectedMarkupPatches(
  markups: readonly Markup[],
  affected: readonly AffectedMarkup[],
  versionLabel: string,
): { id: string; patch: Pick<MarkupMeta, "status" | "comments"> }[] {
  const byId = new Map(markups.map((m) => [m.id, m]));
  const tag = `[Check-in ${versionLabel}] Drawing changed under this markup.`;
  const patches: { id: string; patch: Pick<MarkupMeta, "status" | "comments"> }[] = [];

  for (const item of affected) {
    const m = byId.get(item.id);
    if (!m) continue;
    const curComments = (m.comments ?? "").trim();
    if (curComments.includes(`[Check-in ${versionLabel}]`) && m.status === "Review") continue;
    const nextComments = curComments.includes(`[Check-in ${versionLabel}]`)
      ? curComments
      : curComments
        ? `${curComments}\n${tag}`
        : tag;
    patches.push({
      id: m.id,
      patch: {
        status: "Review",
        comments: nextComments,
      },
    });
  }

  return patches;
}

/** Summarise a check-in (with slip-sheet & compare counts) in one readable sentence. */
export function describeCheckinImpact(
  impact: CheckinImpact,
  opts: { version: number; slipSheeted: boolean; flaggedCount: number; cloudsAdded: number },
): string {
  const head = opts.slipSheeted
    ? `Checked in as v${opts.version} and slip-sheeted open copy.`
    : `Checked in as v${opts.version}.`;

  const details: string[] = [];
  if (impact.totalChangedRegions === 0 && impact.clouds.length === 0) {
    details.push("No drawing changes found vs previous version.");
  } else {
    const r = Math.max(impact.totalChangedRegions, impact.clouds.length);
    details.push(`${r} changed region${r === 1 ? "" : "s"} detected.`);
    if (opts.flaggedCount > 0) {
      details.push(`${opts.flaggedCount} markup${opts.flaggedCount === 1 ? "" : "s"} flagged for Review.`);
    } else if (impact.affected.length === 0) {
      details.push("No existing markups overlapped changed areas.");
    }
    if (opts.cloudsAdded > 0) {
      details.push(`Added ${opts.cloudsAdded} change cloud${opts.cloudsAdded === 1 ? "" : "s"}.`);
    }
  }
  return `${head} ${details.join(" ")} The check-out is released.`;
}
