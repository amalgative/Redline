import type { AiaG703Schedule } from "./bidWorkbook5d";
import { buildZip } from "../export/zipArchive";

export interface SubQuoteLine {
  csiCode: string;
  description: string;
  amount: number;
  quantity?: number;
  unit?: string;
}

export interface SubcontractorQuote {
  id: string;
  bidderName: string;
  importedAt: string;
  lines: SubQuoteLine[];
  rawTotal: number;
}

export type LevelingCellStatus = "matched" | "scope-gap" | "outlier-high" | "outlier-low";

export interface BidLevelingBidderCell {
  bidderId: string;
  bidderName: string;
  quotedAmount: number | null;
  pluggedAmount: number;
  variancePct: number;
  status: LevelingCellStatus;
}

export interface BidLevelingRow {
  itemNo: string;
  csiCode: string;
  description: string;
  baselineAmount: number;
  cells: BidLevelingBidderCell[];
}

export interface BidLevelingBidderSummary {
  bidderId: string;
  bidderName: string;
  rawTotal: number;
  scopePlugTotal: number;
  leveledTotal: number;
  spreadVsBaseline: number;
  spreadPct: number;
  scopeGapCount: number;
  outlierCount: number;
  isApparentLow: boolean;
}

export interface BidLevelingMatrix {
  projectTitle: string;
  generatedAt: string;
  outlierThresholdPct: number;
  baselineTotal: number;
  rows: BidLevelingRow[];
  bidders: BidLevelingBidderSummary[];
  apparentLowBidder: string | null;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function parseCsvRows(csvText: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let inQuotes = false;
  for (let i = 0; i < csvText.length; i++) {
    const ch = csvText[i]!;
    if (inQuotes) {
      if (ch === '"' && csvText[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cell += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      row.push(cell.trim());
      cell = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && csvText[i + 1] === "\n") i++;
      row.push(cell.trim());
      if (row.some((c) => c.length > 0)) rows.push(row);
      row = [];
      cell = "";
    } else {
      cell += ch;
    }
  }
  row.push(cell.trim());
  if (row.some((c) => c.length > 0)) rows.push(row);
  return rows;
}

function parseCurrency(raw: string | undefined): number {
  if (!raw) return NaN;
  const cleaned = raw.replace(/[$,\s]/g, "").replace(/^\((.+)\)$/, "-$1");
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : NaN;
}

function normCsiDiv(code: string): string {
  const m = /(\d{2})/.exec(code);
  return m?.[1] ?? "";
}

function normDesc(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

/**
 * Parse a subcontractor CSV quote into typed `SubcontractorQuote` lines.
 * Accepts flexible header names (`CSI`/`Code`/`Division`, `Description`/`Scope`/`Item`,
 * `Amount`/`Total`/`Price`/`Bid`, optional `Qty`/`Quantity`, `Unit`).
 */
export function parseSubcontractorQuoteCsv(bidderName: string, csvText: string): SubcontractorQuote {
  const rows = parseCsvRows(csvText);
  const name = bidderName.trim() || "Subcontractor";
  if (rows.length === 0) {
    return {
      id: `sub-${Date.now().toString(36)}`,
      bidderName: name,
      importedAt: new Date().toISOString().slice(0, 10),
      lines: [],
      rawTotal: 0,
    };
  }

  const head = rows[0]!.map((h) => h.toLowerCase());
  const findCol = (rx: RegExp) => head.findIndex((h) => rx.test(h));
  let csiCol = findCol(/\b(csi|div|code|section)\b/);
  let descCol = findCol(/\b(desc|scope|item|work|trade|name)\b/);
  let amtCol = findCol(/\b(amount|total|bid|price|quote|value|cost)\b/);
  const qtyCol = findCol(/\b(qty|quantity)\b/);
  const unitCol = findCol(/\b(unit|uom)\b/);

  const hasHeader = csiCol >= 0 || descCol >= 0 || amtCol >= 0;
  if (!hasHeader) {
    csiCol = 0;
    descCol = rows[0]!.length >= 3 ? 1 : 0;
    amtCol = rows[0]!.length - 1;
  } else {
    if (descCol < 0) descCol = csiCol === 0 ? 1 : 0;
    if (amtCol < 0) amtCol = head.length - 1;
  }

  const startIdx = hasHeader ? 1 : 0;
  const lines: SubQuoteLine[] = [];
  let rawTotal = 0;

  for (let i = startIdx; i < rows.length; i++) {
    const r = rows[i]!;
    const csiRaw = csiCol >= 0 ? (r[csiCol] ?? "") : "";
    const desc = (r[descCol] ?? "").trim();
    if (/^total\b/i.test(csiRaw) || /^total\b/i.test(desc)) continue;
    const amt = parseCurrency(r[amtCol]);
    if (!Number.isFinite(amt) || amt < 0) continue;
    const qty = qtyCol >= 0 ? parseCurrency(r[qtyCol]) : NaN;
    const unit = unitCol >= 0 ? (r[unitCol] ?? "").trim() : "";
    lines.push({
      csiCode: csiRaw.trim() || "00 00 00",
      description: desc || csiRaw.trim() || `Line ${lines.length + 1}`,
      amount: round2(amt),
      ...(Number.isFinite(qty) ? { quantity: qty } : {}),
      ...(unit ? { unit } : {}),
    });
    rawTotal = round2(rawTotal + amt);
  }

  return {
    id: `sub-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
    bidderName: name,
    importedAt: new Date().toISOString().slice(0, 10),
    lines,
    rawTotal,
  };
}

/**
 * Level 1–5 subcontractor quotes side-by-side against Redline's 5D estimator
 * baseline (`AiaG703Schedule`). Missing scope items are flagged as `scope-gap`
 * and automatically plugged with the estimator baseline so totals are
 * apples-to-apples; variances exceeding `outlierThresholdPct` (default 15%)
 * are flagged as `outlier-high` or `outlier-low`.
 */
export function buildBidLevelingMatrix(
  baseline: AiaG703Schedule,
  quotes: readonly SubcontractorQuote[],
  opts: { outlierThresholdPct?: number } = {},
): BidLevelingMatrix {
  const threshold =
    typeof opts.outlierThresholdPct === "number" && opts.outlierThresholdPct > 0
      ? opts.outlierThresholdPct
      : 15;

  const activeQuotes = quotes.slice(0, 5);
  const rows: BidLevelingRow[] = [];

  const bidderStats = activeQuotes.map((q) => ({
    bidderId: q.id,
    bidderName: q.bidderName,
    rawTotal: 0,
    scopePlugTotal: 0,
    leveledTotal: 0,
    scopeGapCount: 0,
    outlierCount: 0,
  }));

  for (const baseRow of baseline.rows) {
    const baseDiv = normCsiDiv(baseRow.csiCode);
    const baseTokens = normDesc(baseRow.description)
      .split(" ")
      .filter((t) => t.length >= 4);

    const cells: BidLevelingBidderCell[] = activeQuotes.map((quote, qIdx) => {
      // Match all quote lines belonging to this CSI division or description token.
      const matched = quote.lines.filter((ql) => {
        const qDiv = normCsiDiv(ql.csiCode);
        if (baseDiv && baseDiv !== "00" && qDiv === baseDiv) return true;
        const qDesc = normDesc(ql.description);
        return baseTokens.some((tok) => qDesc.includes(tok));
      });

      const stat = bidderStats[qIdx]!;
      if (matched.length === 0) {
        stat.scopeGapCount++;
        stat.scopePlugTotal = round2(stat.scopePlugTotal + baseRow.scheduledValue);
        stat.leveledTotal = round2(stat.leveledTotal + baseRow.scheduledValue);
        return {
          bidderId: quote.id,
          bidderName: quote.bidderName,
          quotedAmount: null,
          pluggedAmount: baseRow.scheduledValue,
          variancePct: 0,
          status: "scope-gap",
        };
      }

      const quoted = round2(matched.reduce((s, l) => s + l.amount, 0));
      stat.rawTotal = round2(stat.rawTotal + quoted);
      stat.leveledTotal = round2(stat.leveledTotal + quoted);
      const variancePct =
        baseRow.scheduledValue > 0
          ? round2(((quoted - baseRow.scheduledValue) / baseRow.scheduledValue) * 100)
          : 0;
      let status: LevelingCellStatus = "matched";
      if (variancePct > threshold) {
        status = "outlier-high";
        stat.outlierCount++;
      } else if (variancePct < -threshold) {
        status = "outlier-low";
        stat.outlierCount++;
      }

      return {
        bidderId: quote.id,
        bidderName: quote.bidderName,
        quotedAmount: quoted,
        pluggedAmount: quoted,
        variancePct,
        status,
      };
    });

    rows.push({
      itemNo: baseRow.itemNo,
      csiCode: baseRow.csiCode,
      description: baseRow.description,
      baselineAmount: baseRow.scheduledValue,
      cells,
    });
  }

  let lowIdx = -1;
  let lowVal = Infinity;
  bidderStats.forEach((b, idx) => {
    if (b.leveledTotal > 0 && b.leveledTotal < lowVal) {
      lowVal = b.leveledTotal;
      lowIdx = idx;
    }
  });

  const bidders: BidLevelingBidderSummary[] = bidderStats.map((b, idx) => {
    const spreadVsBaseline = round2(b.leveledTotal - baseline.totalScheduledValue);
    const spreadPct =
      baseline.totalScheduledValue > 0
        ? round2((spreadVsBaseline / baseline.totalScheduledValue) * 100)
        : 0;
    return {
      ...b,
      spreadVsBaseline,
      spreadPct,
      isApparentLow: idx === lowIdx,
    };
  });

  return {
    projectTitle: baseline.projectTitle,
    generatedAt: new Date().toISOString().slice(0, 10),
    outlierThresholdPct: threshold,
    baselineTotal: baseline.totalScheduledValue,
    rows,
    bidders,
    apparentLowBidder: lowIdx >= 0 ? bidders[lowIdx]!.bidderName : null,
  };
}

/** Format a concise GFM Markdown summary of the leveled subcontractor bids. */
export function formatBidLevelingMarkdown(matrix: BidLevelingMatrix): string {
  const lines: string[] = [
    `### Subcontractor Bid Leveling — ${matrix.projectTitle}`,
    `- **Estimator Baseline**: \$${matrix.baselineTotal.toFixed(2)} · **Outlier Threshold**: ±${matrix.outlierThresholdPct}%`,
    ...(matrix.apparentLowBidder ? [`- **Apparent Low (Leveled)**: **${matrix.apparentLowBidder}**`] : []),
    "",
    "| Bidder | Raw Quote | Scope Plugs | Leveled Total | vs. Baseline | Gaps | Outliers |",
    "| --- | ---: | ---: | ---: | ---: | ---: | ---: |",
  ];
  for (const b of matrix.bidders) {
    const tag = b.isApparentLow ? " ★" : "";
    const sign = b.spreadPct > 0 ? "+" : "";
    lines.push(
      `| ${b.bidderName}${tag} | \$${b.rawTotal.toFixed(2)} | \$${b.scopePlugTotal.toFixed(2)} | \$${b.leveledTotal.toFixed(2)} | ${sign}${b.spreadPct.toFixed(1)}% | ${b.scopeGapCount} | ${b.outlierCount} |`,
    );
  }
  return lines.join("\n");
}

function xmlEsc(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function colRef(colIdx0: number): string {
  let n = colIdx0 + 1;
  let out = "";
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

type LCell =
  | { t: "s"; v: string; s?: number }
  | { t: "n"; v: number; s?: number }
  | { t: "f"; f: string; v?: number; s?: number };

function sheetXml(rows: readonly (readonly LCell[])[], widths: readonly number[]): string {
  const cols = `<cols>${widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join("")}</cols>`;
  const body = rows
    .map((cells, rIdx) => {
      const r = rIdx + 1;
      const xml = cells
        .map((c, cIdx) => {
          const ref = `${colRef(cIdx)}${r}`;
          const st = c.s !== undefined ? ` s="${c.s}"` : "";
          if (c.t === "n") return `<c r="${ref}"${st} t="n"><v>${Number(c.v.toFixed(4))}</v></c>`;
          if (c.t === "f") {
            const vTag = c.v !== undefined && Number.isFinite(c.v) ? `<v>${Number(c.v.toFixed(4))}</v>` : "";
            return `<c r="${ref}"${st}><f>${xmlEsc(c.f)}</f>${vTag}</c>`;
          }
          return `<c r="${ref}"${st} t="inlineStr"><is><t xml:space="preserve">${xmlEsc(c.v)}</t></is></c>`;
        })
        .join("");
      return `<row r="${r}">${xml}</row>`;
    })
    .join("");
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  ${cols}
  <sheetData>${body}</sheetData>
</worksheet>`;
}

/**
 * Export a 2-tab formula-driven OOXML Bid Leveling spreadsheet workbook (`.xlsx`):
 * 1. `Bid Leveling Matrix` — CSI scope rows, Estimator Baseline, per-subcontractor
 *    leveled amounts, live variance `%` formulas, and `=SUM(...)` totals.
 * 2. `Bidder Summary` — Raw Quote, Scope Plugs, Leveled Total (`=B+C`), Spread vs.
 *    Baseline, Scope Gap & Outlier counts, and Apparent Low ranking.
 */
export function buildBidLevelingXlsx(matrix: BidLevelingMatrix): Uint8Array {
  const enc = new TextEncoder();

  const headerRow: LCell[] = [
    { t: "s", v: "CSI Code", s: 1 },
    { t: "s", v: "Scope Description", s: 1 },
    { t: "s", v: "Estimator Baseline", s: 1 },
  ];
  const widths = [12, 36, 18];
  for (const b of matrix.bidders) {
    headerRow.push(
      { t: "s", v: `${b.bidderName} (Leveled)`, s: 1 },
      { t: "s", v: `${b.bidderName} Var %`, s: 1 },
      { t: "s", v: `${b.bidderName} Status`, s: 1 },
    );
    widths.push(18, 13, 14);
  }

  const matrixRows: LCell[][] = [headerRow];
  const firstDataRow = 2;
  for (let i = 0; i < matrix.rows.length; i++) {
    const row = matrix.rows[i]!;
    const rNum = firstDataRow + i;
    const cells: LCell[] = [
      { t: "s", v: row.csiCode },
      { t: "s", v: row.description },
      { t: "n", v: row.baselineAmount, s: 2 },
    ];
    row.cells.forEach((cell, bIdx) => {
      const amtCol = colRef(3 + bIdx * 3);
      cells.push(
        { t: "n", v: cell.pluggedAmount, s: 2 },
        { t: "f", f: `IF(C${rNum}>0,(${amtCol}${rNum}-C${rNum})/C${rNum},0)`, v: cell.variancePct / 100 },
        { t: "s", v: cell.status },
      );
    });
    matrixRows.push(cells);
  }

  const lastDataRow = Math.max(firstDataRow, firstDataRow + matrix.rows.length - 1);
  const sumFormula = (c: string) => (matrix.rows.length > 0 ? `SUM(${c}${firstDataRow}:${c}${lastDataRow})` : "0");
  const totalRow: LCell[] = [
    { t: "s", v: "TOTAL", s: 1 },
    { t: "s", v: matrix.projectTitle, s: 1 },
    { t: "f", f: sumFormula("C"), v: matrix.baselineTotal, s: 3 },
  ];
  matrix.bidders.forEach((b, bIdx) => {
    const amtCol = colRef(3 + bIdx * 3);
    totalRow.push(
      { t: "f", f: sumFormula(amtCol), v: b.leveledTotal, s: 3 },
      { t: "f", f: `IF(C${matrixRows.length + 1}>0,(${amtCol}${matrixRows.length + 1}-C${matrixRows.length + 1})/C${matrixRows.length + 1},0)`, v: b.spreadPct / 100, s: 1 },
      { t: "s", v: b.isApparentLow ? "APPARENT LOW" : "", s: 1 },
    );
  });
  matrixRows.push(totalRow);

  const summaryRows: LCell[][] = [
    [{ t: "s", v: "Estimator Baseline", s: 1 }, { t: "n", v: matrix.baselineTotal, s: 3 }],
    [
      { t: "s", v: "Subcontractor", s: 1 },
      { t: "s", v: "Raw Quote", s: 1 },
      { t: "s", v: "Scope Plugs", s: 1 },
      { t: "s", v: "Leveled Total", s: 1 },
      { t: "s", v: "Spread vs Baseline", s: 1 },
      { t: "s", v: "Scope Gaps", s: 1 },
      { t: "s", v: "Outliers", s: 1 },
      { t: "s", v: "Award Note", s: 1 },
    ],
  ];
  matrix.bidders.forEach((b, idx) => {
    const r = idx + 3;
    summaryRows.push([
      { t: "s", v: b.bidderName },
      { t: "n", v: b.rawTotal, s: 2 },
      { t: "n", v: b.scopePlugTotal, s: 2 },
      { t: "f", f: `B${r}+C${r}`, v: b.leveledTotal, s: 3 },
      { t: "f", f: `D${r}-$B$1`, v: b.spreadVsBaseline, s: 2 },
      { t: "n", v: b.scopeGapCount },
      { t: "n", v: b.outlierCount },
      { t: "s", v: b.isApparentLow ? "Apparent Low" : "" },
    ]);
  });

  const sheets = [
    { name: "Bid Leveling Matrix", partPath: "xl/worksheets/sheet1.xml", relTarget: "worksheets/sheet1.xml", rId: "rId1", sheetId: 1, xml: sheetXml(matrixRows, widths) },
    { name: "Bidder Summary", partPath: "xl/worksheets/sheet2.xml", relTarget: "worksheets/sheet2.xml", rId: "rId2", sheetId: 2, xml: sheetXml(summaryRows, [24, 16, 16, 18, 18, 12, 12, 16]) },
  ];

  const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
  <Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
  ${sheets.map((s) => `<Override PartName="/${s.partPath}" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join("\n  ")}
</Types>`;

  const rootRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`;

  const workbook = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets>
    ${sheets.map((s) => `<sheet name="${xmlEsc(s.name)}" sheetId="${s.sheetId}" r:id="${s.rId}"/>`).join("\n    ")}
  </sheets>
  <calcPr calcId="191029" fullCalcOnLoad="1"/>
</workbook>`;

  const workbookRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  ${sheets.map((s) => `<Relationship Id="${s.rId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="${s.relTarget}"/>`).join("\n  ")}
  <Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`;

  const styles = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <numFmts count="1"><numFmt numFmtId="164" formatCode="$#,##0.00"/></numFmts>
  <fonts count="2">
    <font><sz val="11"/><name val="Calibri"/></font>
    <font><b/><sz val="11"/><name val="Calibri"/></font>
  </fonts>
  <fills count="3">
    <fill><patternFill patternType="none"/></fill>
    <fill><patternFill patternType="gray125"/></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FFE8ECF2"/></fgColor></patternFill></fill>
  </fills>
  <borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>
  <cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
  <cellXfs count="4">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
    <xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/>
    <xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
    <xf numFmtId="164" fontId="1" fillId="2" borderId="0" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1"/>
  </cellXfs>
</styleSheet>`;

  return buildZip([
    { name: "[Content_Types].xml", data: enc.encode(contentTypes) },
    { name: "_rels/.rels", data: enc.encode(rootRels) },
    { name: "xl/workbook.xml", data: enc.encode(workbook) },
    { name: "xl/_rels/workbook.xml.rels", data: enc.encode(workbookRels) },
    { name: "xl/styles.xml", data: enc.encode(styles) },
    ...sheets.map((s) => ({ name: s.partPath, data: enc.encode(s.xml) })),
  ]);
}
