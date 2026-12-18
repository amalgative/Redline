import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import { winAnsiSafe } from "../export/winAnsi";
import {
  attachUriLink,
  decodeDataUrl,
  pairBeforeAfterPhotos,
  type PunchItem,
} from "./punchList";

export interface RfiDocumentInput {
  rfiNumber: string;
  projectName?: string;
  sheetLabel: string;
  item: PunchItem;
  question?: string;
  detailSnapshotDataUrl?: string;
  deepLinkOrigin?: string;
}

const LETTER_W = 612;
const LETTER_H = 792;

function wrapWinAnsi(text: string, maxChars = 84): string[] {
  const safe = winAnsiSafe(text.trim());
  if (!safe) return [];
  const words = safe.split(/\s+/);
  const lines: string[] = [];
  let line = "";
  for (const w of words) {
    if (!line) {
      line = w;
    } else if (line.length + 1 + w.length <= maxChars) {
      line += ` ${w}`;
    } else {
      lines.push(line);
      line = w;
    }
  }
  if (line) lines.push(line);
  return lines;
}

/**
 * Generate a Letter-size Field Request For Information (RFI) PDF from a punch item,
 * embedding metadata, wrapped field observation/question, before/after or detail
 * snapshot images, and a clickable `/URI` deep link back into Redline.
 */
export async function buildRfiPdf(input: RfiDocumentInput): Promise<{ bytes: Uint8Array; uriLinksCreated: number }> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([LETTER_W, LETTER_H]);
  const regular = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  let uriLinksCreated = 0;

  const rfiNum = winAnsiSafe(input.rfiNumber.trim() || `RFI-${input.item.number}`);
  const dateStr = new Date().toISOString().slice(0, 10);

  page.drawRectangle({ x: 0, y: LETTER_H - 64, width: LETTER_W, height: 64, color: rgb(0.11, 0.12, 0.15) });
  page.drawRectangle({ x: 0, y: LETTER_H - 67, width: LETTER_W, height: 3, color: rgb(0.75, 0.12, 0.12) });
  page.drawText(winAnsiSafe(`REQUEST FOR INFORMATION (${rfiNum})`).slice(0, 62), {
    x: 40,
    y: LETTER_H - 34,
    size: 15,
    font: bold,
    color: rgb(1, 1, 1),
  });
  page.drawText(
    winAnsiSafe(`${input.projectName ? `${input.projectName} | ` : ""}Sheet ${input.sheetLabel} | Issued ${dateStr}`).slice(0, 90),
    { x: 40, y: LETTER_H - 52, size: 8.5, font: regular, color: rgb(0.84, 0.86, 0.9) },
  );

  // Metadata card
  const metaTop = LETTER_H - 88;
  const metaH = 98;
  page.drawRectangle({
    x: 40,
    y: metaTop - metaH,
    width: LETTER_W - 80,
    height: metaH,
    borderColor: rgb(0.8, 0.82, 0.86),
    borderWidth: 0.75,
    color: rgb(0.985, 0.987, 0.992),
  });

  page.drawText(winAnsiSafe(`${input.item.number} - ${input.item.title}`).slice(0, 68), {
    x: 52,
    y: metaTop - 22,
    size: 12,
    font: bold,
    color: rgb(0.12, 0.14, 0.18),
  });
  page.drawText(winAnsiSafe(`Trade: ${input.item.trade}   |   Priority: ${input.item.priority}   |   Status: ${input.item.punchStatus}`), {
    x: 52,
    y: metaTop - 44,
    size: 9,
    font: regular,
    color: rgb(0.25, 0.28, 0.34),
  });
  page.drawText(
    winAnsiSafe(`Sheet: ${input.sheetLabel}   |   Assigned To: ${input.item.assignee || "Unassigned"}   |   Response Requested By: ${input.item.dueDate || "ASAP"}`),
    { x: 52, y: metaTop - 62, size: 9, font: regular, color: rgb(0.25, 0.28, 0.34) },
  );

  if (input.deepLinkOrigin?.trim()) {
    const origin = input.deepLinkOrigin.trim().replace(/\/+$/, "");
    const deepUrl = `${origin}/open/punch/${encodeURIComponent(input.item.number)}?page=${input.item.page + 1}&markupId=${encodeURIComponent(input.item.id)}`;
    page.drawText("Open Punch Pin in Amalgative Redline", {
      x: 52,
      y: metaTop - 84,
      size: 8.5,
      font: bold,
      color: rgb(0.1, 0.35, 0.72),
    });
    attachUriLink(doc, 0, [50, metaTop - 90, 260, metaTop - 74], deepUrl);
    uriLinksCreated += 1;
  }

  // Question / Observation
  let y = metaTop - metaH - 26;
  page.drawText("Field Question / Clarification Requested", {
    x: 40,
    y,
    size: 11,
    font: bold,
    color: rgb(0.12, 0.14, 0.18),
  });
  y -= 18;
  const questionText =
    input.question?.trim() ||
    input.item.comments.trim() ||
    `Clarification requested regarding field condition "${input.item.title}" on sheet ${input.sheetLabel}.`;
  const lines = wrapWinAnsi(questionText, 86).slice(0, 10);
  for (const line of lines) {
    page.drawText(line, { x: 40, y, size: 9.5, font: regular, color: rgb(0.16, 0.18, 0.22) });
    y -= 14;
  }

  // Photos / Detail snapshot row
  const { before, after } = pairBeforeAfterPhotos(input.item.photos);
  const mediaSlots: { label: string; src?: string }[] = [
    { label: "DETAIL SNAPSHOT", src: input.detailSnapshotDataUrl },
    { label: "BEFORE PHOTO", src: before?.src },
    { label: "AFTER PHOTO", src: after?.src },
  ];
  const boxY = Math.max(170, y - 165);
  const boxW = 166;
  const boxH = 122;
  for (let i = 0; i < mediaSlots.length; i++) {
    const slot = mediaSlots[i]!;
    const boxX = 40 + i * (boxW + 17);
    page.drawText(slot.label, { x: boxX, y: boxY + boxH + 6, size: 8, font: bold, color: rgb(0.35, 0.37, 0.42) });
    page.drawRectangle({
      x: boxX,
      y: boxY,
      width: boxW,
      height: boxH,
      borderColor: rgb(0.8, 0.82, 0.86),
      borderWidth: 0.75,
      color: rgb(0.96, 0.965, 0.975),
    });
    if (!slot.src) {
      page.drawText("None attached", { x: boxX + 50, y: boxY + 56, size: 8, font: regular, color: rgb(0.55, 0.57, 0.62) });
      continue;
    }
    const decoded = decodeDataUrl(slot.src);
    if (!decoded) continue;
    try {
      const img = decoded.mime === "png" ? await doc.embedPng(decoded.bytes) : await doc.embedJpg(decoded.bytes);
      const scale = Math.min((boxW - 6) / Math.max(1, img.width), (boxH - 6) / Math.max(1, img.height));
      const dw = img.width * scale;
      const dh = img.height * scale;
      page.drawImage(img, {
        x: boxX + (boxW - dw) / 2,
        y: boxY + (boxH - dh) / 2,
        width: dw,
        height: dh,
      });
    } catch {
      /* ignore malformed image payload */
    }
  }

  // Official response sign-off box
  const respY = 56;
  page.drawRectangle({
    x: 40,
    y: respY,
    width: LETTER_W - 80,
    height: 88,
    borderColor: rgb(0.75, 0.77, 0.82),
    borderWidth: 0.75,
    color: rgb(1, 1, 1),
  });
  page.drawText("Architect / Engineer Official Response", {
    x: 50,
    y: respY + 70,
    size: 9.5,
    font: bold,
    color: rgb(0.2, 0.22, 0.28),
  });
  page.drawText("Responded By: ____________________________   Date: ______________   Status:  [ ] Approved   [ ] Revise", {
    x: 50,
    y: respY + 14,
    size: 8.5,
    font: regular,
    color: rgb(0.35, 0.37, 0.42),
  });

  return { bytes: await doc.save(), uriLinksCreated };
}
