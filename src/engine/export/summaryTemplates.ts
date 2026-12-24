import type { MarkupCustomColumn } from "../settings/schema";

/** Output formats supported by Markup & Takeoff Summary reports. */
export type SummaryFormat = "pdf" | "csv" | "xlsx";

/** Grouping modes shared between PDF, CSV, and Spreadsheet (.xlsx) reports. */
export type SummaryGroupBy = "page" | "subject" | "author" | "space" | "layer" | "costCode" | "none";

/** Configurable report column identifiers. */
export type SummaryColumnId =
  | "index"
  | "type"
  | "subject"
  | "author"
  | "date"
  | "page"
  | "space"
  | "layer"
  | "costCode"
  | "status"
  | "measurement"
  | "comments";

export const ALL_SUMMARY_COLUMNS: readonly { id: SummaryColumnId; label: string }[] = [
  { id: "index", label: "#" },
  { id: "type", label: "Type" },
  { id: "subject", label: "Subject" },
  { id: "author", label: "Author" },
  { id: "date", label: "Date" },
  { id: "page", label: "Page" },
  { id: "space", label: "Space" },
  { id: "layer", label: "Layer" },
  { id: "costCode", label: "Cost Code" },
  { id: "status", label: "Status" },
  { id: "measurement", label: "Measurement" },
  { id: "comments", label: "Comments" },
] as const;

export const DEFAULT_SUMMARY_COLUMNS: readonly SummaryColumnId[] = [
  "index",
  "type",
  "subject",
  "author",
  "date",
  "page",
  "measurement",
  "comments",
];

/** Reusable report preset (built-in or saved by the user in Settings). */
export interface SummaryReportTemplate {
  id: string;
  name: string;
  format: SummaryFormat;
  groupBy: SummaryGroupBy;
  columns: SummaryColumnId[];
  onlyWithComments: boolean;
  includePhotos: boolean;
  includeCoverTotals: boolean;
  wasteFactorPct?: number;
  builtIn?: boolean;
}

/** Built-in AEC summary and quantity takeoff presets. */
export const BUILTIN_SUMMARY_TEMPLATES: readonly SummaryReportTemplate[] = [
  {
    id: "builtin-standard-pdf",
    name: "Standard Markups Summary (PDF)",
    format: "pdf",
    groupBy: "page",
    columns: [...DEFAULT_SUMMARY_COLUMNS],
    onlyWithComments: false,
    includePhotos: true,
    includeCoverTotals: true,
    wasteFactorPct: 0,
    builtIn: true,
  },
  {
    id: "builtin-takeoff-xlsx",
    name: "Quantity Takeoff by Subject (.xlsx)",
    format: "xlsx",
    groupBy: "subject",
    columns: ["index", "type", "subject", "page", "space", "measurement", "comments"],
    onlyWithComments: false,
    includePhotos: false,
    includeCoverTotals: true,
    wasteFactorPct: 10,
    builtIn: true,
  },
  {
    id: "builtin-review-comments-pdf",
    name: "Review Comments by Sheet (PDF)",
    format: "pdf",
    groupBy: "page",
    columns: ["index", "type", "subject", "author", "date", "status", "comments"],
    onlyWithComments: true,
    includePhotos: true,
    includeCoverTotals: true,
    wasteFactorPct: 0,
    builtIn: true,
  },
  {
    id: "builtin-space-csv",
    name: "Space Inventory Rollup (CSV)",
    format: "csv",
    groupBy: "space",
    columns: ["index", "type", "subject", "page", "space", "layer", "status", "measurement", "comments"],
    onlyWithComments: false,
    includePhotos: false,
    includeCoverTotals: true,
    wasteFactorPct: 0,
    builtIn: true,
  },
];

/** Merge built-in presets with user-saved templates (user templates win on ID collision). */
export function mergeSummaryTemplates(custom: readonly SummaryReportTemplate[] | undefined): SummaryReportTemplate[] {
  const byId = new Map<string, SummaryReportTemplate>();
  for (const t of BUILTIN_SUMMARY_TEMPLATES) {
    byId.set(t.id, { ...t, columns: [...t.columns], builtIn: true });
  }
  for (const t of custom ?? []) {
    if (!t || !t.id) continue;
    byId.set(t.id, {
      ...t,
      columns: t.columns?.length ? [...t.columns] : [...DEFAULT_SUMMARY_COLUMNS],
      builtIn: false,
    });
  }
  return [...byId.values()];
}

/** Apply an optional percentage waste factor (for example 10 => * 1.10). */
export function applyWasteFactor(value: number, wasteFactorPct?: number): number {
  if (!Number.isFinite(value)) return value;
  const pct = typeof wasteFactorPct === "number" && Number.isFinite(wasteFactorPct) ? Math.max(0, wasteFactorPct) : 0;
  return pct > 0 ? (value * (100 + pct)) / 100 : value;
}

/** Resolve display columns cleanly against known IDs and custom columns. */
export function resolveSummaryColumns(
  columns?: readonly SummaryColumnId[],
): SummaryColumnId[] {
  if (!columns || columns.length === 0) return [...DEFAULT_SUMMARY_COLUMNS];
  const valid = new Set(ALL_SUMMARY_COLUMNS.map((c) => c.id));
  const out: SummaryColumnId[] = [];
  for (const c of columns) {
    if (valid.has(c) && !out.includes(c)) out.push(c);
  }
  return out.length > 0 ? out : [...DEFAULT_SUMMARY_COLUMNS];
}

export function customColumnHeaderList(customColumns?: readonly MarkupCustomColumn[]): string[] {
  return (customColumns ?? []).map((cc) => cc.name || "(unnamed)");
}
