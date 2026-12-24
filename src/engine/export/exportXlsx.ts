/**
 * Native Excel OOXML (`.xlsx`) workbook builder for Markups Lists and
 * calibrated Takeoff Summaries with live `=SUM(...)` formulas.
 */

import { resolveCalibration, type DocCalibration } from "../measure/calibration";
import { type AssemblyRollupRow } from "../measure/assemblies";
import { type QuantityDeltaRow } from "../measure/quantityAudit";
import { computeMeasurement, measureAnchor } from "../measure/measurement";
import { evaluateCustomColumn, translateFormulaToXlsx } from "../scene/customColumns";
import {
  computeEstimatingRollup,
  hasEstimatingColumns,
  type EstimatingOverheadConfig,
} from "../scene/estimating";
import type { Markup } from "../scene/markup";
import { markupLabel } from "../scene/markupLabel";
import type { MarkupCustomColumn } from "../settings/schema";
import { spaceForMarkup, type Space } from "../spaces/spaces";
import { applyWasteFactor, type SummaryColumnId, type SummaryGroupBy } from "./summaryTemplates";
import { fmtDate } from "./markupsExport";
import { buildZip } from "./zipArchive";

export interface XlsxMarkupInput {
  markups: readonly Markup[];
  calibration?: DocCalibration | null;
  spaces?: readonly Space[];
  customColumns?: readonly MarkupCustomColumn[];
  title?: string;
  columns?: readonly SummaryColumnId[];
  groupBy?: SummaryGroupBy;
  wasteFactorPct?: number;
  includeCoverTotals?: boolean;
  layerOf?: (m: Markup) => string;
  estimating?: EstimatingOverheadConfig;
  assemblyRollup?: readonly AssemblyRollupRow[];
  quantityDeltas?: readonly QuantityDeltaRow[];
  extraScheduleSheets?: readonly TableXlsxSheet[];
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

function renderSheetXml(rows: readonly (readonly CellSpec[])[], colWidths?: readonly number[]): string {
  const rowsXml = rows
    .map((cells, rIdx) => {
      const rowNum = rIdx + 1;
      const body = cells.map((c, cIdx) => renderCell(cIdx, rowNum, c)).filter(Boolean).join("");
      return `<row r="${rowNum}">${body}</row>`;
    })
    .join("");
  const colsXml =
    colWidths && colWidths.length > 0
      ? `<cols>${colWidths
          .map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`)
          .join("")}</cols>`
      : "";
  const headerCols = rows[0]?.length ?? 0;
  const freezePane =
    rows.length > 1 && headerCols > 0
      ? `<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/>`
      : "";
  const autoFilterXml =
    rows.length > 1 && headerCols > 0
      ? `<autoFilter ref="A1:${colLetter(headerCols - 1)}${rows.length}"/>`
      : "";
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetViews><sheetView workbookViewId="0">${freezePane}</sheetView></sheetViews>
  ${colsXml}
  <sheetData>${rowsXml}</sheetData>
  ${autoFilterXml}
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

  const detailHeader: CellSpec[] = [
    "#", "Type", "Subject", "Label", "Author", "Date", "Page", "Space",
    "Color", "Status", "Length", "Area", "Volume", "Count", "Unit", "Comments", "Cost Code",
    ...customCols.map((cc) => cc.name || "(unnamed)"),
  ].map((h) => ({ kind: "str", value: h, style: 1 }));

  const colSet = input.columns?.length ? new Set(input.columns) : null;
  const keepIndices = detailHeader
    .map((_, ci) => ci)
    .filter((ci) => {
      if (!colSet) return true;
      const fixedMap: Record<number, SummaryColumnId> = {
        0: "index",
        1: "type",
        2: "subject",
        3: "subject",
        4: "author",
        5: "date",
        6: "page",
        7: "space",
        8: "status",
        9: "status",
        10: "measurement",
        11: "measurement",
        12: "measurement",
        13: "measurement",
        14: "measurement",
        15: "comments",
        16: "costCode",
      };
      const mapped = fixedMap[ci];
      return mapped ? colSet.has(mapped) : true;
    });

  // Compute Excel column letters from post-filter positions so filtered takeoff presets
  // never produce shifted cell references inside translated formulas.
  const keptLetterOfOrigIdx = new Map<number, string>();
  keepIndices.forEach((origIdx, finalIdx) => {
    keptLetterOfOrigIdx.set(origIdx, colLetter(finalIdx));
  });

  const colRefMap: Record<string, string> = {};
  if (keptLetterOfOrigIdx.has(6)) colRefMap.page = keptLetterOfOrigIdx.get(6)!;
  if (keptLetterOfOrigIdx.has(10)) colRefMap.length = keptLetterOfOrigIdx.get(10)!;
  if (keptLetterOfOrigIdx.has(11)) colRefMap.area = keptLetterOfOrigIdx.get(11)!;
  if (keptLetterOfOrigIdx.has(12)) colRefMap.volume = keptLetterOfOrigIdx.get(12)!;
  if (keptLetterOfOrigIdx.has(13)) colRefMap.count = keptLetterOfOrigIdx.get(13)!;
  customCols.forEach((cc, ci) => {
    const norm = cc.name.trim().toLowerCase().replace(/[\s_-]+/g, "");
    const letter = keptLetterOfOrigIdx.get(17 + ci);
    if (norm && letter && !(norm in colRefMap)) {
      colRefMap[norm] = letter;
    }
  });

  const detailRows: CellSpec[][] = [detailHeader];

  interface SummaryAcc {
    groupLabel: string;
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
  const groupMode: SummaryGroupBy = input.groupBy ?? "subject";

  input.markups.forEach((m, idx) => {
    const rowNum = idx + 2;
    const tLabel = typeLabel(m);
    const subject = m.subject ?? "";
    const label = markupLabel(m);
    const anchor = measureAnchor(m);
    const cal = calibration ? resolveCalibration(calibration, m.page ?? 0, anchor ?? undefined) : undefined;
    const meas = computeMeasurement(m, cal);
    const spaceName = spaces.length ? (spaceForMarkup(spaces, m)?.name ?? "") : "";
    const layerName = input.layerOf ? input.layerOf(m) : (m.layerId ?? "");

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

    if (lengthVal !== null) lengthVal = applyWasteFactor(lengthVal, input.wasteFactorPct);
    if (areaVal !== null) areaVal = applyWasteFactor(areaVal, input.wasteFactorPct);
    if (volumeVal !== null) volumeVal = applyWasteFactor(volumeVal, input.wasteFactorPct);

    const customCells: CellSpec[] = customCols.map((cc) => {
      const colType = cc.type ?? "text";
      const isCurrency = cc.currency === "$";
      const ev = evaluateCustomColumn(cc, m, customCols, calibration);
      if (colType === "formula" && cc.formula) {
        const xl = translateFormulaToXlsx(cc.formula, rowNum, colRefMap);
        if (xl) {
          return {
            kind: "formula",
            formula: xl,
            ...(ev.num !== null ? { cached: ev.num } : {}),
            ...(isCurrency ? { style: 2 } : {}),
          };
        }
        return ev.num !== null
          ? { kind: "num", value: ev.num, ...(isCurrency ? { style: 2 } : {}) }
          : { kind: "str", value: ev.text };
      }
      if (colType === "number") {
        return ev.num !== null
          ? { kind: "num", value: ev.num, ...(isCurrency ? { style: 2 } : {}) }
          : { kind: "str", value: ev.text };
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
      { kind: "str", value: m.costCode ?? "" },
      ...customCells,
    ]);

    const groupLabel =
      groupMode === "page"
        ? `Page ${(m.page ?? 0) + 1}`
        : groupMode === "author"
          ? m.author || "(No author)"
          : groupMode === "space"
            ? spaceName || "(No space)"
            : groupMode === "layer"
              ? layerName || "(Default layer)"
              : groupMode === "costCode"
                ? m.costCode?.trim() || "(No cost code)"
                : groupMode === "none"
                  ? "All Markups"
                  : subject;
    const key = `${groupLabel}\0${tLabel}\0${unitStr}`;
    let acc = summaryMap.get(key);
    if (!acc) {
      acc = {
        groupLabel,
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

  const groupHeading =
    groupMode === "page"
      ? "Page"
      : groupMode === "author"
        ? "Author"
        : groupMode === "space"
          ? "Space"
          : groupMode === "layer"
            ? "Layer"
            : "Subject";

  const summaryHeader: CellSpec[] = [
    groupHeading, "Type", "Items", "Total Length", "Total Area", "Total Volume", "Total Count", "Unit",
    ...summaryCustomCols.map((cc) => cc.name || "(unnamed)"),
  ].map((h) => ({ kind: "str", value: h, style: 1 }));

  const summaryRows: CellSpec[][] = [summaryHeader];
  const groups = [...summaryMap.values()].sort(
    (a, b) => a.groupLabel.localeCompare(b.groupLabel) || a.type.localeCompare(b.type),
  );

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
      { kind: "str", value: g.groupLabel || "(Untitled)" },
      { kind: "str", value: g.type },
      { kind: "num", value: g.items },
      { kind: "num", value: g.length },
      { kind: "num", value: g.area },
      { kind: "num", value: g.volume },
      { kind: "num", value: g.count },
      { kind: "str", value: g.unit },
      ...g.customSums.map((v, si): CellSpec => ({
        kind: "num",
        value: v,
        ...(summaryCustomCols[si]?.currency === "$" ? { style: 2 } : {}),
      })),
    ]);
  }

  if (groups.length > 0) {
    const endRow = groups.length + 1;
    const totalsRowNum = endRow + 1;
    summaryRows.push([
      { kind: "str", value: "Totals", style: 1 },
      { kind: "str", value: "", style: 1 },
      { kind: "formula", formula: `SUM(C2:C${endRow})`, cached: sumItems, style: 1 },
      { kind: "formula", formula: `SUM(D2:D${endRow})`, cached: sumLength, style: 1 },
      { kind: "formula", formula: `SUM(E2:E${endRow})`, cached: sumArea, style: 1 },
      { kind: "formula", formula: `SUM(F2:F${endRow})`, cached: sumVolume, style: 1 },
      { kind: "formula", formula: `SUM(G2:G${endRow})`, cached: sumCount, style: 1 },
      { kind: "str", value: "", style: 1 },
      ...summaryCustomCols.map((cc, si): CellSpec => {
        const letter = colLetter(8 + si);
        return {
          kind: "formula",
          formula: `SUM(${letter}2:${letter}${endRow})`,
          cached: totalCustomSums[si]!,
          style: cc.currency === "$" ? 3 : 1,
        };
      }),
    ]);

    if (input.estimating && hasEstimatingColumns(customCols)) {
      const est = computeEstimatingRollup(input.markups, customCols, calibration, input.estimating);
      const totColIdx = summaryCustomCols.findIndex((c) => c.name.trim().toLowerCase() === "total cost");
      const matColIdx = summaryCustomCols.findIndex((c) => c.name.trim().toLowerCase() === "material cost");
      const totLetter = totColIdx >= 0 ? colLetter(8 + totColIdx) : null;
      const matLetter = matColIdx >= 0 ? colLetter(8 + matColIdx) : null;
      const outColIdx = totColIdx >= 0 ? 8 + totColIdx : 8;
      const padBefore = (label: string): CellSpec[] => [
        { kind: "str", value: label, style: 1 },
        ...Array.from({ length: Math.max(0, outColIdx - 1) }, (): CellSpec => ({ kind: "str", value: "" })),
      ];
      const { overheadPct, profitPct, taxPct } = input.estimating;
      summaryRows.push([]);
      const ovRow = totalsRowNum + 2;
      summaryRows.push([
        ...padBefore(`Overhead (${overheadPct}%)`),
        totLetter
          ? { kind: "formula", formula: `${totLetter}${totalsRowNum}*${(overheadPct / 100).toFixed(4)}`, cached: est.overheadAmount, style: 2 }
          : { kind: "num", value: est.overheadAmount, style: 2 },
      ]);
      const prRow = ovRow + 1;
      const outLetter = colLetter(outColIdx);
      summaryRows.push([
        ...padBefore(`Profit (${profitPct}%)`),
        totLetter
          ? { kind: "formula", formula: `(${totLetter}${totalsRowNum}+${outLetter}${ovRow})*${(profitPct / 100).toFixed(4)}`, cached: est.profitAmount, style: 2 }
          : { kind: "num", value: est.profitAmount, style: 2 },
      ]);
      const txRow = prRow + 1;
      summaryRows.push([
        ...padBefore(`Material Tax (${taxPct}%)`),
        matLetter
          ? { kind: "formula", formula: `${matLetter}${totalsRowNum}*${(taxPct / 100).toFixed(4)}`, cached: est.taxAmount, style: 2 }
          : { kind: "num", value: est.taxAmount, style: 2 },
      ]);
      summaryRows.push([
        ...padBefore("Grand Total"),
        totLetter
          ? { kind: "formula", formula: `${totLetter}${totalsRowNum}+${outLetter}${ovRow}+${outLetter}${prRow}+${outLetter}${txRow}`, cached: est.grandTotal, style: 3 }
          : { kind: "num", value: est.grandTotal, style: 3 },
      ]);
    }
  }

  const extraSheets: { name: string; file: string; rows: CellSpec[][]; widths: number[] }[] = [];
  if (input.assemblyRollup && input.assemblyRollup.length > 0) {
    const bomRows: CellSpec[][] = [
      [
        { kind: "str", value: "Assembly", style: 1 },
        { kind: "str", value: "Component", style: 1 },
        { kind: "str", value: "Quantity", style: 1 },
        { kind: "str", value: "Unit", style: 1 },
        { kind: "str", value: "Est. Cost", style: 1 },
        { kind: "str", value: "Markups", style: 1 },
      ],
      ...input.assemblyRollup.map((r): CellSpec[] => [
        { kind: "str", value: r.assemblyName },
        { kind: "str", value: r.componentName },
        { kind: "num", value: r.quantity },
        { kind: "str", value: r.unit },
        { kind: "num", value: r.totalCost, style: 2 },
        { kind: "num", value: r.markupIds.length },
      ]),
    ];
    extraSheets.push({
      name: "Assembly BOM",
      file: `sheet${extraSheets.length + 3}.xml`,
      rows: bomRows,
      widths: [24, 30, 12, 10, 14, 10],
    });
  }
  if (input.quantityDeltas && input.quantityDeltas.length > 0) {
    const deltaRows: CellSpec[][] = [
      [
        { kind: "str", value: "Subject", style: 1 },
        { kind: "str", value: "Metric", style: 1 },
        { kind: "str", value: "Unit", style: 1 },
        { kind: "str", value: "Before", style: 1 },
        { kind: "str", value: "After", style: 1 },
        { kind: "str", value: "Delta", style: 1 },
        { kind: "str", value: "% Change", style: 1 },
        { kind: "str", value: "Status", style: 1 },
      ],
      ...input.quantityDeltas.map((d): CellSpec[] => [
        { kind: "str", value: d.subject },
        { kind: "str", value: d.metric },
        { kind: "str", value: d.unit },
        { kind: "num", value: d.beforeQty },
        { kind: "num", value: d.afterQty },
        { kind: "num", value: d.delta },
        { kind: d.pctDelta !== null ? "num" : "str", value: d.pctDelta !== null ? d.pctDelta : "—", ...(d.pctDelta !== null ? { style: 4 } : {}) } as CellSpec,
        { kind: "str", value: d.status },
      ]),
    ];
    extraSheets.push({
      name: "Quantity Delta",
      file: `sheet${extraSheets.length + 3}.xml`,
      rows: deltaRows,
      widths: [22, 12, 10, 12, 12, 12, 12, 12],
    });
  }
  if (input.extraScheduleSheets && input.extraScheduleSheets.length > 0) {
    const usedExtraNames = new Set<string>(["markups", "takeoff summary", ...extraSheets.map((s) => s.name.toLowerCase())]);
    input.extraScheduleSheets.forEach((sched, sIdx) => {
      const safeName = sanitizeSheetName(sched.name, usedExtraNames, sIdx);
      const colCount = Math.max(sched.headers.length, sched.rows.reduce((m, r) => Math.max(m, r.length), 0), 1);
      const headerCells: CellSpec[] = Array.from({ length: colCount }, (_, c) => ({
        kind: "str",
        value: String(sched.headers[c] ?? `Column ${c + 1}`),
        style: 1,
      }));
      const bodyRows: CellSpec[][] = sched.rows.map((r) => Array.from({ length: colCount }, (_, c) => tableValueToCell(r[c] ?? "")));
      const widths = Array.from({ length: colCount }, (_, c) => {
        let maxLen = String(sched.headers[c] ?? "").length;
        for (const r of sched.rows) {
          const len = String(r[c] ?? "").length;
          if (len > maxLen) maxLen = len;
        }
        return Math.max(10, Math.min(42, maxLen + 4));
      });
      extraSheets.push({
        name: safeName,
        file: `sheet${extraSheets.length + 3}.xml`,
        rows: [headerCells, ...bodyRows],
        widths,
      });
    });
  }

  const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
  <Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
  <Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
  <Override PartName="/xl/worksheets/sheet2.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
  ${extraSheets.map((s) => `<Override PartName="/xl/worksheets/${s.file}" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join("\n  ")}
</Types>`;

  const rootRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>
</Relationships>`;

  const coreXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
  <dc:title>${xmlSafeText(input.title || "Takeoff Workbook")}</dc:title>
  <dc:creator>Amalgative Redline</dc:creator>
</cp:coreProperties>`;

  const filteredDetailRows = detailRows.map((r) => keepIndices.map((ci) => r[ci]!));
  const detailWidths = keepIndices.map((origIdx) =>
    origIdx === 0 || origIdx === 6 ? 7
      : origIdx === 2 || origIdx === 15 ? 24
      : origIdx >= 17 ? 16
      : 14,
  );
  const summaryWidths = summaryHeader.map((_, ci) => (ci === 0 ? 24 : ci >= 8 ? 16 : 14));

  const workbook = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets>
    <sheet name="Markups" sheetId="1" r:id="rId1"/>
    ${input.includeCoverTotals === false ? "" : '<sheet name="Takeoff Summary" sheetId="2" r:id="rId2"/>'}
    ${extraSheets.map((s, idx) => `<sheet name="${xmlSafeText(s.name)}" sheetId="${idx + 3}" r:id="rId${idx + 10}"/>`).join("\n    ")}
  </sheets>
  <calcPr calcId="191029" fullCalcOnLoad="1"/>
</workbook>`;

  const workbookRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
  ${input.includeCoverTotals === false ? "" : '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/>'}
  ${extraSheets.map((s, idx) => `<Relationship Id="rId${idx + 10}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/${s.file}"/>`).join("\n  ")}
  <Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`;

  const styles = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <numFmts count="1">
    <numFmt numFmtId="164" formatCode="$#,##0.00"/>
  </numFmts>
  <fonts count="2">
    <font><sz val="11"/><name val="Calibri"/></font>
    <font><b/><sz val="11"/><name val="Calibri"/></font>
  </fonts>
  <fills count="3">
    <fill><patternFill patternType="none"/></fill>
    <fill><patternFill patternType="gray125"/></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FFE8ECF2"/></patternFill></fill>
  </fills>
  <borders count="2">
    <border><left/><right/><top/><bottom/><diagonal/></border>
    <border><left style="thin"><color rgb="FFD0D7DE"/></left><right style="thin"><color rgb="FFD0D7DE"/></right><top style="thin"><color rgb="FFD0D7DE"/></top><bottom style="thin"><color rgb="FFD0D7DE"/></bottom><diagonal/></border>
  </borders>
  <cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
  <cellXfs count="5">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
    <xf numFmtId="0" fontId="1" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1"/>
    <xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
    <xf numFmtId="164" fontId="1" fillId="2" borderId="1" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1"/>
    <xf numFmtId="2" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
  </cellXfs>
</styleSheet>`;

  const entries = [
    { name: "[Content_Types].xml", data: enc.encode(contentTypes) },
    { name: "_rels/.rels", data: enc.encode(rootRels) },
    { name: "docProps/core.xml", data: enc.encode(coreXml) },
    { name: "xl/workbook.xml", data: enc.encode(workbook) },
    { name: "xl/_rels/workbook.xml.rels", data: enc.encode(workbookRels) },
    { name: "xl/styles.xml", data: enc.encode(styles) },
    { name: "xl/worksheets/sheet1.xml", data: enc.encode(renderSheetXml(filteredDetailRows, detailWidths)) },
  ];
  if (input.includeCoverTotals !== false) {
    entries.push({ name: "xl/worksheets/sheet2.xml", data: enc.encode(renderSheetXml(summaryRows, summaryWidths)) });
  }
  for (const s of extraSheets) {
    entries.push({ name: `xl/worksheets/${s.file}`, data: enc.encode(renderSheetXml(s.rows, s.widths)) });
  }
  return buildZip(entries);
}

export interface TableXlsxSheet {
  name: string;
  headers: readonly string[];
  rows: readonly (readonly (string | number)[])[];
  /** When true, append a Total row with `=SUM(...)` formulas for numeric columns. */
  includeTotals?: boolean;
}

function sanitizeSheetName(raw: string, used: Set<string>, fallbackIndex: number): string {
  const cleaned = raw.replace(/[\\/?*[\]:]/g, " ").replace(/\s+/g, " ").trim() || `Schedule ${fallbackIndex + 1}`;
  let base = cleaned.slice(0, 31).trim() || `Sheet ${fallbackIndex + 1}`;
  let candidate = base;
  let suffix = 2;
  while (used.has(candidate.toLowerCase())) {
    const tag = ` (${suffix++})`;
    candidate = base.slice(0, Math.max(1, 31 - tag.length)).trim() + tag;
  }
  used.add(candidate.toLowerCase());
  return candidate;
}

function tableValueToCell(val: string | number): CellSpec {
  if (typeof val === "number" && Number.isFinite(val)) return { kind: "num", value: val };
  const s = String(val ?? "");
  const trimmed = s.trim();
  // Keep leading-zero IDs like "0101" or "004" as strings; parse clean standalone decimals as numeric.
  if (/^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(trimmed)) {
    const num = Number(trimmed);
    if (Number.isFinite(num)) return { kind: "num", value: num };
  }
  return { kind: "str", value: s };
}

/**
 * Build an OOXML `.xlsx` workbook from one or more generic schedule/table sheets.
 */
export function buildTablesXlsx(sheetsInput: readonly TableXlsxSheet[]): Uint8Array {
  const list =
    sheetsInput.length > 0
      ? sheetsInput
      : [{ name: "Schedule", headers: ["Column 1"], rows: [] }];

  const usedNames = new Set<string>();
  const sheets = list.map((sheet, idx) => {
    const safeName = sanitizeSheetName(sheet.name, usedNames, idx);
    const colCount = Math.max(
      sheet.headers.length,
      sheet.rows.reduce((m, r) => Math.max(m, r.length), 0),
      1,
    );
    const headerCells: CellSpec[] = Array.from({ length: colCount }, (_, c) => ({
      kind: "str",
      value: String(sheet.headers[c] ?? `Column ${c + 1}`),
      style: 1,
    }));
    const bodyRows: CellSpec[][] = sheet.rows.map((r) =>
      Array.from({ length: colCount }, (_, c) => tableValueToCell(r[c] ?? "")),
    );
    const allRows = [headerCells, ...bodyRows];
    if (sheet.includeTotals && bodyRows.length > 0) {
      const endRow = bodyRows.length + 1;
      const totalRow: CellSpec[] = Array.from({ length: colCount }, (_, c) => {
        if (c === 0) return { kind: "str", value: "Total", style: 1 };
        const nums: number[] = [];
        let bad = false;
        for (const r of bodyRows) {
          const cell = r[c]!;
          if (cell.kind === "num") nums.push(cell.value);
          else if (cell.kind === "str" && cell.value.trim() !== "") {
            bad = true;
            break;
          }
        }
        if (!bad && nums.length > 0) {
          const letter = colLetter(c);
          const sum = nums.reduce((a, b) => a + b, 0);
          return { kind: "formula", formula: `SUM(${letter}2:${letter}${endRow})`, cached: sum, style: 1 };
        }
        return { kind: "str", value: "", style: 1 };
      });
      allRows.push(totalRow);
    }
    const widths = Array.from({ length: colCount }, (_, c) => {
      let maxLen = String(sheet.headers[c] ?? "").length;
      for (const r of sheet.rows) {
        const len = String(r[c] ?? "").length;
        if (len > maxLen) maxLen = len;
      }
      return Math.max(10, Math.min(42, maxLen + 4));
    });
    return {
      name: safeName,
      sheetId: idx + 1,
      rId: `rId${idx + 1}`,
      partPath: `xl/worksheets/sheet${idx + 1}.xml`,
      relTarget: `worksheets/sheet${idx + 1}.xml`,
      xml: renderSheetXml(allRows, widths),
    };
  });

  const stylesRelId = `rId${sheets.length + 1}`;
  const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
  <Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
  ${sheets
    .map((s) => `<Override PartName="/${s.partPath}" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`)
    .join("\n  ")}
</Types>`;

  const rootRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`;

  const workbook = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets>
    ${sheets.map((s) => `<sheet name="${xmlSafeText(s.name)}" sheetId="${s.sheetId}" r:id="${s.rId}"/>`).join("\n    ")}
  </sheets>
  <calcPr calcId="191029" fullCalcOnLoad="1"/>
</workbook>`;

  const workbookRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  ${sheets
    .map((s) => `<Relationship Id="${s.rId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="${s.relTarget}"/>`)
    .join("\n  ")}
  <Relationship Id="${stylesRelId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`;

  const styles = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <numFmts count="1">
    <numFmt numFmtId="164" formatCode="$#,##0.00"/>
  </numFmts>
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
