import { PDFDocument, StandardFonts, rgb } from "pdf-lib";

export interface CoordinationIssueItem {
  id: string;
  title: string;
  status: string;
  author: string;
  page?: number;
  elementId?: string;
  pinId?: string;
  viewpointId?: string;
  comments?: string;
}

export interface CoordinationReportOptions {
  title: string;
  modelName: string;
  issues: readonly CoordinationIssueItem[];
  /** Optional PNG data URL captured from the live 3D viewport. */
  snapshotDataUrl?: string | null;
  generatedAt?: string;
}

function asciiSafe(s: string): string {
  return s.replace(/[^\x20-\x7e]/g, " ");
}

function decodePngDataUrl(dataUrl: string): Uint8Array | null {
  const prefix = "data:image/png;base64,";
  if (!dataUrl.startsWith(prefix)) return null;
  const b64 = dataUrl.slice(prefix.length);
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/**
 * Build a combined 2D+3D Coordination Issue Report PDF pairing linked 2D sheet
 * markups with BIM element/pin/BCF metadata and an embedded 3D snapshot.
 */
export async function buildCoordinationReportPdf(
  opts: CoordinationReportOptions,
): Promise<{ bytes: Uint8Array; pageCount: number }> {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const pageW = 612;
  const pageH = 792;
  const margin = 42;

  let page = pdf.addPage([pageW, pageH]);
  let y = pageH - margin;

  page.drawText(asciiSafe(opts.title), { x: margin, y, size: 16, font: bold, color: rgb(0.08, 0.1, 0.14) });
  y -= 18;
  page.drawText(
    asciiSafe(`Model: ${opts.modelName}   |   Issues: ${opts.issues.length}   |   ${opts.generatedAt ?? new Date().toISOString().slice(0, 10)}`),
    { x: margin, y, size: 9, font, color: rgb(0.35, 0.37, 0.42) },
  );
  y -= 20;

  if (opts.snapshotDataUrl) {
    const pngBytes = decodePngDataUrl(opts.snapshotDataUrl);
    if (pngBytes && pngBytes.length > 0) {
      try {
        const img = await pdf.embedPng(pngBytes);
        const maxW = pageW - margin * 2;
        const maxH = 220;
        const scale = Math.min(maxW / img.width, maxH / img.height, 1);
        const dw = img.width * scale;
        const dh = img.height * scale;
        page.drawImage(img, { x: margin, y: y - dh, width: dw, height: dh });
        y -= dh + 18;
      } catch {
        page.drawText("(3D snapshot could not be embedded)", { x: margin, y, size: 8.5, font, color: rgb(0.5, 0.3, 0.2) });
        y -= 16;
      }
    }
  }

  page.drawText("Linked 2D & 3D Issues", { x: margin, y, size: 11, font: bold, color: rgb(0.12, 0.18, 0.32) });
  y -= 18;

  if (opts.issues.length === 0) {
    page.drawText("No linked 2D markups or 3D issue pins found.", { x: margin, y, size: 9, font, color: rgb(0.4, 0.42, 0.48) });
  } else {
    for (const item of opts.issues) {
      if (y < margin + 52) {
        page = pdf.addPage([pageW, pageH]);
        y = pageH - margin;
      }
      page.drawRectangle({ x: margin, y: y - 34, width: pageW - margin * 2, height: 44, color: rgb(0.95, 0.96, 0.98) });
      page.drawText(asciiSafe(`${item.title} [${item.status || "Open"}]`).slice(0, 72), {
        x: margin + 8,
        y,
        size: 9.5,
        font: bold,
      });
      const refs = [
        item.author ? `Author: ${item.author}` : "",
        item.page !== undefined ? `Sheet: p.${item.page + 1}` : "",
        item.elementId ? `Element: ${item.elementId}` : "",
        item.pinId ? `Pin: ${item.pinId}` : "",
        item.viewpointId ? `VP: ${item.viewpointId}` : "",
      ]
        .filter(Boolean)
        .join(" | ");
      page.drawText(asciiSafe(refs).slice(0, 95), { x: margin + 8, y: y - 13, size: 7.5, font, color: rgb(0.32, 0.35, 0.42) });
      if (item.comments) {
        page.drawText(asciiSafe(item.comments).slice(0, 95), { x: margin + 8, y: y - 25, size: 8, font, color: rgb(0.18, 0.2, 0.25) });
      }
      y -= 52;
    }
  }

  return { bytes: await pdf.save(), pageCount: pdf.getPageCount() };
}
