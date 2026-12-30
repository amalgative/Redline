import { PDFDocument } from "pdf-lib";
import { buildZip } from "../export/zipArchive";
import type { Markup } from "../scene/markup";
import type { TakeoffAssembly } from "./assemblies";
import type { AiaG703Schedule } from "./bidWorkbook5d";
import type { DocCalibration } from "./calibration";

export interface TradeBidInviteOptions {
  pdfBytes: Uint8Array;
  projectTitle: string;
  csiFilter?: string;
  schedule: AiaG703Schedule;
  markups: readonly Markup[];
  assemblies: readonly TakeoffAssembly[];
  calibration: DocCalibration | null;
  specExcerpt?: string;
  planRoomInviteUrl?: string;
}

export interface TradeBidInviteResult {
  zipBytes: Uint8Array;
  sheetCount: number;
  lineCount: number;
  csiLabel: string;
  pagesIncluded: number[];
}

function csvCell(v: string | number): string {
  const s = String(v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function normalizeCsiDiv(raw?: string): string {
  if (!raw) return "";
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed || trimmed === "all") return "";
  const m = /(\d{2})/.exec(trimmed);
  return m?.[1] ?? "";
}

function markupCsiDiv(m: Markup, assembliesById: Map<string, TakeoffAssembly>): string {
  const custom = typeof m.custom?.csiDivision === "string" ? m.custom.csiDivision : "";
  const fromCustom = normalizeCsiDiv(custom);
  if (fromCustom) return fromCustom;
  const asmId = (m as { assemblyId?: string }).assemblyId;
  if (asmId) {
    const asm = assembliesById.get(asmId);
    const fromAsm = normalizeCsiDiv(asm?.name);
    if (fromAsm) return fromAsm;
  }
  return normalizeCsiDiv(m.subject);
}

/**
 * Generate a trade-specific Subcontractor Bid-Invite Package (`.zip`) containing:
 * 1. `drawings-subset.pdf` — only the PDF sheets carrying takeoffs for the chosen CSI division,
 * 2. `scope-summary.md` — trade scope brief, sheet index, spec excerpt, and optional Plan Room link,
 * 3. `subcontractor-quote-template.csv` — pre-keyed CSV matching `parseSubcontractorQuoteCsv`
 *    so returned subcontractor bids level back into Redline & Sequence with zero column mapping.
 */
export async function buildTradeBidInviteZip(
  opts: TradeBidInviteOptions,
): Promise<TradeBidInviteResult> {
  const divFilter = normalizeCsiDiv(opts.csiFilter);
  const csiLabel = divFilter ? `CSI Division ${divFilter}` : "All Active Divisions";
  const assembliesById = new Map(opts.assemblies.map((a) => [a.id, a]));

  const matchingRows = divFilter
    ? opts.schedule.rows.filter((r) => normalizeCsiDiv(r.csiCode) === divFilter)
    : [...opts.schedule.rows];

  const matchingMarkups = divFilter
    ? opts.markups.filter((m) => markupCsiDiv(m, assembliesById) === divFilter)
    : [...opts.markups];

  const srcDoc = await PDFDocument.load(opts.pdfBytes, { ignoreEncryption: true });
  const totalPages = srcDoc.getPageCount();
  const pageSet = new Set<number>();
  for (const m of matchingMarkups) {
    const pg = m.page ?? 0;
    if (pg >= 0 && pg < totalPages) pageSet.add(pg);
  }
  if (pageSet.size === 0 && totalPages > 0) pageSet.add(0);
  const pagesIncluded = [...pageSet].sort((a, b) => a - b);

  const subsetDoc = await PDFDocument.create();
  if (pagesIncluded.length > 0) {
    const copied = await subsetDoc.copyPages(srcDoc, pagesIncluded);
    for (const p of copied) subsetDoc.addPage(p);
  }
  const subsetPdfBytes = await subsetDoc.save();

  const sheetList = pagesIncluded.map((p) => `Sheet ${p + 1}`).join(", ");
  const dateStr = new Date().toISOString().slice(0, 10);
  const mdLines = [
    `# Subcontractor Bid Invite — ${opts.projectTitle}`,
    "",
    `- **Trade Scope**: ${csiLabel}`,
    `- **Issued**: ${dateStr}`,
    `- **Included Sheets**: ${sheetList || "None"} (${pagesIncluded.length} page${pagesIncluded.length === 1 ? "" : "s"})`,
    `- **Scope Line Items**: ${matchingRows.length}`,
  ];
  if (opts.planRoomInviteUrl?.trim()) {
    mdLines.push(`- **Live Plan Room**: ${opts.planRoomInviteUrl.trim()}`);
  }
  mdLines.push(
    "",
    "## Bid Instructions",
    "1. Review the attached `drawings-subset.pdf` containing the sheets for your trade scope.",
    "2. Enter your `Unit Price` and `Amount` values in `subcontractor-quote-template.csv` without changing the `CSI Code` column.",
    "3. Return the completed CSV for direct import into Amalgative Redline & Sequence Bid Leveling.",
    "",
    "## Scope Summary",
    "| CSI Code | Scope Description |",
    "|---|---|",
  );
  for (const r of matchingRows) {
    mdLines.push(`| ${r.csiCode} | ${r.description} |`);
  }
  if (opts.specExcerpt?.trim()) {
    mdLines.push("", "## Attached Specification Excerpt", "", opts.specExcerpt.trim().slice(0, 6000));
  }

  // Pre-keyed subcontractor quote template compatible with parseSubcontractorQuoteCsv
  const csvLines = [
    "CSI Code,Scope Description,Quantity,Unit,Unit Price,Amount",
    ...matchingRows.map((r) =>
      [
        csvCell(r.csiCode),
        csvCell(r.description),
        "1",
        "LS",
        "",
        "",
      ].join(","),
    ),
  ];

  const enc = new TextEncoder();
  const zipBytes = buildZip([
    { name: "drawings-subset.pdf", data: subsetPdfBytes },
    { name: "scope-summary.md", data: enc.encode(mdLines.join("\n")) },
    { name: "subcontractor-quote-template.csv", data: enc.encode(csvLines.join("\r\n")) },
  ]);

  return {
    zipBytes,
    sheetCount: pagesIncluded.length,
    lineCount: matchingRows.length,
    csiLabel,
    pagesIncluded,
  };
}
