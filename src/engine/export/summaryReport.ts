import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import { winAnsiSafe } from "./winAnsi";
import type { Markup } from "../scene/markup";

/**
 * Markups Summary report (Feature_list.md §402, §1911, §210).
 *
 * §402: "a way to publish a report of all of the markups in a PDF file … making
 * it much simpler to communicate and manipulate data important to large
 * projects." §1911 adds "in one of several formats".
 *
 * ⚠ **This is not the Markups List export.** `markupsExport.ts` already emits
 * CSV, Markdown and XML — those are DATA, for a spreadsheet. A summary is a
 * document you send someone: paginated, grouped, with a header saying which
 * drawing it describes. Conflating the two would leave the actual deliverable
 * unbuilt while looking finished.
 */

/** §402 — a report is normally read per sheet, but a takeoff reads per subject. */
export type SummaryGroupBy = "page" | "subject" | "author" | "none";

export interface SummaryOptions {
  groupBy: SummaryGroupBy;
  /** Include markups with no comment text. A review report usually wants only
   *  the ones somebody wrote on; a takeoff wants all of them. */
  onlyWithComments: boolean;
  /** Report title; falls back to the document name. */
  title: string;
}

export const DEFAULT_SUMMARY_OPTIONS: SummaryOptions = {
  groupBy: "page",
  onlyWithComments: false,
  title: "",
};

export interface SummaryRow {
  /**
   * The markup this row describes. ⚠ Carried so a caller WIDENING the report
   * (the Huddle archive, `engine/huddle/archive.ts`) joins its extra columns to
   * the row `buildSummary` produced, instead of re-deriving the sort order and
   * hoping it matches.
   */
  id: string;
  index: number;
  type: string;
  subject: string;
  author: string;
  date: string;
  page: number;
  comment: string;
  /** A measurement's computed label, when the caller resolved one. */
  measurement: string;
  /**
   * §63.8's wider columns — set only by a caller reporting ACROSS documents.
   * `buildSummary` never fills them, so the single-document report (§402) and
   * the print appendix render exactly as before; `renderSummaryPdf` prints them
   * on a detail line under the row when any is present.
   */
  document?: string;
  status?: string;
  color?: string;
  layer?: string;
  replies?: number;
  lastActivity?: string;
}

export interface SummaryGroup {
  label: string;
  rows: SummaryRow[];
}

export interface Summary {
  groups: SummaryGroup[];
  total: number;
  /** Counts per subject — what a takeoff reader actually looks for. */
  bySubject: { subject: string; count: number }[];
}

/** How a page is named in the report; the caller resolves sheet labels. */
export type PageLabeller = (page: number) => string;

const dateOf = (m: Markup): string =>
  m.createdAt ? new Date(m.createdAt).toLocaleDateString() : "";

const commentOf = (m: Markup): string => {
  const c = (m as Markup & { comments?: string }).comments;
  if (c && c.trim()) return c.trim();
  const t = (m as Markup & { content?: string }).content;
  return typeof t === "string" ? t.trim() : "";
};

/**
 * Build the report model.
 *
 * ⚠ Rows are numbered across the WHOLE report, not per group. The number is what
 * someone refers to on a phone call — "item 14" has to mean one thing, and
 * restarting it in every group would make three different item 14s.
 */
export function buildSummary(
  markups: readonly Markup[],
  opts: SummaryOptions,
  pageLabel: PageLabeller,
  measurementOf: (m: Markup) => string = () => "",
): Summary {
  const kept = opts.onlyWithComments ? markups.filter((m) => commentOf(m)) : [...markups];

  // Stable order first, so the numbering is reproducible between runs.
  const ordered = [...kept].sort((a, b) => a.page - b.page || (a.createdAt ?? 0) - (b.createdAt ?? 0));

  const rows: SummaryRow[] = ordered.map((m, i) => ({
    id: m.id,
    index: i + 1,
    type: m.type,
    subject: m.subject ?? "",
    author: m.author ?? "",
    date: dateOf(m),
    page: m.page,
    comment: commentOf(m),
    measurement: measurementOf(m),
  }));

  const key = (r: SummaryRow): string => {
    switch (opts.groupBy) {
      case "page":
        return `Page ${pageLabel(r.page)}`;
      case "subject":
        return r.subject || "(no subject)";
      case "author":
        return r.author || "(no author)";
      case "none":
        return "";
    }
  };

  const groups: SummaryGroup[] = [];
  const seen = new Map<string, SummaryGroup>();
  for (const r of rows) {
    const label = key(r);
    let g = seen.get(label);
    if (!g) {
      g = { label, rows: [] };
      seen.set(label, g);
      groups.push(g);
    }
    g.rows.push(r);
  }

  const counts = new Map<string, number>();
  for (const r of rows) {
    const s = r.subject || "(no subject)";
    counts.set(s, (counts.get(s) ?? 0) + 1);
  }

  return {
    groups,
    total: rows.length,
    bySubject: [...counts].map(([subject, count]) => ({ subject, count }))
      .sort((a, b) => b.count - a.count || a.subject.localeCompare(b.subject)),
  };
}

/* ── the published document ──────────────────────────────────────────────── */

const PAGE = { w: 612, h: 792 };
const MARGIN = 48;
const LINE = 13;

/**
 * Wrap text to a width, measuring with the real font so nothing overruns.
 *
 * ⚠ Sanitized HERE as well as at the draw, because `widthOfTextAtSize` throws on
 * an unencodable character just as `drawText` does — and everything this module
 * prints (subjects, comments, authors, the FILENAME) is text read out of a file
 * somebody else made.
 */
function wrap(text: string, font: { widthOfTextAtSize(s: string, n: number): number }, size: number, max: number): string[] {
  if (!text) return [];
  const words = winAnsiSafe(text).split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let line = "";
  for (const w of words) {
    const next = line ? `${line} ${w}` : w;
    if (font.widthOfTextAtSize(next, size) <= max) {
      line = next;
      continue;
    }
    if (line) lines.push(line);
    // A single word longer than the column is hard-broken rather than
    // overrunning into the next column, where it would look like data.
    line = font.widthOfTextAtSize(w, size) > max ? w.slice(0, 40) : w;
  }
  if (line) lines.push(line);
  return lines;
}

/**
 * The detail line for a widened row, or "" for an ordinary one.
 *
 * ⚠ Labelled ("Status: Open"), not bare values: a bare "Open · Markups · #ff0000"
 * makes the reader guess which of the three is the layer.
 */
function detailOf(r: SummaryRow): string {
  const parts: string[] = [];
  if (r.document) parts.push(`Document: ${r.document}`);
  if (r.status) parts.push(`Status: ${r.status}`);
  if (r.layer) parts.push(`Layer: ${r.layer}`);
  if (r.color) parts.push(`Colour: ${r.color}`);
  if (r.replies !== undefined) parts.push(`${r.replies} repl${r.replies === 1 ? "y" : "ies"}`);
  if (r.lastActivity) parts.push(`Last activity: ${r.lastActivity}`);
  return parts.join("  ·  ");
}

/**
 * Render the summary as a PDF someone can send.
 *
 * ⚠ Paginates by MEASURED height, not by a row count. A markup with a paragraph
 * of comment is several lines tall, and a fixed rows-per-page would either waste
 * half of every page or run text off the bottom — the second silently.
 *
 * ⚠ **Thumbnail clippings (§210) are not included.** Each one needs that
 * markup's page region rasterized, which only the renderer can do; this module
 * is pure so it can be tested. It is a stated gap, not an oversight.
 */
export async function renderSummaryPdf(
  summary: Summary,
  meta: { documentName: string; title: string; generated: string },
): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const width = PAGE.w - MARGIN * 2;

  let page = doc.addPage([PAGE.w, PAGE.h]);
  let y = PAGE.h - MARGIN;

  const nextPage = () => {
    page = doc.addPage([PAGE.w, PAGE.h]);
    y = PAGE.h - MARGIN;
  };
  const need = (h: number) => {
    if (y - h < MARGIN) nextPage();
  };
  const text = (s: string, size: number, f = font, indent = 0) => {
    page.drawText(winAnsiSafe(s), { x: MARGIN + indent, y, size, font: f, color: rgb(0, 0, 0) });
    y -= size + 3;
  };

  text(meta.title || meta.documentName || "Markups Summary", 18, bold);
  text(meta.documentName, 10);
  text(`${summary.total} markup${summary.total === 1 ? "" : "s"} · ${meta.generated}`, 9);
  y -= 6;

  // Totals by subject — the line a takeoff reader looks for first.
  if (summary.bySubject.length) {
    need(LINE * (summary.bySubject.length + 2));
    text("Totals by subject", 11, bold);
    for (const s of summary.bySubject) text(`${s.subject}: ${s.count}`, 9, font, 10);
    y -= 6;
  }

  for (const group of summary.groups) {
    if (group.label) {
      need(LINE * 3);
      text(group.label, 12, bold);
    }
    for (const row of group.rows) {
      const head = [row.index + ".", row.type, row.subject, row.author, row.date, row.measurement]
        .filter(Boolean)
        .join("  ·  ");
      const commentLines = wrap(row.comment, font, 9, width - 14);
      const detailLines = wrap(detailOf(row), font, 8, width - 14);
      need(LINE * (1 + detailLines.length + commentLines.length) + 4);
      text(head, 9, bold, 6);
      for (const l of detailLines) text(l, 8, font, 14);
      for (const l of commentLines) text(l, 9, font, 14);
      y -= 3;
    }
    y -= 4;
  }

  return doc.save();
}
