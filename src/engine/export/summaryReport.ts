import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import { winAnsiSafe } from "./winAnsi";
import type { DocCalibration } from "../measure/calibration";
import { evaluateCustomColumn, formatCustomNumber } from "../scene/customColumns";
import type { Markup, MarkupAudio, MarkupPhoto, MarkupVideo } from "../scene/markup";
import { formatAudioDuration } from "../scene/markupAudio";
import { formatVideoDuration } from "../scene/markupVideo";
import type { MarkupCustomColumn } from "../settings/schema";
import type { EstimatingOverheadConfig } from "../scene/estimating";
import {
  DEFAULT_SUMMARY_COLUMNS,
  resolveSummaryColumns,
  type SummaryColumnId,
  type SummaryGroupBy,
} from "./summaryTemplates";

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
export type { SummaryGroupBy };

export interface SummaryOptions {
  groupBy: SummaryGroupBy;
  /** Include markups with no comment text. A review report usually wants only
   *  the ones somebody wrote on; a takeoff wants all of them. */
  onlyWithComments: boolean;
  /** Limit report output to currently selected markups when any are selected. */
  selectedOnly?: boolean;
  /** Report title; falls back to the document name. */
  title: string;
  /** Append attached markup site photos to the PDF summary (default: true). */
  includePhotos?: boolean;
  /** Include cover-sheet subject & custom totals summary block (default: true). */
  includeCoverTotals?: boolean;
  /** Optional takeoff waste percentage applied in spreadsheet/takeoff summaries. */
  wasteFactorPct?: number;
  /** Ordered list of columns to render in headers/details. */
  columns?: readonly SummaryColumnId[];
  /** Optional typed/formula custom columns to include in row details and totals. */
  customColumns?: readonly MarkupCustomColumn[];
  calibration?: DocCalibration | null;
  spaceOf?: (m: Markup) => string;
  layerOf?: (m: Markup) => string;
  estimating?: EstimatingOverheadConfig;
}

export const DEFAULT_SUMMARY_OPTIONS: SummaryOptions = {
  groupBy: "page",
  onlyWithComments: false,
  title: "",
  includePhotos: true,
  includeCoverTotals: true,
  wasteFactorPct: 0,
  columns: [...DEFAULT_SUMMARY_COLUMNS],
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
  space?: string;
  layer?: string;
  costCode?: string;
  replies?: number;
  lastActivity?: string;
  customValues?: { name: string; value: string }[];
  photos?: MarkupPhoto[];
  audioNotes?: MarkupAudio[];
  videos?: MarkupVideo[];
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
  customTotals?: { name: string; value: string }[];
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

  const customCols = opts.customColumns ?? [];
  const cal = opts.calibration ?? null;

  const rows: SummaryRow[] = ordered.map((m, i) => {
    const customValues = customCols
      .map((cc) => {
        const ev = evaluateCustomColumn(cc, m, customCols, cal);
        return ev.text ? { name: cc.name || "(unnamed)", value: ev.text } : null;
      })
      .filter((x): x is { name: string; value: string } => x !== null);
    return {
      id: m.id,
      index: i + 1,
      type: m.type,
      subject: m.subject ?? "",
      author: m.author ?? "",
      date: dateOf(m),
      page: m.page,
      comment: commentOf(m),
      measurement: measurementOf(m),
      ...(m.status ? { status: m.status } : {}),
      ...(opts.spaceOf ? (() => { const sp = opts.spaceOf(m); return sp ? { space: sp } : {}; })() : {}),
      ...(opts.layerOf ? (() => { const ly = opts.layerOf(m); return ly ? { layer: ly } : {}; })() : {}),
      ...(m.costCode?.trim() ? { costCode: m.costCode.trim() } : {}),
      ...(customValues.length ? { customValues } : {}),
      ...(m.photos?.length ? { photos: m.photos } : {}),
      ...(m.audioNotes?.length ? { audioNotes: m.audioNotes } : {}),
      ...(m.videos?.length ? { videos: m.videos } : {}),
    };
  });

  const key = (r: SummaryRow): string => {
    switch (opts.groupBy) {
      case "page":
        return `Page ${pageLabel(r.page)}`;
      case "subject":
        return r.subject || "(no subject)";
      case "author":
        return r.author || "(no author)";
      case "space":
        return r.space || "(no space)";
      case "layer":
        return r.layer || "(no layer)";
      case "costCode":
        return r.costCode || "(no cost code)";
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

  const customTotals = customCols
    .filter((cc) => {
      const t = cc.type ?? "text";
      return (t === "number" || t === "formula") && cc.includeInTotal !== false;
    })
    .map((cc) => {
      let sum = 0;
      let count = 0;
      for (const m of ordered) {
        const ev = evaluateCustomColumn(cc, m, customCols, cal);
        if (ev.num !== null && Number.isFinite(ev.num)) {
          sum += ev.num;
          count++;
        }
      }
      return count > 0 ? { name: cc.name || "(unnamed)", value: formatCustomNumber(sum, cc) } : null;
    })
    .filter((x): x is { name: string; value: string } => x !== null);

  return {
    groups,
    total: rows.length,
    bySubject: [...counts].map(([subject, count]) => ({ subject, count }))
      .sort((a, b) => b.count - a.count || a.subject.localeCompare(b.subject)),
    ...(customTotals.length ? { customTotals } : {}),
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
function detailOf(r: SummaryRow, visibleCols?: ReadonlySet<SummaryColumnId>): string {
  const show = (c: SummaryColumnId) => !visibleCols || visibleCols.has(c);
  const parts: string[] = [];
  if (r.document) parts.push(`Document: ${r.document}`);
  if (show("status") && r.status) parts.push(`Status: ${r.status}`);
  if (show("space") && r.space) parts.push(`Space: ${r.space}`);
  if (show("layer") && r.layer) parts.push(`Layer: ${r.layer}`);
  if (show("costCode") && r.costCode) parts.push(`Cost Code: ${r.costCode}`);
  if (r.color) parts.push(`Colour: ${r.color}`);
  if (r.replies !== undefined) parts.push(`${r.replies} repl${r.replies === 1 ? "y" : "ies"}`);
  if (r.lastActivity) parts.push(`Last activity: ${r.lastActivity}`);
  if (r.customValues?.length) {
    for (const cv of r.customValues) parts.push(`${cv.name}: ${cv.value}`);
  }
  if (r.audioNotes?.length) {
    const durs = r.audioNotes.map((a) => formatAudioDuration(a.durationSec)).join(", ");
    parts.push(`Voice notes: ${r.audioNotes.length} (${durs})`);
  }
  if (r.videos?.length) {
    const durs = r.videos.map((v) => formatVideoDuration(v.durationSec)).join(", ");
    parts.push(`Videos: ${r.videos.length} (${durs})`);
  }
  return parts.join("  ·  ");
}

function decodeDataImage(src: string): { kind: "jpg" | "png"; bytes: Uint8Array } | null {
  const m = /^data:image\/(jpe?g|png);base64,(.+)$/i.exec(src);
  if (!m) return null;
  try {
    const bin = atob(m[2]!);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return { kind: m[1]!.toLowerCase() === "png" ? "png" : "jpg", bytes };
  } catch {
    return null;
  }
}

/**
 * Render the summary as a PDF someone can send.
 *
 * ⚠ Paginates by MEASURED height, not by a row count. A markup with a paragraph
 * of comment is several lines tall, and a fixed rows-per-page would either waste
 * half of every page or run text off the bottom — the second silently.
 */
export async function renderSummaryPdf(
  summary: Summary,
  meta: { documentName: string; title: string; generated: string },
  opts?: {
    includePhotos?: boolean;
    includeCoverTotals?: boolean;
    columns?: readonly SummaryColumnId[];
    wasteFactorPct?: number;
  },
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

  const wasteNote =
    typeof opts?.wasteFactorPct === "number" && opts.wasteFactorPct > 0
      ? ` · +${opts.wasteFactorPct}% waste factor`
      : "";
  text(meta.title || meta.documentName || "Markups Summary", 18, bold);
  text(meta.documentName, 10);
  text(`${summary.total} markup${summary.total === 1 ? "" : "s"} · ${meta.generated}${wasteNote}`, 9);
  y -= 6;

  // Totals by subject — the line a takeoff reader looks for first.
  if (opts?.includeCoverTotals !== false && summary.bySubject.length) {
    need(LINE * (summary.bySubject.length + 2));
    text("Totals by subject", 11, bold);
    for (const s of summary.bySubject) text(`${s.subject}: ${s.count}`, 9, font, 10);
    y -= 6;
  }
  if (opts?.includeCoverTotals !== false && summary.customTotals?.length) {
    need(LINE * (summary.customTotals.length + 2));
    text("Custom column totals", 11, bold);
    for (const ct of summary.customTotals) text(`${ct.name}: ${ct.value}`, 9, font, 10);
    y -= 6;
  }

  const colSet = opts?.columns?.length ? new Set(resolveSummaryColumns(opts.columns)) : undefined;
  const showCol = (c: SummaryColumnId) => !colSet || colSet.has(c);

  for (const group of summary.groups) {
    if (group.label) {
      need(LINE * 3);
      text(group.label, 12, bold);
    }
    for (const row of group.rows) {
      const head = [
        showCol("index") ? row.index + "." : "",
        showCol("type") ? row.type : "",
        showCol("subject") ? row.subject : "",
        showCol("author") ? row.author : "",
        showCol("date") ? row.date : "",
        showCol("page") && colSet ? `p.${row.page + 1}` : "",
        showCol("measurement") ? row.measurement : "",
      ]
        .filter(Boolean)
        .join("  ·  ") || `${row.index}.`;
      const commentLines = showCol("comments") ? wrap(row.comment, font, 9, width - 14) : [];
      const detailLines = wrap(detailOf(row, colSet), font, 8, width - 14);
      need(LINE * (1 + detailLines.length + commentLines.length) + 4);
      text(head, 9, bold, 6);
      for (const l of detailLines) text(l, 8, font, 14);
      for (const l of commentLines) text(l, 9, font, 14);
      y -= 3;
    }
    y -= 4;
  }

  if (opts?.includePhotos !== false) {
    const photoCards: { label: string; photo: MarkupPhoto }[] = [];
    for (const group of summary.groups) {
      for (const row of group.rows) {
        if (!row.photos?.length) continue;
        for (const photo of row.photos) {
          photoCards.push({
            label: `#${row.index} · ${row.subject || row.type}`,
            photo,
          });
        }
      }
    }
    if (photoCards.length) {
      const cardGap = 14;
      const cardW = (width - cardGap) / 2;
      const maxImgH = 150;
      const cardH = maxImgH + 34;
      need(LINE * 3 + cardH);
      y -= 4;
      text("Attached Site Photos", 12, bold);
      for (let i = 0; i < photoCards.length; i += 2) {
        need(cardH);
        const rowTop = y;
        for (let col = 0; col < 2 && i + col < photoCards.length; col++) {
          const item = photoCards[i + col]!;
          const cardX = MARGIN + col * (cardW + cardGap);
          const decoded = decodeDataImage(item.photo.src);
          if (decoded) {
            try {
              const embedded = decoded.kind === "png" ? await doc.embedPng(decoded.bytes) : await doc.embedJpg(decoded.bytes);
              const scale = Math.min((cardW - 8) / embedded.width, maxImgH / embedded.height);
              const dw = embedded.width * scale;
              const dh = embedded.height * scale;
              page.drawRectangle({
                x: cardX,
                y: rowTop - maxImgH,
                width: cardW,
                height: maxImgH,
                borderWidth: 0.5,
                borderColor: rgb(0.75, 0.75, 0.75),
              });
              page.drawImage(embedded, {
                x: cardX + (cardW - dw) / 2,
                y: rowTop - maxImgH + (maxImgH - dh) / 2,
                width: dw,
                height: dh,
              });
            } catch {
              /* skip malformed image */
            }
          }
          page.drawText(winAnsiSafe(item.label).slice(0, 48), {
            x: cardX,
            y: rowTop - maxImgH - 12,
            size: 8.5,
            font: bold,
            color: rgb(0, 0, 0),
          });
          if (item.photo.caption) {
            page.drawText(winAnsiSafe(item.photo.caption).slice(0, 52), {
              x: cardX,
              y: rowTop - maxImgH - 23,
              size: 8,
              font,
              color: rgb(0.3, 0.3, 0.3),
            });
          }
        }
        y = rowTop - cardH - 8;
      }
    }
  }

  return doc.save();
}
