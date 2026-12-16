export type NewPdfUnit = "in" | "mm" | "pt";

const IN_PT = 72;
const MM_PT = 72 / 25.4;

/** PDF points per display unit. */
export function pointsPerUnit(unit: NewPdfUnit): number {
  switch (unit) {
    case "in":
      return IN_PT;
    case "mm":
      return MM_PT;
    case "pt":
      return 1;
  }
}

export interface RulerTickSet {
  majorStep: number;
  minorPerMajor: number;
  majors: number[];
  minors: number[];
}

const STEPS_BY_UNIT: Record<NewPdfUnit, readonly number[]> = {
  in: [0.25, 0.5, 1, 2, 4, 6, 12, 24, 36, 48, 100, 250, 500],
  mm: [5, 10, 20, 25, 50, 100, 200, 250, 500, 1000, 2500],
  pt: [10, 25, 50, 100, 200, 250, 500, 1000, 2500, 5000],
};

/** Choose readable major/minor ruler ticks for a span in `unit` (0..spanUnits). */
export function computeRulerTicks(spanUnits: number, unit: NewPdfUnit): RulerTickSet {
  const safeSpan = Number.isFinite(spanUnits) && spanUnits > 0 ? spanUnits : 1;
  const steps = STEPS_BY_UNIT[unit];
  let majorStep = steps[steps.length - 1]!;
  for (const s of steps) {
    if (safeSpan / s <= 6.2) {
      majorStep = s;
      break;
    }
  }
  const minorPerMajor = unit === "in" ? (majorStep <= 0.25 ? 2 : 4) : 5;
  const minorStep = majorStep / minorPerMajor;
  const eps = minorStep * 1e-4;
  const majors: number[] = [];
  const minors: number[] = [];

  const maxK = Math.min(240, Math.floor((safeSpan + eps) / minorStep));
  for (let k = 0; k <= maxK; k++) {
    const val = k * minorStep;
    if (val > safeSpan + eps) break;
    if (k % minorPerMajor === 0) majors.push(Number(val.toFixed(6)));
    else minors.push(Number(val.toFixed(6)));
  }
  return { majorStep, minorPerMajor, majors, minors };
}

export interface PreviewLayout {
  viewW: number;
  viewH: number;
  rulerPx: number;
  sheetX: number;
  sheetY: number;
  sheetW: number;
  sheetH: number;
  widthPt: number;
  heightPt: number;
  widthUnits: number;
  heightUnits: number;
  scalePxPerPt: number;
  topTicks: RulerTickSet;
  leftTicks: RulerTickSet;
}

/**
 * Compute scaled SVG geometry for `NewPdfDialog` so ruler 0 coincides with
 * `(sheetX, sheetY)` on both the top horizontal and left vertical rulers.
 */
export function computePreviewLayout(
  widthPt: number,
  heightPt: number,
  unit: NewPdfUnit,
  viewW = 240,
  viewH = 240,
  rulerPx = 22,
  padPx = 14,
): PreviewLayout {
  const safeW = Number.isFinite(widthPt) && widthPt > 0 ? widthPt : 8.5 * IN_PT;
  const safeH = Number.isFinite(heightPt) && heightPt > 0 ? heightPt : 11 * IN_PT;
  const sheetX = rulerPx + padPx;
  const sheetY = rulerPx + padPx;
  const availW = Math.max(24, viewW - sheetX - padPx);
  const availH = Math.max(24, viewH - sheetY - padPx);
  const scalePxPerPt = Math.min(availW / safeW, availH / safeH);
  const sheetW = safeW * scalePxPerPt;
  const sheetH = safeH * scalePxPerPt;
  const ppu = pointsPerUnit(unit);
  const widthUnits = safeW / ppu;
  const heightUnits = safeH / ppu;
  return {
    viewW,
    viewH,
    rulerPx,
    sheetX,
    sheetY,
    sheetW,
    sheetH,
    widthPt: safeW,
    heightPt: safeH,
    widthUnits,
    heightUnits,
    scalePxPerPt,
    topTicks: computeRulerTicks(widthUnits, unit),
    leftTicks: computeRulerTicks(heightUnits, unit),
  };
}

/** Format a numeric dimension cleanly for input fields and readouts. */
export function formatUnitValue(v: number, unit: NewPdfUnit): string {
  if (!Number.isFinite(v) || v <= 0) return "";
  if (unit === "pt") return String(Math.round(v * 10) / 10);
  if (unit === "mm") return String(Math.round(v * 10) / 10);
  return Number(v.toFixed(2)).toString();
}
