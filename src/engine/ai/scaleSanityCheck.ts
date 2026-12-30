import type { ScaleCalibration } from "../measure/calibration";
import { convertLength, type RealUnit } from "../measure/units";

export interface DeclaredScaleNotation {
  raw: string;
  kind: "arch_imperial" | "eng_imperial" | "metric_ratio" | "nts";
  /** Expected real-world units per PDF point (72 pt/in), when numeric. */
  unitsPerPt?: number;
  unit?: RealUnit;
}

export type ScaleSanityStatus =
  | "ok"
  | "uncalibrated"
  | "mismatch"
  | "nts"
  | "multi_scale"
  | "no_notation";

export interface ScaleSanityResult {
  status: ScaleSanityStatus;
  declared: DeclaredScaleNotation[];
  expectedUnitsPerPt?: number;
  calibratedUnitsPerPt?: number;
  ratioErrorPct?: number;
  message: string;
}

const PT_PER_IN = 72;

// Imperial architectural: e.g. `1/4" = 1'-0"`, `3/16" = 1'-0"`, `1-1/2" = 1'-0"`, `1" = 1'-0"`
const ARCH_SCALE_RX =
  /\b(?:(\d+)\s*-\s*)?(\d+)\s*(?:\/\s*(\d+))?\s*(?:"|in\.?)\s*=\s*(\d+(?:\.\d+)?)\s*(?:'|ft\.?)(?:\s*-?\s*(\d+(?:\.\d+)?)\s*(?:"|in\.?)?)?/gi;

// Imperial engineering: e.g. `1" = 20'`, `1" = 100'`
const RATIO_SCALE_RX = /\b1\s*:\s*(\d{1,5})\b/g;
const NTS_RX = /\bN\.?\s*T\.?\s*S\.?\b|NOT\s+TO\s+SCALE/i;

function dedupeNotations(list: DeclaredScaleNotation[]): DeclaredScaleNotation[] {
  const seen = new Set<string>();
  const out: DeclaredScaleNotation[] = [];
  for (const n of list) {
    const key = n.kind === "nts" ? "nts" : `${n.kind}:${n.unit}:${n.unitsPerPt?.toFixed(6)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(n);
  }
  return out;
}

/**
 * Parse standard AEC scale notations from a sheet's extracted text.
 * Supports imperial architectural (`1/4" = 1'-0"`), engineering (`1" = 20'`),
 * metric ratios (`1:100`), and `N.T.S.`.
 */
export function parseDeclaredScaleNotation(text: string): DeclaredScaleNotation[] {
  const found: DeclaredScaleNotation[] = [];
  if (!text.trim()) return found;

  ARCH_SCALE_RX.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = ARCH_SCALE_RX.exec(text)) !== null) {
    const whole = m[1] ? Number.parseFloat(m[1]) : 0;
    const num = Number.parseFloat(m[2]!);
    const den = m[3] ? Number.parseFloat(m[3]) : 1;
    const ft = Number.parseFloat(m[4]!);
    const inches = m[5] ? Number.parseFloat(m[5]) : 0;
    if (!Number.isFinite(num) || !Number.isFinite(den) || den <= 0 || !Number.isFinite(ft)) continue;
    const paperIn = whole + num / den;
    const realFt = ft + inches / 12;
    if (paperIn <= 0 || realFt <= 0) continue;
    // `paperIn` inches on paper = `paperIn * 72` PDF points = `realFt` feet
    const ftPerPt = realFt / (paperIn * PT_PER_IN);
    const kind = !m[3] && !m[1] && realFt >= 10 && inches === 0 ? "eng_imperial" : "arch_imperial";
    found.push({
      raw: m[0].trim(),
      kind,
      unitsPerPt: ftPerPt,
      unit: "foot",
    });
  }

  RATIO_SCALE_RX.lastIndex = 0;
  while ((m = RATIO_SCALE_RX.exec(text)) !== null) {
    const denom = Number.parseFloat(m[1]!);
    if (!Number.isFinite(denom) || denom <= 0) continue;
    // Ignore clock/time-like strings such as 1:30 when denom < 5 unless obviously scale
    if (denom < 5) continue;
    // 1 PDF pt = 1/72 in = 0.0254/72 m = 25.4/72 mm -> at 1:denom, real m/pt = denom * 0.0254 / 72
    const mPerPt = (denom * 0.0254) / PT_PER_IN;
    found.push({
      raw: m[0].trim(),
      kind: "metric_ratio",
      unitsPerPt: mPerPt,
      unit: "meter",
    });
  }

  if (found.length === 0 && NTS_RX.test(text)) {
    found.push({ raw: "N.T.S.", kind: "nts" });
  }

  return dedupeNotations(found);
}

/**
 * Compare declared scale notation(s) on a sheet against its active calibration.
 * Uses a 5% tolerance to account for minor scan stretch or rounding.
 */
export function compareDeclaredToCalibration(
  declared: readonly DeclaredScaleNotation[],
  calibration: ScaleCalibration | null | undefined,
  tolerancePct = 5,
): ScaleSanityResult {
  if (declared.length === 0) {
    if (!calibration) {
      return {
        status: "uncalibrated",
        declared: [],
        message: "No scale notation detected and the sheet is not calibrated. Calibrate before takeoff.",
      };
    }
    return {
      status: "no_notation",
      declared: [],
      calibratedUnitsPerPt: calibration.scaleX,
      message: "No standard scale notation found on sheet; using active calibration.",
    };
  }

  const numeric = declared.filter((d) => d.kind !== "nts" && d.unitsPerPt && d.unit);
  if (numeric.length === 0) {
    return {
      status: "nts",
      declared: [...declared],
      ...(calibration ? { calibratedUnitsPerPt: calibration.scaleX } : {}),
      message: "Sheet is marked N.T.S. (Not to Scale) — do not rely on scaled measurements.",
    };
  }

  if (!calibration) {
    return {
      status: "uncalibrated",
      declared: [...numeric],
      expectedUnitsPerPt: numeric[0]!.unitsPerPt,
      message: `Sheet declares ${numeric[0]!.raw}, but no calibration is set. Set scale before takeoff.`,
    };
  }

  // Compare calibration against each declared scale (sheets often have a main view + detail).
  const checks = numeric.map((d) => {
    const calInDeclaredUnit = convertLength(calibration.scaleX, calibration.unit, d.unit!);
    const errPct = Math.abs(calInDeclaredUnit - d.unitsPerPt!) / d.unitsPerPt! * 100;
    return { declared: d, calInDeclaredUnit, errPct };
  });
  checks.sort((a, b) => a.errPct - b.errPct);
  const best = checks[0]!;

  if (best.errPct <= tolerancePct) {
    if (numeric.length > 1) {
      return {
        status: "multi_scale",
        declared: [...numeric],
        expectedUnitsPerPt: best.declared.unitsPerPt,
        calibratedUnitsPerPt: best.calInDeclaredUnit,
        ratioErrorPct: best.errPct,
        message: `Active calibration matches ${best.declared.raw} (${numeric.length} scales detected on sheet — use region Viewports for insets).`,
      };
    }
    return {
      status: "ok",
      declared: [...numeric],
      expectedUnitsPerPt: best.declared.unitsPerPt,
      calibratedUnitsPerPt: best.calInDeclaredUnit,
      ratioErrorPct: best.errPct,
      message: `Calibration matches declared scale ${best.declared.raw}.`,
    };
  }

  return {
    status: "mismatch",
    declared: [...numeric],
    expectedUnitsPerPt: best.declared.unitsPerPt,
    calibratedUnitsPerPt: best.calInDeclaredUnit,
    ratioErrorPct: best.errPct,
    message: `Scale mismatch: sheet declares ${best.declared.raw}, but active calibration differs by ${best.errPct.toFixed(1)}%. Verify before takeoff.`,
  };
}

export interface SheetScaleAuditInput {
  docId: string;
  page: number;
  sheetLabel: string;
  text: string;
  calibration: ScaleCalibration | null | undefined;
}

export interface SheetScaleAuditRow {
  docId: string;
  page: number;
  sheetLabel: string;
  result: ScaleSanityResult;
  applicableScale: DeclaredScaleNotation | null;
}

export interface SheetScaleAuditSummary {
  rows: SheetScaleAuditRow[];
  okCount: number;
  actionableCount: number;
  uncalibratedNoScaleCount: number;
  ntsCount: number;
  multiScaleCount: number;
}

/**
 * Audit scale declarations vs. active calibration across multiple sheets.
 * Produces actionable 1-click scale recommendations for uncalibrated or
 * mismatched sheets carrying a numeric scale notation.
 */
export function auditSheetScales(
  sheets: readonly SheetScaleAuditInput[],
  tolerancePct = 5,
): SheetScaleAuditSummary {
  const rows: SheetScaleAuditRow[] = [];
  let okCount = 0;
  let actionableCount = 0;
  let uncalibratedNoScaleCount = 0;
  let ntsCount = 0;
  let multiScaleCount = 0;

  for (const s of sheets) {
    const declared = parseDeclaredScaleNotation(s.text);
    const result = compareDeclaredToCalibration(declared, s.calibration, tolerancePct);
    const firstNumeric =
      declared.find((d) => d.kind !== "nts" && typeof d.unitsPerPt === "number" && d.unitsPerPt > 0 && d.unit) ?? null;
    const actionable =
      (result.status === "uncalibrated" || result.status === "mismatch") && firstNumeric !== null;
    if (actionable) actionableCount++;
    if (result.status === "ok" || result.status === "no_notation") okCount++;
    else if (result.status === "uncalibrated" && !firstNumeric) uncalibratedNoScaleCount++;
    else if (result.status === "nts") ntsCount++;
    else if (result.status === "multi_scale") multiScaleCount++;

    rows.push({
      docId: s.docId,
      page: s.page,
      sheetLabel: s.sheetLabel,
      result,
      applicableScale: actionable ? firstNumeric : null,
    });
  }

  return {
    rows,
    okCount,
    actionableCount,
    uncalibratedNoScaleCount,
    ntsCount,
    multiScaleCount,
  };
}

/** Render a set-wide scale audit as a compact GFM Markdown table. */
export function formatScaleAuditMarkdown(summary: SheetScaleAuditSummary): string {
  const lines = [
    `### Set-Wide Scale Audit`,
    `**Summary:** ${summary.rows.length} sheet${summary.rows.length === 1 ? "" : "s"} · ${summary.okCount} ok · ${summary.actionableCount} fixable · ${summary.uncalibratedNoScaleCount} missing notation · ${summary.ntsCount} N.T.S.`,
    ``,
    `| Sheet | Status | Detected | Action |`,
    `| --- | --- | --- | --- |`,
  ];
  for (const row of summary.rows) {
    const detected = row.result.declared[0]?.raw ?? "—";
    const action = row.applicableScale
      ? `Apply ${row.applicableScale.raw}`
      : row.result.status === "uncalibrated"
        ? "Calibrate manually"
        : row.result.status === "nts"
          ? "Skip scaled takeoff"
          : "OK";
    lines.push(`| ${row.sheetLabel} | ${row.result.status} | ${detected} | ${action} |`);
  }
  return lines.join("\n");
}
