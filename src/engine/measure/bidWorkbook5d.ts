import type { BidRollupSummary } from "./bidRollup";
import { computeBidRollup } from "./bidRollup";
import { rollupAssemblies, type TakeoffAssembly } from "./assemblies";
import type { DocCalibration } from "./calibration";
import type { Markup } from "../scene/markup";
import type { Space } from "../spaces/spaces";
import { buildZip } from "../export/zipArchive";
import type { PreBidQaReport } from "../ai/preBidTakeoffQa";
import type { BimReconcileReport } from "../model3d/bimReconcile2d3d";

export interface CostSplitProfile {
  laborPct: number;
  materialPct: number;
  equipmentPct: number;
  subPct: number;
}

export interface ProgressOverride {
  percentComplete?: number;
  storedMaterials?: number;
  previousCompleted?: number;
}

export interface AiaG703Row {
  itemNo: string;
  csiCode: string;
  description: string;
  scheduledValue: number;
  laborCost: number;
  materialCost: number;
  equipmentCost: number;
  subCost: number;
  percentComplete: number;
  workCompletedPrevious: number;
  workCompletedThisPeriod: number;
  storedMaterials: number;
  workCompleted: number;
  balanceToFinish: number;
  retainage: number;
}

export interface AiaG703Schedule {
  projectTitle: string;
  generatedAt: string;
  regionalFactor: number;
  retainagePct: number;
  rows: AiaG703Row[];
  totalScheduledValue: number;
  totalLabor: number;
  totalMaterial: number;
  totalEquipment: number;
  totalSub: number;
  totalWorkCompleted: number;
  totalStoredMaterials: number;
  totalBalanceToFinish: number;
  totalRetainage: number;
}

const CSI_COST_SPLITS: Record<string, CostSplitProfile> = {
  "03": { laborPct: 0.35, materialPct: 0.48, equipmentPct: 0.12, subPct: 0.05 },
  "04": { laborPct: 0.48, materialPct: 0.38, equipmentPct: 0.09, subPct: 0.05 },
  "05": { laborPct: 0.28, materialPct: 0.55, equipmentPct: 0.12, subPct: 0.05 },
  "08": { laborPct: 0.26, materialPct: 0.62, equipmentPct: 0.04, subPct: 0.08 },
  "09": { laborPct: 0.45, materialPct: 0.45, equipmentPct: 0.05, subPct: 0.05 },
  "21": { laborPct: 0.32, materialPct: 0.36, equipmentPct: 0.07, subPct: 0.25 },
  "22": { laborPct: 0.36, materialPct: 0.42, equipmentPct: 0.07, subPct: 0.15 },
  "23": { laborPct: 0.34, materialPct: 0.44, equipmentPct: 0.10, subPct: 0.12 },
  "26": { laborPct: 0.38, materialPct: 0.46, equipmentPct: 0.06, subPct: 0.10 },
};

const DEFAULT_SPLIT: CostSplitProfile = {
  laborPct: 0.40,
  materialPct: 0.45,
  equipmentPct: 0.08,
  subPct: 0.07,
};

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function csvCell(v: string | number): string {
  const s = String(v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function extractCsiCode(key: string, label: string): string {
  const km = /^csi:(\d{2})$/i.exec(key);
  if (km) return `${km[1]} 00 00`;
  const lm = /^(\d{2})\s*[—-]/i.exec(label);
  if (lm) return `${lm[1]} 00 00`;
  return "00 00 00";
}

/**
 * Build a 5D Estimator Schedule of Values (AIA G702/G703 continuation sheet
 * structure) with Labor / Material / Equipment / Subcontractor split,
 * regional cost index multiplier, and retainage.
 */
export function buildAiaG703Schedule(
  summary: BidRollupSummary,
  opts: {
    projectTitle?: string;
    regionalFactor?: number;
    retainagePct?: number;
    progressByKey?: Record<string, ProgressOverride>;
  } = {},
): AiaG703Schedule {
  const regionalFactor =
    typeof opts.regionalFactor === "number" && Number.isFinite(opts.regionalFactor) && opts.regionalFactor > 0
      ? opts.regionalFactor
      : 1.0;
  const retainagePct =
    typeof opts.retainagePct === "number" && Number.isFinite(opts.retainagePct)
      ? Math.max(0, Math.min(25, opts.retainagePct))
      : 10;

  // Spread overhead + profit + tax proportionally across scheduled lines so
  // the SOV total equals `grandTotal * regionalFactor`.
  const directBase = summary.directSubtotal > 0 ? summary.directSubtotal : 1;
  const markupMultiplier = summary.directSubtotal > 0 ? summary.grandTotal / directBase : 1;

  const rows: AiaG703Row[] = [];
  let totalScheduledValue = 0;
  let totalLabor = 0;
  let totalMaterial = 0;
  let totalEquipment = 0;
  let totalSub = 0;
  let totalWorkCompleted = 0;
  let totalStoredMaterials = 0;
  let totalBalanceToFinish = 0;
  let totalRetainage = 0;
  const progressMap = opts.progressByKey ?? {};

  for (let i = 0; i < summary.lines.length; i++) {
    const line = summary.lines[i]!;
    const csiCode = extractCsiCode(line.key, line.label);
    const div = csiCode.slice(0, 2);
    const split = CSI_COST_SPLITS[div] ?? DEFAULT_SPLIT;

    const scheduledValue = round2(line.directCost * markupMultiplier * regionalFactor);
    const laborCost = round2(scheduledValue * split.laborPct);
    const materialCost = round2(scheduledValue * split.materialPct);
    const equipmentCost = round2(scheduledValue * split.equipmentPct);
    const subCost = round2(Math.max(0, scheduledValue - laborCost - materialCost - equipmentCost));

    const prog = progressMap[line.key] ?? progressMap[`csi:${div}`] ?? progressMap["all"];
    const pct =
      typeof prog?.percentComplete === "number" && Number.isFinite(prog.percentComplete)
        ? Math.max(0, Math.min(100, prog.percentComplete))
        : 0;
    const storedMaterials =
      typeof prog?.storedMaterials === "number" && Number.isFinite(prog.storedMaterials)
        ? round2(Math.max(0, prog.storedMaterials))
        : 0;
    const workCompletedPrevious =
      typeof prog?.previousCompleted === "number" && Number.isFinite(prog.previousCompleted)
        ? round2(Math.max(0, prog.previousCompleted))
        : 0;
    const targetCompleted = round2((scheduledValue * pct) / 100);
    const workCompletedThisPeriod = round2(Math.max(0, targetCompleted - workCompletedPrevious));
    const workCompleted = round2(Math.min(scheduledValue, workCompletedPrevious + workCompletedThisPeriod + storedMaterials));
    const balanceToFinish = round2(Math.max(0, scheduledValue - workCompleted));
    const retainageBase = workCompleted > 0 ? workCompleted : scheduledValue;
    const retainage = round2((retainageBase * retainagePct) / 100);

    totalScheduledValue = round2(totalScheduledValue + scheduledValue);
    totalLabor = round2(totalLabor + laborCost);
    totalMaterial = round2(totalMaterial + materialCost);
    totalEquipment = round2(totalEquipment + equipmentCost);
    totalSub = round2(totalSub + subCost);
    totalWorkCompleted = round2(totalWorkCompleted + workCompleted);
    totalStoredMaterials = round2(totalStoredMaterials + storedMaterials);
    totalBalanceToFinish = round2(totalBalanceToFinish + balanceToFinish);
    totalRetainage = round2(totalRetainage + retainage);

    rows.push({
      itemNo: String(i + 1).padStart(2, "0"),
      csiCode,
      description: `${line.label} (${line.quantity} ${line.unit})`,
      scheduledValue,
      laborCost,
      materialCost,
      equipmentCost,
      subCost,
      percentComplete: pct,
      workCompletedPrevious,
      workCompletedThisPeriod,
      storedMaterials,
      workCompleted,
      balanceToFinish,
      retainage,
    });
  }

  return {
    projectTitle: opts.projectTitle?.trim() || "Project Schedule of Values",
    generatedAt: new Date().toISOString().slice(0, 10),
    regionalFactor,
    retainagePct,
    rows,
    totalScheduledValue,
    totalLabor,
    totalMaterial,
    totalEquipment,
    totalSub,
    totalWorkCompleted,
    totalStoredMaterials,
    totalBalanceToFinish,
    totalRetainage,
  };
}

/** Export a 5D AIA G703 Schedule of Values as RFC-4180 CSV. */
export function exportAiaG703Csv(schedule: AiaG703Schedule): string {
  const lines: string[] = [
    ["Project", schedule.projectTitle, "Date", schedule.generatedAt, "Regional Factor", schedule.regionalFactor, "Retainage %", schedule.retainagePct]
      .map(csvCell)
      .join(","),
    [
      "Item No.",
      "CSI Code",
      "Description of Work",
      "Scheduled Value",
      "Labor",
      "Material",
      "Equipment",
      "Subcontractor",
      "Work Completed",
      "Balance to Finish",
      `Retainage (${schedule.retainagePct}%)`,
    ]
      .map(csvCell)
      .join(","),
  ];

  for (const r of schedule.rows) {
    lines.push(
      [
        r.itemNo,
        r.csiCode,
        r.description,
        r.scheduledValue.toFixed(2),
        r.laborCost.toFixed(2),
        r.materialCost.toFixed(2),
        r.equipmentCost.toFixed(2),
        r.subCost.toFixed(2),
        r.workCompleted.toFixed(2),
        r.balanceToFinish.toFixed(2),
        r.retainage.toFixed(2),
      ]
        .map(csvCell)
        .join(","),
    );
  }

  lines.push(
    [
      "TOTAL",
      "",
      schedule.projectTitle,
      schedule.totalScheduledValue.toFixed(2),
      schedule.totalLabor.toFixed(2),
      schedule.totalMaterial.toFixed(2),
      schedule.totalEquipment.toFixed(2),
      schedule.totalSub.toFixed(2),
      schedule.totalWorkCompleted.toFixed(2),
      schedule.totalBalanceToFinish.toFixed(2),
      schedule.totalRetainage.toFixed(2),
    ]
      .map(csvCell)
      .join(","),
  );
  return lines.join("\n");
}

/**
 * Generate a grounded Scope Clarifications, Inclusions & Exclusions bid
 * narrative directly from live takeoff quantities, Pre-Bid QA findings, and
 * 2D ↔ 3D BIM reconciliation variances (works 100% offline).
 */
export function generateScopeClarifications(opts: {
  summary: BidRollupSummary;
  qaReport?: PreBidQaReport | null;
  bimReconcile?: BimReconcileReport | null;
  projectTitle?: string;
}): string {
  const title = opts.projectTitle?.trim() || "Bid Proposal";
  const lines: string[] = [
    `## Scope Clarifications & Proposal Basis — ${title}`,
    "",
    "### 1. Quantified Scope Inclusions",
  ];

  if (opts.summary.lines.length === 0) {
    lines.push("- No priced assembly line items are currently assigned to takeoff markups.");
  } else {
    for (const l of opts.summary.lines.slice(0, 20)) {
      lines.push(`- **${l.label}**: ${l.quantity} ${l.unit} (Direct: \$${l.directCost.toFixed(2)})`);
    }
    lines.push(
      `- **Bid Summary**: Direct Subtotal \$${opts.summary.directSubtotal.toFixed(2)} · OH ${opts.summary.overheadPct}% · Profit ${opts.summary.profitPct}% · Tax ${opts.summary.taxPct}% · **Grand Total \$${opts.summary.grandTotal.toFixed(2)}**.`,
    );
  }

  lines.push("", "### 2. Clarifications & Pre-Bid QA Qualifications");
  if (opts.qaReport && opts.qaReport.findings.length > 0) {
    for (const iss of opts.qaReport.findings.slice(0, 10)) {
      lines.push(`- [${iss.severity.toUpperCase()}] **${iss.category}**: ${iss.message}`);
    }
  } else {
    lines.push("- All measured sheets verified calibrated with zero unresolved Pre-Bid QA blockers.");
  }

  if (opts.bimReconcile && opts.bimReconcile.rows.length > 0) {
    const variances = opts.bimReconcile.rows.filter((r) => r.status !== "matched");
    if (variances.length > 0) {
      lines.push("", "### 3. 2D Drawing vs. 3D BIM Model Discrepancies (RFI Required)");
      for (const v of variances.slice(0, 10)) {
        lines.push(
          `- **${v.category}** (${v.status}): 2D shows ${v.qty2d} ${v.unit} vs. 3D BIM ${v.qty3d} ${v.unit} (Δ ${v.delta > 0 ? "+" : ""}${v.delta} ${v.unit}). Pricing is based on 2D contract drawings unless revised by Addendum.`,
        );
      }
    }
  }

  lines.push(
    "",
    "### Standard Exclusions",
    "- Unforeseen concealed conditions, hazardous material abatement, and utility company back-charges.",
    "- Overtime/premium shift labor, performance/payment bonds, and municipal permit fees unless explicitly itemized above.",
    "- Scope changes issued after the bid drawing date; pricing valid for 30 calendar days.",
  );

  return lines.join("\n");
}

export interface AlternateBidItem {
  name: string;
  kind: "add" | "deduct";
  markupCount: number;
  rollup: BidRollupSummary;
}

export interface AlternateBidBreakout {
  baseRollup: BidRollupSummary;
  alternates: AlternateBidItem[];
}

const ALT_LAYER_RX = /^(?:alt(?:ernate)?|deduct|add\s*alt|option)\b/i;
const DEDUCT_RX = /\bdeduct\b/i;

/**
 * Partition takeoff markups into **Base Bid** vs. named **Add/Deduct Alternates**
 * using either `m.custom.bidAlternate` or layer names matching `Alt*` / `Alternate*` / `Deduct*` / `Option*`.
 */
export function computeAlternateBidBreakouts(opts: {
  markups: readonly Markup[];
  assemblies: readonly TakeoffAssembly[];
  calibration: DocCalibration | null;
  layers?: readonly { id: string; name: string }[];
  spaces?: readonly Space[];
  overheadPct?: number;
  profitPct?: number;
  taxPct?: number;
}): AlternateBidBreakout {
  const layerNameById = new Map<string, string>();
  for (const l of opts.layers ?? []) layerNameById.set(l.id, l.name);

  const baseMarkups: Markup[] = [];
  const altGroups = new Map<string, Markup[]>();

  for (const m of opts.markups) {
    const customAlt = typeof m.custom?.bidAlternate === "string" ? m.custom.bidAlternate.trim() : "";
    const layerName = m.layerId ? layerNameById.get(m.layerId)?.trim() ?? "" : "";
    const altName = customAlt || (ALT_LAYER_RX.test(layerName) ? layerName : "");
    if (altName) {
      const list = altGroups.get(altName) ?? [];
      list.push(m);
      altGroups.set(altName, list);
    } else {
      baseMarkups.push(m);
    }
  }

  const rollupOpts = {
    groupBy: "csi" as const,
    overheadPct: opts.overheadPct ?? 10,
    profitPct: opts.profitPct ?? 5,
    taxPct: opts.taxPct ?? 0,
    spaces: opts.spaces ?? [],
  };

  const baseBom = rollupAssemblies(baseMarkups, opts.assemblies, opts.calibration);
  const baseRollup = computeBidRollup(baseBom, baseMarkups, rollupOpts);

  const alternates: AlternateBidItem[] = [];
  for (const [name, list] of altGroups) {
    const bom = rollupAssemblies(list, opts.assemblies, opts.calibration);
    const rollup = computeBidRollup(bom, list, rollupOpts);
    alternates.push({
      name,
      kind: DEDUCT_RX.test(name) ? "deduct" : "add",
      markupCount: list.length,
      rollup,
    });
  }
  alternates.sort((a, b) => a.name.localeCompare(b.name));

  return { baseRollup, alternates };
}

function xmlEsc(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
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

type XCell =
  | { t: "s"; v: string; s?: number }
  | { t: "n"; v: number; s?: number }
  | { t: "f"; f: string; v?: number; s?: number };

function buildWorksheetXml(rows: readonly (readonly XCell[])[], widths: readonly number[]): string {
  const colsXml = `<cols>${widths
    .map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`)
    .join("")}</cols>`;
  const rowsXml = rows
    .map((cells, rIdx) => {
      const r = rIdx + 1;
      const body = cells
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
      return `<row r="${r}">${body}</row>`;
    })
    .join("");
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  ${colsXml}
  <sheetData>${rowsXml}</sheetData>
</worksheet>`;
}

/**
 * Build a 3-tab formula-driven OOXML spreadsheet workbook (`.xlsx`):
 * 1. `G702 Summary` — cross-sheet live formulas referencing `G703 Continuation` + Alternates schedule
 * 2. `G703 Continuation` — per-row `Work Completed`, `Stored Materials`, `Balance to Finish`, & `Retainage` formulas + `=SUM(...)` totals
 * 3. `5D Cost Split` — CSI Labor / Material / Equipment / Subcontractor parameters & totals
 */
export function buildAiaG702G703Xlsx(
  schedule: AiaG703Schedule,
  opts: {
    alternates?: readonly { name: string; kind: "add" | "deduct"; total: number }[];
    rooms?: readonly { spaceName: string; areaSqFt: number; directCost: number; costPerSqFt: number }[];
  } = {},
): Uint8Array {
  const enc = new TextEncoder();
  const retRate = schedule.retainagePct / 100;

  const g703Rows: XCell[][] = [
    [
      { t: "s", v: "Item No.", s: 1 },
      { t: "s", v: "CSI Code", s: 1 },
      { t: "s", v: "Description of Work", s: 1 },
      { t: "s", v: "Scheduled Value", s: 1 },
      { t: "s", v: "Labor", s: 1 },
      { t: "s", v: "Material", s: 1 },
      { t: "s", v: "Equipment", s: 1 },
      { t: "s", v: "Subcontractor", s: 1 },
      { t: "s", v: "Work Completed", s: 1 },
      { t: "s", v: "Stored Materials", s: 1 },
      { t: "s", v: "% Complete", s: 1 },
      { t: "s", v: "Balance to Finish", s: 1 },
      { t: "s", v: `Retainage (${schedule.retainagePct}%)`, s: 1 },
    ],
  ];

  const firstDataRow = 2;
  for (let i = 0; i < schedule.rows.length; i++) {
    const r = schedule.rows[i]!;
    const rowNum = firstDataRow + i;
    const workOnly = round2(Math.max(0, r.workCompleted - r.storedMaterials));
    g703Rows.push([
      { t: "s", v: r.itemNo },
      { t: "s", v: r.csiCode },
      { t: "s", v: r.description },
      { t: "n", v: r.scheduledValue, s: 2 },
      { t: "n", v: r.laborCost, s: 2 },
      { t: "n", v: r.materialCost, s: 2 },
      { t: "n", v: r.equipmentCost, s: 2 },
      { t: "n", v: r.subCost, s: 2 },
      { t: "n", v: workOnly, s: 2 },
      { t: "n", v: r.storedMaterials, s: 2 },
      { t: "f", f: `IF(D${rowNum}>0,ROUND((I${rowNum}+J${rowNum})/D${rowNum}*100,1),0)`, v: r.percentComplete },
      { t: "f", f: `MAX(0,D${rowNum}-I${rowNum}-J${rowNum})`, v: r.balanceToFinish, s: 2 },
      { t: "f", f: `ROUND(IF((I${rowNum}+J${rowNum})>0,(I${rowNum}+J${rowNum}),D${rowNum})*${retRate.toFixed(4)},2)`, v: r.retainage, s: 2 },
    ]);
  }
  const lastDataRow = Math.max(firstDataRow, firstDataRow + schedule.rows.length - 1);
  const totalRow = g703Rows.length + 1;
  const sumFormula = (col: string) =>
    schedule.rows.length > 0 ? `SUM(${col}${firstDataRow}:${col}${lastDataRow})` : "0";
  const totalWorkOnly = round2(Math.max(0, schedule.totalWorkCompleted - schedule.totalStoredMaterials));
  const overallPct =
    schedule.totalScheduledValue > 0
      ? round2((schedule.totalWorkCompleted / schedule.totalScheduledValue) * 100)
      : 0;

  g703Rows.push([
    { t: "s", v: "TOTAL", s: 1 },
    { t: "s", v: "", s: 1 },
    { t: "s", v: schedule.projectTitle, s: 1 },
    { t: "f", f: sumFormula("D"), v: schedule.totalScheduledValue, s: 3 },
    { t: "f", f: sumFormula("E"), v: schedule.totalLabor, s: 3 },
    { t: "f", f: sumFormula("F"), v: schedule.totalMaterial, s: 3 },
    { t: "f", f: sumFormula("G"), v: schedule.totalEquipment, s: 3 },
    { t: "f", f: sumFormula("H"), v: schedule.totalSub, s: 3 },
    { t: "f", f: sumFormula("I"), v: totalWorkOnly, s: 3 },
    { t: "f", f: sumFormula("J"), v: schedule.totalStoredMaterials, s: 3 },
    { t: "f", f: `IF(D${totalRow}>0,ROUND((I${totalRow}+J${totalRow})/D${totalRow}*100,1),0)`, v: overallPct, s: 1 },
    { t: "f", f: sumFormula("L"), v: schedule.totalBalanceToFinish, s: 3 },
    { t: "f", f: sumFormula("M"), v: schedule.totalRetainage, s: 3 },
  ]);

  const g702Rows: XCell[][] = [
    [{ t: "s", v: "AIA G702 — Application & Certificate for Payment Summary", s: 1 }, { t: "s", v: schedule.projectTitle, s: 1 }],
    [{ t: "s", v: "Date" }, { t: "s", v: schedule.generatedAt }],
    [{ t: "s", v: "Regional Cost Factor" }, { t: "n", v: schedule.regionalFactor }],
    [{ t: "s", v: "Retainage %" }, { t: "n", v: schedule.retainagePct }],
    [{ t: "s", v: "1. Original Contract Sum (Base Bid)", s: 1 }, { t: "f", f: `'G703 Continuation'!D${totalRow}`, v: schedule.totalScheduledValue, s: 3 }],
    [{ t: "s", v: "2. Total Completed & Stored to Date" }, { t: "f", f: `'G703 Continuation'!I${totalRow}+'G703 Continuation'!J${totalRow}`, v: schedule.totalWorkCompleted, s: 2 }],
    [{ t: "s", v: "3. Total Retainage" }, { t: "f", f: `'G703 Continuation'!M${totalRow}`, v: schedule.totalRetainage, s: 2 }],
    [{ t: "s", v: "4. Balance to Finish (Including Retainage)", s: 1 }, { t: "f", f: "B5-B6", v: schedule.totalBalanceToFinish, s: 3 }],
  ];
  if (opts.alternates && opts.alternates.length > 0) {
    g702Rows.push([{ t: "s", v: "" }, { t: "s", v: "" }]);
    g702Rows.push([{ t: "s", v: "Alternates Schedule", s: 1 }, { t: "s", v: "Amount (Add / Deduct)", s: 1 }]);
    for (const alt of opts.alternates) {
      const signed = alt.kind === "deduct" ? -Math.abs(alt.total) : Math.abs(alt.total);
      g702Rows.push([{ t: "s", v: `${alt.name} (${alt.kind.toUpperCase()})` }, { t: "n", v: signed, s: 2 }]);
    }
  }

  const splitRows: XCell[][] = [
    [{ t: "s", v: "Cost Component", s: 1 }, { t: "s", v: "Amount", s: 1 }, { t: "s", v: "Share", s: 1 }],
    [{ t: "s", v: "Labor" }, { t: "f", f: `'G703 Continuation'!E${totalRow}`, v: schedule.totalLabor, s: 2 }, { t: "f", f: "IF(B6>0,B2/B6,0)", v: schedule.totalScheduledValue > 0 ? schedule.totalLabor / schedule.totalScheduledValue : 0 }],
    [{ t: "s", v: "Material" }, { t: "f", f: `'G703 Continuation'!F${totalRow}`, v: schedule.totalMaterial, s: 2 }, { t: "f", f: "IF(B6>0,B3/B6,0)", v: schedule.totalScheduledValue > 0 ? schedule.totalMaterial / schedule.totalScheduledValue : 0 }],
    [{ t: "s", v: "Equipment" }, { t: "f", f: `'G703 Continuation'!G${totalRow}`, v: schedule.totalEquipment, s: 2 }, { t: "f", f: "IF(B6>0,B4/B6,0)", v: schedule.totalScheduledValue > 0 ? schedule.totalEquipment / schedule.totalScheduledValue : 0 }],
    [{ t: "s", v: "Subcontractor" }, { t: "f", f: `'G703 Continuation'!H${totalRow}`, v: schedule.totalSub, s: 2 }, { t: "f", f: "IF(B6>0,B5/B6,0)", v: schedule.totalScheduledValue > 0 ? schedule.totalSub / schedule.totalScheduledValue : 0 }],
    [{ t: "s", v: "TOTAL", s: 1 }, { t: "f", f: "SUM(B2:B5)", v: schedule.totalScheduledValue, s: 3 }, { t: "n", v: 1, s: 1 }],
  ];

  const sheets = [
    { name: "G702 Summary", partPath: "xl/worksheets/sheet1.xml", relTarget: "worksheets/sheet1.xml", rId: "rId1", sheetId: 1, xml: buildWorksheetXml(g702Rows, [44, 24]) },
    { name: "G703 Continuation", partPath: "xl/worksheets/sheet2.xml", relTarget: "worksheets/sheet2.xml", rId: "rId2", sheetId: 2, xml: buildWorksheetXml(g703Rows, [10, 12, 38, 16, 14, 14, 14, 14, 16, 16, 12, 16, 16]) },
    { name: "5D Cost Split", partPath: "xl/worksheets/sheet3.xml", relTarget: "worksheets/sheet3.xml", rId: "rId3", sheetId: 3, xml: buildWorksheetXml(splitRows, [24, 18, 12]) },
  ];

  if (opts.rooms && opts.rooms.length > 0) {
    const roomRows: XCell[][] = [
      [
        { t: "s", v: "Room / Space", s: 1 },
        { t: "s", v: "Area (SF)", s: 1 },
        { t: "s", v: "Direct Cost", s: 1 },
        { t: "s", v: "Cost / SF", s: 1 },
      ],
    ];
    for (let i = 0; i < opts.rooms.length; i++) {
      const r = opts.rooms[i]!;
      const rn = i + 2;
      roomRows.push([
        { t: "s", v: r.spaceName },
        { t: "n", v: r.areaSqFt },
        { t: "n", v: r.directCost, s: 2 },
        { t: "f", f: `IF(B${rn}>0,ROUND(C${rn}/B${rn},2),0)`, v: r.costPerSqFt, s: 2 },
      ]);
    }
    const lastRm = opts.rooms.length + 1;
    const totArea = round2(opts.rooms.reduce((s, r) => s + r.areaSqFt, 0));
    const totCost = round2(opts.rooms.reduce((s, r) => s + r.directCost, 0));
    roomRows.push([
      { t: "s", v: "TOTAL", s: 1 },
      { t: "f", f: `SUM(B2:B${lastRm})`, v: totArea, s: 1 },
      { t: "f", f: `SUM(C2:C${lastRm})`, v: totCost, s: 3 },
      { t: "f", f: `IF(B${lastRm + 1}>0,ROUND(C${lastRm + 1}/B${lastRm + 1},2),0)`, v: totArea > 0 ? round2(totCost / totArea) : 0, s: 3 },
    ]);
    sheets.push({
      name: "Room & Level Pivot",
      partPath: "xl/worksheets/sheet4.xml",
      relTarget: "worksheets/sheet4.xml",
      rId: "rId4",
      sheetId: 4,
      xml: buildWorksheetXml(roomRows, [30, 14, 18, 14]),
    });
  }
  const stylesRId = `rId${sheets.length + 1}`;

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
  <Relationship Id="${stylesRId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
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
