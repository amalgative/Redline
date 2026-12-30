import { bucketAutoCountByConfidence } from "./autoCountProposal";
import type { LegendToolProposal } from "./legendTakeoffMap";
import type { VisualHit } from "../search/visualSearch";

export interface LegendCountQueueItem {
  key: string;
  symbolName: string;
  code: string;
  discipline: string;
  color: string;
  sampled: boolean;
  previewDataUrl?: string;
  templateSymbolId?: string;
  patchWidth?: number;
  patchHeight?: number;
  patchGrayBase64?: string;
}

const DISCIPLINE_COLORS: Record<string, string> = {
  electrical: "#f59e0b",
  mechanical: "#0ea5e9",
  hvac: "#0ea5e9",
  plumbing: "#14b8a6",
  fire: "#ef4444",
  "fire protection": "#ef4444",
  architectural: "#3b82f6",
  structural: "#8b5cf6",
  finishes: "#ec4899",
  communications: "#6366f1",
};

const FALLBACK_COLORS = [
  "#e53935",
  "#1e88e5",
  "#2e9e4f",
  "#f9a825",
  "#8e24aa",
  "#00897b",
];

function colorForDiscipline(discipline: string, idx: number): string {
  const key = discipline.trim().toLowerCase();
  return DISCIPLINE_COLORS[key] ?? FALLBACK_COLORS[idx % FALLBACK_COLORS.length]!;
}

function normKey(name: string): string {
  return name.trim().toLowerCase().replace(/\s+/g, " ");
}

/**
 * Turn confirmed `count`-typed legend tool proposals into a deduplicated
 * Legend → Batch Auto-Count sampling queue.
 */
export function buildLegendAutoCountQueue(
  proposals: readonly LegendToolProposal[],
): LegendCountQueueItem[] {
  const seen = new Set<string>();
  const out: LegendCountQueueItem[] = [];
  for (const p of proposals) {
    if (p.measureType !== "count") continue;
    const key = normKey(p.symbolName);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push({
      key,
      symbolName: p.symbolName.trim(),
      code: p.code.trim(),
      discipline: p.discipline.trim() || "General",
      color: colorForDiscipline(p.discipline, out.length),
      sampled: false,
    });
  }
  return out;
}

/**
 * Filter multi-symbol visual search hits using confidence tiers and optional
 * Vision Verify decisions:
 * - High confidence (`>= highThreshold`): always kept.
 * - Medium confidence (`>= lowThreshold`): kept unless explicitly rejected (`false`).
 * - Low confidence (`< lowThreshold`): kept only if explicitly approved (`true`).
 */
export function filterLegendHitsWithVisionDecisions(
  hits: readonly VisualHit[],
  decisions?: ReadonlyMap<string, boolean>,
  highThreshold = 0.85,
  lowThreshold = 0.65,
): {
  kept: VisualHit[];
  highCount: number;
  mediumCount: number;
  rejectedCount: number;
} {
  const buckets = bucketAutoCountByConfidence(hits, highThreshold, lowThreshold);
  const kept: VisualHit[] = [];
  let rejectedCount = 0;

  for (const h of buckets.high) {
    kept.push(h);
  }
  for (const h of buckets.medium) {
    if (decisions?.get(h.id) === false) rejectedCount++;
    else kept.push(h);
  }
  for (const h of buckets.low) {
    if (decisions?.get(h.id) === true) kept.push(h);
    else rejectedCount++;
  }

  return {
    kept,
    highCount: buckets.high.length,
    mediumCount: buckets.medium.length,
    rejectedCount,
  };
}
