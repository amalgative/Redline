import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import { winAnsiSafe } from "../export/winAnsi";

export type RfiStatus = "draft" | "sent" | "answered" | "closed";

export const RFI_STATUSES: readonly { id: RfiStatus; label: string }[] = [
  { id: "draft", label: "Draft" },
  { id: "sent", label: "Sent" },
  { id: "answered", label: "Answered" },
  { id: "closed", label: "Closed" },
];

export interface RfiLogEntry {
  id: string;
  rfiNumber: string;
  punchId: string;
  punchNumber: string;
  title: string;
  sheetLabel: string;
  trade: string;
  assignee: string;
  dueDate: string;
  status: RfiStatus;
  createdAt: number;
  updatedAt: number;
}

/**
 * Insert or update an RFI record in the register while preserving original
 * creation timestamp and status when already present.
 */
export function upsertRfiLogEntry(
  entries: readonly RfiLogEntry[],
  next: Omit<RfiLogEntry, "createdAt" | "updatedAt">,
  now = Date.now(),
): RfiLogEntry[] {
  const existing = entries.find((e) => e.id === next.id || e.punchId === next.punchId);
  if (existing) {
    return entries.map((e) =>
      e.id === existing.id
        ? {
            ...e,
            ...next,
            id: existing.id,
            status: existing.status,
            createdAt: existing.createdAt,
            updatedAt: now,
          }
        : e,
    );
  }
  return [{ ...next, createdAt: now, updatedAt: now }, ...entries];
}

function csvCell(v: string): string {
  return /[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
}

/**
 * Serialize all logged RFIs to RFC-4180 CSV for project control logs.
 */
export function exportRfiLogCsv(entries: readonly RfiLogEntry[]): string {
  const header = ["RFI #", "Punch #", "Title", "Sheet", "Status", "Trade", "Assignee", "Due Date", "Updated"];
  const lines = [header.join(",")];
  for (const e of entries) {
    lines.push(
      [
        e.rfiNumber,
        e.punchNumber,
        e.title,
        e.sheetLabel,
        e.status,
        e.trade,
        e.assignee,
        e.dueDate,
        new Date(e.updatedAt).toISOString().slice(0, 10),
      ]
        .map((c) => csvCell(String(c ?? "")))
        .join(","),
    );
  }
  return `${lines.join("\n")}\n`;
}

const LETTER_W = 612;
const LETTER_H = 792;

/**
 * Generate a Letter-size RFI Register Summary PDF listing statuses and open/answered counts.
 */
export async function buildRfiLogPdf(opts: {
  title: string;
  projectName?: string;
  entries: readonly RfiLogEntry[];
}): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const regular = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);

  const counts: Record<RfiStatus, number> = { draft: 0, sent: 0, answered: 0, closed: 0 };
  for (const e of opts.entries) counts[e.status] = (counts[e.status] ?? 0) + 1;

  const perPage = 24;
  const pageTotal = Math.max(1, Math.ceil(Math.max(1, opts.entries.length) / perPage));
  for (let p = 0; p < pageTotal; p++) {
    const page = doc.addPage([LETTER_W, LETTER_H]);
    page.drawRectangle({ x: 0, y: LETTER_H - 58, width: LETTER_W, height: 58, color: rgb(0.11, 0.12, 0.15) });
    page.drawRectangle({ x: 0, y: LETTER_H - 61, width: LETTER_W, height: 3, color: rgb(0.75, 0.12, 0.12) });
    page.drawText(winAnsiSafe(opts.title || "Field RFI Register").slice(0, 64), {
      x: 40,
      y: LETTER_H - 32,
      size: 15,
      font: bold,
      color: rgb(1, 1, 1),
    });
    page.drawText(
      winAnsiSafe(
        `${opts.projectName ? `${opts.projectName} | ` : ""}Total: ${opts.entries.length} | Draft ${counts.draft} | Sent ${counts.sent} | Answered ${counts.answered} | Closed ${counts.closed}`,
      ).slice(0, 96),
      { x: 40, y: LETTER_H - 49, size: 8.5, font: regular, color: rgb(0.84, 0.86, 0.9) },
    );

    let y = LETTER_H - 88;
    page.drawText("RFI #", { x: 40, y, size: 8.5, font: bold, color: rgb(0.35, 0.37, 0.42) });
    page.drawText("Sheet", { x: 112, y, size: 8.5, font: bold, color: rgb(0.35, 0.37, 0.42) });
    page.drawText("Subject / Title", { x: 175, y, size: 8.5, font: bold, color: rgb(0.35, 0.37, 0.42) });
    page.drawText("Assignee", { x: 405, y, size: 8.5, font: bold, color: rgb(0.35, 0.37, 0.42) });
    page.drawText("Status", { x: 505, y, size: 8.5, font: bold, color: rgb(0.35, 0.37, 0.42) });
    y -= 16;

    const slice = opts.entries.slice(p * perPage, (p + 1) * perPage);
    if (slice.length === 0) {
      page.drawText("No RFIs recorded yet.", { x: 40, y, size: 9.5, font: regular, color: rgb(0.45, 0.47, 0.52) });
      continue;
    }
    for (const row of slice) {
      page.drawText(winAnsiSafe(row.rfiNumber).slice(0, 12), { x: 40, y, size: 8.5, font: bold, color: rgb(0.15, 0.17, 0.2) });
      page.drawText(winAnsiSafe(row.sheetLabel).slice(0, 10), { x: 112, y, size: 8.5, font: regular, color: rgb(0.2, 0.22, 0.26) });
      page.drawText(winAnsiSafe(row.title).slice(0, 42), { x: 175, y, size: 8.5, font: regular, color: rgb(0.15, 0.17, 0.2) });
      page.drawText(winAnsiSafe(row.assignee || "Unassigned").slice(0, 16), { x: 405, y, size: 8.5, font: regular, color: rgb(0.3, 0.32, 0.36) });
      page.drawText(winAnsiSafe(row.status.toUpperCase()), { x: 505, y, size: 8.5, font: bold, color: rgb(0.15, 0.17, 0.2) });
      y -= 24;
    }
  }
  return doc.save();
}
