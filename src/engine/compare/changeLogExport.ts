import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import { winAnsiSafe } from "../export/winAnsi";
import { markupBounds, type Markup } from "../scene/markup";
import { compareKindOf, type CompareDiffKind } from "./compareDiffList";

export interface ChangeLogEntry {
  deltaId: string;
  revisionTag: string;
  sheet: string;
  page: number;
  kind: CompareDiffKind;
  summary: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

const csvCell = (val: string | number): string => {
  const s = String(val ?? "");
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

/** Extract a structured ASI / Addendum Change Log from Compare revision clouds in a scene. */
export function buildChangeLogEntries(
  markups: readonly Markup[],
  pageLabel: (page: number) => string,
  fallbackTag = "",
): ChangeLogEntry[] {
  const raw = markups
    .map((m) => ({ m, kind: compareKindOf(m) }))
    .filter((x): x is { m: Markup; kind: CompareDiffKind } => x.kind !== null)
    .sort((a, b) => a.m.page - b.m.page || markupBounds(b.m).maxY - markupBounds(a.m).maxY);

  return raw.map(({ m, kind }, i) => {
    const b = markupBounds(m);
    const customRev = typeof m.custom?.Revision === "string" ? m.custom.Revision.trim() : "";
    const customDelta = typeof m.custom?.Delta === "string" ? m.custom.Delta.trim() : "";
    const sheet = pageLabel(m.page) || `p.${m.page + 1}`;
    const revisionTag = customRev || fallbackTag.trim() || "REV";
    const deltaId = customDelta || `Δ${i + 1}`;
    const kindWord = kind === "added" ? "Added" : kind === "removed" ? "Deleted" : "Modified";
    const summary = m.comments?.trim() || `${kindWord} region on ${sheet}`;
    return {
      deltaId,
      revisionTag,
      sheet,
      page: m.page,
      kind,
      summary,
      x: Math.round(b.minX),
      y: Math.round(b.minY),
      width: Math.round(b.maxX - b.minX),
      height: Math.round(b.maxY - b.minY),
    };
  });
}

export function exportChangeLogCsv(entries: readonly ChangeLogEntry[]): string {
  const header = ["Delta", "Revision", "Sheet", "Page", "Kind", "Summary", "X (pt)", "Y (pt)", "W (pt)", "H (pt)"];
  const rows = entries.map((e) =>
    [e.deltaId, e.revisionTag, e.sheet, e.page + 1, e.kind, e.summary, e.x, e.y, e.width, e.height]
      .map(csvCell)
      .join(","),
  );
  return [header.join(","), ...rows].join("\n") + "\n";
}

export function exportChangeLogMarkdown(
  entries: readonly ChangeLogEntry[],
  title = "ASI / Addendum Change Log",
): string {
  const lines = [
    `# ${title}`,
    "",
    "| Delta | Revision | Sheet | Kind | Summary |",
    "|---|---|---|---|---|",
  ];
  for (const e of entries) {
    lines.push(
      `| ${e.deltaId} | ${e.revisionTag} | ${e.sheet} | ${e.kind} | ${e.summary.replace(/\|/g, "\\|")} |`,
    );
  }
  return lines.join("\n") + "\n";
}

export async function buildChangeLogPdf(
  entries: readonly ChangeLogEntry[],
  opts: { title: string; revisionTag?: string },
): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const regular = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const W = 612;
  const H = 792;
  const M = 40;
  let page = doc.addPage([W, H]);
  let y = H - M;

  const headerBar = () => {
    page.drawRectangle({ x: 0, y: H - 56, width: W, height: 56, color: rgb(0.11, 0.12, 0.15) });
    page.drawRectangle({ x: 0, y: H - 59, width: W, height: 3, color: rgb(0.75, 0.14, 0.14) });
    page.drawText(winAnsiSafe(opts.title || "ASI / Addendum Change Log"), {
      x: M,
      y: H - 31,
      size: 14,
      font: bold,
      color: rgb(1, 1, 1),
    });
    const meta = `${opts.revisionTag ? `${opts.revisionTag} | ` : ""}${new Date().toISOString().slice(0, 10)} | ${entries.length} change(s)`;
    page.drawText(winAnsiSafe(meta), { x: M, y: H - 47, size: 8.5, font: regular, color: rgb(0.84, 0.86, 0.9) });
    y = H - 80;
    page.drawText("Delta", { x: M, y, size: 8.5, font: bold, color: rgb(0.2, 0.22, 0.26) });
    page.drawText("Rev", { x: M + 48, y, size: 8.5, font: bold, color: rgb(0.2, 0.22, 0.26) });
    page.drawText("Sheet", { x: M + 108, y, size: 8.5, font: bold, color: rgb(0.2, 0.22, 0.26) });
    page.drawText("Kind", { x: M + 170, y, size: 8.5, font: bold, color: rgb(0.2, 0.22, 0.26) });
    page.drawText("Summary", { x: M + 230, y, size: 8.5, font: bold, color: rgb(0.2, 0.22, 0.26) });
    y -= 6;
    page.drawLine({ start: { x: M, y }, end: { x: W - M, y }, thickness: 0.75, color: rgb(0.75, 0.78, 0.82) });
    y -= 14;
  };

  headerBar();
  if (entries.length === 0) {
    page.drawText("No Compare revision clouds found in this document.", {
      x: M,
      y,
      size: 10,
      font: regular,
      color: rgb(0.35, 0.37, 0.42),
    });
  } else {
    for (const e of entries) {
      if (y < M + 24) {
        page = doc.addPage([W, H]);
        headerBar();
      }
      page.drawText(winAnsiSafe(e.deltaId), { x: M, y, size: 8.5, font: bold, color: rgb(0.12, 0.14, 0.18) });
      page.drawText(winAnsiSafe(e.revisionTag).slice(0, 10), { x: M + 48, y, size: 8.5, font: regular, color: rgb(0.25, 0.27, 0.32) });
      page.drawText(winAnsiSafe(e.sheet).slice(0, 10), { x: M + 108, y, size: 8.5, font: regular, color: rgb(0.25, 0.27, 0.32) });
      page.drawText(winAnsiSafe(e.kind), { x: M + 170, y, size: 8.5, font: regular, color: rgb(0.25, 0.27, 0.32) });
      page.drawText(winAnsiSafe(e.summary).slice(0, 56), { x: M + 230, y, size: 8.5, font: regular, color: rgb(0.15, 0.17, 0.21) });
      y -= 16;
    }
  }

  return doc.save();
}
