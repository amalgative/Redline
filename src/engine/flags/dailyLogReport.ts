import { PDFDocument, StandardFonts, rgb, type PDFImage, type PDFFont, type PDFPage } from "pdf-lib";
import { winAnsiSafe } from "../export/winAnsi";
import { collectFieldMedia, type FieldMediaItem } from "../scene/fieldMediaGallery";
import type { Markup } from "../scene/markup";
import type { FlagRecord } from "./flags";
import { collectPunchItems, decodeDataUrl, summarizePunchItems, type PunchItem } from "./punchList";

export interface DailyLogOptions {
  project?: string;
  date?: string;
  weather?: string;
  inspector?: string;
  notes?: string;
  pageLabel?: (page: number) => string;
}

const PAGE_W = 612;
const PAGE_H = 792;
const MARGIN = 36;
const CONTENT_W = PAGE_W - MARGIN * 2;
const BOTTOM_Y = MARGIN + 24;

function wrapText(text: string, font: PDFFont, size: number, maxWidth: number): string[] {
  const safe = winAnsiSafe(text).replace(/\s+/g, " ").trim();
  if (!safe) return [];
  const words = safe.split(" ");
  const lines: string[] = [];
  let line = "";
  for (const w of words) {
    const candidate = line ? `${line} ${w}` : w;
    if (font.widthOfTextAtSize(candidate, size) <= maxWidth) {
      line = candidate;
    } else {
      if (line) lines.push(line);
      line = w;
    }
  }
  if (line) lines.push(line);
  return lines;
}

function drawHeaderBar(page: PDFPage, bold: PDFFont, regular: PDFFont, opts: DailyLogOptions, pageNum: number): number {
  page.drawRectangle({ x: 0, y: PAGE_H - 58, width: PAGE_W, height: 58, color: rgb(0.11, 0.13, 0.16) });
  page.drawRectangle({ x: 0, y: PAGE_H - 61, width: PAGE_W, height: 3, color: rgb(0.75, 0.14, 0.14) });
  const title = winAnsiSafe(opts.project?.trim() ? `${opts.project.trim()} — Field Daily Log` : "Field Daily Log & Inspection Report");
  page.drawText(title, { x: MARGIN, y: PAGE_H - 29, size: 13.5, font: bold, color: rgb(1, 1, 1) });
  const dateStr = opts.date?.trim() || new Date().toISOString().slice(0, 10);
  const subParts = [dateStr];
  if (opts.weather?.trim()) subParts.push(`Weather: ${opts.weather.trim()}`);
  if (opts.inspector?.trim()) subParts.push(`Inspector: ${opts.inspector.trim()}`);
  subParts.push(`Page ${pageNum}`);
  page.drawText(winAnsiSafe(subParts.join("  |  ")), {
    x: MARGIN,
    y: PAGE_H - 46,
    size: 8.5,
    font: regular,
    color: rgb(0.84, 0.87, 0.91),
  });
  return PAGE_H - 80;
}

/**
 * Compile punch items, field photos, audio/video notes, and inspection metadata
 * into a dated multi-page Field Daily Log / Inspection Report PDF.
 */
export async function buildDailyLogPdf(
  markups: readonly Markup[],
  flags: readonly FlagRecord[],
  opts: DailyLogOptions = {},
): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const regular = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);

  const punches: PunchItem[] = collectPunchItems(markups);
  const summary = summarizePunchItems(punches);
  const media: FieldMediaItem[] = collectFieldMedia(markups, flags);
  const photos = media.filter((m) => m.kind === "photo");
  const audioCount = media.filter((m) => m.kind === "audio").length;
  const videoCount = media.filter((m) => m.kind === "video").length;
  const labelOf = opts.pageLabel ?? ((p: number) => `p.${p + 1}`);

  let pageNum = 1;
  let page = doc.addPage([PAGE_W, PAGE_H]);
  let y = drawHeaderBar(page, bold, regular, opts, pageNum);

  const ensureSpace = (needed: number) => {
    if (y - needed >= BOTTOM_Y) return;
    pageNum++;
    page = doc.addPage([PAGE_W, PAGE_H]);
    y = drawHeaderBar(page, bold, regular, opts, pageNum);
  };

  // Summary strip
  const cardH = 44;
  ensureSpace(cardH + 14);
  const boxes = [
    { label: "Total Punch", value: String(summary.total), col: rgb(0.15, 0.17, 0.22) },
    { label: "Open", value: String(summary.open), col: rgb(0.75, 0.14, 0.14) },
    { label: "In Progress", value: String(summary.in_progress), col: rgb(0.72, 0.45, 0.05) },
    { label: "Verified / Closed", value: String(summary.verified + summary.closed), col: rgb(0.11, 0.52, 0.28) },
    { label: "Field Photos", value: String(photos.length), col: rgb(0.16, 0.36, 0.65) },
    { label: "Audio / Video", value: `${audioCount} / ${videoCount}`, col: rgb(0.32, 0.35, 0.42) },
  ];
  const gap = 6;
  const bw = (CONTENT_W - gap * (boxes.length - 1)) / boxes.length;
  boxes.forEach((b, i) => {
    const bx = MARGIN + i * (bw + gap);
    page.drawRectangle({
      x: bx,
      y: y - cardH,
      width: bw,
      height: cardH,
      color: rgb(0.96, 0.97, 0.98),
      borderColor: rgb(0.84, 0.86, 0.89),
      borderWidth: 0.75,
    });
    page.drawText(winAnsiSafe(b.value), { x: bx + 8, y: y - 20, size: 13, font: bold, color: b.col });
    page.drawText(winAnsiSafe(b.label), { x: bx + 8, y: y - 34, size: 7, font: regular, color: rgb(0.35, 0.38, 0.43) });
  });
  y -= cardH + 18;

  // Inspection notes
  if (opts.notes?.trim()) {
    const noteLines = wrapText(opts.notes.trim(), regular, 9, CONTENT_W - 16);
    const boxH = 22 + noteLines.length * 12;
    ensureSpace(boxH + 12);
    page.drawText("Inspection Notes", { x: MARGIN, y, size: 10.5, font: bold, color: rgb(0.12, 0.14, 0.18) });
    y -= 6;
    page.drawRectangle({
      x: MARGIN,
      y: y - boxH,
      width: CONTENT_W,
      height: boxH,
      color: rgb(0.98, 0.98, 0.99),
      borderColor: rgb(0.86, 0.88, 0.91),
      borderWidth: 0.6,
    });
    let ny = y - 16;
    for (const line of noteLines) {
      page.drawText(line, { x: MARGIN + 8, y: ny, size: 9, font: regular, color: rgb(0.18, 0.2, 0.25) });
      ny -= 12;
    }
    y -= boxH + 16;
  }

  // Punch findings table
  ensureSpace(44);
  page.drawText(`Punch Findings (${punches.length})`, {
    x: MARGIN,
    y,
    size: 10.5,
    font: bold,
    color: rgb(0.12, 0.14, 0.18),
  });
  y -= 15;

  const drawTableHeader = () => {
    page.drawRectangle({ x: MARGIN, y: y - 14, width: CONTENT_W, height: 18, color: rgb(0.92, 0.93, 0.95) });
    page.drawText("#", { x: MARGIN + 6, y: y - 9, size: 8, font: bold, color: rgb(0.2, 0.22, 0.26) });
    page.drawText("Sheet", { x: MARGIN + 48, y: y - 9, size: 8, font: bold, color: rgb(0.2, 0.22, 0.26) });
    page.drawText("Trade", { x: MARGIN + 102, y: y - 9, size: 8, font: bold, color: rgb(0.2, 0.22, 0.26) });
    page.drawText("Status", { x: MARGIN + 186, y: y - 9, size: 8, font: bold, color: rgb(0.2, 0.22, 0.26) });
    page.drawText("Finding / Comments", { x: MARGIN + 264, y: y - 9, size: 8, font: bold, color: rgb(0.2, 0.22, 0.26) });
    y -= 20;
  };

  if (punches.length === 0) {
    page.drawText("No punch items recorded for this document.", {
      x: MARGIN,
      y,
      size: 9,
      font: regular,
      color: rgb(0.4, 0.43, 0.48),
    });
    y -= 20;
  } else {
    drawTableHeader();
    for (const p of punches) {
      const desc = [p.title, p.comments].filter(Boolean).join(" — ");
      const descLines = wrapText(desc || p.title, regular, 8, CONTENT_W - 270).slice(0, 4);
      const rowH = Math.max(18, 6 + Math.max(1, descLines.length) * 10.5);
      if (y - rowH < BOTTOM_Y) {
        pageNum++;
        page = doc.addPage([PAGE_W, PAGE_H]);
        y = drawHeaderBar(page, bold, regular, opts, pageNum);
        drawTableHeader();
      }
      page.drawLine({
        start: { x: MARGIN, y: y - rowH },
        end: { x: PAGE_W - MARGIN, y: y - rowH },
        thickness: 0.4,
        color: rgb(0.86, 0.88, 0.9),
      });
      page.drawText(winAnsiSafe(p.number).slice(0, 8), { x: MARGIN + 6, y: y - 10, size: 8, font: bold, color: rgb(0.15, 0.17, 0.21) });
      page.drawText(winAnsiSafe(labelOf(p.page)).slice(0, 10), { x: MARGIN + 48, y: y - 10, size: 8, font: regular, color: rgb(0.25, 0.28, 0.33) });
      page.drawText(winAnsiSafe(p.trade).slice(0, 16), { x: MARGIN + 102, y: y - 10, size: 8, font: regular, color: rgb(0.25, 0.28, 0.33) });
      page.drawText(winAnsiSafe(p.punchStatus.replace(/_/g, " ")).slice(0, 15), { x: MARGIN + 186, y: y - 10, size: 8, font: regular, color: rgb(0.25, 0.28, 0.33) });
      let dy = y - 10;
      for (const dl of descLines) {
        page.drawText(dl, { x: MARGIN + 264, y: dy, size: 8, font: regular, color: rgb(0.15, 0.17, 0.21) });
        dy -= 10.5;
      }
      y -= rowH;
    }
    y -= 14;
  }

  // Embedded site photo gallery (2 columns)
  if (photos.length > 0) {
    ensureSpace(168);
    page.drawText(`Site Photos (${photos.length})`, {
      x: MARGIN,
      y,
      size: 10.5,
      font: bold,
      color: rgb(0.12, 0.14, 0.18),
    });
    y -= 14;

    const colGap = 12;
    const cellW = (CONTENT_W - colGap) / 2;
    const imgBoxH = 124;
    const cellH = imgBoxH + 30;
    for (let i = 0; i < photos.length; i += 2) {
      ensureSpace(cellH + 10);
      for (let j = 0; j < 2; j++) {
        const item = photos[i + j];
        if (!item) continue;
        const cx = MARGIN + j * (cellW + colGap);
        page.drawRectangle({
          x: cx,
          y: y - cellH,
          width: cellW,
          height: cellH,
          color: rgb(0.98, 0.98, 0.99),
          borderColor: rgb(0.84, 0.86, 0.9),
          borderWidth: 0.6,
        });
        const decoded = decodeDataUrl(item.src);
        let embedded: PDFImage | null = null;
        if (decoded) {
          try {
            embedded = decoded.mime === "png" ? await doc.embedPng(decoded.bytes) : await doc.embedJpg(decoded.bytes);
          } catch {
            embedded = null;
          }
        }
        if (embedded) {
          const pad = 6;
          const maxW = cellW - pad * 2;
          const maxH = imgBoxH - pad * 2;
          const scale = Math.min(maxW / embedded.width, maxH / embedded.height);
          const dw = embedded.width * scale;
          const dh = embedded.height * scale;
          page.drawImage(embedded, {
            x: cx + (cellW - dw) / 2,
            y: y - imgBoxH + (imgBoxH - dh) / 2,
            width: dw,
            height: dh,
          });
        } else {
          page.drawText("Image preview unavailable", {
            x: cx + 10,
            y: y - imgBoxH / 2,
            size: 8,
            font: regular,
            color: rgb(0.45, 0.48, 0.54),
          });
        }
        const cap = `${labelOf(item.page)} · ${item.ownerTitle} — ${item.label}`;
        page.drawText(winAnsiSafe(cap).slice(0, 48), {
          x: cx + 6,
          y: y - imgBoxH - 11,
          size: 7.5,
          font: bold,
          color: rgb(0.18, 0.2, 0.25),
        });
        const ts = new Date(item.timestamp || Date.now()).toISOString().slice(0, 16).replace("T", " ");
        page.drawText(winAnsiSafe(ts), {
          x: cx + 6,
          y: y - imgBoxH - 22,
          size: 7,
          font: regular,
          color: rgb(0.42, 0.45, 0.5),
        });
      }
      y -= cellH + 10;
    }
  }

  // Sign-off footer block
  ensureSpace(64);
  y -= 8;
  page.drawText("Inspection Sign-Off", { x: MARGIN, y, size: 10, font: bold, color: rgb(0.12, 0.14, 0.18) });
  y -= 30;
  const sigW = (CONTENT_W - 36) / 2;
  page.drawLine({ start: { x: MARGIN, y }, end: { x: MARGIN + sigW, y }, thickness: 0.75, color: rgb(0.3, 0.33, 0.38) });
  page.drawText("Inspector Signature / Date", { x: MARGIN, y: y - 11, size: 7.5, font: regular, color: rgb(0.4, 0.43, 0.48) });
  const sx2 = MARGIN + sigW + 36;
  page.drawLine({ start: { x: sx2, y }, end: { x: sx2 + sigW, y }, thickness: 0.75, color: rgb(0.3, 0.33, 0.38) });
  page.drawText("Superintendent / Owner Representative", { x: sx2, y: y - 11, size: 7.5, font: regular, color: rgb(0.4, 0.43, 0.48) });

  return doc.save();
}
