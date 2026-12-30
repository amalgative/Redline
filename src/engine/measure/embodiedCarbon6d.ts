import type { SequenceUpsertColumnSpec, SequenceUpsertGridOptions } from "../../ipc/sequenceClient";
import { buildZip } from "../export/zipArchive";
import type { Markup } from "../scene/markup";
import type { AssemblyRollupRow } from "./assemblies";

export interface UniformatCarbonRow {
  uniformatCode: string;
  elementName: string;
  csiDivisions: string;
  totalCost: number;
  kgCo2e: number;
  tCo2e: number;
  lowCarbonKgCo2e: number;
  lowCarbonTCo2e: number;
  savingsPct: number;
}

export interface ComponentCarbonRow {
  assemblyId: string;
  assemblyName: string;
  componentId: string;
  componentName: string;
  uniformatCode: string;
  unit: string;
  quantity: number;
  totalCost: number;
  gwpPerUnit: number;
  kgCo2e: number;
  lowCarbonKgCo2e: number;
}

export interface EmbodiedCarbon6dReport {
  projectTitle: string;
  generatedAt: string;
  lowCarbonAlternate: boolean;
  elements: UniformatCarbonRow[];
  components: ComponentCarbonRow[];
  totalCost: number;
  totalKgCo2e: number;
  totalTCo2e: number;
  lowCarbonTotalTCo2e: number;
  savedKgCo2e: number;
  savedPct: number;
  intensityKgPer1k: number;
}

interface GwpFactor {
  kgPerUnit: number;
  lowCarbonFactor: number;
  uniformatCode: string;
  elementName: string;
  csiDiv: string;
}

const UNIFORMAT_NAMES: Record<string, string> = {
  A10: "Foundations",
  B10: "Superstructure",
  B20: "Exterior Enclosure",
  B30: "Roofing",
  C10: "Interior Construction",
  C30: "Interior Finishes",
  D20: "Plumbing",
  D30: "HVAC",
  D40: "Fire Protection",
  D50: "Electrical",
  G10: "Site Preparation & Grading",
};

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
}

function lookupGwpFactor(row: AssemblyRollupRow): GwpFactor {
  const txt = `${row.assemblyId} ${row.assemblyName} ${row.componentId} ${row.componentName}`.toLowerCase();
  const unit = row.unit.toLowerCase();

  if (/concrete|slab|footing|mat/.test(txt) && unit === "cy") {
    return { kgPerUnit: 320, lowCarbonFactor: 0.67, uniformatCode: "A10", elementName: UNIFORMAT_NAMES.A10!, csiDiv: "03" };
  }
  if (/rebar|steel|beam|column|hss/.test(txt)) {
    const kgPerUnit = unit === "tons" || unit === "ton" ? 1550 : unit === "lb" || unit === "lbs" ? 0.78 : 1.85;
    return { kgPerUnit, lowCarbonFactor: 0.62, uniformatCode: "B10", elementName: UNIFORMAT_NAMES.B10!, csiDiv: "05" };
  }
  if (/roof|shingle|underlayment|ridge/.test(txt)) {
    const kgPerUnit = unit === "sq" ? 38 : 0.45;
    return { kgPerUnit, lowCarbonFactor: 0.78, uniformatCode: "B30", elementName: UNIFORMAT_NAMES.B30!, csiDiv: "07" };
  }
  if (/stud|track|partition/.test(txt)) {
    return { kgPerUnit: 2.1, lowCarbonFactor: 0.72, uniformatCode: "C10", elementName: UNIFORMAT_NAMES.C10!, csiDiv: "09" };
  }
  if (/gwb|gypsum|drywall/.test(txt)) {
    return { kgPerUnit: 8.4, lowCarbonFactor: 0.82, uniformatCode: "C10", elementName: UNIFORMAT_NAMES.C10!, csiDiv: "09" };
  }
  if (/insul|batt/.test(txt)) {
    return { kgPerUnit: 0.65, lowCarbonFactor: 0.75, uniformatCode: "C10", elementName: UNIFORMAT_NAMES.C10!, csiDiv: "07" };
  }
  if (/act|ceiling|tile|runner|tee|carpet|lvt|paint|base/.test(txt)) {
    return { kgPerUnit: 3.4, lowCarbonFactor: 0.76, uniformatCode: "C30", elementName: UNIFORMAT_NAMES.C30!, csiDiv: "09" };
  }
  if (/duct|hvac/.test(txt)) {
    return { kgPerUnit: 6.2, lowCarbonFactor: 0.74, uniformatCode: "D30", elementName: UNIFORMAT_NAMES.D30!, csiDiv: "23" };
  }
  if (/pipe|copper|plumb/.test(txt)) {
    return { kgPerUnit: 2.4, lowCarbonFactor: 0.78, uniformatCode: "D20", elementName: UNIFORMAT_NAMES.D20!, csiDiv: "22" };
  }
  if (/conduit|emt|wire|thhn|elec/.test(txt)) {
    return { kgPerUnit: 1.1, lowCarbonFactor: 0.8, uniformatCode: "D50", elementName: UNIFORMAT_NAMES.D50!, csiDiv: "26" };
  }
  if (/sprinkler|fire/.test(txt)) {
    return { kgPerUnit: 2.2, lowCarbonFactor: 0.8, uniformatCode: "D40", elementName: UNIFORMAT_NAMES.D40!, csiDiv: "21" };
  }
  if (/grade|grading|earthwork|stone|aggregate|vapor/.test(txt)) {
    const kgPerUnit = unit === "cy" ? 14 : 0.35;
    return { kgPerUnit, lowCarbonFactor: 0.85, uniformatCode: "G10", elementName: UNIFORMAT_NAMES.G10!, csiDiv: "31" };
  }
  return { kgPerUnit: 1.25, lowCarbonFactor: 0.8, uniformatCode: "C30", elementName: UNIFORMAT_NAMES.C30!, csiDiv: "09" };
}

/**
 * Compute a 6D Embodied Carbon (`kgCO2e` / `tCO2e`, A1-A3 GWP) & UNIFORMAT II
 * Cost/Carbon dual rollup across assembly BOM outputs and takeoff markups.
 */
export function computeEmbodiedCarbon6dReport(opts: {
  projectTitle: string;
  bom: readonly AssemblyRollupRow[];
  markups: readonly Markup[];
  lowCarbonAlternate?: boolean;
}): EmbodiedCarbon6dReport {
  const lowCarbonAlternate = Boolean(opts.lowCarbonAlternate);
  const components: ComponentCarbonRow[] = [];
  const byUniformat = new Map<
    string,
    {
      elementName: string;
      csiSet: Set<string>;
      totalCost: number;
      kgCo2e: number;
      lowCarbonKgCo2e: number;
    }
  >();

  for (const row of opts.bom) {
    const factor = lookupGwpFactor(row);
    const baselineKg = round2(row.quantity * factor.kgPerUnit);
    const lowKg = round2(baselineKg * factor.lowCarbonFactor);
    const activeKg = lowCarbonAlternate ? lowKg : baselineKg;

    components.push({
      assemblyId: row.assemblyId,
      assemblyName: row.assemblyName,
      componentId: row.componentId,
      componentName: row.componentName,
      uniformatCode: factor.uniformatCode,
      unit: row.unit,
      quantity: row.quantity,
      totalCost: row.totalCost,
      gwpPerUnit: factor.kgPerUnit,
      kgCo2e: activeKg,
      lowCarbonKgCo2e: lowKg,
    });

    const cur = byUniformat.get(factor.uniformatCode) ?? {
      elementName: factor.elementName,
      csiSet: new Set<string>(),
      totalCost: 0,
      kgCo2e: 0,
      lowCarbonKgCo2e: 0,
    };
    cur.csiSet.add(factor.csiDiv);
    cur.totalCost = round2(cur.totalCost + row.totalCost);
    cur.kgCo2e = round2(cur.kgCo2e + baselineKg);
    cur.lowCarbonKgCo2e = round2(cur.lowCarbonKgCo2e + lowKg);
    byUniformat.set(factor.uniformatCode, cur);
  }

  // Also include structural rebar/steel/concrete custom takeoff tags on markups without assemblies
  for (const m of opts.markups) {
    const rebarLbs = Number(m.custom?.rebarLbs ?? "0");
    const steelLbs = Number(m.custom?.steelLbs ?? "0");
    const extraKg =
      (Number.isFinite(rebarLbs) && rebarLbs > 0 ? rebarLbs * 0.78 : 0) +
      (Number.isFinite(steelLbs) && steelLbs > 0 ? steelLbs * 0.78 : 0);
    if (extraKg <= 0) continue;
    const cur = byUniformat.get("B10") ?? {
      elementName: UNIFORMAT_NAMES.B10!,
      csiSet: new Set<string>(),
      totalCost: 0,
      kgCo2e: 0,
      lowCarbonKgCo2e: 0,
    };
    cur.csiSet.add("05");
    cur.kgCo2e = round2(cur.kgCo2e + extraKg);
    cur.lowCarbonKgCo2e = round2(cur.lowCarbonKgCo2e + extraKg * 0.62);
    byUniformat.set("B10", cur);
  }

  const elements: UniformatCarbonRow[] = [...byUniformat.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([code, data]) => {
      const savingsPct =
        data.kgCo2e > 0 ? round2(((data.kgCo2e - data.lowCarbonKgCo2e) / data.kgCo2e) * 100) : 0;
      const shownKg = lowCarbonAlternate ? data.lowCarbonKgCo2e : data.kgCo2e;
      return {
        uniformatCode: code,
        elementName: data.elementName,
        csiDivisions: [...data.csiSet].sort().join(", "),
        totalCost: data.totalCost,
        kgCo2e: shownKg,
        tCo2e: round3(shownKg / 1000),
        lowCarbonKgCo2e: data.lowCarbonKgCo2e,
        lowCarbonTCo2e: round3(data.lowCarbonKgCo2e / 1000),
        savingsPct,
      };
    });

  const totalCost = round2(elements.reduce((acc, e) => acc + e.totalCost, 0));
  const baselineTotalKg = round2(
    [...byUniformat.values()].reduce((acc, v) => acc + v.kgCo2e, 0),
  );
  const lowTotalKg = round2(
    [...byUniformat.values()].reduce((acc, v) => acc + v.lowCarbonKgCo2e, 0),
  );
  const totalKgCo2e = lowCarbonAlternate ? lowTotalKg : baselineTotalKg;
  const savedKgCo2e = round2(Math.max(0, baselineTotalKg - lowTotalKg));
  const savedPct = baselineTotalKg > 0 ? round2((savedKgCo2e / baselineTotalKg) * 100) : 0;
  const intensityKgPer1k = totalCost > 0 ? round2((totalKgCo2e / totalCost) * 1000) : 0;

  return {
    projectTitle: opts.projectTitle,
    generatedAt: new Date().toISOString().slice(0, 10),
    lowCarbonAlternate,
    elements,
    components,
    totalCost,
    totalKgCo2e,
    totalTCo2e: round3(totalKgCo2e / 1000),
    lowCarbonTotalTCo2e: round3(lowTotalKg / 1000),
    savedKgCo2e,
    savedPct,
    intensityKgPer1k,
  };
}

/** Format a 6D Embodied Carbon & UNIFORMAT II summary into compact Markdown. */
export function formatEmbodiedCarbon6dMarkdown(report: EmbodiedCarbon6dReport): string {
  if (report.elements.length === 0) {
    return "No takeoff assemblies or structural quantities available for 6D Embodied Carbon analysis.";
  }
  const mode = report.lowCarbonAlternate ? "Low-Carbon Alternate" : "Baseline A1–A3";
  const lines = [
    `**6D Embodied Carbon (${mode})** · ${report.totalTCo2e.toFixed(2)} tCO2e (${report.savedPct.toFixed(1)}% low-carbon reduction available)`,
    "",
    "| UNIFORMAT II | Element | 5D Cost | tCO2e | Low-C tCO2e |",
    "|---|---|---:|---:|---:|",
  ];
  for (const e of report.elements) {
    lines.push(
      `| ${e.uniformatCode} | ${e.elementName} | $${e.totalCost.toLocaleString("en-US", { minimumFractionDigits: 2 })} | ${e.tCo2e.toFixed(2)} | ${e.lowCarbonTCo2e.toFixed(2)} |`,
    );
  }
  return lines.join("\n");
}

function xmlEsc(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function inlineCell(ref: string, text: string, style?: number): string {
  const sAttr = style !== undefined ? ` s="${style}"` : "";
  return `<c r="${ref}" t="inlineStr"${sAttr}><is><t>${xmlEsc(text)}</t></is></c>`;
}

function numCell(ref: string, val: number, style?: number): string {
  const sAttr = style !== undefined ? ` s="${style}"` : "";
  return `<c r="${ref}"${sAttr}><v>${Number.isFinite(val) ? val : 0}</v></c>`;
}

function formulaCell(ref: string, formula: string, cached: number, style?: number): string {
  const sAttr = style !== undefined ? ` s="${style}"` : "";
  return `<c r="${ref}"${sAttr}><f>${xmlEsc(formula)}</f><v>${Number.isFinite(cached) ? cached : 0}</v></c>`;
}

/**
 * Build a 2-sheet formula-driven OOXML `.xlsx` UNIFORMAT II 6D Cost + Carbon workbook.
 */
export function buildEmbodiedCarbon6dXlsx(report: EmbodiedCarbon6dReport): Uint8Array {
  const s1Rows: string[] = [];
  s1Rows.push(`<row r="1">${inlineCell("A1", `UNIFORMAT II 6D Cost & Embodied Carbon — ${report.projectTitle}`, 1)}</row>`);
  s1Rows.push(
    `<row r="2">${inlineCell("A2", "UNIFORMAT II", 1)}${inlineCell("B2", "Element", 1)}${inlineCell("C2", "CSI Divs", 1)}${inlineCell("D2", "5D Cost ($)", 1)}${inlineCell("E2", "Embodied Carbon (tCO2e)", 1)}${inlineCell("F2", "Low-Carbon Alt (tCO2e)", 1)}${inlineCell("G2", "Savings (%)", 1)}</row>`,
  );
  let r = 3;
  for (const e of report.elements) {
    s1Rows.push(
      `<row r="${r}">${inlineCell(`A${r}`, e.uniformatCode)}${inlineCell(`B${r}`, e.elementName)}${inlineCell(`C${r}`, e.csiDivisions)}${numCell(`D${r}`, e.totalCost)}${numCell(`E${r}`, e.tCo2e)}${numCell(`F${r}`, e.lowCarbonTCo2e)}${numCell(`G${r}`, e.savingsPct)}</row>`,
    );
    r++;
  }
  const last1 = Math.max(3, r - 1);
  s1Rows.push(
    `<row r="${r}">${inlineCell(`A${r}`, "TOTAL", 1)}${inlineCell(`B${r}`, "All Elements", 1)}${inlineCell(`C${r}`, "")}${formulaCell(`D${r}`, `SUM(D3:D${last1})`, report.totalCost, 1)}${formulaCell(`E${r}`, `SUM(E3:E${last1})`, report.totalTCo2e, 1)}${formulaCell(`F${r}`, `SUM(F3:F${last1})`, report.lowCarbonTotalTCo2e, 1)}${numCell(`G${r}`, report.savedPct, 1)}</row>`,
  );

  const s2Rows: string[] = [];
  s2Rows.push(
    `<row r="1">${inlineCell("A1", "UNIFORMAT II", 1)}${inlineCell("B1", "Assembly", 1)}${inlineCell("C1", "Component", 1)}${inlineCell("D1", "Qty", 1)}${inlineCell("E1", "Unit", 1)}${inlineCell("F1", "GWP (kgCO2e/unit)", 1)}${inlineCell("G1", "Total kgCO2e", 1)}</row>`,
  );
  let r2 = 2;
  for (const c of report.components) {
    s2Rows.push(
      `<row r="${r2}">${inlineCell(`A${r2}`, c.uniformatCode)}${inlineCell(`B${r2}`, c.assemblyName)}${inlineCell(`C${r2}`, c.componentName)}${numCell(`D${r2}`, c.quantity)}${inlineCell(`E${r2}`, c.unit)}${numCell(`F${r2}`, c.gwpPerUnit)}${formulaCell(`G${r2}`, `D${r2}*F${r2}`, c.kgCo2e)}</row>`,
    );
    r2++;
  }

  const sheet1Xml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${s1Rows.join("")}</sheetData></worksheet>`;
  const sheet2Xml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${s2Rows.join("")}</sheetData></worksheet>`;
  const stylesXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">` +
    `<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts>` +
    `<fills count="1"><fill><patternFill patternType="none"/></fill></fills>` +
    `<borders count="1"><border/></borders>` +
    `<cellXfs count="2"><xf fontId="0"/><xf fontId="1" applyFont="1"/></cellXfs>` +
    `</styleSheet>`;
  const workbookXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">` +
    `<sheets><sheet name="UNIFORMAT II 6D Summary" sheetId="1" r:id="rId1"/><sheet name="Component GWP Breakdown" sheetId="2" r:id="rId2"/></sheets></workbook>`;
  const workbookRels =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
    `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>` +
    `<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/>` +
    `<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>` +
    `</Relationships>`;
  const rootRels =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
    `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>` +
    `</Relationships>`;
  const contentTypes =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
    `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
    `<Default Extension="xml" ContentType="application/xml"/>` +
    `<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>` +
    `<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>` +
    `<Override PartName="/xl/worksheets/sheet2.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>` +
    `<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>` +
    `</Types>`;

  const enc = new TextEncoder();
  return buildZip([
    { name: "[Content_Types].xml", data: enc.encode(contentTypes) },
    { name: "_rels/.rels", data: enc.encode(rootRels) },
    { name: "xl/workbook.xml", data: enc.encode(workbookXml) },
    { name: "xl/_rels/workbook.xml.rels", data: enc.encode(workbookRels) },
    { name: "xl/styles.xml", data: enc.encode(stylesXml) },
    { name: "xl/worksheets/sheet1.xml", data: enc.encode(sheet1Xml) },
    { name: "xl/worksheets/sheet2.xml", data: enc.encode(sheet2Xml) },
  ]);
}

/**
 * Build a Sequence `sheet.upsertGrid` payload matching Draft/Sequence's
 * UNIFORMAT II `ENERGYAUDIT` cost & embodied carbon workbook schema.
 */
export function buildSequenceEnergyAuditUpsertPayload(
  report: EmbodiedCarbon6dReport,
  sheetId = "energy-audit-6d",
): SequenceUpsertGridOptions {
  const columns: SequenceUpsertColumnSpec[] = [
    { id: "uniformatCode", name: "UNIFORMAT II", type: "text", locked: true },
    { id: "elementName", name: "Element", type: "text", locked: true },
    { id: "csiDivisions", name: "CSI Divisions", type: "text" },
    { id: "totalCost", name: "5D Direct Cost", type: "currency" },
    { id: "kgCo2e", name: "Embodied Carbon (kgCO2e)", type: "number" },
    { id: "tCo2e", name: "Embodied Carbon (tCO2e)", type: "number" },
    { id: "lowCarbonTCo2e", name: "Low-Carbon Alt (tCO2e)", type: "number" },
    { id: "savingsPct", name: "Carbon Savings (%)", type: "percent" },
  ];

  const rows = report.elements.map((e) => ({
    uniformatCode: e.uniformatCode,
    elementName: e.elementName,
    csiDivisions: e.csiDivisions,
    totalCost: e.totalCost,
    kgCo2e: e.kgCo2e,
    tCo2e: e.tCo2e,
    lowCarbonTCo2e: e.lowCarbonTCo2e,
    savingsPct: e.savingsPct,
  }));

  return {
    sheetId: sheetId.trim() || "energy-audit-6d",
    keyColumn: "uniformatCode",
    columns,
    rows,
    summary: {
      projectTitle: report.projectTitle,
      totalCost: report.totalCost,
      totalTCo2e: report.totalTCo2e,
      lowCarbonTotalTCo2e: report.lowCarbonTotalTCo2e,
      savedPct: report.savedPct,
      intensityKgPer1k: report.intensityKgPer1k,
    },
  };
}
