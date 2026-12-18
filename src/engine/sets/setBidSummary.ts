import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import { buildTablesXlsx } from "../export/exportXlsx";
import { winAnsiSafe } from "../export/winAnsi";
import { rollupAssemblies, type AssemblyRollupRow, type TakeoffAssembly } from "../measure/assemblies";
import { resolveCalibration, type DocCalibration } from "../measure/calibration";
import { computeMeasurement } from "../measure/measurement";
import type { Markup } from "../scene/markup";

export interface SetBidSheetInput {
  fileName: string;
  sheetLabel: string;
  pageIndex: number;
  isSuperseded?: boolean;
  markups: readonly Markup[];
  calibration: DocCalibration | null;
}

export interface SetSheetBidRow {
  sheetLabel: string;
  fileName: string;
  pageNumber: number;
  markupCount: number;
  totalLength: number;
  totalArea: number;
  totalVolume: number;
  totalCount: number;
  estimatedCost: number;
}

export interface SetSubjectBidRow {
  subject: string;
  markupCount: number;
  totalLength: number;
  totalArea: number;
  totalVolume: number;
  totalCount: number;
  estimatedCost: number;
}

export interface SetBidSummary {
  setName: string;
  generatedAt: string;
  sheetCount: number;
  supersededSkipped: number;
  markupCount: number;
  totalLength: number;
  totalArea: number;
  totalVolume: number;
  totalCount: number;
  totalEstimatedCost: number;
  sheets: SetSheetBidRow[];
  subjects: SetSubjectBidRow[];
  assemblyBom: AssemblyRollupRow[];
}

function round2(n: number): number {
  return Number(n.toFixed(2));
}

function round3(n: number): number {
  return Number(n.toFixed(3));
}

/**
 * Aggregate measurements, counts, and parametric assembly BOM costs across every
 * active sheet in a Set (excluding superseded sheets unless requested).
 */
export function computeSetBidSummary(opts: {
  setName: string;
  sheets: readonly SetBidSheetInput[];
  assemblies: readonly TakeoffAssembly[];
  includeSuperseded?: boolean;
}): SetBidSummary {
  const sheetRows: SetSheetBidRow[] = [];
  const subjectMap = new Map<string, SetSubjectBidRow>();
  const bomMap = new Map<string, AssemblyRollupRow>();
  let supersededSkipped = 0;

  for (const sheet of opts.sheets) {
    if (sheet.isSuperseded && !opts.includeSuperseded) {
      supersededSkipped += 1;
      continue;
    }

    const pageMarkups = sheet.markups.filter((m) => m.page === sheet.pageIndex && !m.hidden && m.type !== "legend");
    const pageCal = sheet.calibration ? resolveCalibration(sheet.calibration, sheet.pageIndex) : undefined;
    const sheetBom = rollupAssemblies(pageMarkups, opts.assemblies, sheet.calibration);
    const costByMarkup = new Map<string, number>();

    for (const row of sheetBom) {
      const k = `${row.assemblyId}::${row.componentId}`;
      const existing = bomMap.get(k);
      if (!existing) {
        bomMap.set(k, { ...row, markupIds: [...row.markupIds] });
      } else {
        existing.quantity = Number((existing.quantity + row.quantity).toFixed(4));
        existing.totalCost = round2(existing.totalCost + row.totalCost);
        for (const id of row.markupIds) {
          if (!existing.markupIds.includes(id)) existing.markupIds.push(id);
        }
      }
    }

    // Per-markup assembly cost attribution (prorated when a BOM row tracks multiple markups).
    if (opts.assemblies.length > 0) {
      for (const m of pageMarkups) {
        if (!m.assemblyId) continue;
        const single = rollupAssemblies([m], opts.assemblies, sheet.calibration);
        const sum = single.reduce((acc, r) => acc + r.totalCost, 0);
        if (sum > 0) costByMarkup.set(m.id, round2(sum));
      }
    }

    let sLen = 0;
    let sArea = 0;
    let sVol = 0;
    let sCnt = 0;
    let sCost = 0;

    for (const m of pageMarkups) {
      const meas = computeMeasurement(m, pageCal);
      let mLen = 0;
      let mArea = 0;
      let mVol = 0;
      let mCnt = 0;

      if (m.type === "count") {
        mCnt = 1;
      } else if (meas) {
        if (meas.kind === "length") mLen = meas.value;
        else if (meas.kind === "area") {
          mArea = meas.value;
          if (typeof m.depth === "number" && Number.isFinite(m.depth) && m.depth > 0) {
            mVol = meas.value * m.depth;
          }
        }
      }
      const mCost = costByMarkup.get(m.id) ?? 0;

      sLen += mLen;
      sArea += mArea;
      sVol += mVol;
      sCnt += mCnt;
      sCost += mCost;

      const subj = (m.subject || "").trim() || "(No Subject)";
      const acc = subjectMap.get(subj) ?? {
        subject: subj,
        markupCount: 0,
        totalLength: 0,
        totalArea: 0,
        totalVolume: 0,
        totalCount: 0,
        estimatedCost: 0,
      };
      acc.markupCount += 1;
      acc.totalLength = round3(acc.totalLength + mLen);
      acc.totalArea = round3(acc.totalArea + mArea);
      acc.totalVolume = round3(acc.totalVolume + mVol);
      acc.totalCount += mCnt;
      acc.estimatedCost = round2(acc.estimatedCost + mCost);
      subjectMap.set(subj, acc);
    }

    sheetRows.push({
      sheetLabel: sheet.sheetLabel,
      fileName: sheet.fileName,
      pageNumber: sheet.pageIndex + 1,
      markupCount: pageMarkups.length,
      totalLength: round3(sLen),
      totalArea: round3(sArea),
      totalVolume: round3(sVol),
      totalCount: sCnt,
      estimatedCost: round2(sCost),
    });
  }

  const subjects = [...subjectMap.values()].sort(
    (a, b) => b.estimatedCost - a.estimatedCost || b.markupCount - a.markupCount || a.subject.localeCompare(b.subject),
  );
  const assemblyBom = [...bomMap.values()].sort(
    (a, b) => b.totalCost - a.totalCost || a.assemblyName.localeCompare(b.assemblyName),
  );

  return {
    setName: opts.setName || "Untitled Set",
    generatedAt: new Date().toISOString().slice(0, 10),
    sheetCount: sheetRows.length,
    supersededSkipped,
    markupCount: sheetRows.reduce((s, r) => s + r.markupCount, 0),
    totalLength: round3(sheetRows.reduce((s, r) => s + r.totalLength, 0)),
    totalArea: round3(sheetRows.reduce((s, r) => s + r.totalArea, 0)),
    totalVolume: round3(sheetRows.reduce((s, r) => s + r.totalVolume, 0)),
    totalCount: sheetRows.reduce((s, r) => s + r.totalCount, 0),
    totalEstimatedCost: round2(assemblyBom.reduce((s, r) => s + r.totalCost, 0)),
    sheets: sheetRows,
    subjects,
    assemblyBom,
  };
}

/**
 * Build a 3-sheet OOXML `.xlsx` bid summary workbook across the Set.
 */
export function buildSetBidSummaryXlsx(summary: SetBidSummary): Uint8Array {
  return buildTablesXlsx([
    {
      name: "Bid Overview",
      headers: ["Subject / Discipline", "Markups", "Length", "Area", "Volume", "Count", "Est. Cost ($)"],
      rows: [
        ...summary.subjects.map((r) => [
          r.subject,
          r.markupCount,
          r.totalLength,
          r.totalArea,
          r.totalVolume,
          r.totalCount,
          r.estimatedCost,
        ]),
        [
          "GRAND TOTAL",
          summary.markupCount,
          summary.totalLength,
          summary.totalArea,
          summary.totalVolume,
          summary.totalCount,
          summary.totalEstimatedCost,
        ],
      ],
    },
    {
      name: "Sheet Breakdown",
      headers: ["Sheet Label", "File", "Page", "Markups", "Length", "Area", "Volume", "Count", "Est. Cost ($)"],
      rows: summary.sheets.map((s) => [
        s.sheetLabel,
        s.fileName,
        s.pageNumber,
        s.markupCount,
        s.totalLength,
        s.totalArea,
        s.totalVolume,
        s.totalCount,
        s.estimatedCost,
      ]),
    },
    {
      name: "Assembly BOM",
      headers: ["Assembly", "Component", "Unit", "Quantity", "Est. Cost ($)", "Markups"],
      rows: summary.assemblyBom.map((b) => [
        b.assemblyName,
        b.componentName,
        b.unit,
        b.quantity,
        b.totalCost,
        b.markupIds.length,
      ]),
    },
  ]);
}

const LETTER_W = 612;
const LETTER_H = 792;

/**
 * Build a Letter-size Set Bid Cover Sheet PDF summarizing active sheets,
 * subjects, and assembly BOM line items.
 */
export async function buildSetBidSummaryPdf(summary: SetBidSummary): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([LETTER_W, LETTER_H]);
  const regular = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);

  page.drawRectangle({ x: 0, y: LETTER_H - 64, width: LETTER_W, height: 64, color: rgb(0.11, 0.12, 0.15) });
  page.drawRectangle({ x: 0, y: LETTER_H - 67, width: LETTER_W, height: 3, color: rgb(0.75, 0.12, 0.12) });
  page.drawText(winAnsiSafe(`SET BID SUMMARY — ${summary.setName}`).slice(0, 68), {
    x: 40,
    y: LETTER_H - 34,
    size: 15,
    font: bold,
    color: rgb(1, 1, 1),
  });
  page.drawText(
    winAnsiSafe(
      `Generated ${summary.generatedAt} | Active Sheets: ${summary.sheetCount} | Markups: ${summary.markupCount}` +
        (summary.supersededSkipped > 0 ? ` | Superseded Skipped: ${summary.supersededSkipped}` : ""),
    ),
    { x: 40, y: LETTER_H - 52, size: 8.5, font: regular, color: rgb(0.84, 0.86, 0.9) },
  );

  // KPI strip
  const kpis = [
    { label: "Active Sheets", value: String(summary.sheetCount) },
    { label: "Total Length", value: String(summary.totalLength) },
    { label: "Total Area", value: String(summary.totalArea) },
    { label: "Est. Assembly Cost", value: `$${summary.totalEstimatedCost.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` },
  ];
  const cardW = (LETTER_W - 80 - 24) / 4;
  kpis.forEach((k, idx) => {
    const x = 40 + idx * (cardW + 8);
    const y = LETTER_H - 134;
    page.drawRectangle({
      x,
      y,
      width: cardW,
      height: 52,
      color: rgb(0.97, 0.975, 0.985),
      borderColor: rgb(0.82, 0.84, 0.88),
      borderWidth: 0.75,
    });
    page.drawText(winAnsiSafe(k.label), { x: x + 8, y: y + 34, size: 8, font: regular, color: rgb(0.4, 0.43, 0.48) });
    page.drawText(winAnsiSafe(k.value).slice(0, 18), { x: x + 8, y: y + 14, size: 12, font: bold, color: rgb(0.12, 0.14, 0.18) });
  });

  let y = LETTER_H - 166;
  page.drawText("Subject Breakdown", { x: 40, y, size: 11, font: bold, color: rgb(0.12, 0.14, 0.18) });
  y -= 16;
  page.drawText("Subject", { x: 40, y, size: 8.5, font: bold, color: rgb(0.35, 0.37, 0.42) });
  page.drawText("Count", { x: 250, y, size: 8.5, font: bold, color: rgb(0.35, 0.37, 0.42) });
  page.drawText("Length", { x: 310, y, size: 8.5, font: bold, color: rgb(0.35, 0.37, 0.42) });
  page.drawText("Area", { x: 385, y, size: 8.5, font: bold, color: rgb(0.35, 0.37, 0.42) });
  page.drawText("Est. Cost", { x: 480, y, size: 8.5, font: bold, color: rgb(0.35, 0.37, 0.42) });
  y -= 14;

  const subjectSlice = summary.subjects.slice(0, 12);
  if (subjectSlice.length === 0) {
    page.drawText("No markups recorded across Set sheets.", { x: 40, y, size: 9, font: regular, color: rgb(0.45, 0.47, 0.5) });
    y -= 16;
  } else {
    for (const r of subjectSlice) {
      page.drawText(winAnsiSafe(r.subject).slice(0, 34), { x: 40, y, size: 8.5, font: regular, color: rgb(0.15, 0.17, 0.2) });
      page.drawText(String(r.markupCount), { x: 250, y, size: 8.5, font: regular, color: rgb(0.15, 0.17, 0.2) });
      page.drawText(String(r.totalLength), { x: 310, y, size: 8.5, font: regular, color: rgb(0.15, 0.17, 0.2) });
      page.drawText(String(r.totalArea), { x: 385, y, size: 8.5, font: regular, color: rgb(0.15, 0.17, 0.2) });
      page.drawText(`$${r.estimatedCost.toFixed(2)}`, { x: 480, y, size: 8.5, font: regular, color: rgb(0.15, 0.17, 0.2) });
      y -= 14;
    }
  }

  y -= 14;
  page.drawText("Assembly Bill of Materials (BOM)", { x: 40, y, size: 11, font: bold, color: rgb(0.12, 0.14, 0.18) });
  y -= 16;
  page.drawText("Assembly / Component", { x: 40, y, size: 8.5, font: bold, color: rgb(0.35, 0.37, 0.42) });
  page.drawText("Unit", { x: 310, y, size: 8.5, font: bold, color: rgb(0.35, 0.37, 0.42) });
  page.drawText("Quantity", { x: 385, y, size: 8.5, font: bold, color: rgb(0.35, 0.37, 0.42) });
  page.drawText("Total Cost", { x: 480, y, size: 8.5, font: bold, color: rgb(0.35, 0.37, 0.42) });
  y -= 14;

  const bomSlice = summary.assemblyBom.slice(0, 14);
  if (bomSlice.length === 0) {
    page.drawText("No parametric assemblies assigned in Set markups.", { x: 40, y, size: 9, font: regular, color: rgb(0.45, 0.47, 0.5) });
  } else {
    for (const b of bomSlice) {
      if (y < 48) break;
      page.drawText(winAnsiSafe(`${b.assemblyName} - ${b.componentName}`).slice(0, 44), {
        x: 40,
        y,
        size: 8.5,
        font: regular,
        color: rgb(0.15, 0.17, 0.2),
      });
      page.drawText(winAnsiSafe(b.unit).slice(0, 10), { x: 310, y, size: 8.5, font: regular, color: rgb(0.15, 0.17, 0.2) });
      page.drawText(String(b.quantity), { x: 385, y, size: 8.5, font: regular, color: rgb(0.15, 0.17, 0.2) });
      page.drawText(`$${b.totalCost.toFixed(2)}`, { x: 480, y, size: 8.5, font: regular, color: rgb(0.15, 0.17, 0.2) });
      y -= 14;
    }
  }

  return doc.save();
}
