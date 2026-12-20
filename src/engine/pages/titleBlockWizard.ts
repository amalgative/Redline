import { parseSheetLabel } from "../links/sheetLinks";
import type { OutlineNode } from "../render/PdfRenderer";

export type TitleBlockFieldKind =
  | "sheetNumber"
  | "sheetTitle"
  | "discipline"
  | "revision"
  | "issueDate";

export interface TitleBlockRect {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export interface TitleBlockZone {
  kind: TitleBlockFieldKind;
  rect: TitleBlockRect;
}

export interface TitleBlockRow {
  page: number;
  sheetNumber: string;
  sheetTitle: string;
  discipline: string;
  revision: string;
  issueDate: string;
  computedLabel: string;
  source: "vector" | "ocr" | "empty";
}

export const DEFAULT_TITLEBLOCK_FORMAT = "{sheetNumber} - {sheetTitle}";

const DISCIPLINE_PREFIXES: readonly [RegExp, string][] = [
  [/^FP/i, "Fire Protection"],
  [/^FA/i, "Fire Alarm"],
  [/^ID/i, "Interiors"],
  [/^AD/i, "Architectural Demo"],
  [/^A/i, "Architectural"],
  [/^S/i, "Structural"],
  [/^M/i, "Mechanical"],
  [/^E/i, "Electrical"],
  [/^P/i, "Plumbing"],
  [/^C/i, "Civil"],
  [/^L/i, "Landscape"],
  [/^G/i, "General"],
  [/^T/i, "Telecommunications"],
  [/^Q/i, "Equipment"],
];

/** Infer an NCS engineering discipline label from a sheet number such as `A-101` or `M2.01`. */
export function inferDisciplineFromSheet(sheetNumber: string): string {
  const clean = sheetNumber.trim().toUpperCase();
  if (!clean) return "";
  for (const [re, name] of DISCIPLINE_PREFIXES) {
    if (re.test(clean)) return name;
  }
  return "";
}

/**
 * Format parsed title-block fields into a clean sheet label string using `{sheetNumber}`,
 * `{sheetTitle}`, `{discipline}`, `{revision}`, and `{issueDate}` tokens, removing dangling
 * separators around empty tokens.
 */
export function formatTitleBlockLabel(
  fields: {
    sheetNumber: string;
    sheetTitle: string;
    discipline?: string;
    revision?: string;
    issueDate?: string;
  },
  format = DEFAULT_TITLEBLOCK_FORMAT,
): string {
  const tpl = format.trim() || DEFAULT_TITLEBLOCK_FORMAT;
  const raw = tpl
    .replace(/\{sheetNumber\}/g, fields.sheetNumber.trim())
    .replace(/\{sheetTitle\}/g, fields.sheetTitle.trim())
    .replace(/\{discipline\}/g, (fields.discipline ?? "").trim())
    .replace(/\{revision\}/g, (fields.revision ?? "").trim())
    .replace(/\{issueDate\}/g, (fields.issueDate ?? "").trim())
    .replace(/\[\s*\]/g, "")
    .replace(/\(\s*\)/g, "")
    .replace(/\s{2,}/g, " ")
    .replace(/^\s*[-–|·:]+\s*|\s*[-–|·:]+\s*$/g, "")
    .replace(/\s*[-–|·]+\s*[-–|·]+\s*/g, " - ")
    .trim();
  return raw;
}

/**
 * Standard bottom-right AEC title-block zones in canonical Y-up PDF coordinates
 * (`sheetNumber` lower corner + `sheetTitle` immediately above/beside it).
 */
export function defaultTitleBlockZones(pageWidth: number, pageHeight: number): TitleBlockZone[] {
  const w = Math.max(100, pageWidth);
  const h = Math.max(100, pageHeight);
  return [
    {
      kind: "sheetNumber",
      rect: {
        minX: Math.round(w * 0.78),
        minY: Math.round(h * 0.02),
        maxX: Math.round(w * 0.98),
        maxY: Math.round(h * 0.14),
      },
    },
    {
      kind: "sheetTitle",
      rect: {
        minX: Math.round(w * 0.56),
        minY: Math.round(h * 0.02),
        maxX: Math.round(w * 0.78),
        maxY: Math.round(h * 0.14),
      },
    },
  ];
}

const SHEET_TOKEN_RE = /\b([A-Z]{1,3}[-.]?\d{1,4}[A-Z]?)\b/i;

function normalizeSheetNumber(raw: string): string {
  const cleaned = raw.replace(/\s+/g, " ").trim();
  if (!cleaned) return "";
  const parsed = parseSheetLabel(cleaned);
  if (parsed.number) return parsed.number;
  const tok = SHEET_TOKEN_RE.exec(cleaned);
  return tok ? tok[1]!.toUpperCase() : cleaned;
}

function normalizeTitleText(raw: string, sheetNumber: string): string {
  let clean = raw.replace(/\s+/g, " ").trim();
  if (!clean) return "";
  if (sheetNumber) {
    const parsed = parseSheetLabel(clean);
    if (parsed.number === sheetNumber.toUpperCase() && parsed.title) {
      clean = parsed.title;
    }
  }
  return clean;
}

/**
 * Scan every requested sheet across configured title-block zones: reads selectable
 * vector text first and falls back to OCR when vector text in a zone is empty.
 */
export async function extractTitleBlockRows(opts: {
  pages: readonly number[];
  zones: readonly TitleBlockZone[];
  format?: string;
  readVectorText: (page: number, rect: TitleBlockRect) => Promise<string>;
  readOcrText?: (page: number, rect: TitleBlockRect) => Promise<string>;
}): Promise<TitleBlockRow[]> {
  const format = opts.format?.trim() || DEFAULT_TITLEBLOCK_FORMAT;
  const out: TitleBlockRow[] = [];

  for (const page of opts.pages) {
    let usedVector = false;
    let usedOcr = false;
    const rawValues: Partial<Record<TitleBlockFieldKind, string>> = {};

    for (const z of opts.zones) {
      let txt = "";
      try {
        txt = (await opts.readVectorText(page, z.rect)).replace(/\s+/g, " ").trim();
      } catch {
        txt = "";
      }
      if (txt) {
        usedVector = true;
      } else if (opts.readOcrText) {
        try {
          txt = (await opts.readOcrText(page, z.rect)).replace(/\s+/g, " ").trim();
        } catch {
          txt = "";
        }
        if (txt) usedOcr = true;
      }
      if (txt) rawValues[z.kind] = txt;
    }

    let sheetNumber = normalizeSheetNumber(rawValues.sheetNumber ?? "");
    let sheetTitle = normalizeTitleText(rawValues.sheetTitle ?? "", sheetNumber);
    // If only a single title/number zone returned combined "A-101 FLOOR PLAN", split cleanly
    if (!sheetNumber && rawValues.sheetTitle) {
      const split = parseSheetLabel(rawValues.sheetTitle);
      if (split.number) {
        sheetNumber = split.number;
        sheetTitle = split.title;
      }
    } else if (!sheetTitle && rawValues.sheetNumber) {
      const split = parseSheetLabel(rawValues.sheetNumber);
      if (split.title && split.title !== split.number) {
        sheetTitle = split.title;
      }
    }

    const discipline = rawValues.discipline?.trim() || inferDisciplineFromSheet(sheetNumber);
    const revision = (rawValues.revision ?? "").trim();
    const issueDate = (rawValues.issueDate ?? "").trim();
    const computedLabel = formatTitleBlockLabel(
      { sheetNumber, sheetTitle, discipline, revision, issueDate },
      format,
    );

    out.push({
      page,
      sheetNumber,
      sheetTitle,
      discipline,
      revision,
      issueDate,
      computedLabel,
      source: usedOcr ? "ocr" : usedVector ? "vector" : "empty",
    });
  }

  return out;
}

/**
 * Build an `OutlineNode[]` bookmark tree from extracted title-block rows.
 * When `groupByDiscipline` is true (default), sheets are nested under discipline
 * parent nodes pointing at the first sheet in each group.
 */
export function buildDisciplineBookmarkTree(
  rows: readonly TitleBlockRow[],
  opts?: { groupByDiscipline?: boolean },
): OutlineNode[] {
  const groupByDiscipline = opts?.groupByDiscipline ?? true;
  const usable = rows
    .map((r) => ({ row: r, label: r.computedLabel.trim() }))
    .filter((x) => x.label.length > 0);
  if (!groupByDiscipline) {
    return usable.map(({ row, label }) => ({
      title: label,
      pageIndex: row.page,
      bold: false,
      italic: false,
      children: [],
    }));
  }

  const groups = new Map<string, { firstPage: number; children: OutlineNode[] }>();
  for (const { row, label } of usable) {
    const disc = row.discipline.trim() || inferDisciplineFromSheet(row.sheetNumber) || "General";
    let g = groups.get(disc);
    if (!g) {
      g = { firstPage: row.page, children: [] };
      groups.set(disc, g);
    }
    g.children.push({
      title: label,
      pageIndex: row.page,
      bold: false,
      italic: false,
      children: [],
    });
  }

  return [...groups.entries()].map(([disc, g]) => ({
    title: disc,
    pageIndex: g.firstPage,
    bold: true,
    italic: false,
    children: g.children,
  }));
}
