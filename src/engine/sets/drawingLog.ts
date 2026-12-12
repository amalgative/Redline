/**
 * Sets ▸ Publish ▸ Export Drawing Log (Feature_list.md §1192).
 *
 * A drawing log is the register that travels with a drawing set: one row per
 * sheet, saying what the sheet is, which revision it is, and which file it came
 * out of. It is what a document controller reconciles an issue against.
 *
 * Pure — rows in, text out — so the whole thing is testable without a canvas or
 * a PDF, exactly like `export/markupsExport.ts`, whose CSV conventions this
 * follows.
 *
 * ## Why this is not just "the panel's rows, exported"
 *
 * The Sets panel shows what the Set's OPTIONS say to show: revision filters hide
 * superseded sheets, Categories group them, and Show options decide whether a
 * row even prints its file name. A log that inherited all of that would silently
 * omit the superseded sheets — and "which revisions were current at issue" is
 * precisely what a log is kept to answer. So the log reads every one of the
 * Set's entries and derives its own columns, with superseded sheets present and
 * MARKED rather than dropped (`includeSuperseded`, default on).
 *
 * ⚠ It inherits the Set's ORDER and none of its filters, and the distinction is
 * the whole of this file's relationship to the panel: what the log LISTS is the
 * Set's, what the log HIDES is nobody's. See `drawingLogRows`.
 */

import { sortSetEntries, type SetEntry, type PdfSet } from "./sets";
import { analyseRevisions } from "./revisions";
import { categoryFor } from "./categories";
import { tagValues } from "./tags";

/** One line of the log. Every field is a string so the writers stay trivial. */
export interface DrawingLogRow {
  /** 1-based position in the log, which is the Set's own order. */
  index: number;
  /** Sheet number — the page label for a drawing. */
  sheetNumber: string;
  sheetName: string;
  /** Revision token ("A", "2", …), empty when the sheet has none. */
  revision: string;
  /** "Current" / "Superseded" / "" when revisions aren't being tracked. */
  revisionStatus: string;
  category: string;
  fileName: string;
  /** 1-based page within its own file — a log has to point AT something. */
  page: string;
  /** Custom tag columns, keyed by tag NAME (see `tagColumns`). */
  tags: Record<string, string>;
}

export interface DrawingLogOptions {
  /**
   * Keep sheets that a newer revision supersedes, marked "Superseded".
   *
   * ⚠ Default ON, and deliberately not inherited from the Set's revision
   * filter. The panel hides superseded sheets because you are working on the
   * current issue; a LOG that hid them would answer "what is current" while
   * appearing to answer "what exists", and the difference is invisible in the
   * output.
   */
  includeSuperseded: boolean;
  /** Emit one column per Set tag (§1281-1301) after the fixed columns. */
  includeTags: boolean;
}

export const DEFAULT_DRAWING_LOG_OPTIONS: DrawingLogOptions = {
  includeSuperseded: true,
  includeTags: true,
};

/** The fixed columns, in order. Tag columns are appended after these. */
export const DRAWING_LOG_COLUMNS = [
  "#",
  "Sheet Number",
  "Sheet Name",
  "Revision",
  "Status",
  "Category",
  "File",
  "Page",
] as const;

/**
 * The three standard tags that are the same value as a FIXED column, and the
 * column each duplicates.
 *
 * ⚠ Same value from the same field, not merely a similar name: `sheetNumber`
 * and the "Sheet Number" column are both `entry.pageLabel`, `sheetName` and
 * "Sheet Name" are both `entry.sheetName`, `fileName` and "File" are both
 * `entry.fileName`. Emitting them twice adds no information — which is why
 * these are dropped while a CUSTOM tag that collides is renamed.
 */
const STANDARD_TAG_COLUMN: Record<string, string> = {
  sheetNumber: "Sheet Number",
  sheetName: "Sheet Name",
  fileName: "File",
};

const FIXED = new Set<string>(DRAWING_LOG_COLUMNS);

/**
 * Tag names that will become columns, in the Set's own tag order.
 *
 * ⚠⚠ **Every header is unique, including against the FIXED ones.** The
 * deduplication below existed among tags — "a CSV with two identically-headed
 * columns is worse than one" — and did not look at `DRAWING_LOG_COLUMNS`. It
 * had to: §1299 says enabling Auto Discipline *adds the Sheet Number tag
 * automatically*, so the ordinary way to reach tags at all produced a log with
 * two columns headed "Sheet Number". Driven, and read back off disk.
 *
 * ⚠ A colliding STANDARD tag is dropped (see `STANDARD_TAG_COLUMN` — the fixed
 * column already carries its value); a colliding CUSTOM tag is renamed rather
 * than dropped, because its value is the user's and is not written down
 * anywhere else.
 */
export function tagColumns(set: PdfSet, opts: DrawingLogOptions): string[] {
  return tagColumnList(set, opts).map((c) => c.name);
}

/**
 * The tag columns with the tag each one reads, so the header and the cell can
 * never be derived by two different rules.
 */
function tagColumnList(set: PdfSet, opts: DrawingLogOptions): { name: string; id: string }[] {
  if (!opts.includeTags) return [];
  const seen = new Set<string>();
  const out: { name: string; id: string }[] = [];
  for (const t of set.options.tags.tags) {
    if (t.standard && STANDARD_TAG_COLUMN[t.standard] === t.name) continue;
    const name = FIXED.has(t.name) ? `${t.name} (tag)` : t.name;
    if (seen.has(name)) continue;
    seen.add(name);
    out.push({ name, id: t.id });
  }
  return out;
}

/**
 * Build the log's rows from a Set.
 *
 * ⚠⚠ **Rows follow `sortSetEntries` — the order the panel SHOWS — not
 * `set.entries`, which is storage.** This read `set.entries` under a comment
 * saying that was "the order the user arranged"; it is not. The arrangement is
 * the Set's own four Sort By modes, of which `manual` is the one where the two
 * coincide — which is why nothing noticed. Driven on a Set of A-102 (2 pages)
 * added before A-101 (4 pages), default sort: the panel listed `A-101 · 1`
 * first, **Combine to one PDF** wrote A-101's four pages first, and the CSV
 * listed A-102's two rows first. Three views of one Set, and the register meant
 * to reconcile against it agreed with neither.
 *
 * ⚠ `collateSet` had it right and says so in its own comment — "a printed stack
 * that disagreed with the panel would be right about nothing anybody could
 * check". The same sentence is true of a log, and the two are the same Publish
 * menu.
 *
 * ⚠ The REVISION analysis still reads `set.entries`: it is keyed by entry
 * identity and groups by sheet, so order cannot change its answer, and
 * `collateSet` passes the unsorted list for the same reason.
 */
export function drawingLogRows(
  set: PdfSet,
  options: Partial<DrawingLogOptions> = {},
): DrawingLogRow[] {
  const opt = { ...DEFAULT_DRAWING_LOG_OPTIONS, ...options };
  const revisions = analyseRevisions(set.entries, set.options.revisions);
  const columns = tagColumnList(set, opt);

  const rows: DrawingLogRow[] = [];
  for (const e of sortSetEntries(set.entries, set.options)) {
    const info = revisions.get(e);
    const superseded = info ? !info.isCurrent : false;
    if (superseded && !opt.includeSuperseded) continue;

    rows.push({
      // Numbered AFTER filtering, so the log's own numbering is contiguous —
      // a gap at row 7 reads as a lost sheet.
      index: rows.length + 1,
      sheetNumber: e.pageLabel ?? "",
      sheetName: e.sheetName ?? "",
      revision: info?.revision ?? "",
      // Blank, not "Current", when revisions are off: claiming every sheet is
      // the current revision is a statement the Set has not made.
      revisionStatus: info ? (info.isCurrent ? "Current" : "Superseded") : "",
      category: categoryFor(e, set.options.categories)?.name ?? "",
      fileName: e.fileName,
      page: String(e.pageIndex + 1),
      tags: opt.includeTags ? tagsByName(e, set, columns) : {},
    });
  }
  return rows;
}

/**
 * A sheet's tag values keyed by COLUMN name, for the columns.
 *
 * ⚠ Driven off `tagColumnList`, so a column whose header was renamed to avoid a
 * fixed one still finds its tag. Reading `t.name` here instead was how the
 * header and the cell could disagree.
 */
function tagsByName(
  e: SetEntry,
  set: PdfSet,
  columns: readonly { name: string; id: string }[],
): Record<string, string> {
  const byId = tagValues(e, set.options.tags, set.entries);
  const out: Record<string, string> = {};
  for (const c of columns) out[c.name] = byId[c.id] ?? "";
  return out;
}

/** A row's values in column order, given the tag columns. */
function rowValues(r: DrawingLogRow, tags: readonly string[]): string[] {
  return [
    String(r.index),
    r.sheetNumber,
    r.sheetName,
    r.revision,
    r.revisionStatus,
    r.category,
    r.fileName,
    r.page,
    ...tags.map((t) => r.tags[t] ?? ""),
  ];
}

/**
 * RFC 4180 quoting — same rule as `markupsExport.ts`.
 *
 * ⚠ A sheet name containing a comma is ordinary ("Plans, Level 2"), so this is
 * load-bearing rather than defensive: unquoted, that one row shifts every column
 * after it by one and the log silently misreports the file and page.
 */
function csvCell(v: string): string {
  return /[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
}

export function drawingLogToCsv(set: PdfSet, options: Partial<DrawingLogOptions> = {}): string {
  const opt = { ...DEFAULT_DRAWING_LOG_OPTIONS, ...options };
  const tags = tagColumns(set, opt);
  const header = [...DRAWING_LOG_COLUMNS, ...tags];
  const lines = [header.map(csvCell).join(",")];
  for (const r of drawingLogRows(set, opt)) lines.push(rowValues(r, tags).map(csvCell).join(","));
  return lines.join("\n");
}

/** Pipe table — for pasting into a transmittal or an issue sheet. */
export function drawingLogToMarkdown(set: PdfSet, options: Partial<DrawingLogOptions> = {}): string {
  const opt = { ...DEFAULT_DRAWING_LOG_OPTIONS, ...options };
  const tags = tagColumns(set, opt);
  const header = [...DRAWING_LOG_COLUMNS, ...tags];
  // A literal pipe in a sheet name would end the cell and shift the row.
  const cell = (v: string) => v.replace(/\|/g, "\\|");
  const lines = [
    `# ${set.name} — Drawing Log`,
    "",
    `| ${header.map(cell).join(" | ")} |`,
    `| ${header.map(() => "---").join(" | ")} |`,
  ];
  for (const r of drawingLogRows(set, opt)) {
    lines.push(`| ${rowValues(r, tags).map(cell).join(" | ")} |`);
  }
  return lines.join("\n");
}

export type DrawingLogFormat = "csv" | "markdown";

export const DRAWING_LOG_META: Record<
  DrawingLogFormat,
  { label: string; extension: string; mime: string }
> = {
  csv: { label: "CSV (spreadsheet)", extension: "csv", mime: "text/csv" },
  markdown: { label: "Markdown table", extension: "md", mime: "text/markdown" },
};

export function serializeDrawingLog(
  set: PdfSet,
  format: DrawingLogFormat,
  options: Partial<DrawingLogOptions> = {},
): string {
  return format === "csv" ? drawingLogToCsv(set, options) : drawingLogToMarkdown(set, options);
}
