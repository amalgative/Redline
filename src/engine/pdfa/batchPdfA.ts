import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import { convertToPdfA, type PdfaStandard } from "./convertPdfA";
import type { PdfaFontSource } from "./pdfaFonts";
import { describeDocumentRefusal } from "./pdfaText";

export interface BatchPdfAFileInput {
  name: string;
  bytes: Uint8Array;
}

export type BatchPdfAItemStatus = "converted" | "needsApproval" | "refused" | "error";

export interface BatchPdfAItemResult {
  name: string;
  status: BatchPdfAItemStatus;
  detail: string;
  outputBytes?: Uint8Array;
  missingFonts?: string[];
}

export interface BatchPdfASummary {
  standard: PdfaStandard;
  generatedAt: string;
  total: number;
  convertedCount: number;
  needsApprovalCount: number;
  refusedCount: number;
  errorCount: number;
  items: BatchPdfAItemResult[];
}

const EMPTY_FONT_SOURCE: PdfaFontSource = {
  exact: async () => null,
  lookalikes: () => [],
  face: async () => null,
};

/**
 * Convert multiple PDFs to PDF/A-2b or PDF/A-3b while NEVER silently substituting
 * unembedded lookalike fonts (records `needsApproval` items explicitly).
 */
export async function runBatchPdfAConversion(
  files: readonly BatchPdfAFileInput[],
  opts: {
    standard: PdfaStandard;
    producer?: string;
    fonts?: PdfaFontSource;
    approved?: Readonly<Record<string, string>>;
  },
): Promise<BatchPdfASummary> {
  const items: BatchPdfAItemResult[] = [];
  let convertedCount = 0;
  let needsApprovalCount = 0;
  let refusedCount = 0;
  let errorCount = 0;

  for (const file of files) {
    try {
      const outcome = await convertToPdfA(file.bytes, {
        standard: opts.standard,
        producer: opts.producer ?? "Amalgative Redline",
        nowMs: Date.now(),
        fonts: opts.fonts ?? EMPTY_FONT_SOURCE,
        approved: opts.approved,
      });
      if (outcome.status === "converted") {
        convertedCount++;
        items.push({
          name: file.name,
          status: "converted",
          detail: `Converted to ${opts.standard} (${Math.round(outcome.bytes.byteLength / 1024)} KB)`,
          outputBytes: outcome.bytes,
        });
      } else if (outcome.status === "question") {
        needsApprovalCount++;
        const missingFonts = outcome.fonts.map((f) => f.use.name);
        items.push({
          name: file.name,
          status: "needsApproval",
          detail: `Font approval required: ${missingFonts.join(", ")}`,
          missingFonts,
        });
      } else {
        refusedCount++;
        items.push({
          name: file.name,
          status: "refused",
          detail: outcome.document.map(describeDocumentRefusal).join("; ") || "Document refused for PDF/A conversion.",
        });
      }
    } catch (err) {
      errorCount++;
      items.push({
        name: file.name,
        status: "error",
        detail: err instanceof Error ? err.message : String(err),
      });
    }
  }

  return {
    standard: opts.standard,
    generatedAt: new Date().toISOString(),
    total: files.length,
    convertedCount,
    needsApprovalCount,
    refusedCount,
    errorCount,
    items,
  };
}

function csvEsc(v: string): string {
  return /[",\n\r]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
}

export function buildBatchPdfASummaryCsv(summary: BatchPdfASummary): string {
  const rows = [["File", "Standard", "Status", "Detail"]];
  for (const item of summary.items) {
    rows.push([item.name, summary.standard, item.status, item.detail]);
  }
  return rows.map((r) => r.map(csvEsc).join(",")).join("\n") + "\n";
}

/** Build a clean PDF compliance summary report for a batch PDF/A conversion run. */
export async function buildBatchPdfASummaryPdf(summary: BatchPdfASummary): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);

  let page = doc.addPage([612, 792]);
  let y = 744;

  const drawHeader = () => {
    page.drawText(`Batch ${summary.standard} Summary Report`, {
      x: 48,
      y,
      size: 16,
      font: bold,
      color: rgb(0.11, 0.14, 0.19),
    });
    y -= 20;
    page.drawText(
      `Generated ${summary.generatedAt.slice(0, 19).replace("T", " ")}Z · Total: ${summary.total} · Converted: ${summary.convertedCount} · Needs Approval: ${summary.needsApprovalCount} · Refused: ${summary.refusedCount} · Errors: ${summary.errorCount}`,
      { x: 48, y, size: 8.5, font, color: rgb(0.32, 0.36, 0.42) },
    );
    y -= 24;
    page.drawRectangle({ x: 48, y: y - 4, width: 516, height: 18, color: rgb(0.93, 0.95, 0.97) });
    page.drawText("File", { x: 54, y: y + 1, size: 9, font: bold, color: rgb(0.15, 0.18, 0.24) });
    page.drawText("Status", { x: 250, y: y + 1, size: 9, font: bold, color: rgb(0.15, 0.18, 0.24) });
    page.drawText("Detail", { x: 340, y: y + 1, size: 9, font: bold, color: rgb(0.15, 0.18, 0.24) });
    y -= 22;
  };

  drawHeader();
  for (const item of summary.items) {
    if (y < 54) {
      page = doc.addPage([612, 792]);
      y = 744;
      drawHeader();
    }
    const col =
      item.status === "converted"
        ? rgb(0.06, 0.52, 0.24)
        : item.status === "needsApproval"
          ? rgb(0.75, 0.45, 0.05)
          : rgb(0.75, 0.12, 0.12);
    page.drawText(item.name.slice(0, 34), { x: 54, y, size: 8.5, font, color: rgb(0.15, 0.18, 0.24) });
    page.drawText(item.status, { x: 250, y, size: 8.5, font: bold, color: col });
    page.drawText(item.detail.slice(0, 44), { x: 340, y, size: 8, font, color: rgb(0.28, 0.32, 0.38) });
    y -= 16;
  }

  return await doc.save();
}
