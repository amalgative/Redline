import { PDFDocument, StandardFonts, rgb, type PDFPage } from "pdf-lib";
import { winAnsiSafe } from "../export/winAnsi";
import { attachUriLink } from "../flags/punchList";
import { markupMetricValues } from "../scene/customColumns";
import { markupBounds, type Markup } from "../scene/markup";
import { rollupAssemblies, type TakeoffAssembly } from "./assemblies";
import { resolveCalibration, type DocCalibration } from "./calibration";
import { buildRedlineMarkupJumpUrl } from "./sequence5dSync";
import { effectiveMarkupMultiplier } from "./typicalFloorMatrix";

export interface TradeTakeoffPlanOptions {
  pdfBytes: Uint8Array;
  projectTitle: string;
  docName: string;
  markups: readonly Markup[];
  assemblies: readonly TakeoffAssembly[];
  calibration: DocCalibration | null;
  onlyTakenOffSheets?: boolean;
}

export interface TradeTakeoffPlanResult {
  pdfBytes: Uint8Array;
  stampedSheetCount: number;
  legendRowCount: number;
  pagesIncluded: number[];
}

interface SheetLegendRow {
  key: string;
  csi: string;
  subject: string;
  colorHex: string;
  unit: string;
  quantity: number;
  cost: number;
  count: number;
  firstMarkupId: string;
}

const TAKEOFF_TYPES = new Set(["area", "polylength", "length", "count"]);

function parseHexRgb(hex: string | null | undefined): { r: number; g: number; b: number } {
  const clean = (hex ?? "").trim().replace(/^#/, "");
  if (/^[0-9a-f]{6}$/i.test(clean)) {
    return {
      r: parseInt(clean.slice(0, 2), 16) / 255,
      g: parseInt(clean.slice(2, 4), 16) / 255,
      b: parseInt(clean.slice(4, 6), 16) / 255,
    };
  }
  return { r: 0.14, g: 0.39, b: 0.92 };
}

function fmtMoney(n: number): string {
  return `$${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function csiOf(m: Markup): string {
  const c = typeof m.custom?.csiDivision === "string" ? m.custom.csiDivision.trim() : "";
  const hit = /(\d{2})/.exec(c || m.subject || "");
  return hit?.[1] ? `${hit[1]} 00` : "00 00";
}

function drawMarkupOverlay(page: PDFPage, m: Markup): void {
  const col = parseHexRgb(m.strokeColor || m.fillColor);
  const stroke = rgb(col.r, col.g, col.b);
  if (m.type === "area" && m.points.length >= 3) {
    for (let i = 0; i < m.points.length; i++) {
      const a = m.points[i]!;
      const b = m.points[(i + 1) % m.points.length]!;
      page.drawLine({ start: a, end: b, thickness: 1.5, color: stroke, opacity: 0.85 });
    }
    const b = markupBounds(m);
    if (b) {
      page.drawRectangle({
        x: b.minX,
        y: b.minY,
        width: Math.max(1, b.maxX - b.minX),
        height: Math.max(1, b.maxY - b.minY),
        color: stroke,
        opacity: 0.08,
      });
    }
  } else if (m.type === "polylength" && m.points.length >= 2) {
    for (let i = 0; i + 1 < m.points.length; i++) {
      page.drawLine({
        start: m.points[i]!,
        end: m.points[i + 1]!,
        thickness: 2,
        color: stroke,
        opacity: 0.9,
      });
    }
    if (m.closed && m.points.length >= 3) {
      page.drawLine({
        start: m.points[m.points.length - 1]!,
        end: m.points[0]!,
        thickness: 2,
        color: stroke,
        opacity: 0.9,
      });
    }
  } else if (m.type === "length") {
    page.drawLine({
      start: { x: m.x1, y: m.y1 },
      end: { x: m.x2, y: m.y2 },
      thickness: 2,
      color: stroke,
      opacity: 0.9,
    });
  } else if (m.type === "count") {
    page.drawCircle({ x: m.x, y: m.y, size: 5, color: stroke, opacity: 0.85 });
  }
}

function chooseLegendCorner(
  pageW: number,
  pageH: number,
  boxW: number,
  boxH: number,
  pageMarkups: readonly Markup[],
): { x: number; y: number } {
  const margin = 18;
  // Avoid bottom-right title block by default; rank topRight, topLeft, bottomLeft by least overlap.
  const candidates = [
    { x: Math.max(margin, pageW - boxW - margin), y: Math.max(margin, pageH - boxH - margin) },
    { x: margin, y: Math.max(margin, pageH - boxH - margin) },
    { x: margin, y: margin },
  ];

  let best = candidates[0]!;
  let bestHits = Infinity;
  for (const c of candidates) {
    let hits = 0;
    for (const m of pageMarkups) {
      const b = markupBounds(m);
      if (!b) continue;
      if (b.maxX >= c.x && b.minX <= c.x + boxW && b.maxY >= c.y && b.minY <= c.y + boxH) {
        hits++;
      }
    }
    if (hits < bestHits) {
      bestHits = hits;
      best = c;
    }
  }
  return best;
}

/**
 * Export a field- and owner-ready Color-Coded Estimator Takeoff Plan Set PDF
 * with a non-overlapping per-sheet Quantity & Cost Legend Table (color swatch,
 * CSI code, subject, calibrated SF/LF/EA total, extended cost) and clickable
 * `/URI` deep links back into Amalgative Redline.
 */
export async function buildTradeTakeoffPlanPdf(
  opts: TradeTakeoffPlanOptions,
): Promise<TradeTakeoffPlanResult> {
  const srcDoc = await PDFDocument.load(opts.pdfBytes, { ignoreEncryption: true });
  const totalPages = srcDoc.getPageCount();
  const takeoffMarkups = opts.markups.filter((m) => TAKEOFF_TYPES.has(m.type));

  const byPage = new Map<number, Markup[]>();
  for (const m of takeoffMarkups) {
    const pg = m.page ?? 0;
    if (pg < 0 || pg >= totalPages) continue;
    const arr = byPage.get(pg) ?? [];
    arr.push(m);
    byPage.set(pg, arr);
  }

  const onlyTakenOff = opts.onlyTakenOffSheets !== false;
  let pagesIncluded: number[];
  if (onlyTakenOff && byPage.size > 0) {
    pagesIncluded = [...byPage.keys()].sort((a, b) => a - b);
  } else {
    pagesIncluded = Array.from({ length: totalPages }, (_, i) => i);
  }
  if (pagesIncluded.length === 0 && totalPages > 0) pagesIncluded = [0];

  // Pre-compute per-markup extended cost from assembly rollup (already includes Typical-Floor multipliers)
  const bom = rollupAssemblies(takeoffMarkups, opts.assemblies, opts.calibration);
  const costByMarkupId = new Map<string, number>();
  for (const row of bom) {
    if (!row.perMarkup) continue;
    for (const [mId, contrib] of Object.entries(row.perMarkup)) {
      costByMarkupId.set(mId, (costByMarkupId.get(mId) ?? 0) + contrib.totalCost);
    }
  }

  const outDoc = await PDFDocument.create();
  const regular = await outDoc.embedFont(StandardFonts.Helvetica);
  const bold = await outDoc.embedFont(StandardFonts.HelveticaBold);

  const copied = pagesIncluded.length > 0 ? await outDoc.copyPages(srcDoc, pagesIncluded) : [];
  let stampedSheetCount = 0;
  let legendRowCount = 0;

  copied.forEach((page, outIdx) => {
    outDoc.addPage(page);
    const srcPageIdx = pagesIncluded[outIdx]!;
    const sheetMarkups = byPage.get(srcPageIdx) ?? [];
    if (sheetMarkups.length === 0) return;

    const cal = opts.calibration ? resolveCalibration(opts.calibration, srcPageIdx) : null;
    const unitLabel = cal?.unit ? cal.unit : "ft";
    const groups = new Map<string, SheetLegendRow>();

    for (const m of sheetMarkups) {
      drawMarkupOverlay(page, m);
      const mult = effectiveMarkupMultiplier(m);
      const vars = markupMetricValues(m, opts.calibration);
      let qty = 0;
      let unit = "EA";
      if (m.type === "area") {
        qty = (vars.area || 0) * mult;
        unit = `sq ${unitLabel}`;
      } else if (m.type === "polylength" || m.type === "length") {
        qty = (vars.length || 0) * mult;
        unit = unitLabel;
      } else {
        qty = 1 * mult;
        unit = "EA";
      }

      const subject = (m.subject ?? "").trim() || m.type;
      const csi = csiOf(m);
      const colorHex = m.strokeColor || m.fillColor || "#2563eb";
      const key = `${csi}::${subject}::${unit}`;
      const mCost = costByMarkupId.get(m.id) ?? 0;

      const cur = groups.get(key);
      if (!cur) {
        groups.set(key, {
          key,
          csi,
          subject,
          colorHex,
          unit,
          quantity: qty,
          cost: mCost,
          count: 1,
          firstMarkupId: m.id,
        });
      } else {
        cur.quantity += qty;
        cur.cost += mCost;
        cur.count += 1;
      }
    }

    const rows = [...groups.values()].sort((a, b) => b.cost - a.cost || a.subject.localeCompare(b.subject)).slice(0, 14);
    if (rows.length === 0) return;

    const { width: pageW, height: pageH } = page.getSize();
    const boxW = Math.min(312, Math.max(220, pageW - 36));
    const rowH = 14;
    const headerH = 26;
    const footerH = 16;
    const boxH = headerH + rows.length * rowH + footerH + 8;
    const pos = chooseLegendCorner(pageW, pageH, boxW, boxH, sheetMarkups);

    // Legend card frame & header
    page.drawRectangle({
      x: pos.x,
      y: pos.y,
      width: boxW,
      height: boxH,
      color: rgb(1, 1, 1),
      opacity: 0.94,
      borderColor: rgb(0.2, 0.25, 0.33),
      borderWidth: 0.9,
    });
    page.drawRectangle({
      x: pos.x,
      y: pos.y + boxH - headerH,
      width: boxW,
      height: headerH,
      color: rgb(0.11, 0.14, 0.2),
    });
    page.drawText(winAnsiSafe(`TAKEOFF LEGEND — SHEET ${srcPageIdx + 1}`).slice(0, 38), {
      x: pos.x + 7,
      y: pos.y + boxH - 12,
      size: 8.5,
      font: bold,
      color: rgb(1, 1, 1),
    });
    page.drawText(winAnsiSafe(opts.projectTitle || opts.docName).slice(0, 44), {
      x: pos.x + 7,
      y: pos.y + boxH - 22,
      size: 6.5,
      font: regular,
      color: rgb(0.82, 0.86, 0.92),
    });

    let sheetCostTotal = 0;
    rows.forEach((row, idx) => {
      const ry = pos.y + boxH - headerH - 4 - (idx + 1) * rowH;
      sheetCostTotal += row.cost;
      const swatch = parseHexRgb(row.colorHex);
      page.drawRectangle({
        x: pos.x + 7,
        y: ry + 3,
        width: 7,
        height: 7,
        color: rgb(swatch.r, swatch.g, swatch.b),
      });
      const label = winAnsiSafe(`${row.csi} ${row.subject}`).slice(0, 26);
      const qtyTxt = winAnsiSafe(`${row.quantity.toFixed(1)} ${row.unit}`);
      const costTxt = row.cost > 0 ? winAnsiSafe(fmtMoney(row.cost)) : "—";

      page.drawText(label, { x: pos.x + 18, y: ry + 3, size: 7, font: regular, color: rgb(0.12, 0.14, 0.18) });
      page.drawText(qtyTxt, { x: pos.x + boxW - 118, y: ry + 3, size: 7, font: bold, color: rgb(0.12, 0.14, 0.18) });
      page.drawText(costTxt, { x: pos.x + boxW - 56, y: ry + 3, size: 7, font: regular, color: rgb(0.18, 0.25, 0.35) });

      const uri = buildRedlineMarkupJumpUrl({
        markupId: row.firstMarkupId,
        page: srcPageIdx,
        docName: opts.docName,
      });
      attachUriLink(outDoc, outIdx, [pos.x + 4, ry, pos.x + boxW - 4, ry + rowH], uri);
    });

    // Footer total bar
    page.drawLine({
      start: { x: pos.x + 4, y: pos.y + footerH + 2 },
      end: { x: pos.x + boxW - 4, y: pos.y + footerH + 2 },
      thickness: 0.6,
      color: rgb(0.75, 0.79, 0.85),
    });
    page.drawText(winAnsiSafe(`SHEET TOTAL (${sheetMarkups.length} markups)`), {
      x: pos.x + 7,
      y: pos.y + 5,
      size: 7,
      font: bold,
      color: rgb(0.11, 0.14, 0.2),
    });
    page.drawText(winAnsiSafe(sheetCostTotal > 0 ? fmtMoney(sheetCostTotal) : "—"), {
      x: pos.x + boxW - 56,
      y: pos.y + 5,
      size: 7.5,
      font: bold,
      color: rgb(0.06, 0.45, 0.32),
    });

    stampedSheetCount++;
    legendRowCount += rows.length;
  });

  const pdfBytes = await outDoc.save();
  return { pdfBytes, stampedSheetCount, legendRowCount, pagesIncluded };
}
