import { PDFDocument } from "pdf-lib";
import { readPdfPageLabels } from "./batchSlipSheet";
import { readMarkupsPayload } from "../export/pdf/payload";
import { resolveAssemblies, rollupAssemblies, type TakeoffAssembly } from "../measure/assemblies";
import { computeBidRollup } from "../measure/bidRollup";
import {
  buildAiaG703Schedule,
  exportAiaG703Csv,
  generateScopeClarifications,
  type AiaG703Schedule,
} from "../measure/bidWorkbook5d";
import { runPreBidTakeoffQa, formatPreBidQaMarkdown, type PreBidQaReport } from "../ai/preBidTakeoffQa";
import { runAddendumAutopilot, type AddendumAutopilotResult } from "../ai/addendumAutopilot";
import {
  buildDrawingKnowledgeGraph,
  formatDrawingGraphMarkdown,
  type DrawingKnowledgeGraph,
} from "../links/drawingGraph";
import type { TextRun } from "../render/PdfRenderer";

export interface HeadlessVdcQaResult {
  documentName: string;
  pageCount: number;
  markupCount: number;
  preBidQa: PreBidQaReport;
  drawingGraph: DrawingKnowledgeGraph;
  criticalCount: number;
  warningCount: number;
  markdown: string;
}

export interface HeadlessVdcSovResult {
  documentName: string;
  schedule: AiaG703Schedule;
  sovCsv: string;
  scopeMarkdown: string;
  grandTotal: number;
}

/**
 * Run headless Pre-Bid Takeoff QA + Drawing Knowledge Graph audit directly on
 * PDF bytes (no browser or DOM required).
 */
async function auditPdfForVdc(
  bytes: Uint8Array,
  documentName: string,
  opts: {
    pageRuns?: readonly { page: number; runs: readonly TextRun[] }[];
    customAssemblies?: readonly TakeoffAssembly[];
  } = {},
): Promise<HeadlessVdcQaResult> {
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  const pageCount = doc.getPageCount();
  const rawLabels = readPdfPageLabels(doc);
  const pageLabels = rawLabels.map((l, i) => l?.trim() || `p.${i + 1}`);
  const payload = await readMarkupsPayload(bytes);

  const markups = payload?.markups ?? [];
  const calibration = payload?.calibration ?? null;
  const spaces = payload?.spaces?.spaces ?? [];
  const links = payload?.links?.hyperlinks ?? [];
  const places = payload?.links?.places ?? [];

  const sheetLabelsRec: Record<number, string> = {};
  pageLabels.forEach((lbl, i) => {
    sheetLabelsRec[i] = lbl;
  });

  const preBidQa = runPreBidTakeoffQa({
    markups,
    calibration,
    spaces,
    sheetLabels: sheetLabelsRec,
  });

  const drawingGraph = buildDrawingKnowledgeGraph({
    pageRuns: opts.pageRuns ?? [],
    pageLabels,
    pageCount,
    existingLinks: links,
    places,
  });

  const criticalCount = preBidQa.counts.critical;
  const warningCount =
    preBidQa.counts.warning + drawingGraph.deadCallouts.length + drawingGraph.orphanDetailPages.length;

  const markdown = [
    `# VDC Headless Audit — ${documentName}`,
    `- **Pages:** ${pageCount} · **Markups:** ${markups.length} · **Critical:** ${criticalCount} · **Warnings:** ${warningCount}`,
    "",
    "## Pre-Bid Takeoff QA",
    formatPreBidQaMarkdown(preBidQa),
    "",
    "## Drawing Knowledge Graph",
    formatDrawingGraphMarkdown(drawingGraph),
  ].join("\n");

  return {
    documentName,
    pageCount,
    markupCount: markups.length,
    preBidQa,
    drawingGraph,
    criticalCount,
    warningCount,
    markdown,
  };
}

/**
 * Extract embedded Redline markups & calibration from PDF bytes and compute a
 * 5D CSI MasterFormat AIA G703 Schedule of Values CSV + Scope Clarifications.
 */
async function exportHeadlessSov(
  bytes: Uint8Array,
  documentName: string,
  opts: {
    customAssemblies?: readonly TakeoffAssembly[];
    regionalFactor?: number;
    retainagePct?: number;
    overheadPct?: number;
    profitPct?: number;
    taxPct?: number;
  } = {},
): Promise<HeadlessVdcSovResult> {
  const payload = await readMarkupsPayload(bytes);
  const markups = payload?.markups ?? [];
  const calibration = payload?.calibration ?? null;
  const spaces = payload?.spaces?.spaces ?? [];
  const assemblies = resolveAssemblies(opts.customAssemblies ?? []);

  const bom = rollupAssemblies(markups, assemblies, calibration);
  const rollup = computeBidRollup(bom, markups, {
    groupBy: "csi",
    overheadPct: opts.overheadPct ?? 10,
    profitPct: opts.profitPct ?? 5,
    taxPct: opts.taxPct ?? 0,
    spaces,
  });
  const schedule = buildAiaG703Schedule(rollup, {
    projectTitle: documentName,
    ...(opts.regionalFactor !== undefined ? { regionalFactor: opts.regionalFactor } : {}),
    ...(opts.retainagePct !== undefined ? { retainagePct: opts.retainagePct } : {}),
  });
  const sovCsv = exportAiaG703Csv(schedule);
  const qa = runPreBidTakeoffQa({ markups, calibration, spaces });
  const scopeMarkdown = generateScopeClarifications({
    summary: rollup,
    qaReport: qa,
    projectTitle: documentName,
  });

  return {
    documentName,
    schedule,
    sovCsv,
    scopeMarkdown,
    grandTotal: schedule.totalScheduledValue,
  };
}

/**
 * Run headless Addendum Autopilot slip-sheet + auto-cloud + takeoff impact
 * delta directly on PDF bytes.
 */
async function slipSheetHeadless(opts: {
  documentName: string;
  baseBytes: Uint8Array;
  addendumName: string;
  addendumBytes: Uint8Array;
  customAssemblies?: readonly TakeoffAssembly[];
  keepSuperseded?: boolean;
}): Promise<AddendumAutopilotResult> {
  const payload = await readMarkupsPayload(opts.baseBytes);
  return runAddendumAutopilot({
    documentName: opts.documentName,
    baseBytes: opts.baseBytes,
    addendumName: opts.addendumName,
    addendumBytes: opts.addendumBytes,
    currentMarkups: payload?.markups ?? [],
    calibration: payload?.calibration ?? null,
    assemblies: resolveAssemblies(opts.customAssemblies ?? []),
    ...(opts.keepSuperseded !== undefined ? { keepSuperseded: opts.keepSuperseded } : {}),
  });
}

export const vdcHeadless = {
  auditPdfForVdc,
  exportHeadlessSov,
  slipSheetHeadless,
};
