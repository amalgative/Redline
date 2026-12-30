/**
 * Convert a Markdown table (or, when none is present, non-empty response lines)
 * into RFC-4180 CSV with spreadsheet formula-injection escaping.
 */
export type TableAlign = "left" | "center" | "right";

export interface ParsedMarkdownTable {
  headers: string[];
  aligns: TableAlign[];
  rows: string[][];
  nextIndex: number;
}

const SEP_CELL_RX = /^:?-{2,}:?$/;
const NUM_CELL_RX = /^[+-]?\$?\d[\d,]*(?:\.\d+)?%?$/;

function parsePipeRow(line: string): string[] | null {
  const t = line.trim();
  if (!t || !t.startsWith("|") || !t.endsWith("|")) return null;
  if (t.length < 2) return null;
  const inner = t.slice(1, -1);
  const cells: string[] = [];
  let cur = "";
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i]!;
    if (ch === "\\" && inner[i + 1] === "|") {
      cur += "|";
      i++;
      continue;
    }
    if (ch === "|") {
      cells.push(cur.trim());
      cur = "";
      continue;
    }
    cur += ch;
  }
  cells.push(cur.trim());
  return cells;
}

function parseSeparatorRow(cells: readonly string[]): TableAlign[] | null {
  if (cells.length === 0) return null;
  const aligns: TableAlign[] = [];
  for (const c of cells) {
    if (!SEP_CELL_RX.test(c)) return null;
    const left = c.startsWith(":");
    const right = c.endsWith(":");
    aligns.push(left && right ? "center" : right ? "right" : "left");
  }
  return aligns;
}

export function parseMarkdownTableAt(
  lines: readonly string[],
  startIndex: number,
): ParsedMarkdownTable | null {
  if (startIndex < 0 || startIndex + 1 >= lines.length) return null;
  const headers = parsePipeRow(lines[startIndex]!);
  if (!headers || headers.length === 0) return null;
  const sepCells = parsePipeRow(lines[startIndex + 1]!);
  if (!sepCells) return null;
  const aligns = parseSeparatorRow(sepCells);
  if (!aligns || (aligns.length !== headers.length && headers.length < 2)) return null;

  const colCount = headers.length;
  const normAligns: TableAlign[] = Array.from(
    { length: colCount },
    (_, idx) => aligns[idx] ?? "left",
  );
  const rows: string[][] = [];
  let i = startIndex + 2;
  while (i < lines.length) {
    const rawCells = parsePipeRow(lines[i]!);
    if (!rawCells) break;
    const row = Array.from({ length: colCount }, (_, idx) => rawCells[idx] ?? "");
    rows.push(row);
    i++;
  }
  return { headers, aligns: normAligns, rows, nextIndex: i };
}

export function hasMarkdownTable(markdown: string): boolean {
  const lines = markdown.replace(/\r\n/g, "\n").split("\n");
  for (let i = 0; i + 1 < lines.length; i++) {
    if (parseMarkdownTableAt(lines, i)) return true;
  }
  return false;
}

export function isNumericCell(cell: string): boolean {
  return NUM_CELL_RX.test(cell.trim());
}

const csvEscape = (cell: string): string => {
  const safe = /^[=+\-@\t\r]/.test(cell) ? `'${cell}` : cell;
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};

export function markdownToCsv(markdown: string): string {
  const lines = markdown.replace(/\r\n/g, "\n").split("\n");
  const tableRows: string[][] = [];

  for (const raw of lines) {
    const cells = parsePipeRow(raw);
    if (!cells) continue;
    // Skip separator rows like `| --- | ---: |`
    if (parseSeparatorRow(cells)) continue;
    tableRows.push(cells);
  }

  if (tableRows.length >= 2) {
    return tableRows.map((r) => r.map(csvEscape).join(",")).join("\n");
  }

  const fallback = lines
    .map((l) => l.trim().replace(/^[-*]\s+/, ""))
    .filter(Boolean);
  return ["line", ...fallback].map(csvEscape).join("\n");
}
