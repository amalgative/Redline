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
  responseNotes?: string;
  respondedBy?: string;
  respondedAt?: number;
  attachmentNames?: string[];
  createdAt: number;
  updatedAt: number;
}

export interface RfiAttachmentInput {
  name: string;
  bytes: Uint8Array;
  mime?: string;
}

export interface RfiCloseoutPackageResult {
  bytes: Uint8Array;
  totalPages: number;
  mergedAttachments: number;
  failedAttachments: { rfiNumber: string; name: string; error: string }[];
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

/**
 * Compile a single merged RFI Closeout Package PDF containing the RFI Register
 * cover summary, per-RFI divider/response sheets, and appended response PDFs or
 * raster image sheets. Malformed or encrypted attachments are recorded in
 * `failedAttachments` rather than aborting the package.
 */
export async function buildRfiCloseoutPackagePdf(opts: {
  title: string;
  projectName?: string;
  entries: readonly RfiLogEntry[];
  attachmentsByRfiId?: Readonly<Record<string, readonly RfiAttachmentInput[]>>;
  includeRegisterCover?: boolean;
}): Promise<RfiCloseoutPackageResult> {
  const pkg = await PDFDocument.create();
  const regular = await pkg.embedFont(StandardFonts.Helvetica);
  const bold = await pkg.embedFont(StandardFonts.HelveticaBold);

  if (opts.includeRegisterCover !== false) {
    const coverBytes = await buildRfiLogPdf({
      title: opts.title || "Field RFI Closeout Package",
      projectName: opts.projectName,
      entries: opts.entries,
    });
    const coverDoc = await PDFDocument.load(coverBytes);
    const copiedCover = await pkg.copyPages(coverDoc, coverDoc.getPageIndices());
    for (const p of copiedCover) pkg.addPage(p);
  }

  let mergedAttachments = 0;
  const failedAttachments: { rfiNumber: string; name: string; error: string }[] = [];
  const attMap = opts.attachmentsByRfiId ?? {};

  for (const entry of opts.entries) {
    const atts = attMap[entry.id] ?? [];
    if (atts.length === 0 && !entry.responseNotes?.trim() && opts.entries.length > 0 && opts.includeRegisterCover !== false) {
      // Include closeout response/divider pages when closeout data or attachments exist,
      // or when register cover was suppressed so the document is never empty.
      if (pkg.getPageCount() > 0 && opts.entries.some((e) => (attMap[e.id]?.length ?? 0) > 0 || Boolean(e.responseNotes?.trim()))) {
        continue;
      }
    }

    const divPage = pkg.addPage([LETTER_W, LETTER_H]);
    divPage.drawRectangle({ x: 0, y: LETTER_H - 64, width: LETTER_W, height: 64, color: rgb(0.11, 0.12, 0.15) });
    divPage.drawRectangle({ x: 0, y: LETTER_H - 67, width: LETTER_W, height: 3, color: rgb(0.75, 0.12, 0.12) });
    divPage.drawText(winAnsiSafe(`${entry.rfiNumber} — ${entry.title}`).slice(0, 72), {
      x: 40,
      y: LETTER_H - 34,
      size: 14,
      font: bold,
      color: rgb(1, 1, 1),
    });
    divPage.drawText(
      winAnsiSafe(`Sheet: ${entry.sheetLabel}  |  Punch: ${entry.punchNumber}  |  Status: ${entry.status.toUpperCase()}  |  Trade: ${entry.trade || "General"}`),
      { x: 40, y: LETTER_H - 52, size: 8.5, font: regular, color: rgb(0.84, 0.86, 0.9) },
    );

    let y = LETTER_H - 96;
    divPage.drawText("Closeout Response Notes", { x: 40, y, size: 11, font: bold, color: rgb(0.14, 0.16, 0.2) });
    y -= 18;
    const responseBody = entry.responseNotes?.trim() || "(No response notes entered.)";
    for (const line of responseBody.split(/\r?\n/).slice(0, 14)) {
      divPage.drawText(winAnsiSafe(line).slice(0, 96), { x: 40, y, size: 9.5, font: regular, color: rgb(0.22, 0.24, 0.28) });
      y -= 14;
    }

    y -= 10;
    divPage.drawText(`Attached Closeout Exhibits (${atts.length})`, { x: 40, y, size: 10.5, font: bold, color: rgb(0.14, 0.16, 0.2) });
    y -= 16;
    if (atts.length === 0) {
      divPage.drawText("None attached.", { x: 40, y, size: 9, font: regular, color: rgb(0.45, 0.47, 0.52) });
    } else {
      for (const att of atts) {
        divPage.drawText(winAnsiSafe(`• ${att.name}`).slice(0, 90), { x: 48, y, size: 9, font: regular, color: rgb(0.2, 0.22, 0.26) });
        y -= 14;
      }
    }

    for (const att of atts) {
      const lowerName = att.name.toLowerCase();
      const mime = (att.mime ?? "").toLowerCase();
      const isPdf = mime.includes("pdf") || lowerName.endsWith(".pdf");
      const isPng = mime.includes("png") || lowerName.endsWith(".png");
      const isJpg = mime.includes("jpeg") || mime.includes("jpg") || lowerName.endsWith(".jpg") || lowerName.endsWith(".jpeg");
      try {
        if (isPdf) {
          const src = await PDFDocument.load(att.bytes, { ignoreEncryption: true });
          if (src.isEncrypted) {
            throw new Error("Encrypted PDF attachment requires unlocking before merge");
          }
          const copied = await pkg.copyPages(src, src.getPageIndices());
          for (const p of copied) pkg.addPage(p);
          mergedAttachments += 1;
        } else if (isPng || isJpg) {
          const img = isPng ? await pkg.embedPng(att.bytes) : await pkg.embedJpg(att.bytes);
          const imgPage = pkg.addPage([LETTER_W, LETTER_H]);
          imgPage.drawText(winAnsiSafe(`${entry.rfiNumber} Exhibit: ${att.name}`).slice(0, 84), {
            x: 40,
            y: LETTER_H - 36,
            size: 10,
            font: bold,
            color: rgb(0.14, 0.16, 0.2),
          });
          const maxW = LETTER_W - 80;
          const maxH = LETTER_H - 96;
          const scale = Math.min(maxW / Math.max(1, img.width), maxH / Math.max(1, img.height));
          const drawW = img.width * scale;
          const drawH = img.height * scale;
          imgPage.drawImage(img, {
            x: (LETTER_W - drawW) / 2,
            y: 40 + (maxH - drawH) / 2,
            width: drawW,
            height: drawH,
          });
          mergedAttachments += 1;
        } else {
          failedAttachments.push({ rfiNumber: entry.rfiNumber, name: att.name, error: "Unsupported exhibit format (expected PDF, PNG, or JPEG)" });
        }
      } catch (e) {
        failedAttachments.push({
          rfiNumber: entry.rfiNumber,
          name: att.name,
          error: e instanceof Error ? e.message : String(e),
        });
      }
    }
  }

  if (pkg.getPageCount() === 0) {
    const emptyPage = pkg.addPage([LETTER_W, LETTER_H]);
    emptyPage.drawText("No RFIs recorded for closeout.", { x: 40, y: LETTER_H - 80, size: 12, font: regular, color: rgb(0.3, 0.3, 0.35) });
  }

  const bytes = await pkg.save();
  return {
    bytes,
    totalPages: pkg.getPageCount(),
    mergedAttachments,
    failedAttachments,
  };
}
