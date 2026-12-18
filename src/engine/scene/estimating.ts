/**
 * Takeoff Estimating column presets, overhead/profit/tax markup config,
 * and rollups shared between Custom Columns settings, Markup Summary
 * dialogs, and Spreadsheet (`.xlsx`) exports.
 */

import type { DocCalibration } from "../measure/calibration";
import type { MarkupCustomColumn } from "../settings/schema";
import { evaluateCustomColumn } from "./customColumns";
import type { Markup } from "./markup";

export interface EstimatingOverheadConfig {
  overheadPct: number;
  profitPct: number;
  taxPct: number;
}

export const DEFAULT_ESTIMATING_OVERHEAD: EstimatingOverheadConfig = {
  overheadPct: 0,
  profitPct: 0,
  taxPct: 0,
};

export const ESTIMATING_COL_IDS = {
  unitCost: "est-unit-cost",
  wastePct: "est-waste-pct",
  materialCost: "est-mat-cost",
  laborHrs: "est-labor-hrs",
  laborRate: "est-labor-rate",
  laborCost: "est-labor-cost",
  totalCost: "est-total-cost",
} as const;

export const ESTIMATING_COLUMN_PRESETS: readonly MarkupCustomColumn[] = [
  {
    id: ESTIMATING_COL_IDS.unitCost,
    name: "Unit Cost",
    type: "number",
    currency: "$",
    decimals: 2,
    includeInTotal: false,
  },
  {
    id: ESTIMATING_COL_IDS.wastePct,
    name: "Waste %",
    type: "number",
    unit: "%",
    decimals: 1,
    includeInTotal: false,
  },
  {
    id: ESTIMATING_COL_IDS.materialCost,
    name: "Material Cost",
    type: "formula",
    currency: "$",
    decimals: 2,
    formula: "IF(Volume > 0, Volume, MAX(Area, Length, Count)) * [Unit Cost] * (1 + [Waste %] / 100)",
    includeInTotal: true,
  },
  {
    id: ESTIMATING_COL_IDS.laborHrs,
    name: "Labor Hrs/Unit",
    type: "number",
    unit: "hr",
    decimals: 2,
    includeInTotal: false,
  },
  {
    id: ESTIMATING_COL_IDS.laborRate,
    name: "Labor Rate",
    type: "number",
    currency: "$",
    decimals: 2,
    includeInTotal: false,
  },
  {
    id: ESTIMATING_COL_IDS.laborCost,
    name: "Labor Cost",
    type: "formula",
    currency: "$",
    decimals: 2,
    formula: "IF(Volume > 0, Volume, MAX(Area, Length, Count)) * [Labor Hrs/Unit] * [Labor Rate]",
    includeInTotal: true,
  },
  {
    id: ESTIMATING_COL_IDS.totalCost,
    name: "Total Cost",
    type: "formula",
    currency: "$",
    decimals: 2,
    formula: "[Material Cost] + [Labor Cost]",
    includeInTotal: true,
  },
];

export interface EstimatingSummary {
  materialTotal: number;
  laborTotal: number;
  directTotal: number;
  overheadAmount: number;
  profitAmount: number;
  taxAmount: number;
  grandTotal: number;
}

/** Merge missing estimating preset columns without duplicating existing IDs or names. */
export function mergeEstimatingColumns(existing: readonly MarkupCustomColumn[]): MarkupCustomColumn[] {
  const out = [...existing];
  const existingIds = new Set(existing.map((c) => c.id));
  const existingNames = new Set(existing.map((c) => c.name.trim().toLowerCase()));
  for (const preset of ESTIMATING_COLUMN_PRESETS) {
    if (existingIds.has(preset.id) || existingNames.has(preset.name.trim().toLowerCase())) continue;
    out.push({ ...preset });
  }
  return out;
}

/** Return true when custom columns include any estimating cost column. */
export function hasEstimatingColumns(cols: readonly MarkupCustomColumn[]): boolean {
  const ids = new Set(cols.map((c) => c.id));
  return (
    ids.has(ESTIMATING_COL_IDS.totalCost) ||
    ids.has(ESTIMATING_COL_IDS.materialCost) ||
    ids.has(ESTIMATING_COL_IDS.laborCost)
  );
}

/** Compute document-wide estimating cost rollup and indirect overhead/profit/tax totals. */
export function computeEstimatingRollup(
  markups: readonly Markup[],
  customCols: readonly MarkupCustomColumn[],
  calibration: DocCalibration | null,
  overhead: EstimatingOverheadConfig = DEFAULT_ESTIMATING_OVERHEAD,
): EstimatingSummary {
  const matCol =
    customCols.find((c) => c.id === ESTIMATING_COL_IDS.materialCost) ??
    customCols.find((c) => c.name.trim().toLowerCase() === "material cost");
  const labCol =
    customCols.find((c) => c.id === ESTIMATING_COL_IDS.laborCost) ??
    customCols.find((c) => c.name.trim().toLowerCase() === "labor cost");
  const totCol =
    customCols.find((c) => c.id === ESTIMATING_COL_IDS.totalCost) ??
    customCols.find((c) => c.name.trim().toLowerCase() === "total cost");

  let materialTotal = 0;
  let laborTotal = 0;
  let explicitTotal = 0;

  for (const m of markups) {
    if (matCol) {
      const ev = evaluateCustomColumn(matCol, m, customCols, calibration);
      if (ev.num !== null && Number.isFinite(ev.num)) materialTotal += ev.num;
    }
    if (labCol) {
      const ev = evaluateCustomColumn(labCol, m, customCols, calibration);
      if (ev.num !== null && Number.isFinite(ev.num)) laborTotal += ev.num;
    }
    if (totCol) {
      const ev = evaluateCustomColumn(totCol, m, customCols, calibration);
      if (ev.num !== null && Number.isFinite(ev.num)) explicitTotal += ev.num;
    }
  }

  const directTotal = totCol ? explicitTotal : materialTotal + laborTotal;
  const ovPct = Math.max(0, Number.isFinite(overhead.overheadPct) ? overhead.overheadPct : 0);
  const prPct = Math.max(0, Number.isFinite(overhead.profitPct) ? overhead.profitPct : 0);
  const txPct = Math.max(0, Number.isFinite(overhead.taxPct) ? overhead.taxPct : 0);

  const overheadAmount = directTotal * (ovPct / 100);
  const profitAmount = (directTotal + overheadAmount) * (prPct / 100);
  const taxAmount = materialTotal * (txPct / 100);
  const grandTotal = directTotal + overheadAmount + profitAmount + taxAmount;

  return {
    materialTotal,
    laborTotal,
    directTotal,
    overheadAmount,
    profitAmount,
    taxAmount,
    grandTotal,
  };
}
