import type { VisualHit } from "../search/visualSearch";

export interface AutoCountProposalSummary {
  total: number;
  selected: number;
  excluded: number;
  pageCount: number;
  minScore: number;
  maxScore: number;
}

export type AutoCountConfidenceTier = "high" | "medium" | "low";

export interface AutoCountConfidenceBuckets {
  high: VisualHit[];
  medium: VisualHit[];
  low: VisualHit[];
}

/** Bucket visual search hits into High / Medium / Low confidence tiers. */
export function bucketAutoCountByConfidence(
  hits: readonly VisualHit[],
  highThreshold = 0.85,
  lowThreshold = 0.65,
): AutoCountConfidenceBuckets {
  const high: VisualHit[] = [];
  const medium: VisualHit[] = [];
  const low: VisualHit[] = [];
  for (const h of hits) {
    if (h.score >= highThreshold) high.push(h);
    else if (h.score >= lowThreshold) medium.push(h);
    else low.push(h);
  }
  return { high, medium, low };
}

/** Build a compact JSON verification prompt for borderline visual auto-count candidates. */
export function buildAutoCountVerifyPrompt(
  borderline: readonly VisualHit[],
  symbolLabel = "target symbol",
): string {
  const rows = borderline.slice(0, 40).map((h) => ({
    id: h.id,
    page: h.page + 1,
    score: Number(h.score.toFixed(3)),
    rotation: h.rotation,
    bounds: {
      x: Math.round(h.bounds.minX),
      y: Math.round(h.bounds.minY),
      w: Math.round(h.bounds.maxX - h.bounds.minX),
      h: Math.round(h.bounds.maxY - h.bounds.minY),
    },
  }));
  return [
    `Review these borderline visual symbol matches for "${symbolLabel}".`,
    "Return ONLY a JSON object mapping each hit id to true (keep) or false (reject).",
    "Example: {\"h1\": true, \"h2\": false}",
    JSON.stringify(rows),
  ].join("\n");
}

/** Tolerantly parse JSON keep/reject decisions from AI output (strips markdown fences/prose). */
export function parseAutoCountVerifyDecisions(
  rawText: string,
  validIds: ReadonlySet<string>,
): Map<string, boolean> {
  const out = new Map<string, boolean>();
  const trimmed = rawText.trim();
  if (!trimmed) return out;
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(trimmed)?.[1];
  const candidate = fenced ?? trimmed;
  const braceStart = candidate.indexOf("{");
  const braceEnd = candidate.lastIndexOf("}");
  if (braceStart < 0 || braceEnd <= braceStart) return out;
  try {
    const parsed = JSON.parse(candidate.slice(braceStart, braceEnd + 1)) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return out;
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (validIds.has(k) && typeof v === "boolean") out.set(k, v);
    }
  } catch {
    return out;
  }
  return out;
}

/** Stable identifier for a visual search hit across re-sorting and candidate review. */
export function visualHitKey(hit: VisualHit): string {
  return `${hit.docId}:${hit.page}:${Math.round(hit.bounds.minX * 10)}:${Math.round(hit.bounds.minY * 10)}:${hit.symbolId ?? ""}`;
}

/**
 * Filter hits by minimum ZNCC score and return only candidates not excluded by
 * the user during visual auto-count review.
 */
export function filterAndSelectAutoCountHits(
  hits: readonly VisualHit[],
  opts: { minScore: number; excludedKeys: ReadonlySet<string> },
): { candidates: VisualHit[]; selected: VisualHit[] } {
  const candidates =
    opts.minScore <= 0 ? [...hits] : hits.filter((h) => h.score >= opts.minScore);
  const selected = candidates.filter((h) => !opts.excludedKeys.has(visualHitKey(h)));
  return { candidates, selected };
}

/** Summarize auto-count candidate review counts and score range. */
export function summarizeAutoCountProposal(
  candidates: readonly VisualHit[],
  selected: readonly VisualHit[],
): AutoCountProposalSummary {
  const pages = new Set(candidates.map((h) => `${h.docId}:${h.page}`));
  let minScore = 1;
  let maxScore = 0;
  for (const h of candidates) {
    if (h.score < minScore) minScore = h.score;
    if (h.score > maxScore) maxScore = h.score;
  }
  return {
    total: candidates.length,
    selected: selected.length,
    excluded: Math.max(0, candidates.length - selected.length),
    pageCount: pages.size,
    minScore: candidates.length ? minScore : 0,
    maxScore: candidates.length ? maxScore : 0,
  };
}
