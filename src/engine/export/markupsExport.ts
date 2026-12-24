// Serialise a document's markups to interchange formats for the File ▸ Markup
// List submenu. JSON round-trips the full v2 envelope (re-importable); CSV /
// Markdown / XML are report-oriented flat views of the Markups List columns.
import type { DocCalibration } from "../measure/calibration";
import { evaluateCustomColumn } from "../scene/customColumns";
import type { Markup } from "../scene/markup";
import { markupBounds } from "../scene/markup";
import type { MarkupCustomColumn } from "../settings/schema";
import { resolveSummaryColumns, type SummaryColumnId } from "./summaryTemplates";

/** Human-facing type label (matches the Markups List's Type column). */
function typeLabel(m: Markup): string {
  if (m.type === "polylength") return m.closed ? "Perimeter" : "Multi-Length";
  return m.type.charAt(0).toUpperCase() + m.type.slice(1);
}
import { MARKUPS_FORMAT_VERSION, type MarkupsPayload } from "./pdf/payloadData";
import { exportXfdf, type XfdfExportOptions } from "./xfdf";

export type MarkupsExportFormat = "json" | "csv" | "markdown" | "xml" | "xfdf";

export const MARKUPS_EXPORT_META: Record<
  MarkupsExportFormat,
  { label: string; ext: string; mime: string }
> = {
  json: { label: "JSON", ext: "json", mime: "application/json" },
  csv: { label: "CSV", ext: "csv", mime: "text/csv" },
  markdown: { label: "Markdown", ext: "md", mime: "text/markdown" },
  xml: { label: "XML", ext: "xml", mime: "application/xml" },
  // The one exchange format Revu / Acrobat / Foxit / Apryse all speak. Tier A
  // types only for now — see engine/export/xfdf.ts and docs/XFDF_CONFORMANCE.md.
  xfdf: { label: "XFDF (annotation exchange)", ext: "xfdf", mime: "application/vnd.adobe.xfdf" },
};

export function fmtDate(ms: number): string {
  if (!Number.isFinite(ms)) return "";
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** The flat, human-facing row for one markup — mirrors the Markups List core
 *  columns. Used by the CSV / Markdown / XML views. */
export interface MarkupRow {
  index: number;
  type: string;
  subject: string;
  author: string;
  date: string;
  page: number; // 1-based
  color: string;
  status: string;
  comments: string;
}

export function markupRows(markups: Markup[]): MarkupRow[] {
  return markups.map((m, i) => ({
    index: i + 1,
    type: typeLabel(m),
    subject: m.subject ?? "",
    author: m.author ?? "",
    date: fmtDate(m.createdAt),
    page: (m.page ?? 0) + 1,
    color: m.strokeColor ?? "",
    status: m.status ?? "",
    comments: m.comments ?? "",
  }));
}

const ROW_HEADERS = ["#", "Type", "Subject", "Author", "Date", "Page", "Color", "Status", "Comments"];
const rowValues = (r: MarkupRow): (string | number)[] => [
  r.index, r.type, r.subject, r.author, r.date, r.page, r.color, r.status, r.comments,
];

export function csvCell(v: string | number): string {
  const s = String(v);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export interface MarkupsTabularOptions {
  customColumns?: readonly MarkupCustomColumn[];
  calibration?: DocCalibration | null;
  columns?: readonly SummaryColumnId[];
  spaceOf?: (m: Markup) => string;
  layerOf?: (m: Markup) => string;
  measurementOf?: (m: Markup) => string;
}

const COLUMN_LABEL_MAP: Record<SummaryColumnId, string> = {
  index: "#",
  type: "Type",
  subject: "Subject",
  author: "Author",
  date: "Date",
  page: "Page",
  space: "Space",
  layer: "Layer",
  costCode: "Cost Code",
  status: "Status",
  measurement: "Measurement",
  comments: "Comments",
};

function columnValueFor(
  col: SummaryColumnId,
  m: Markup,
  row: MarkupRow,
  opts: MarkupsTabularOptions,
): string | number {
  switch (col) {
    case "index": return row.index;
    case "type": return row.type;
    case "subject": return row.subject;
    case "author": return row.author;
    case "date": return row.date;
    case "page": return row.page;
    case "space": return opts.spaceOf ? opts.spaceOf(m) : "";
    case "layer": return opts.layerOf ? opts.layerOf(m) : "";
    case "costCode": return m.costCode ?? "";
    case "status": return row.status;
    case "measurement": return opts.measurementOf ? opts.measurementOf(m) : "";
    case "comments": return row.comments;
  }
}

export function markupsToCsv(markups: Markup[], opts: MarkupsTabularOptions = {}): string {
  const customCols = opts.customColumns ?? [];
  const selected = opts.columns?.length ? resolveSummaryColumns(opts.columns) : null;
  const headers = selected
    ? [...selected.map((c) => COLUMN_LABEL_MAP[c]), ...customCols.map((cc) => cc.name || "(unnamed)")]
    : [...ROW_HEADERS, ...customCols.map((cc) => cc.name || "(unnamed)")];
  const lines = [headers.map(csvCell).join(",")];
  const rows = markupRows(markups);
  for (let i = 0; i < rows.length; i++) {
    const base = selected
      ? selected.map((c) => columnValueFor(c, markups[i]!, rows[i]!, opts))
      : rowValues(rows[i]!);
    const extra = customCols.map((cc) => evaluateCustomColumn(cc, markups[i]!, customCols, opts.calibration ?? null).text);
    lines.push([...base, ...extra].map(csvCell).join(","));
  }
  return lines.join("\r\n");
}

function mdCell(v: string | number): string {
  return String(v).replace(/\|/g, "\\|").replace(/\n/g, " ");
}

export function markupsToMarkdown(markups: Markup[], opts: MarkupsTabularOptions = {}): string {
  const customCols = opts.customColumns ?? [];
  const rows = markupRows(markups);
  const headers = [...ROW_HEADERS, ...customCols.map((cc) => cc.name || "(unnamed)")];
  const head = `| ${headers.map(mdCell).join(" | ")} |`;
  const sep = `| ${headers.map(() => "---").join(" | ")} |`;
  const body = rows.map((r, i) => {
    const extra = customCols.map((cc) => evaluateCustomColumn(cc, markups[i]!, customCols, opts.calibration ?? null).text);
    return `| ${[...rowValues(r), ...extra].map(mdCell).join(" | ")} |`;
  });
  return [`# Markups (${rows.length})`, "", head, sep, ...body, ""].join("\n");
}

function xmlEscape(v: string | number): string {
  return String(v)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** XML view: one <markup> per row plus the raw geometry bounds (canonical PDF
 *  points, Y-up) so the file is a usable takeoff export, not only a table. */
export function markupsToXml(markups: Markup[], opts: MarkupsTabularOptions = {}): string {
  const customCols = opts.customColumns ?? [];
  const rows = markupRows(markups);
  const items = markups.map((m, i) => {
    const b = markupBounds(m);
    const r = rows[i];
    const customXml = customCols.map((cc) => {
      const val = evaluateCustomColumn(cc, m, customCols, opts.calibration ?? null).text;
      return `    <custom name="${xmlEscape(cc.name || cc.id)}">${xmlEscape(val)}</custom>`;
    });
    return [
      `  <markup index="${r.index}" type="${xmlEscape(r.type)}" page="${r.page}">`,
      `    <subject>${xmlEscape(r.subject)}</subject>`,
      `    <author>${xmlEscape(r.author)}</author>`,
      `    <date>${xmlEscape(r.date)}</date>`,
      `    <color>${xmlEscape(r.color)}</color>`,
      `    <status>${xmlEscape(r.status)}</status>`,
      `    <comments>${xmlEscape(r.comments)}</comments>`,
      ...customXml,
      `    <bounds x="${b.minX.toFixed(2)}" y="${b.minY.toFixed(2)}" width="${(b.maxX - b.minX).toFixed(2)}" height="${(b.maxY - b.minY).toFixed(2)}" />`,
      `  </markup>`,
    ].join("\n");
  });
  return [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<markups version="${MARKUPS_FORMAT_VERSION}" count="${markups.length}">`,
    ...items,
    `</markups>`,
    "",
  ].join("\n");
}

/** Full JSON envelope (same v2 shape as the embedded PDF payload) — re-importable. */
export function markupsToJson(payload: MarkupsPayload): string {
  return JSON.stringify({ version: MARKUPS_FORMAT_VERSION, ...payload }, null, 2);
}

export type SerializeMarkupsOptions = XfdfExportOptions & MarkupsTabularOptions;

/** Serialise to the chosen format. Non-JSON formats drop the geometry detail the
 *  JSON envelope keeps, so only JSON is a faithful round-trip. */
export function serializeMarkups(
  format: MarkupsExportFormat,
  payload: MarkupsPayload,
  opts: SerializeMarkupsOptions = {},
): string {
  const tabOpts: MarkupsTabularOptions = {
    customColumns: opts.customColumns,
    calibration: opts.calibration ?? payload.calibration ?? null,
  };
  switch (format) {
    case "json": return markupsToJson(payload);
    case "csv": return markupsToCsv(payload.markups, tabOpts);
    case "markdown": return markupsToMarkdown(payload.markups, tabOpts);
    case "xml": return markupsToXml(payload.markups, tabOpts);
    // XFDF is the only format whose coordinates are PDF user space, so it needs
    // the per-page geometry (`opts.pageSpace`) to map out of canonical.
    case "xfdf": return exportXfdf(payload.markups, opts).xml;
  }
}
