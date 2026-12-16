/**
 * Native Excel OOXML (`.xlsx`) workbook builder for Markups Lists and
 * calibrated Takeoff Summaries with live `=SUM(...)` formulas.
 */

import { resolveCalibration, type DocCalibration } from "../measure/calibration";
import { computeMeasurement, measureAnchor } from "../measure/measurement";
import { evaluateCustomColumn, translateFormulaToXlsx } from "../scene/customColumns";
import type { Markup } from "../scene/markup";
import { markupLabel } from "../scene/markupLabel";
import type { MarkupCustomColumn } from "../settings/schema";
import { spaceForMarkup, type Space } from "../spaces/spaces";
import { fmtDate } from "./markupsExport";
import { buildZip } from "./zipArchive";

export interface XlsxMarkupInput {
  markups: readonly Markup[];
  calibration?: DocCalibration | null;
  spaces?: readonly Space[];
  customColumns?: readonly MarkupCustomColumn[];
  title?: string;
}

const enc = new TextEncoder();

function xmlSafeText(s: string): string {
  let out = "";
  for (let i = 0; i < s.length; i++) {
    const code = s.charCodeAt(i);
    if (code === 0x09 || code === 0x0a || code === 0x0d || code >= 0x20) {
      const ch = s[i]!;
      out += ch === "&" ? "&amp;" : ch === "<" ? "&lt;" : ch === ">" ? "&gt;" : ch === '"' ? "&quot;" : ch;
    }
  }
  return out;
}

function colLetter(idxZeroBased: number): string {
  let n = idxZeroBased + 1;
  let col = "";
  while (n > 0) {
    const rem = (n - 1) % 26;
    col = String.fromCharCode(65 + rem) + col;
    n = Math.floor((n - 1) / 26);
  }
  return col;
}

type CellSpec =
  | { kind: "str"; value: string; style?: number }
  | { kind: "num"; value: number; style?: number }
  | { kind: "formula"; formula: string; cached?: number; style?: number };

function renderCell(colIdx: number, rowNum: number, cell: CellSpec): string {
  const ref = `${colLetter(colIdx)}${rowNum}`;
  const sAttr = cell.style !== undefined ? ` s="${cell.style}"` : "";
  if (cell.kind === "num") {
    if (!Number.isFinite(cell.value)) return "";
    return `<c r="${ref}"${sAttr} t="n"><v>${Number(cell.value.toFixed(6))}</v></c>`;
  }
  if (cell.kind === "formula") {
    const vTag = cell.cached !== undefined && Number.isFinite(cell.cached) ? `<v>${Number(cell.cached.toFixed(6))}</v>` : "";
    return `<c r="${ref}"${sAttr}><f>${xmlSafeText(cell.formula)}</f>${vTag}</c>`;
  }
  if (!cell.value && cell.style === undefined) return "";
  return `<c r="${ref}"${sAttr} t="inlineStr"><is><t xml:space="preserve">${xmlSafeText(cell.value)}</t></is></c>`;
}

function renderSheetXml(rows: readonly (readonly CellSpec[])[]): string {
  const rowsXml = rows
    .map((cells, rIdx) => {
      const rowNum = rIdx + 1;
      const body = cells.map((c, cIdx) => renderCell(cIdx, rowNum, c)).filter(Boolean).join("");
      return `<row r="${rowNum}">${body}</row>`;
    })
    .join("");
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetViews><sheetView workbookViewId="0"/></sheetViews>
  <sheetData>${rowsXml}</sheetData>
</worksheet>`;
}

function typeLabel(m: Markup): string {
  if (m.measureAs) return m.measureAs.charAt(0).toUpperCase() + m.measureAs.slice(1);
  if (m.type === "polylength") return m.closed ? "Perimeter" : "Multi-Length";
  return m.type.charAt(0).toUpperCase() + m.type.slice(1);
}

function measureUnit(m: Markup, unit: string, kind: "length" | "area" | "angle" | "count" | ""): string {
  if (kind === "count" || m.type === "count") return "ea";
  if (kind === "angle") return "deg";
  if (kind === "area") {
    return typeof m.depth === "number" && m.depth > 0 ? `${unit}2 / ${unit}3` : `${unit}2`;
  }
  if (kind === "length") return unit || "pt";
  return "";
}

/**
 * Build a multi-sheet OOXML Excel workbook (`.xlsx`) containing:
 *  - `Markups`: full per-markup rows with calibrated quantities
 *  - `Takeoff Summary`: grouped by `(Subject, Type, Unit)` with `=SUM(...)` totals
 */
export function buildMarkupsXlsx(input: XlsxMarkupInput): Uint8Array {
  const calibration = input.calibration ?? null;
  const spaces = input.spaces ?? [];
  const customCols = input.customColumns ?? [];
  const summaryCustomCols = customCols.filter((cc) => {
    const t = cc.type ?? "text";
    return (t === "number" || t === "formula") && cc.includeInTotal !== false;
  });

  const colRefMap: Record<string, string> = {
    page: "G",
    length: "K",
    area: "L",
    volume: "M",
    count: "N",
  };
  customCols.forEach((cc, ci) => {
    const norm = cc.name.trim().toLowerCase().replace(/[\s_-]+/g, "");
    if (norm && !(norm in colRefMap)) {
      colRefMap[norm] = colLetter(16 + ci);
    }
  });

  const detailHeader: CellSpec[] = [
    "#", "Type", "Subject", "Label", "Author", "Date", "Page", "Space",
    "Color", "Status", "Length", "Area", "Volume", "Count", "Unit", "Comments",
    ...customCols.map((cc) => cc.name || "(unnamed)"),
  ].map((h) => ({ kind: "str", value: h, style: 1 }));

  const detailRows: CellSpec[][] = [detailHeader];

  interface SummaryAcc {
    subject: string;
    type: string;
    unit: string;
    items: number;
    length: number;
    area: number;
    volume: number;
    count: number;
    customSums: number[];
  }
  const summaryMap = new Map<string, SummaryAcc>();

  input.markups.forEach((m, idx) => {
    const rowNum = idx + 2;
    const tLabel = typeLabel(m);
    const subject = m.subject ?? "";
    const label = markupLabel(m);
    const anchor = measureAnchor(m);
    const cal = calibration ? resolveCalibration(calibration, m.page ?? 0, anchor ?? undefined) : undefined;
    const meas = computeMeasurement(m, cal);
    const spaceName = spaces.length ? (spaceForMarkup(spaces, m)?.name ?? "") : "";

    let lengthVal: number | null = null;
    let areaVal: number | null = null;
    let volumeVal: number | null = null;
    let countVal: number | null = null;
    let unitStr = "";

    if (m.type === "count") {
      countVal = 1;
      unitStr = "ea";
    } else if (meas) {
      unitStr = measureUnit(m, meas.calibrated && cal ? cal.unit : "pt", meas.kind);
      if (meas.kind === "length") {
        lengthVal = meas.value;
      } else if (meas.kind === "area") {
        areaVal = meas.value;
        if (typeof m.depth === "number" && Number.isFinite(m.depth) && m.depth > 0) {
          volumeVal = meas.value * m.depth;
        }
      }
    }

    const customCells: CellSpec[] = customCols.map((cc) => {
      const colType = cc.type ?? "text";
      const ev = evaluateCustomColumn(cc, m, customCols, calibration);
      if (colType === "formula" && cc.formula) {
        const xl = translateFormulaToXlsx(cc.formula, rowNum, colRefMap);
        if (xl) {
          return { kind: "formula", formula: xl, ...(ev.num !== null ? { cached: ev.num } : {}) };
        }
        return ev.num !== null ? { kind: "num", value: ev.num } : { kind: "str", value: ev.text };
      }
      if (colType === "number") {
        return ev.num !== null ? { kind: "num", value: ev.num } : { kind: "str", value: ev.text };
      }
      if (colType === "checkbox") {
        return { kind: "str", value: ev.text };
      }
      return { kind: "str", value: ev.text };
    });

    detailRows.push([
      { kind: "num", value: idx + 1 },
      { kind: "str", value: tLabel },
      { kind: "str", value: subject },
      { kind: "str", value: label },
      { kind: "str", value: m.author ?? "" },
      { kind: "str", value: fmtDate(m.createdAt) },
      { kind: "num", value: (m.page ?? 0) + 1 },
      { kind: "str", value: spaceName },
      { kind: "str", value: m.strokeColor ?? "" },
      { kind: "str", value: m.status ?? "" },
      lengthVal !== null ? { kind: "num", value: lengthVal } : { kind: "str", value: "" },
      areaVal !== null ? { kind: "num", value: areaVal } : { kind: "str", value: "" },
      volumeVal !== null ? { kind: "num", value: volumeVal } : { kind: "str", value: "" },
      countVal !== null ? { kind: "num", value: countVal } : { kind: "str", value: "" },
      { kind: "str", value: unitStr },
      { kind: "str", value: m.comments ?? "" },
      ...customCells,
    ]);

    const key = `${subject}\0${tLabel}\0${unitStr}`;
    let acc = summaryMap.get(key);
    if (!acc) {
      acc = {
        subject,
        type: tLabel,
        unit: unitStr,
        items: 0,
        length: 0,
        area: 0,
        volume: 0,
        count: 0,
        customSums: summaryCustomCols.map(() => 0),
      };
      summaryMap.set(key, acc);
    }
    acc.items += 1;
    if (lengthVal !== null) acc.length += lengthVal;
    if (areaVal !== null) acc.area += areaVal;
    if (volumeVal !== null) acc.volume += volumeVal;
    if (countVal !== null) acc.count += countVal;
    summaryCustomCols.forEach((cc, si) => {
      const ev = evaluateCustomColumn(cc, m, customCols, calibration);
      if (ev.num !== null && Number.isFinite(ev.num)) {
        acc!.customSums[si]! += ev.num;
      }
    });
  });

  const summaryHeader: CellSpec[] = [
    "Subject", "Type", "Items", "Total Length", "Total Area", "Total Volume", "Total Count", "Unit",
    ...summaryCustomCols.map((cc) => cc.name || "(unnamed)"),
  ].map((h) => ({ kind: "str", value: h, style: 1 }));

  const summaryRows: CellSpec[][] = [summaryHeader];
  const groups = [...summaryMap.values()].sort((a, b) => a.subject.localeCompare(b.subject) || a.type.localeCompare(b.type));

  let sumItems = 0;
  let sumLength = 0;
  let sumArea = 0;
  let sumVolume = 0;
  let sumCount = 0;
  const totalCustomSums = summaryCustomCols.map(() => 0);
  for (const g of groups) {
    sumItems += g.items;
    sumLength += g.length;
    sumArea += g.area;
    sumVolume += g.volume;
    sumCount += g.count;
    g.customSums.forEach((v, si) => {
      totalCustomSums[si]! += v;
    });
    summaryRows.push([
      { kind: "str", value: g.subject || "(Untitled)" },
      { kind: "str", value: g.type },
      { kind: "num", value: g.items },
      { kind: "num", value: g.length },
      { kind: "num", value: g.area },
      { kind: "num", value: g.volume },
      { kind: "num", value: g.count },
      { kind: "str", value: g.unit },
      ...g.customSums.map((v): CellSpec => ({ kind: "num", value: v })),
    ]);
  }

  if (groups.length > 0) {
    const endRow = groups.length + 1;
    summaryRows.push([
      { kind: "str", value: "Totals", style: 1 },
      { kind: "str", value: "", style: 1 },
      { kind: "formula", formula: `SUM(C2:C${endRow})`, cached: sumItems, style: 1 },
      { kind: "formula", formula: `SUM(D2:D${endRow})`, cached: sumLength, style: 1 },
      { kind: "formula", formula: `SUM(E2:E${endRow})`, cached: sumArea, style: 1 },
      { kind: "formula", formula: `SUM(F2:F${endRow})`, cached: sumVolume, style: 1 },
      { kind: "formula", formula: `SUM(G2:G${endRow})`, cached: sumCount, style: 1 },
      { kind: "str", value: "", style: 1 },
      ...summaryCustomCols.map((_, si): CellSpec => {
        const letter = colLetter(8 + si);
        return {
          kind: "formula",
          formula: `SUM(${letter}2:${letter}${endRow})`,
          cached: totalCustomSums[si]!,
          style: 1,
        };
      }),
    ]);
  }

  const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
  <Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
  <Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
  <Override PartName="/xl/worksheets/sheet2.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
</Types>`;

  const rootRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`;

  const workbook = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets>
    <sheet name="Markups" sheetId="1" r:id="rId1"/>
    <sheet name="Takeoff Summary" sheetId="2" r:id="rId2"/>
  </sheets>
  <calcPr calcId="191029" fullCalcOnLoad="1"/>
</workbook>`;

  const workbookRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/>
  <Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`;

  const styles = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <fonts count="2">
    <font><sz val="11"/><name val="Calibri"/></font>
    <font><b/><sz val="11"/><name val="Calibri"/></font>
  </fonts>
  <fills count="3">
    <fill><patternFill patternType="none"/></fill>
    <fill><patternFill patternType="gray125"/></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FFE8ECF2"/></patternFill></fill>
  </fills>
  <borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>
  <cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
  <cellXfs count="2">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
    <xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/>
  </cellXfs>
</styleSheet>`;

  return buildZip([
    { name: "[Content_Types].xml", data: enc.encode(contentTypes) },
    { name: "_rels/.rels", data: enc.encode(rootRels) },
    { name: "xl/workbook.xml", data: enc.encode(workbook) },
    { name: "xl/_rels/workbook.xml.rels", data: enc.encode(workbookRels) },
    { name: "xl/styles.xml", data: enc.encode(styles) },
    { name: "xl/worksheets/sheet1.xml", data: enc.encode(renderSheetXml(detailRows)) },
    { name: "xl/worksheets/sheet2.xml", data: enc.encode(renderSheetXml(summaryRows)) },
  ]);
}
