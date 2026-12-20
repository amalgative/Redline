import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import { winAnsiSafe } from "../export/winAnsi";

export interface InsertTextBlockOptions {
  /** 0-based page index. */
  page: number;
  /** Canonical PDF X coordinate (points, left-to-right). */
  xPt: number;
  /** Canonical PDF Y coordinate (points, bottom-to-top baseline). */
  yPt: number;
  text: string;
  fontSize?: number;
  colorHex?: string;
  fontFamily?: "helvetica" | "times" | "courier";
}

function hexToRgb(hex: string | undefined): { r: number; g: number; b: number } {
  const clean = (hex ?? "#111111").trim().replace(/^#/, "");
  if (/^[0-9a-f]{6}$/i.test(clean)) {
    return {
      r: parseInt(clean.slice(0, 2), 16) / 255,
      g: parseInt(clean.slice(2, 4), 16) / 255,
      b: parseInt(clean.slice(4, 6), 16) / 255,
    };
  }
  return { r: 0.07, g: 0.07, b: 0.07 };
}

/**
 * Append a multi-line styled text block directly onto a PDF page's content stream
 * using `pdf-lib` (byte-level edit, reversible through `useEditTextStore`).
 */
export async function insertTextBlockIntoPage(
  pdfBytes: Uint8Array,
  opts: InsertTextBlockOptions,
): Promise<Uint8Array> {
  const text = opts.text.trim();
  if (!text) throw new Error("Text block content is empty.");
  const doc = await PDFDocument.load(pdfBytes);
  const pages = doc.getPages();
  if (opts.page < 0 || opts.page >= pages.length) {
    throw new Error(`Page index ${opts.page} is out of range (${pages.length} pages).`);
  }
  const page = pages[opts.page]!;
  const fontEnum =
    opts.fontFamily === "times"
      ? StandardFonts.TimesRoman
      : opts.fontFamily === "courier"
        ? StandardFonts.Courier
        : StandardFonts.Helvetica;
  const font = await doc.embedFont(fontEnum);
  const fontSize = Math.max(4, Math.min(200, Number.isFinite(opts.fontSize) ? opts.fontSize! : 12));
  const { r, g, b } = hexToRgb(opts.colorHex);
  const lineHeight = fontSize * 1.25;
  const lines = opts.text.split(/\r?\n/);

  lines.forEach((rawLine, idx) => {
    const safe = winAnsiSafe(rawLine);
    if (!safe) return;
    page.drawText(safe, {
      x: opts.xPt,
      y: opts.yPt - idx * lineHeight,
      size: fontSize,
      font,
      color: rgb(r, g, b),
    });
  });

  return await doc.save();
}
