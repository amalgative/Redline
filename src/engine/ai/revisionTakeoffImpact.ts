import { collectCompareDiffs, type CompareDiffKind } from "../compare/compareDiffList";
import { rollupAssemblies, type TakeoffAssembly } from "../measure/assemblies";
import { computeBidRollup } from "../measure/bidRollup";
import type { DocCalibration } from "../measure/calibration";
import {
  captureQuantitySnapshot,
  computeQuantityDelta,
  type QuantityDeltaRow,
  type QuantitySnapshot,
} from "../measure/quantityAudit";
import { markupBounds, type Markup } from "../scene/markup";

export interface ImpactedTakeoffItem {
  markupId: string;
  label: string;
  type: string;
  page: number;
  sheetLabel: string;
  diffKinds: CompareDiffKind[];
  cloudIds: string[];
}

export interface RevisionImpactReport {
  diffCloudCount: number;
  impactedMarkups: ImpactedTakeoffItem[];
  untouchedCount: number;
  quantityDeltas: QuantityDeltaRow[];
  baselineLabel: string | null;
  costBefore: number | null;
  costAfter: number | null;
  costDelta: number | null;
}

const BOUNDS_TAKEOFF_TYPES = new Set(["count", "length", "polylength", "area"]);
const REVISION_SUBJECT_RX = /\b(?:addendum|asi|rev(?:ision)?|delta|change\s*order)\b/i;

function labelOf(m: Markup): string {
  const custom = typeof m.custom?.label === "string" ? m.custom.label.trim() : "";
  return custom || (m.subject ?? "").trim() || m.type;
}

function rectsIntersect(
  a: { minX: number; minY: number; maxX: number; maxY: number },
  b: { minX: number; minY: number; maxX: number; maxY: number },
  padPt: number,
): boolean {
  return (
    a.maxX >= b.minX - padPt &&
    a.minX <= b.maxX + padPt &&
    a.maxY >= b.minY - padPt &&
    a.minY <= b.maxY + padPt
  );
}

/**
 * Intersect Compare Documents / revision / addendum clouds against placed
 * takeoff markups, and compute live vs. baseline (or previous open doc)
 * quantity & assembly direct-cost deltas.
 */
export function analyzeRevisionTakeoffImpact(opts: {
  markups: readonly Markup[];
  calibration: DocCalibration | null;
  assemblies: readonly TakeoffAssembly[];
  baseline?: QuantitySnapshot | null;
  otherDocMarkups?: readonly Markup[];
  otherDocCalibration?: DocCalibration | null;
  otherDocLabel?: string;
  padPt?: number;
  sheetLabels?: Record<number, string>;
}): RevisionImpactReport {
  const padPt = opts.padPt ?? 18;
  const sheetFor = (page: number) => opts.sheetLabels?.[page] ?? `p.${page + 1}`;

  // Collect Compare diff clouds + manual addendum/revision cloud markups
  const compare = collectCompareDiffs(opts.markups);
  const compareIds = new Set(compare.items.map((it) => it.markupId));
  const clouds: {
    markupId: string;
    page: number;
    kind: CompareDiffKind;
    bounds: { minX: number; minY: number; maxX: number; maxY: number };
  }[] = compare.items.map((it) => ({
    markupId: it.markupId,
    page: it.page,
    kind: it.kind,
    bounds: it.bounds,
  }));

  for (const m of opts.markups) {
    if (compareIds.has(m.id)) continue;
    if (BOUNDS_TAKEOFF_TYPES.has(m.type)) continue;
    const isCloud =
      m.lineStyle === "cloud" || REVISION_SUBJECT_RX.test(m.subject ?? "");
    if (!isCloud) continue;
    const b = markupBounds(m);
    if (!b) continue;
    clouds.push({
      markupId: m.id,
      page: m.page ?? 0,
      kind: "changed",
      bounds: { minX: b.minX, minY: b.minY, maxX: b.maxX, maxY: b.maxY },
    });
  }

  // Group clouds by page for intersection
  const cloudsByPage = new Map<number, typeof clouds>();
  for (const c of clouds) {
    const arr = cloudsByPage.get(c.page) ?? [];
    arr.push(c);
    cloudsByPage.set(c.page, arr);
  }

  const takeoffs = opts.markups.filter((m) => BOUNDS_TAKEOFF_TYPES.has(m.type));
  const impactedMarkups: ImpactedTakeoffItem[] = [];
  let untouchedCount = 0;

  for (const m of takeoffs) {
    const pg = m.page ?? 0;
    const pageClouds = cloudsByPage.get(pg);
    if (!pageClouds || pageClouds.length === 0) {
      untouchedCount++;
      continue;
    }
    const mb = markupBounds(m);
    if (!mb) {
      untouchedCount++;
      continue;
    }
    const hitKinds = new Set<CompareDiffKind>();
    const hitCloudIds: string[] = [];
    for (const c of pageClouds) {
      if (rectsIntersect(mb, c.bounds, padPt)) {
        hitKinds.add(c.kind);
        hitCloudIds.push(c.markupId);
      }
    }
    if (hitCloudIds.length > 0) {
      impactedMarkups.push({
        markupId: m.id,
        label: labelOf(m),
        type: m.type,
        page: pg,
        sheetLabel: sheetFor(pg),
        diffKinds: [...hitKinds],
        cloudIds: hitCloudIds,
      });
    } else {
      untouchedCount++;
    }
  }

  // Compute live snapshot + assembly cost rollup
  const liveBom = rollupAssemblies(opts.markups, opts.assemblies, opts.calibration);
  const liveBid = computeBidRollup(liveBom, opts.markups, {
    groupBy: "subject",
    overheadPct: 0,
    profitPct: 0,
    taxPct: 0,
  });
  const liveSnap = captureQuantitySnapshot({
    label: "Live",
    phase: "Live",
    reason: "manual",
    markups: opts.markups,
    calibration: opts.calibration,
    bidSummary: liveBid,
  });

  // Resolve baseline (explicit saved snapshot, else previous open document)
  let baseSnap: QuantitySnapshot | null = opts.baseline ?? null;
  if (!baseSnap && opts.otherDocMarkups) {
    const prevBom = rollupAssemblies(
      opts.otherDocMarkups,
      opts.assemblies,
      opts.otherDocCalibration ?? null,
    );
    const prevBid = computeBidRollup(prevBom, opts.otherDocMarkups, {
      groupBy: "subject",
      overheadPct: 0,
      profitPct: 0,
      taxPct: 0,
    });
    baseSnap = captureQuantitySnapshot({
      label: opts.otherDocLabel?.trim() || "Previous Revision",
      phase: "Previous",
      reason: "manual",
      markups: opts.otherDocMarkups,
      calibration: opts.otherDocCalibration ?? null,
      bidSummary: prevBid,
    });
  }

  const quantityDeltas = baseSnap
    ? computeQuantityDelta(baseSnap, liveSnap).filter((d) => d.status !== "unchanged")
    : [];
  const costBefore = baseSnap?.bidSummary ? Number(baseSnap.bidSummary.directSubtotal.toFixed(2)) : null;
  const costAfter = baseSnap?.bidSummary ? Number(liveBid.directSubtotal.toFixed(2)) : null;
  const costDelta =
    costBefore !== null && costAfter !== null
      ? Number((costAfter - costBefore).toFixed(2))
      : null;

  return {
    diffCloudCount: clouds.length,
    impactedMarkups,
    untouchedCount,
    quantityDeltas,
    baselineLabel: baseSnap?.label ?? null,
    costBefore,
    costAfter,
    costDelta,
  };
}

function fmtNum(n: number): string {
  return Number.isInteger(n) ? String(n) : n.toFixed(2);
}

/** Render a revision/addendum takeoff impact report as GFM Markdown tables. */
export function formatRevisionImpactMarkdown(report: RevisionImpactReport): string {
  const lines: string[] = [
    `### Revision / Addendum Impact`,
    `**Summary:** ${report.diffCloudCount} cloud${report.diffCloudCount === 1 ? "" : "s"} · ${report.impactedMarkups.length} impacted · ${report.untouchedCount} untouched`,
  ];
  if (report.costDelta !== null && report.costBefore !== null && report.costAfter !== null) {
    const sign = report.costDelta > 0 ? "+" : "";
    lines.push(
      `**Direct Cost (${report.baselineLabel ?? "Baseline"} → Live):** $${report.costBefore.toFixed(2)} → $${report.costAfter.toFixed(2)} (${sign}$${report.costDelta.toFixed(2)})`,
    );
  }

  if (report.impactedMarkups.length > 0) {
    lines.push(``, `| Takeoff | Sheet | Type | Change | Ref |`, `| --- | --- | --- | --- | --- |`);
    for (const item of report.impactedMarkups.slice(0, 60)) {
      const safeLabel = item.label.replace(/\|/g, "\\|");
      lines.push(
        `| ${safeLabel} | ${item.sheetLabel} | ${item.type} | ${item.diffKinds.join("/")} | #markup:${item.markupId} |`,
      );
    }
  } else {
    lines.push(``, `No takeoff markups intersect current Compare/revision clouds.`);
  }

  if (report.quantityDeltas.length > 0) {
    lines.push(
      ``,
      `#### Quantity Deltas (${report.baselineLabel ?? "Baseline"})`,
      ``,
      `| Subject | Metric | Before | After | Delta | Status |`,
      `| --- | --- | ---: | ---: | ---: | --- |`,
    );
    for (const d of report.quantityDeltas.slice(0, 60)) {
      const sign = d.delta > 0 ? "+" : "";
      lines.push(
        `| ${d.subject.replace(/\|/g, "\\|")} | ${d.metric} | ${fmtNum(d.beforeQty)} | ${fmtNum(d.afterQty)} | ${sign}${fmtNum(d.delta)} ${d.unit} | ${d.status} |`,
      );
    }
  }

  return lines.join("\n");
}

/** Build a grounded Chat prompt for drafting a cited Change-Order / Addendum scope summary. */
export function buildChangeOrderNarrativePrompt(report: RevisionImpactReport): string {
  const lines = [
    `Draft a concise, professional Change-Order / Addendum Scope Impact Summary based strictly on the verified drawing comparison data below.`,
    `Include: (1) Executive Summary, (2) Impacted Sheets & Takeoffs (preserving #markup:<id> references), (3) Quantity & Cost Variance (if provided), and (4) Assumptions / Clarifications.`,
    ``,
    formatRevisionImpactMarkdown(report),
  ];
  return lines.join("\n");
}
