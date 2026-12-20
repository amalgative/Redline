/**
 * Submittal Compliance Matrix exports (`.xlsx` & `.pdf`) (`Track G4`).
 * Exports AI Spec Cross-Check / Submittal vs. Spec / Sheet QA findings as
 * formatted spreadsheets (`buildTablesXlsx`) or executive PDF summaries.
 */

import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import { buildTablesXlsx } from "../export/exportXlsx";
import { winAnsiSafe } from "../export/winAnsi";
import type { SpecFinding, SpecMatrixSheetSummary } from "./specCrossCheck";

export interface ComplianceMatrixExportInput {
  title: string;
  specName?: string;
  generatedAt?: number;
  summaries: readonly SpecMatrixSheetSummary[];
  findings: readonly SpecFinding[];
}

export function exportComplianceMatrixXlsx(input: ComplianceMatrixExportInput): Uint8Array {
  return buildTablesXlsx([
    {
      name: "Summary Matrix",
      headers: ["Sheet / Doc", "Critical", "Warning", "Info", "Status"],
      rows: input.summaries.map((s) => [
        s.sheetLabel,
        String(s.criticalCount),
        String(s.warningCount),
        String(s.infoCount),
        s.status.toUpperCase(),
      ]),
    },
    {
      name: "Detailed Findings",
      headers: ["Severity", "Sheet", "Spec Section", "Trade", "Finding", "Evidence", "Suggested Action"],
      rows: input.findings.map((f) => [
        f.severity.toUpperCase(),
        f.sheetLabel ?? "",
        f.specSection ?? "",
        f.trade ?? "",
        f.title,
        f.drawingEvidence ?? "",
        f.suggestedAction ?? "",
      ]),
    },
  ]);
}

export async function buildComplianceMatrixPdf(input: ComplianceMatrixExportInput): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const pageW = 612;
  const pageH = 792;
  const margin = 42;
  let page = doc.addPage([pageW, pageH]);
  let y = pageH - margin;

  page.drawText(winAnsiSafe(input.title || "Submittal Compliance Matrix"), {
    x: margin,
    y,
    size: 16,
    font: bold,
    color: rgb(0.1, 0.11, 0.14),
  });
  y -= 18;
  const critTotal = input.summaries.reduce((a, s) => a + s.criticalCount, 0);
  const warnTotal = input.summaries.reduce((a, s) => a + s.warningCount, 0);
  const infoTotal = input.summaries.reduce((a, s) => a + s.infoCount, 0);
  page.drawText(
    winAnsiSafe(
      `Critical: ${critTotal}   |   Warning: ${warnTotal}   |   Info: ${infoTotal}${input.specName ? `   |   Spec: ${input.specName}` : ""}`,
    ),
    { x: margin, y, size: 9.5, font: bold, color: rgb(0.3, 0.32, 0.36) },
  );
  y -= 24;

  page.drawText("SHEET COMPLIANCE SUMMARY", { x: margin, y, size: 9, font: bold, color: rgb(0.75, 0.12, 0.12) });
  y -= 14;
  for (const s of input.summaries) {
    if (y < margin + 30) {
      page = doc.addPage([pageW, pageH]);
      y = pageH - margin;
    }
    page.drawText(
      winAnsiSafe(
        `${s.sheetLabel.slice(0, 38)}  —  Crit: ${s.criticalCount}  Warn: ${s.warningCount}  Info: ${s.infoCount}  [${s.status.toUpperCase()}]`,
      ),
      { x: margin, y, size: 9, font, color: rgb(0.14, 0.16, 0.2) },
    );
    y -= 13;
  }

  y -= 14;
  if (y < margin + 60) {
    page = doc.addPage([pageW, pageH]);
    y = pageH - margin;
  }
  page.drawText("DETAILED FINDINGS", { x: margin, y, size: 9, font: bold, color: rgb(0.75, 0.12, 0.12) });
  y -= 14;
  for (const f of input.findings) {
    if (y < margin + 32) {
      page = doc.addPage([pageW, pageH]);
      y = pageH - margin;
    }
    page.drawText(winAnsiSafe(`[${f.severity.toUpperCase()}] ${f.title}`.slice(0, 96)), {
      x: margin,
      y,
      size: 8.5,
      font: bold,
      color:
        f.severity === "critical"
          ? rgb(0.72, 0.12, 0.12)
          : f.severity === "warning"
            ? rgb(0.68, 0.42, 0.04)
            : rgb(0.1, 0.45, 0.2),
    });
    y -= 11;
    const sub = [f.specSection, f.drawingEvidence, f.suggestedAction].filter(Boolean).join(" · ");
    if (sub) {
      page.drawText(winAnsiSafe(sub.slice(0, 108)), {
        x: margin + 10,
        y,
        size: 7.5,
        font,
        color: rgb(0.35, 0.37, 0.42),
      });
      y -= 12;
    }
  }

  return doc.save();
}
