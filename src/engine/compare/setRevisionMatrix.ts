import { PDFDocument, StandardFonts, rgb } from "pdf-lib";

export type RevisionMatrixStatus = "added" | "removed" | "modified" | "unchanged";

export interface SheetSnapshot {
  /** 0-based page index inside its document/set. */
  pageIndex: number;
  /** Raw page label (e.g. "A-101 - Floor Plan") or blank. */
  label: string;
  /** Optional content fingerprint (e.g. normalized text hash or byte digest) to detect changes. */
  fingerprint?: string;
  /** Optional revision tag (e.g. "Rev 2" or "ASI-01"). */
  revision?: string;
}

export interface RevisionMatrixRow {
  key: string;
  sheetLabel: string;
  status: RevisionMatrixStatus;
  oldPageIndex: number | null;
  newPageIndex: number | null;
  oldRevision?: string;
  newRevision?: string;
  detail: string;
}

export interface RevisionMatrixSummary {
  total: number;
  added: number;
  removed: number;
  modified: number;
  unchanged: number;
}

const SHEET_CODE_RE = /^([A-Za-z]{1,4}[-.]?\d{1,5}[A-Za-z]?)\b/;

/** Normalize a sheet label into a stable matching key across revision sets. */
export function normalizeSheetMatchKey(label: string, fallbackIndex: number): string {
  const clean = label.trim();
  if (!clean) return `__page_${fallbackIndex}`;
  const m = SHEET_CODE_RE.exec(clean);
  if (m) return m[1]!.toUpperCase().replace(/\s+/g, "");
  return clean.toLowerCase().replace(/\s+/g, " ");
}

/**
 * Compare two revision sets/documents sheet-by-sheet using normalized sheet
 * numbers/labels into Added, Removed, Modified, and Unchanged rows.
 */
export function buildSetRevisionMatrix(
  oldPages: readonly SheetSnapshot[],
  newPages: readonly SheetSnapshot[],
): RevisionMatrixRow[] {
  const oldByKey = new Map<string, SheetSnapshot>();
  const newByKey = new Map<string, SheetSnapshot>();
  const orderedKeys: string[] = [];
  const seen = new Set<string>();

  for (const p of oldPages) {
    const k = normalizeSheetMatchKey(p.label, p.pageIndex);
    oldByKey.set(k, p);
    if (!seen.has(k)) {
      seen.add(k);
      orderedKeys.push(k);
    }
  }
  for (const p of newPages) {
    const k = normalizeSheetMatchKey(p.label, p.pageIndex);
    newByKey.set(k, p);
    if (!seen.has(k)) {
      seen.add(k);
      orderedKeys.push(k);
    }
  }

  const rows: RevisionMatrixRow[] = [];
  for (const key of orderedKeys) {
    const o = oldByKey.get(key);
    const n = newByKey.get(key);
    if (!o && n) {
      rows.push({
        key,
        sheetLabel: n.label.trim() || `Page ${n.pageIndex + 1}`,
        status: "added",
        oldPageIndex: null,
        newPageIndex: n.pageIndex,
        newRevision: n.revision,
        detail: "New sheet added in revised set",
      });
    } else if (o && !n) {
      rows.push({
        key,
        sheetLabel: o.label.trim() || `Page ${o.pageIndex + 1}`,
        status: "removed",
        oldPageIndex: o.pageIndex,
        newPageIndex: null,
        oldRevision: o.revision,
        detail: "Sheet removed from revised set",
      });
    } else if (o && n) {
      const fpChanged =
        o.fingerprint !== undefined &&
        n.fingerprint !== undefined &&
        o.fingerprint !== n.fingerprint;
      const revChanged =
        (o.revision ?? "").trim() !== (n.revision ?? "").trim() &&
        Boolean((o.revision ?? "").trim() || (n.revision ?? "").trim());
      const changed = fpChanged || revChanged;
      rows.push({
        key,
        sheetLabel: n.label.trim() || o.label.trim() || `Page ${n.pageIndex + 1}`,
        status: changed ? "modified" : "unchanged",
        oldPageIndex: o.pageIndex,
        newPageIndex: n.pageIndex,
        oldRevision: o.revision,
        newRevision: n.revision,
        detail: revChanged
          ? `Revision ${o.revision || "—"} → ${n.revision || "—"}`
          : fpChanged
            ? "Content fingerprint changed"
            : "No change detected",
      });
    }
  }

  return rows;
}

export function summarizeRevisionMatrix(rows: readonly RevisionMatrixRow[]): RevisionMatrixSummary {
  const s: RevisionMatrixSummary = {
    total: rows.length,
    added: 0,
    removed: 0,
    modified: 0,
    unchanged: 0,
  };
  for (const r of rows) s[r.status] += 1;
  return s;
}

function csvCell(v: string): string {
  return /[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
}

export function exportRevisionMatrixCsv(rows: readonly RevisionMatrixRow[]): string {
  const head = ["Sheet", "Status", "Old Page", "New Page", "Old Rev", "New Rev", "Detail"];
  const lines = rows.map((r) =>
    [
      r.sheetLabel,
      r.status,
      r.oldPageIndex !== null ? String(r.oldPageIndex + 1) : "",
      r.newPageIndex !== null ? String(r.newPageIndex + 1) : "",
      r.oldRevision ?? "",
      r.newRevision ?? "",
      r.detail,
    ]
      .map(csvCell)
      .join(","),
  );
  return `${head.join(",")}\n${lines.join("\n")}\n`;
}

function asciiSafe(s: string): string {
  return s.replace(/[^\x20-\x7e]/g, " ");
}

/**
 * Generate a clean, printable Set-vs-Set Revision Matrix / ASI Change Log PDF.
 */
export async function buildCombinedRevisionBinderPdf(opts: {
  title: string;
  originalName: string;
  revisedName: string;
  rows: readonly RevisionMatrixRow[];
}): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const summary = summarizeRevisionMatrix(opts.rows);

  const pageW = 612;
  const pageH = 792;
  const margin = 42;
  let page = pdf.addPage([pageW, pageH]);
  let y = pageH - margin;

  page.drawText(asciiSafe(opts.title), { x: margin, y, size: 16, font: bold, color: rgb(0.1, 0.1, 0.14) });
  y -= 20;
  page.drawText(
    asciiSafe(`Original: ${opts.originalName}   |   Revised: ${opts.revisedName}`),
    { x: margin, y, size: 9, font, color: rgb(0.35, 0.35, 0.4) },
  );
  y -= 16;
  page.drawText(
    asciiSafe(
      `Total: ${summary.total}  |  Added: ${summary.added}  |  Removed: ${summary.removed}  |  Modified: ${summary.modified}  |  Unchanged: ${summary.unchanged}`,
    ),
    { x: margin, y, size: 9.5, font: bold, color: rgb(0.15, 0.25, 0.45) },
  );
  y -= 22;

  const drawHeader = () => {
    page.drawRectangle({ x: margin, y: y - 4, width: pageW - margin * 2, height: 18, color: rgb(0.92, 0.94, 0.97) });
    page.drawText("Sheet", { x: margin + 6, y: y + 1, size: 8.5, font: bold });
    page.drawText("Status", { x: margin + 170, y: y + 1, size: 8.5, font: bold });
    page.drawText("Old", { x: margin + 250, y: y + 1, size: 8.5, font: bold });
    page.drawText("New", { x: margin + 290, y: y + 1, size: 8.5, font: bold });
    page.drawText("Detail", { x: margin + 335, y: y + 1, size: 8.5, font: bold });
    y -= 20;
  };

  drawHeader();
  for (const r of opts.rows) {
    if (y < margin + 28) {
      page = pdf.addPage([pageW, pageH]);
      y = pageH - margin;
      drawHeader();
    }
    const statusColor =
      r.status === "added"
        ? rgb(0.06, 0.48, 0.28)
        : r.status === "removed"
          ? rgb(0.72, 0.14, 0.14)
          : r.status === "modified"
            ? rgb(0.68, 0.36, 0.04)
            : rgb(0.4, 0.42, 0.48);
    page.drawText(asciiSafe(r.sheetLabel).slice(0, 30), { x: margin + 6, y, size: 8.5, font });
    page.drawText(r.status.toUpperCase(), { x: margin + 170, y, size: 8, font: bold, color: statusColor });
    page.drawText(r.oldPageIndex !== null ? String(r.oldPageIndex + 1) : "-", { x: margin + 250, y, size: 8.5, font });
    page.drawText(r.newPageIndex !== null ? String(r.newPageIndex + 1) : "-", { x: margin + 290, y, size: 8.5, font });
    page.drawText(asciiSafe(r.detail).slice(0, 42), { x: margin + 335, y, size: 8, font, color: rgb(0.3, 0.3, 0.35) });
    y -= 15;
  }

  return pdf.save();
}
