import { PDFDocument } from "pdf-lib";
import {
  readPdfPageLabels,
  slipSheetDocument,
  type PageReplacementPlan,
  type SlipDiffPageArgs,
} from "../batch/batchSlipSheet";
import { readMarkupsPayload } from "../export/pdf/payload";
import {
  promoteMarkupsToRecordBundle,
  type RecordPromotionPackage,
} from "../interop/recordBridge";
import { normalizeSheetKey } from "../links/sheetLinks";
import type { TakeoffAssembly } from "../measure/assemblies";
import type { DocCalibration } from "../measure/calibration";
import { captureQuantitySnapshot } from "../measure/quantityAudit";
import { newId, type Markup, type RectangleMarkup } from "../scene/markup";
import {
  analyzeRevisionTakeoffImpact,
  type RevisionImpactReport,
} from "./revisionTakeoffImpact";

export interface AddendumSheetMatch {
  targetPage: number;
  targetLabel: string;
  addendumPage: number;
  addendumLabel: string;
  matchKind: "page-label" | "index-fallback";
}

export interface AddendumAutopilotResult {
  addendumName: string;
  bytes: Uint8Array;
  matchedSheets: AddendumSheetMatch[];
  replacedCount: number;
  supersededAdded: number;
  cloudsAdded: number;
  updatedMarkups: Markup[];
  impact: RevisionImpactReport;
  changeOrderCsv: string;
  summaryMarkdown: string;
  recordPackage: RecordPromotionPackage | null;
}

/**
 * Match addendum pages against base document pages by normalized sheet label
 * (`/PageLabels` or supplied `baseLabels`), falling back to 1-to-1 page index
 * order when neither document carries custom page labels.
 */
export function matchAddendumSheets(
  baseLabels: readonly (string | null | undefined)[],
  addendumLabels: readonly (string | null | undefined)[],
  basePageCount: number,
  addendumPageCount: number,
): AddendumSheetMatch[] {
  const baseIndexByKey = new Map<string, { page: number; label: string }>();
  for (let i = 0; i < basePageCount; i++) {
    const lbl = baseLabels[i]?.trim();
    if (!lbl) continue;
    const nk = normalizeSheetKey(lbl);
    if (nk && !baseIndexByKey.has(nk)) {
      baseIndexByKey.set(nk, { page: i, label: lbl });
    }
  }

  const matches: AddendumSheetMatch[] = [];
  const usedTargets = new Set<number>();

  for (let a = 0; a < addendumPageCount; a++) {
    const aLbl = addendumLabels[a]?.trim();
    if (!aLbl) continue;
    const nk = normalizeSheetKey(aLbl);
    const hit = nk ? baseIndexByKey.get(nk) : undefined;
    if (hit && !usedTargets.has(hit.page)) {
      usedTargets.add(hit.page);
      matches.push({
        targetPage: hit.page,
        targetLabel: hit.label,
        addendumPage: a,
        addendumLabel: aLbl,
        matchKind: "page-label",
      });
    }
  }

  // Fallback when no labels matched: align page-by-page up to the shorter doc.
  if (matches.length === 0) {
    const n = Math.min(basePageCount, addendumPageCount);
    for (let i = 0; i < n; i++) {
      matches.push({
        targetPage: i,
        targetLabel: baseLabels[i]?.trim() || `p.${i + 1}`,
        addendumPage: i,
        addendumLabel: addendumLabels[i]?.trim() || `p.${i + 1}`,
        matchKind: "index-fallback",
      });
    }
  }

  return matches;
}

/**
 * Default lightweight structural diff cloud generator used when no raster
 * renderer callback is supplied (e.g. headless Node CLI or offline fallback):
 * flags replaced sheets with an Addendum revision cloud covering the primary
 * drawing area so downstream takeoff impact analysis always identifies affected
 * markups on replaced sheets.
 */
async function defaultAddendumDiffPage(args: SlipDiffPageArgs): Promise<RectangleMarkup[]> {
  const margin = Math.min(36, args.widthPts * 0.05, args.heightPts * 0.05);
  const w = Math.max(24, args.widthPts - margin * 2);
  const h = Math.max(24, args.heightPts - margin * 2);
  return [
    {
      id: newId(),
      type: "rectangle",
      page: args.outPage,
      layerId: null,
      author: "Addendum Autopilot",
      createdAt: Date.now(),
      subject: "Addendum Revision Cloud",
      comments: `Auto-clouded replaced sheet (p.${args.outPage + 1})`,
      strokeColor: "#dc2626",
      fillColor: "transparent",
      strokeWidth: 1.5,
      strokeOpacity: 0.9,
      fillOpacity: 0,
      lineStyle: "cloud",
      x: margin,
      y: margin,
      width: w,
      height: h,
    },
  ];
}

function csvCell(v: string | number): string {
  const s = String(v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** Export an Addendum Change-Order impact & quantity delta table as RFC-4180 CSV. */
export function exportAddendumChangeOrderCsv(
  addendumName: string,
  matchedSheets: readonly AddendumSheetMatch[],
  impact: RevisionImpactReport,
): string {
  const lines: string[] = [
    ["Addendum", addendumName, "Sheets Replaced", matchedSheets.length, "Diff Clouds", impact.diffCloudCount, "Impacted Takeoffs", impact.impactedMarkups.length]
      .map(csvCell)
      .join(","),
    ["Section", "Sheet / Subject", "Type / Unit", "Before", "After", "Delta", "Notes"]
      .map(csvCell)
      .join(","),
  ];

  for (const m of impact.impactedMarkups) {
    lines.push(
      [
        "Impacted Takeoff",
        `${m.sheetLabel} — ${m.label}`,
        m.type,
        "",
        "",
        "",
        `Overlaps ${m.cloudIds.length} diff cloud(s): ${m.diffKinds.join("/")}`,
      ]
        .map(csvCell)
        .join(","),
    );
  }

  for (const d of impact.quantityDeltas) {
    lines.push(
      [
        "Quantity Delta",
        d.subject,
        d.unit,
        d.beforeQty,
        d.afterQty,
        d.delta,
        d.delta > 0 ? "Increase" : d.delta < 0 ? "Decrease" : "Unchanged",
      ]
        .map(csvCell)
        .join(","),
    );
  }

  if (impact.costBefore !== null && impact.costAfter !== null && impact.costDelta !== null) {
    lines.push(
      [
        "Cost Summary",
        "Direct Assembly Cost",
        "USD",
        impact.costBefore.toFixed(2),
        impact.costAfter.toFixed(2),
        impact.costDelta.toFixed(2),
        impact.costDelta >= 0 ? "Addendum Cost Add" : "Addendum Credit",
      ]
        .map(csvCell)
        .join(","),
    );
  }

  return lines.join("\n");
}

export function formatAddendumAutopilotMarkdown(opts: {
  addendumName: string;
  matchedSheets: readonly AddendumSheetMatch[];
  supersededAdded: number;
  cloudsAdded: number;
  impact: RevisionImpactReport;
}): string {
  const lines: string[] = [
    `### Addendum Autopilot — ${opts.addendumName}`,
    `- **Sheets replaced:** ${opts.matchedSheets.length} (${opts.matchedSheets.map((s) => s.targetLabel).join(", ") || "none"})`,
    `- **Superseded sheets stamped:** ${opts.supersededAdded} · **Revision clouds added:** ${opts.cloudsAdded}`,
    `- **Impacted takeoffs:** ${opts.impact.impactedMarkups.length} · **Untouched:** ${opts.impact.untouchedCount}`,
  ];
  if (opts.impact.costBefore !== null && opts.impact.costAfter !== null && opts.impact.costDelta !== null) {
    const sign = opts.impact.costDelta >= 0 ? "+" : "";
    lines.push(
      `- **Direct Cost Delta:** \$${opts.impact.costBefore.toFixed(2)} → \$${opts.impact.costAfter.toFixed(2)} (**${sign}\$${opts.impact.costDelta.toFixed(2)}**)`,
    );
  }
  if (opts.impact.impactedMarkups.length > 0) {
    lines.push("", "| Sheet | Markup | Type | Diff |", "| --- | --- | --- | --- |");
    for (const it of opts.impact.impactedMarkups.slice(0, 15)) {
      lines.push(`| ${it.sheetLabel} | ${it.label} | ${it.type} | ${it.diffKinds.join(", ")} |`);
    }
  }
  return lines.join("\n");
}

/**
 * One-Click Addendum Autopilot:
 * 1. Captures a pre-addendum quantity baseline snapshot,
 * 2. Matches addendum sheets by `/PageLabels` (or page index fallback),
 * 3. Runs `slipSheetDocument` (`keepSuperseded`, `preserveMarkups`, `resizeToReplacement`,
 *    `autoCloudDiffs`, `flagOverlappingMarkups`),
 * 4. Runs `analyzeRevisionTakeoffImpact` to flag impacted takeoffs & compute cost variance,
 * 5. Builds Change-Order CSV, Markdown summary, and Amalgative Record issue promotion bundle.
 */
export async function runAddendumAutopilot(opts: {
  documentName: string;
  baseBytes: Uint8Array;
  addendumName: string;
  addendumBytes: Uint8Array;
  currentMarkups: readonly Markup[];
  calibration: DocCalibration | null;
  assemblies: readonly TakeoffAssembly[];
  baseLabels?: readonly (string | null | undefined)[];
  keepSuperseded?: boolean;
  diffPage?: (args: SlipDiffPageArgs) => Promise<RectangleMarkup[]>;
}): Promise<AddendumAutopilotResult> {
  const [baseDoc, addDoc] = await Promise.all([
    PDFDocument.load(opts.baseBytes, { updateMetadata: false }),
    PDFDocument.load(opts.addendumBytes, { updateMetadata: false }),
  ]);
  const baseCount = baseDoc.getPageCount();
  const addCount = addDoc.getPageCount();
  const baseLabels = opts.baseLabels?.length ? opts.baseLabels : readPdfPageLabels(baseDoc);
  const addLabels = readPdfPageLabels(addDoc);

  const matchedSheets = matchAddendumSheets(baseLabels, addLabels, baseCount, addCount);
  const baseline = captureQuantitySnapshot({
    label: `Pre-${opts.addendumName}`,
    reason: "slip-sheet",
    markups: opts.currentMarkups,
    calibration: opts.calibration,
  });

  const plan: PageReplacementPlan[] = matchedSheets.map((m) => ({
    targetPage: m.targetPage,
    replacement: { name: opts.addendumName, bytes: opts.addendumBytes },
    replacementPage: m.addendumPage,
  }));

  const slip = await slipSheetDocument(opts.baseBytes, plan, {
    matchBy: "pageLabel",
    keepSuperseded: opts.keepSuperseded ?? true,
    preserveMarkups: true,
    resizeToReplacement: true,
    autoCloudDiffs: true,
    flagOverlappingMarkups: true,
    diffPage: opts.diffPage ?? defaultAddendumDiffPage,
  });

  const payload = await readMarkupsPayload(slip.bytes);
  const updatedMarkups: Markup[] = payload?.markups?.length
    ? payload.markups
    : [...opts.currentMarkups];

  const sheetLabelsRec: Record<number, string> = {};
  for (let i = 0; i < baseLabels.length; i++) {
    const lbl = baseLabels[i]?.trim();
    if (lbl) sheetLabelsRec[i] = lbl;
  }

  const impact = analyzeRevisionTakeoffImpact({
    markups: updatedMarkups,
    calibration: opts.calibration,
    assemblies: opts.assemblies,
    baseline,
    sheetLabels: sheetLabelsRec,
  });

  const changeOrderCsv = exportAddendumChangeOrderCsv(opts.addendumName, matchedSheets, impact);
  const summaryMarkdown = formatAddendumAutopilotMarkdown({
    addendumName: opts.addendumName,
    matchedSheets,
    supersededAdded: slip.supersededAdded,
    cloudsAdded: slip.cloudsAdded,
    impact,
  });

  const impactedSet = new Set(impact.impactedMarkups.map((it) => it.markupId));
  const impactedMarkupsRaw = updatedMarkups.filter((m) => impactedSet.has(m.id));
  const recordPackage =
    impactedMarkupsRaw.length > 0
      ? promoteMarkupsToRecordBundle(impactedMarkupsRaw, {
          documentName: opts.documentName,
          issueType: "rfi",
          revision: opts.addendumName,
          pageLabels: baseLabels,
        })
      : null;

  return {
    addendumName: opts.addendumName,
    bytes: slip.bytes,
    matchedSheets,
    replacedCount: slip.replaced,
    supersededAdded: slip.supersededAdded,
    cloudsAdded: slip.cloudsAdded,
    updatedMarkups,
    impact,
    changeOrderCsv,
    summaryMarkdown,
    recordPackage,
  };
}
