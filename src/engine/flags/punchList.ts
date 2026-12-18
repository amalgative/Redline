import {
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFName,
  PDFNull,
  PDFNumber,
  StandardFonts,
  rgb,
  type PDFRef,
} from "pdf-lib";
import { pdfUri } from "../pdfText";
import {
  markupBounds,
  type Markup,
  type MarkupPhoto,
  type PunchMeta,
  type PunchPriority,
  type PunchStatus,
} from "../scene/markup";
import { bakeOutlines } from "../export/exportPdf";
import { winAnsiSafe } from "../export/winAnsi";
import type { OutlineNode } from "../render/PdfRenderer";

export const PUNCH_STATUSES: readonly { id: PunchStatus; label: string }[] = [
  { id: "open", label: "Open" },
  { id: "in_progress", label: "In Progress" },
  { id: "ready_for_review", label: "Ready for Review" },
  { id: "verified", label: "Verified" },
  { id: "closed", label: "Closed" },
];

export const PUNCH_TRADES: readonly string[] = [
  "General",
  "Architectural",
  "Structural",
  "Mechanical",
  "Electrical",
  "Plumbing",
  "Fire Protection",
  "Finishes",
];

export interface PunchItem {
  id: string;
  number: string;
  title: string;
  page: number;
  x: number;
  y: number;
  trade: string;
  assignee: string;
  priority: PunchPriority;
  punchStatus: PunchStatus;
  dueDate: string;
  comments: string;
  photos: MarkupPhoto[];
  createdAt: number;
}

export interface PunchPhotoPair {
  before?: MarkupPhoto;
  after?: MarkupPhoto;
  progress: MarkupPhoto[];
}

export function pairBeforeAfterPhotos(photos: readonly MarkupPhoto[] | undefined): PunchPhotoPair {
  const list = photos ?? [];
  const before = list.find((p) => p.phase === "before");
  const after = list.find((p) => p.phase === "after");
  const progress = list.filter((p) => p.id !== before?.id && p.id !== after?.id);
  return { before, after, progress };
}

/** Collect all punch-enabled markups (flagged items with `punch` metadata or flag pins). */
export function collectPunchItems(markups: readonly Markup[]): PunchItem[] {
  const out: PunchItem[] = [];
  let seq = 1;
  for (const m of markups) {
    const meta: PunchMeta | undefined = m.punch;
    const isPunchFlag = m.type === "flag" && (meta !== undefined || /punch/i.test(m.subject ?? "") || /punch/i.test((m as { label?: string }).label ?? ""));
    if (!meta && !isPunchFlag) continue;
    const bounds = markupBounds(m);
    const labelText = typeof (m as { label?: string }).label === "string" ? (m as { label?: string }).label! : "";
    const contentText = typeof (m as { content?: string }).content === "string" ? (m as { content?: string }).content! : "";
    out.push({
      id: m.id,
      number: meta?.number?.trim() || `P-${String(seq).padStart(2, "0")}`,
      title: labelText || m.subject || `Punch Item ${seq}`,
      page: m.page,
      x: bounds.minX,
      y: bounds.maxY,
      trade: meta?.trade?.trim() || "General",
      assignee: meta?.assignee?.trim() || "",
      priority: meta?.priority ?? "medium",
      punchStatus: meta?.punchStatus ?? "open",
      dueDate: meta?.dueDate?.trim() || "",
      comments: m.comments || contentText || "",
      photos: m.photos ?? [],
      createdAt: m.createdAt,
    });
    seq++;
  }
  return out;
}

export function summarizePunchItems(items: readonly PunchItem[]): Record<PunchStatus, number> & { total: number } {
  const counts: Record<PunchStatus, number> & { total: number } = {
    total: items.length,
    open: 0,
    in_progress: 0,
    ready_for_review: 0,
    verified: 0,
    closed: 0,
  };
  for (const it of items) {
    counts[it.punchStatus] = (counts[it.punchStatus] ?? 0) + 1;
  }
  return counts;
}

function decodeDataUrl(src: string): { mime: "png" | "jpeg"; bytes: Uint8Array } | null {
  const m = /^data:image\/(png|jpe?g);base64,(.+)$/i.exec(src.trim());
  if (!m) return null;
  const mime = m[1]!.toLowerCase() === "png" ? "png" : "jpeg";
  const b64 = m[2]!;
  if (typeof Buffer !== "undefined") {
    return { mime, bytes: new Uint8Array(Buffer.from(b64, "base64")) };
  }
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return { mime, bytes };
}

function attachJumpLink(
  doc: PDFDocument,
  sourcePageIdx: number,
  rect: [number, number, number, number],
  targetRef: PDFRef,
  targetX: number,
  targetY: number,
): void {
  const ctx = doc.context;
  const page = doc.getPage(sourcePageIdx);
  const dest = PDFArray.withContext(ctx);
  dest.push(targetRef);
  dest.push(PDFName.of("XYZ"));
  dest.push(PDFNumber.of(Math.round(targetX)));
  dest.push(PDFNumber.of(Math.round(targetY)));
  dest.push(PDFNull);

  const r = PDFArray.withContext(ctx);
  r.push(PDFNumber.of(rect[0]));
  r.push(PDFNumber.of(rect[1]));
  r.push(PDFNumber.of(rect[2]));
  r.push(PDFNumber.of(rect[3]));

  const border = PDFArray.withContext(ctx);
  border.push(PDFNumber.of(0));
  border.push(PDFNumber.of(0));
  border.push(PDFNumber.of(0));

  const annot = PDFDict.withContext(ctx);
  annot.set(PDFName.of("Type"), PDFName.of("Annot"));
  annot.set(PDFName.of("Subtype"), PDFName.of("Link"));
  annot.set(PDFName.of("Rect"), r);
  annot.set(PDFName.of("Border"), border);
  annot.set(PDFName.of("Dest"), dest);

  const ref = ctx.register(annot);
  let annots = page.node.lookup(PDFName.of("Annots"), PDFArray);
  if (!annots) {
    annots = PDFArray.withContext(ctx);
    page.node.set(PDFName.of("Annots"), annots);
  }
  annots.push(ref);
}

function attachUriLink(
  doc: PDFDocument,
  sourcePageIdx: number,
  rect: [number, number, number, number],
  uri: string,
): void {
  const ctx = doc.context;
  const page = doc.getPage(sourcePageIdx);
  const r = PDFArray.withContext(ctx);
  r.push(PDFNumber.of(rect[0]));
  r.push(PDFNumber.of(rect[1]));
  r.push(PDFNumber.of(rect[2]));
  r.push(PDFNumber.of(rect[3]));

  const border = PDFArray.withContext(ctx);
  border.push(PDFNumber.of(0));
  border.push(PDFNumber.of(0));
  border.push(PDFNumber.of(0));

  const action = PDFDict.withContext(ctx);
  action.set(PDFName.of("Type"), PDFName.of("Action"));
  action.set(PDFName.of("S"), PDFName.of("URI"));
  action.set(PDFName.of("URI"), pdfUri(uri));

  const annot = PDFDict.withContext(ctx);
  annot.set(PDFName.of("Type"), PDFName.of("Annot"));
  annot.set(PDFName.of("Subtype"), PDFName.of("Link"));
  annot.set(PDFName.of("Rect"), r);
  annot.set(PDFName.of("Border"), border);
  annot.set(PDFName.of("A"), action);

  const ref = ctx.register(annot);
  let annots = page.node.lookup(PDFName.of("Annots"), PDFArray);
  if (!annots) {
    annots = PDFArray.withContext(ctx);
    page.node.set(PDFName.of("Annots"), annots);
  }
  annots.push(ref);
}

const LETTER_W = 612;
const LETTER_H = 792;
const ITEMS_PER_PAGE = 4;

/**
 * Generate a Punch List Field Inspection Report PDF with status totals, before/after
 * site photo pairs, outline bookmarks, clickable `/Link` jump-backs onto the
 * drawing sheet when `sourcePdfBytes` is supplied, and optional `/URI` deep links.
 */
export async function buildPunchListPdf(opts: {
  title: string;
  projectName?: string;
  items: readonly PunchItem[];
  sourcePdfBytes?: Uint8Array;
  deepLinkOrigin?: string;
  pageLabel: (page: number) => string;
}): Promise<{ bytes: Uint8Array; pageCount: number; linksCreated: number }> {
  const doc = opts.sourcePdfBytes
    ? await PDFDocument.load(opts.sourcePdfBytes)
    : await PDFDocument.create();
  const targetPageRefs = opts.sourcePdfBytes ? doc.getPages().map((p) => p.ref) : [];
  const reportPageCount = Math.max(1, Math.ceil(Math.max(1, opts.items.length) / ITEMS_PER_PAGE));

  for (let i = 0; i < reportPageCount; i++) {
    doc.insertPage(i, [LETTER_W, LETTER_H]);
  }

  const regular = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const summary = summarizePunchItems(opts.items);
  const reportTitle = winAnsiSafe(opts.title.trim() || "Punch List Inspection Report");
  const dateStr = new Date().toISOString().slice(0, 10);
  let linksCreated = 0;

  for (let rp = 0; rp < reportPageCount; rp++) {
    const page = doc.getPage(rp);
    page.drawRectangle({ x: 0, y: LETTER_H - 58, width: LETTER_W, height: 58, color: rgb(0.11, 0.12, 0.15) });
    page.drawRectangle({ x: 0, y: LETTER_H - 61, width: LETTER_W, height: 3, color: rgb(0.75, 0.12, 0.12) });
    page.drawText(reportTitle, { x: 40, y: LETTER_H - 32, size: 15, font: bold, color: rgb(1, 1, 1) });
    page.drawText(
      winAnsiSafe(
        `${opts.projectName ? `${opts.projectName} | ` : ""}${dateStr} | Open ${summary.open} | In Progress ${summary.in_progress} | Ready ${summary.ready_for_review} | Closed ${summary.closed}`,
      ),
      { x: 40, y: LETTER_H - 49, size: 8.5, font: regular, color: rgb(0.84, 0.86, 0.9) },
    );

    const startIdx = rp * ITEMS_PER_PAGE;
    const slice = opts.items.slice(startIdx, startIdx + ITEMS_PER_PAGE);
    if (slice.length === 0) {
      page.drawText("No punch items recorded.", { x: 40, y: LETTER_H - 110, size: 11, font: regular, color: rgb(0.3, 0.3, 0.35) });
      continue;
    }

    let cardTop = LETTER_H - 80;
    const cardH = 160;
    for (const item of slice) {
      const cardBottom = cardTop - cardH;
      page.drawRectangle({
        x: 36,
        y: cardBottom,
        width: LETTER_W - 72,
        height: cardH - 8,
        borderColor: rgb(0.8, 0.82, 0.86),
        borderWidth: 0.75,
        color: rgb(0.985, 0.987, 0.992),
      });

      const sheetName = winAnsiSafe(opts.pageLabel(item.page) || `Page ${item.page + 1}`);
      const header = winAnsiSafe(`${item.number} - ${item.title}`);
      page.drawText(header.slice(0, 62), { x: 48, y: cardTop - 24, size: 11, font: bold, color: rgb(0.12, 0.14, 0.18) });
      page.drawText(winAnsiSafe(`Sheet: ${sheetName} (${item.punchStatus})`), {
        x: 380,
        y: cardTop - 24,
        size: 9,
        font: bold,
        color: targetPageRefs[item.page] ? rgb(0.1, 0.3, 0.65) : rgb(0.35, 0.37, 0.42),
      });

      const metaLine = winAnsiSafe(
        `Trade: ${item.trade} | Priority: ${item.priority}${item.assignee ? ` | Assignee: ${item.assignee}` : ""}${item.dueDate ? ` | Due: ${item.dueDate}` : ""}`,
      );
      page.drawText(metaLine.slice(0, 88), { x: 48, y: cardTop - 42, size: 8.5, font: regular, color: rgb(0.3, 0.33, 0.38) });
      if (item.comments) {
        page.drawText(winAnsiSafe(item.comments).slice(0, 88), {
          x: 48,
          y: cardTop - 57,
          size: 8.5,
          font: regular,
          color: rgb(0.18, 0.2, 0.24),
        });
      }

      const { before, after } = pairBeforeAfterPhotos(item.photos);
      const drawThumb = async (ph: MarkupPhoto | undefined, label: string, boxX: number) => {
        const boxY = cardBottom + 14;
        const boxW = 112;
        const boxH = 74;
        page.drawRectangle({
          x: boxX,
          y: boxY,
          width: boxW,
          height: boxH,
          borderColor: rgb(0.82, 0.84, 0.88),
          borderWidth: 0.5,
          color: rgb(0.95, 0.955, 0.965),
        });
        page.drawText(label, { x: boxX + 4, y: boxY + boxH + 3, size: 7.5, font: bold, color: rgb(0.4, 0.42, 0.48) });
        if (!ph) {
          page.drawText("No photo", { x: boxX + 34, y: boxY + 34, size: 8, font: regular, color: rgb(0.55, 0.57, 0.62) });
          return;
        }
        const decoded = decodeDataUrl(ph.src);
        if (!decoded) return;
        try {
          const img = decoded.mime === "png" ? await doc.embedPng(decoded.bytes) : await doc.embedJpg(decoded.bytes);
          const scale = Math.min((boxW - 4) / Math.max(1, img.width), (boxH - 4) / Math.max(1, img.height));
          const dw = img.width * scale;
          const dh = img.height * scale;
          page.drawImage(img, {
            x: boxX + (boxW - dw) / 2,
            y: boxY + (boxH - dh) / 2,
            width: dw,
            height: dh,
          });
        } catch {
          /* ignore malformed thumbnail */
        }
      };

      await drawThumb(before, "BEFORE", 48);
      await drawThumb(after, "AFTER", 174);

      if (opts.deepLinkOrigin?.trim()) {
        const origin = opts.deepLinkOrigin.trim().replace(/\/+$/, "");
        const deepUrl = `${origin}/open/punch/${encodeURIComponent(item.number)}?page=${item.page + 1}&id=${encodeURIComponent(item.id)}`;
        page.drawText("Open in Redline", { x: 460, y: cardBottom + 18, size: 8, font: bold, color: rgb(0.1, 0.35, 0.72) });
        attachUriLink(doc, rp, [456, cardBottom + 12, LETTER_W - 44, cardBottom + 30], deepUrl);
        linksCreated++;
      }

      const targetRef = targetPageRefs[item.page];
      if (targetRef) {
        attachJumpLink(doc, rp, [375, cardTop - 32, LETTER_W - 42, cardTop - 12], targetRef, item.x, item.y);
        linksCreated++;
      }
      cardTop -= cardH;
    }
  }

  const outlines: OutlineNode[] = [
    { title: reportTitle, pageIndex: 0, bold: true, italic: false, children: [] },
  ];
  if (targetPageRefs.length > 0) {
    outlines.push({
      title: "Drawing Sheets",
      pageIndex: reportPageCount,
      bold: false,
      italic: false,
      children: [],
    });
  }
  bakeOutlines(doc, outlines);

  const bytes = await doc.save();
  return { bytes, pageCount: doc.getPageCount(), linksCreated };
}
