import type { SequenceUpsertGridOptions } from "../../ipc/sequenceClient";
import { buildZip } from "../export/zipArchive";
import { rollupAssemblies, type AssemblyRollupRow, type TakeoffAssembly } from "../measure/assemblies";
import { computeBidRollup } from "../measure/bidRollup";
import { buildAiaG703Schedule, type AiaG703Schedule } from "../measure/bidWorkbook5d";
import type { DocCalibration } from "../measure/calibration";
import { computeEmbodiedCarbon6dReport, type EmbodiedCarbon6dReport } from "../measure/embodiedCarbon6d";
import { summarizeFieldProgress } from "../measure/fieldProgress";
import { buildSequenceSovUpsertPayload } from "../measure/sequence5dSync";
import type { Markup } from "../scene/markup";
import type { Space } from "../spaces/spaces";

export interface SetMasterDocInput {
  docId: string;
  docName: string;
  markups: readonly Markup[];
  calibration: DocCalibration | null;
  spaces: readonly Space[];
  supersededPages?: ReadonlySet<number>;
}

export interface SetMasterDisciplineRow {
  docId: string;
  docName: string;
  markupCount: number;
  directCost: number;
  scheduledValue: number;
  tCo2e: number;
}

export interface SetMaster5dResult {
  setName: string;
  generatedAt: string;
  docCount: number;
  markupCount: number;
  supersededSkipped: number;
  schedule: AiaG703Schedule;
  carbon: EmbodiedCarbon6dReport;
  disciplines: SetMasterDisciplineRow[];
  sequenceSovPayload: SequenceUpsertGridOptions;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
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
 * Aggregate takeoffs across every open/linked discipline PDF in a Document Set
 * (honoring per-document calibrations, Typical-Floor multipliers, and Field
 * Progress `%`, while skipping superseded sheets) into a Master 5D AIA G703
 * Schedule + 6D UNIFORMAT II Embodied Carbon report + Sequence upsert payload.
 */
export function buildSetMaster5dRollup(opts: {
  setName: string;
  docs: readonly SetMasterDocInput[];
  assemblies: readonly TakeoffAssembly[];
  regionalFactor?: number;
  retainagePct?: number;
  overheadPct?: number;
  profitPct?: number;
  taxPct?: number;
  lowCarbonAlternate?: boolean;
}): SetMaster5dResult {
  const mergedBomMap = new Map<string, AssemblyRollupRow>();
  const allActiveMarkups: Markup[] = [];
  const allSpaces: Space[] = [];
  const disciplines: SetMasterDisciplineRow[] = [];
  let supersededSkipped = 0;

  const ohPct = opts.overheadPct ?? 10;
  const profPct = opts.profitPct ?? 5;
  const taxPct = opts.taxPct ?? 0;
  const regFactor = opts.regionalFactor ?? 1;

  for (const d of opts.docs) {
    const active: Markup[] = [];
    for (const m of d.markups) {
      if (m.hidden || m.type === "legend") continue;
      if (d.supersededPages?.has(m.page)) {
        supersededSkipped++;
        continue;
      }
      active.push(m);
    }

    const docBom = rollupAssemblies(active, opts.assemblies, d.calibration);
    for (const row of docBom) {
      const k = `${row.assemblyId}::${row.componentId}`;
      const cur = mergedBomMap.get(k);
      if (!cur) {
        mergedBomMap.set(k, {
          ...row,
          markupIds: [...row.markupIds],
          ...(row.perMarkup ? { perMarkup: { ...row.perMarkup } } : {}),
        });
      } else {
        cur.quantity = Number((cur.quantity + row.quantity).toFixed(4));
        cur.totalCost = round2(cur.totalCost + row.totalCost);
        for (const mId of row.markupIds) {
          if (!cur.markupIds.includes(mId)) cur.markupIds.push(mId);
        }
        if (row.perMarkup) {
          cur.perMarkup = { ...(cur.perMarkup ?? {}), ...row.perMarkup };
        }
      }
    }

    const docRollup = computeBidRollup(docBom, active, {
      groupBy: "csi",
      overheadPct: ohPct,
      profitPct: profPct,
      taxPct,
      spaces: d.spaces,
    });
    const docCarbon = computeEmbodiedCarbon6dReport({
      projectTitle: d.docName,
      bom: docBom,
      markups: active,
      lowCarbonAlternate: opts.lowCarbonAlternate,
    });

    disciplines.push({
      docId: d.docId,
      docName: d.docName,
      markupCount: active.length,
      directCost: round2(docRollup.directSubtotal),
      scheduledValue: round2(docRollup.grandTotal * regFactor),
      tCo2e: docCarbon.totalTCo2e,
    });

    allActiveMarkups.push(...active);
    allSpaces.push(...d.spaces);
  }

  const mergedBom = [...mergedBomMap.values()];
  const masterRollup = computeBidRollup(mergedBom, allActiveMarkups, {
    groupBy: "csi",
    overheadPct: ohPct,
    profitPct: profPct,
    taxPct,
    spaces: allSpaces,
  });
  const { progressByKey } = summarizeFieldProgress(allActiveMarkups);
  const schedule = buildAiaG703Schedule(masterRollup, {
    projectTitle: opts.setName,
    regionalFactor: regFactor,
    retainagePct: opts.retainagePct ?? 10,
    progressByKey,
  });
  const carbon = computeEmbodiedCarbon6dReport({
    projectTitle: opts.setName,
    bom: mergedBom,
    markups: allActiveMarkups,
    lowCarbonAlternate: opts.lowCarbonAlternate,
  });
  const sequenceSovPayload = buildSequenceSovUpsertPayload(schedule, allActiveMarkups, {
    sheetId: "set-master-sov-5d",
    docName: opts.docs[0]?.docName ?? opts.setName,
  });

  return {
    setName: opts.setName,
    generatedAt: new Date().toISOString().slice(0, 10),
    docCount: opts.docs.length,
    markupCount: allActiveMarkups.length,
    supersededSkipped,
    schedule,
    carbon,
    disciplines,
    sequenceSovPayload,
  };
}

/**
 * Build a 4-tab formula-driven OOXML `.xlsx` Set-Wide Master 5D/6D Bid Workbook:
 * 1. `AIA G702 Summary`
 * 2. `Master G703 SOV`
 * 3. `Discipline PDF Breakdown`
 * 4. `UNIFORMAT II 6D Carbon`
 */
export function buildSetMaster5dXlsx(master: SetMaster5dResult): Uint8Array {
  const s1: string[] = [
    `<row r="1">${inlineCell("A1", `Set-Wide Master 5D/6D Bid Summary — ${master.setName}`, 1)}</row>`,
    `<row r="2">${inlineCell("A2", "Metric", 1)}${inlineCell("B2", "Value", 1)}</row>`,
    `<row r="3">${inlineCell("A3", "Discipline PDFs Rolled Up")}${numCell("B3", master.docCount)}</row>`,
    `<row r="4">${inlineCell("A4", "Active Takeoff Markups")}${numCell("B4", master.markupCount)}</row>`,
    `<row r="5">${inlineCell("A5", "Superseded Markups Skipped")}${numCell("B5", master.supersededSkipped)}</row>`,
    `<row r="6">${inlineCell("A6", "Total Scheduled Contract Value ($)", 1)}${numCell("B6", master.schedule.totalScheduledValue, 1)}</row>`,
    `<row r="7">${inlineCell("A7", "Total Work Completed ($)")}${numCell("B7", master.schedule.totalWorkCompleted)}</row>`,
    `<row r="8">${inlineCell("A8", "Total Balance to Finish ($)")}${numCell("B8", master.schedule.totalBalanceToFinish)}</row>`,
    `<row r="9">${inlineCell("A9", "Total Embodied Carbon (tCO2e)", 1)}${numCell("B9", master.carbon.totalTCo2e, 1)}</row>`,
  ];

  const s2: string[] = [
    `<row r="1">${inlineCell("A1", "Item", 1)}${inlineCell("B1", "CSI Code", 1)}${inlineCell("C1", "Description", 1)}${inlineCell("D1", "Scheduled Value", 1)}${inlineCell("E1", "% Complete", 1)}${inlineCell("F1", "Work Completed", 1)}${inlineCell("G1", "Balance", 1)}</row>`,
  ];
  let r2 = 2;
  for (const row of master.schedule.rows) {
    s2.push(
      `<row r="${r2}">${inlineCell(`A${r2}`, row.itemNo)}${inlineCell(`B${r2}`, row.csiCode)}${inlineCell(`C${r2}`, row.description)}${numCell(`D${r2}`, row.scheduledValue)}${numCell(`E${r2}`, row.percentComplete)}${numCell(`F${r2}`, row.workCompleted)}${formulaCell(`G${r2}`, `D${r2}-F${r2}`, row.balanceToFinish)}</row>`,
    );
    r2++;
  }
  const last2 = Math.max(2, r2 - 1);
  s2.push(
    `<row r="${r2}">${inlineCell(`A${r2}`, "TOTAL", 1)}${inlineCell(`B${r2}`, "")}${inlineCell(`C${r2}`, "Master SOV Total", 1)}${formulaCell(`D${r2}`, `SUM(D2:D${last2})`, master.schedule.totalScheduledValue, 1)}${inlineCell(`E${r2}`, "")}${formulaCell(`F${r2}`, `SUM(F2:F${last2})`, master.schedule.totalWorkCompleted, 1)}${formulaCell(`G${r2}`, `SUM(G2:G${last2})`, master.schedule.totalBalanceToFinish, 1)}</row>`,
  );

  const s3: string[] = [
    `<row r="1">${inlineCell("A1", "Discipline PDF", 1)}${inlineCell("B1", "Markups", 1)}${inlineCell("C1", "Direct Cost ($)", 1)}${inlineCell("D1", "Scheduled Value ($)", 1)}${inlineCell("E1", "Embodied Carbon (tCO2e)", 1)}</row>`,
  ];
  let r3 = 2;
  for (const d of master.disciplines) {
    s3.push(
      `<row r="${r3}">${inlineCell(`A${r3}`, d.docName)}${numCell(`B${r3}`, d.markupCount)}${numCell(`C${r3}`, d.directCost)}${numCell(`D${r3}`, d.scheduledValue)}${numCell(`E${r3}`, d.tCo2e)}</row>`,
    );
    r3++;
  }
  const last3 = Math.max(2, r3 - 1);
  s3.push(
    `<row r="${r3}">${inlineCell(`A${r3}`, "TOTAL", 1)}${formulaCell(`B${r3}`, `SUM(B2:B${last3})`, master.markupCount, 1)}${formulaCell(`C${r3}`, `SUM(C2:C${last3})`, round2(master.disciplines.reduce((a, b) => a + b.directCost, 0)), 1)}${formulaCell(`D${r3}`, `SUM(D2:D${last3})`, master.schedule.totalScheduledValue, 1)}${formulaCell(`E${r3}`, `SUM(E2:E${last3})`, master.carbon.totalTCo2e, 1)}</row>`,
  );

  const s4: string[] = [
    `<row r="1">${inlineCell("A1", "UNIFORMAT II", 1)}${inlineCell("B1", "Element", 1)}${inlineCell("C1", "5D Cost ($)", 1)}${inlineCell("D1", "Baseline tCO2e", 1)}${inlineCell("E1", "Low-Carbon tCO2e", 1)}</row>`,
  ];
  let r4 = 2;
  for (const e of master.carbon.elements) {
    s4.push(
      `<row r="${r4}">${inlineCell(`A${r4}`, e.uniformatCode)}${inlineCell(`B${r4}`, e.elementName)}${numCell(`C${r4}`, e.totalCost)}${numCell(`D${r4}`, e.tCo2e)}${numCell(`E${r4}`, e.lowCarbonTCo2e)}</row>`,
    );
    r4++;
  }
  const last4 = Math.max(2, r4 - 1);
  s4.push(
    `<row r="${r4}">${inlineCell(`A${r4}`, "TOTAL", 1)}${inlineCell(`B${r4}`, "All Elements", 1)}${formulaCell(`C${r4}`, `SUM(C2:C${last4})`, master.carbon.totalCost, 1)}${formulaCell(`D${r4}`, `SUM(D2:D${last4})`, master.carbon.totalTCo2e, 1)}${formulaCell(`E${r4}`, `SUM(E2:E${last4})`, master.carbon.lowCarbonTotalTCo2e, 1)}</row>`,
  );

  const wrapSheet = (rows: string[]) =>
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${rows.join("")}</sheetData></worksheet>`;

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
    `<sheets>` +
    `<sheet name="AIA G702 Summary" sheetId="1" r:id="rId1"/>` +
    `<sheet name="Master G703 SOV" sheetId="2" r:id="rId2"/>` +
    `<sheet name="Discipline PDF Breakdown" sheetId="3" r:id="rId3"/>` +
    `<sheet name="UNIFORMAT II 6D Carbon" sheetId="4" r:id="rId4"/>` +
    `</sheets></workbook>`;

  const workbookRels =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
    `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>` +
    `<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/>` +
    `<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet3.xml"/>` +
    `<Relationship Id="rId4" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet4.xml"/>` +
    `<Relationship Id="rId5" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>` +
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
    `<Override PartName="/xl/worksheets/sheet3.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>` +
    `<Override PartName="/xl/worksheets/sheet4.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>` +
    `<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>` +
    `</Types>`;

  const enc = new TextEncoder();
  return buildZip([
    { name: "[Content_Types].xml", data: enc.encode(contentTypes) },
    { name: "_rels/.rels", data: enc.encode(rootRels) },
    { name: "xl/workbook.xml", data: enc.encode(workbookXml) },
    { name: "xl/_rels/workbook.xml.rels", data: enc.encode(workbookRels) },
    { name: "xl/styles.xml", data: enc.encode(stylesXml) },
    { name: "xl/worksheets/sheet1.xml", data: enc.encode(wrapSheet(s1)) },
    { name: "xl/worksheets/sheet2.xml", data: enc.encode(wrapSheet(s2)) },
    { name: "xl/worksheets/sheet3.xml", data: enc.encode(wrapSheet(s3)) },
    { name: "xl/worksheets/sheet4.xml", data: enc.encode(wrapSheet(s4)) },
  ]);
}
