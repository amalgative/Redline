import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import { winAnsiSafe } from "../export/winAnsi";
import { buildZip } from "../export/zipArchive";
import { attachUriLink, decodeDataUrl } from "../flags/punchList";
import { buildRedlineMarkupJumpUrl } from "../measure/sequence5dSync";
import type { RevisionImpactReport } from "./revisionTakeoffImpact";

export interface RevisionVisualSnapshot {
  label: string;
  sheetLabel: string;
  page: number;
  markupId: string;
  kind: string;
  pngDataUrl?: string;
  jumpUrl?: string;
}

const LETTER_W = 612;
const LETTER_H = 792;

function fmtMoney(v: number | null): string {
  if (v === null || !Number.isFinite(v)) return "N/A";
  const sign = v < 0 ? "-" : "";
  return `${sign}$${Math.abs(v).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function xmlEsc(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function inlineCell(ref: string, text: string, style?: number): string {
  const sAttr = style !== undefined ? ` s="${style}"` : "";
  return `<c r="${ref}" t="inlineStr"${sAttr}><is><t>${xmlEsc(text)}</t></is></c>`;
}

function numCell(ref: string, val: number, style?: number): string {
  const sAttr = style !== undefined ? ` s="${style}"` : "";
  return `<c r="${ref}"${sAttr}><v>${Number.isFinite(val) ? val : 0}</v></c>`;
}

function formulaCell(ref: string, formula: string, cached: number, style?: number): string {
  const sAttr = style !== undefined ? ` s="${style}"` : "";
  return `<c r="${ref}"${sAttr}><f>${xmlEsc(formula)}</f><v>${Number.isFinite(cached) ? cached : 0}</v></c>`;
}

/**
 * Generate an Owner/PM-ready Executive Revision & Change-Order Visual Binder PDF
 * pairing 5D cost/quantity delta tables with visual crop thumbnails of clouded
 * drawing changes and clickable `/URI` deep links back into Redline.
 */
export async function buildRevisionVisualBinderPdf(opts: {
  projectTitle: string;
  docName: string;
  report: RevisionImpactReport;
  snapshots?: readonly RevisionVisualSnapshot[];
}): Promise<Uint8Array> {
  const pdfDoc = await PDFDocument.create();
  const regular = await pdfDoc.embedFont(StandardFonts.Helvetica);
  const bold = await pdfDoc.embedFont(StandardFonts.HelveticaBold);
  const dateStr = new Date().toISOString().slice(0, 10);

  let page = pdfDoc.addPage([LETTER_W, LETTER_H]);
  let y = LETTER_H - 96;

  // Executive cover banner
  page.drawRectangle({ x: 0, y: LETTER_H - 72, width: LETTER_W, height: 72, color: rgb(0.11, 0.14, 0.2) });
  page.drawRectangle({ x: 0, y: LETTER_H - 75, width: LETTER_W, height: 3, color: rgb(0.06, 0.65, 0.91) });
  page.drawText(winAnsiSafe(`ADDENDUM & CHANGE-ORDER IMPACT BINDER`).slice(0, 62), {
    x: 40,
    y: LETTER_H - 34,
    size: 15,
    font: bold,
    color: rgb(1, 1, 1),
  });
  page.drawText(
    winAnsiSafe(`${opts.projectTitle || opts.docName} | ${opts.docName} | Generated ${dateStr}`).slice(0, 92),
    { x: 40, y: LETTER_H - 54, size: 8.5, font: regular, color: rgb(0.84, 0.88, 0.93) },
  );

  // KPI summary card
  page.drawRectangle({
    x: 40,
    y: y - 54,
    width: LETTER_W - 80,
    height: 54,
    color: rgb(0.97, 0.98, 0.99),
    borderColor: rgb(0.82, 0.85, 0.9),
    borderWidth: 0.75,
  });
  const kpis = [
    { label: "REVISION CLOUDS", value: String(opts.report.diffCloudCount), x: 54 },
    { label: "IMPACTED TAKEOFFS", value: String(opts.report.impactedMarkups.length), x: 184 },
    { label: "BASELINE COST", value: fmtMoney(opts.report.costBefore), x: 314 },
    { label: "5D COST DELTA", value: fmtMoney(opts.report.costDelta), x: 444 },
  ];
  for (const k of kpis) {
    page.drawText(k.label, { x: k.x, y: y - 18, size: 7.5, font: bold, color: rgb(0.4, 0.45, 0.54) });
    page.drawText(winAnsiSafe(k.value), { x: k.x, y: y - 38, size: 12, font: bold, color: rgb(0.11, 0.14, 0.2) });
  }
  y -= 74;

  // Quantity & Cost Delta Table
  page.drawText("QUANTITY & 5D COST DELTAS", {
    x: 40,
    y,
    size: 10,
    font: bold,
    color: rgb(0.11, 0.14, 0.2),
  });
  y -= 16;

  page.drawRectangle({ x: 40, y: y - 14, width: LETTER_W - 80, height: 18, color: rgb(0.92, 0.94, 0.97) });
  page.drawText("Item / Subject", { x: 46, y: y - 9, size: 8, font: bold, color: rgb(0.15, 0.2, 0.28) });
  page.drawText("Unit", { x: 270, y: y - 9, size: 8, font: bold, color: rgb(0.15, 0.2, 0.28) });
  page.drawText("Before", { x: 330, y: y - 9, size: 8, font: bold, color: rgb(0.15, 0.2, 0.28) });
  page.drawText("After", { x: 410, y: y - 9, size: 8, font: bold, color: rgb(0.15, 0.2, 0.28) });
  page.drawText("Delta", { x: 495, y: y - 9, size: 8, font: bold, color: rgb(0.15, 0.2, 0.28) });
  y -= 20;

  const deltas = opts.report.quantityDeltas.slice(0, 20);
  if (deltas.length === 0) {
    page.drawText("No baseline quantity snapshot delta recorded (showing impacted takeoff items below).", {
      x: 46,
      y,
      size: 8.5,
      font: regular,
      color: rgb(0.4, 0.45, 0.54),
    });
    y -= 18;
  } else {
    for (const d of deltas) {
      if (y < 90) {
        page = pdfDoc.addPage([LETTER_W, LETTER_H]);
        y = LETTER_H - 54;
      }
      const deltaStr = `${d.delta > 0 ? "+" : ""}${d.delta.toFixed(2)}`;
      page.drawText(winAnsiSafe(d.subject).slice(0, 42), { x: 46, y, size: 8.5, font: regular, color: rgb(0.14, 0.16, 0.2) });
      page.drawText(winAnsiSafe(d.unit).slice(0, 10), { x: 270, y, size: 8.5, font: regular, color: rgb(0.3, 0.35, 0.42) });
      page.drawText(d.beforeQty.toFixed(2), { x: 330, y, size: 8.5, font: regular, color: rgb(0.14, 0.16, 0.2) });
      page.drawText(d.afterQty.toFixed(2), { x: 410, y, size: 8.5, font: regular, color: rgb(0.14, 0.16, 0.2) });
      page.drawText(winAnsiSafe(deltaStr), {
        x: 495,
        y,
        size: 8.5,
        font: bold,
        color: d.delta > 0 ? rgb(0.75, 0.15, 0.15) : d.delta < 0 ? rgb(0.06, 0.5, 0.3) : rgb(0.3, 0.35, 0.42),
      });
      y -= 15;
    }
  }

  y -= 12;
  if (y < 140) {
    page = pdfDoc.addPage([LETTER_W, LETTER_H]);
    y = LETTER_H - 54;
  }

  // Visual Clouded Change Exhibits & Clickable Deep Links
  page.drawText("IMPACTED TAKEOFFS & VISUAL DRAWING EXHIBITS", {
    x: 40,
    y,
    size: 10,
    font: bold,
    color: rgb(0.11, 0.14, 0.2),
  });
  y -= 18;

  const exhibits: RevisionVisualSnapshot[] =
    opts.snapshots && opts.snapshots.length > 0
      ? [...opts.snapshots].slice(0, 12)
      : opts.report.impactedMarkups.slice(0, 12).map((it) => ({
          label: it.label,
          sheetLabel: it.sheetLabel,
          page: it.page,
          markupId: it.markupId,
          kind: it.diffKinds.join(", ") || "changed",
          jumpUrl: buildRedlineMarkupJumpUrl({ markupId: it.markupId, page: it.page, docName: opts.docName }),
        }));

  for (const ex of exhibits) {
    const hasImg = Boolean(ex.pngDataUrl);
    const cardH = hasImg ? 132 : 44;
    if (y - cardH < 50) {
      page = pdfDoc.addPage([LETTER_W, LETTER_H]);
      y = LETTER_H - 54;
    }

    page.drawRectangle({
      x: 40,
      y: y - cardH,
      width: LETTER_W - 80,
      height: cardH,
      borderColor: rgb(0.82, 0.85, 0.9),
      borderWidth: 0.75,
      color: rgb(0.99, 0.995, 1),
    });

    page.drawText(winAnsiSafe(`${ex.sheetLabel} | ${ex.label} [${ex.kind.toUpperCase()}]`).slice(0, 74), {
      x: 50,
      y: y - 16,
      size: 9.5,
      font: bold,
      color: rgb(0.11, 0.14, 0.2),
    });

    const uri =
      ex.jumpUrl ||
      buildRedlineMarkupJumpUrl({ markupId: ex.markupId, page: ex.page, docName: opts.docName });
    const linkText = "Open in Amalgative Redline ->";
    page.drawText(winAnsiSafe(linkText), {
      x: 50,
      y: y - 32,
      size: 8.5,
      font: regular,
      color: rgb(0.08, 0.39, 0.82),
    });
    attachUriLink(pdfDoc, pdfDoc.getPageCount() - 1, [50, y - 36, 210, y - 22], uri);

    if (ex.pngDataUrl) {
      const decoded = decodeDataUrl(ex.pngDataUrl);
      if (decoded) {
        try {
          const img =
            decoded.mime.includes("jpeg") || decoded.mime.includes("jpg")
              ? await pdfDoc.embedJpg(decoded.bytes)
              : await pdfDoc.embedPng(decoded.bytes);
          const maxW = 240;
          const maxH = 82;
          const ratio = Math.min(maxW / Math.max(1, img.width), maxH / Math.max(1, img.height));
          const drawW = img.width * ratio;
          const drawH = img.height * ratio;
          page.drawImage(img, {
            x: 50,
            y: y - cardH + 8,
            width: drawW,
            height: drawH,
          });
        } catch {
          /* skip unreadable snapshot bytes */
        }
      }
    }

    y -= cardH + 10;
  }

  return await pdfDoc.save();
}

/**
 * Build a formula-driven OOXML `.xlsx` Change-Order Delta Summary workbook
 * paired with the Visual CO Binder PDF.
 */
export function buildRevisionChangeOrderXlsx(opts: {
  projectTitle: string;
  report: RevisionImpactReport;
}): Uint8Array {
  const rowsXml: string[] = [];
  rowsXml.push(`<row r="1">${inlineCell("A1", `Change-Order Impact Summary — ${opts.projectTitle}`, 1)}</row>`);
  rowsXml.push(
    `<row r="2">${inlineCell("A2", "Item / Assembly", 1)}${inlineCell("B2", "Unit", 1)}${inlineCell("C2", "Before", 1)}${inlineCell("D2", "After", 1)}${inlineCell("E2", "Delta", 1)}</row>`,
  );

  let rNum = 3;
  let totalBefore = 0;
  let totalAfter = 0;
  for (const d of opts.report.quantityDeltas) {
    totalBefore += d.beforeQty;
    totalAfter += d.afterQty;
    rowsXml.push(
      `<row r="${rNum}">${inlineCell(`A${rNum}`, d.subject)}${inlineCell(`B${rNum}`, d.unit)}${numCell(`C${rNum}`, d.beforeQty)}${numCell(`D${rNum}`, d.afterQty)}${formulaCell(`E${rNum}`, `D${rNum}-C${rNum}`, d.delta)}</row>`,
    );
    rNum++;
  }
  const lastDataRow = Math.max(3, rNum - 1);
  const sumDelta = Math.round((totalAfter - totalBefore) * 100) / 100;
  rowsXml.push(
    `<row r="${rNum}">${inlineCell(`A${rNum}`, "TOTAL QUANTITY DELTA", 1)}${inlineCell(`B${rNum}`, "")}${formulaCell(`C${rNum}`, `SUM(C3:C${lastDataRow})`, totalBefore, 1)}${formulaCell(`D${rNum}`, `SUM(D3:D${lastDataRow})`, totalAfter, 1)}${formulaCell(`E${rNum}`, `SUM(E3:E${lastDataRow})`, sumDelta, 1)}</row>`,
  );
  rNum += 2;
  rowsXml.push(
    `<row r="${rNum}">${inlineCell(`A${rNum}`, "5D Cost Before", 1)}${numCell(`B${rNum}`, opts.report.costBefore ?? 0)}</row>`,
  );
  rNum++;
  rowsXml.push(
    `<row r="${rNum}">${inlineCell(`A${rNum}`, "5D Cost After", 1)}${numCell(`B${rNum}`, opts.report.costAfter ?? 0)}</row>`,
  );
  rNum++;
  rowsXml.push(
    `<row r="${rNum}">${inlineCell(`A${rNum}`, "5D Cost Delta", 1)}${formulaCell(`B${rNum}`, `B${rNum - 1}-B${rNum - 2}`, opts.report.costDelta ?? 0, 1)}</row>`,
  );

  const sheetXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${rowsXml.join("")}</sheetData></worksheet>`;

  const stylesXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">` +
    `<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts>` +
    `<fills count="1"><fill><patternFill patternType="none"/></fill></fills>` +
    `<borders count="1"><border/></borders>` +
    `<cellXfs count="2"><xf fontId="0"/><xf fontId="1" applyFont="1"/></cellXfs>` +
    `</styleSheet>`;

  const workbookXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">` +
    `<sheets><sheet name="Change Order Impact" sheetId="1" r:id="rId1"/></sheets></workbook>`;

  const workbookRels =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
    `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>` +
    `<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>` +
    `</Relationships>`;

  const rootRels =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
    `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>` +
    `</Relationships>`;

  const contentTypes =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
    `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
    `<Default Extension="xml" ContentType="application/xml"/>` +
    `<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>` +
    `<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>` +
    `<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>` +
    `</Types>`;

  const enc = new TextEncoder();
  return buildZip([
    { name: "[Content_Types].xml", data: enc.encode(contentTypes) },
    { name: "_rels/.rels", data: enc.encode(rootRels) },
    { name: "xl/workbook.xml", data: enc.encode(workbookXml) },
    { name: "xl/_rels/workbook.xml.rels", data: enc.encode(workbookRels) },
    { name: "xl/styles.xml", data: enc.encode(stylesXml) },
    { name: "xl/worksheets/sheet1.xml", data: enc.encode(sheetXml) },
  ]);
}
