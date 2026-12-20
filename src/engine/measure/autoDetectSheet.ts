import { calibrationFromReference, type ScaleCalibration } from "./calibration";
import { inferDisciplineFromSheet } from "../pages/titleBlockWizard";

/** Minimal text-run input (compatible with `PdfJsRenderer.getPageText` and `PageTextRun`). */
export interface DetectableTextRun {
  text: string;
  bounds: { minX: number; minY: number; maxX: number; maxY: number };
}

export interface DetectedSheetScale {
  label: string;
  cal: ScaleCalibration;
  sourceText: string;
  bounds: { minX: number; minY: number; maxX: number; maxY: number };
}

export interface DetectedSheetLabel {
  sheetNumber: string;
  sheetTitle: string;
  discipline: string;
  label: string;
}

export interface SheetAutoDetectResult {
  scale: DetectedSheetScale | null;
  sheet: DetectedSheetLabel | null;
}

const IN_PT = 72;
const MM_PER_PT = 25.4 / 72;

const NTS_RE = /\b(?:N\.?\s*T\.?\s*S\.?|NOT\s+TO\s+SCALE)\b/i;

/** Parse fractional or decimal inches (e.g. `1/4`, `1-1/2`, `3/32`, `0.5`, `1`). */
function parseInchFactor(raw: string): number | null {
  const s = raw.trim().replace(/\s+/g, " ");
  const mixed = s.match(/^(\d+)\s*[-\s]\s*(\d+)\s*\/\s*(\d+)$/);
  if (mixed) {
    const whole = Number(mixed[1]);
    const num = Number(mixed[2]);
    const den = Number(mixed[3]);
    return den > 0 ? whole + num / den : null;
  }
  const frac = s.match(/^(\d+)\s*\/\s*(\d+)$/);
  if (frac) {
    const num = Number(frac[1]);
    const den = Number(frac[2]);
    return den > 0 ? num / den : null;
  }
  const dec = Number(s);
  return Number.isFinite(dec) && dec > 0 ? dec : null;
}

/**
 * Parse a single drawing-scale text string into a {@link ScaleCalibration}.
 * Supports architectural (`1/4" = 1'-0"`), engineering (`1" = 20'`), and metric (`1:100`)
 * callouts. Returns `null` for `NTS` / `NOT TO SCALE` or non-scale text.
 */
export function parseScaleCallout(text: string): { label: string; cal: ScaleCalibration } | null {
  const clean = text.trim();
  if (!clean || NTS_RE.test(clean)) return null;

  // Architectural: 1/4" = 1'-0", 1-1/2" = 1'-0", 3" = 1'-0"
  const arch = clean.match(
    /(\d+\s*[-\s]\s*\d+\s*\/\s*\d+|\d+\s*\/\s*\d+|\d+(?:\.\d+)?)\s*(?:"|″|in\.?)\s*=\s*1\s*(?:'|′|ft\.?)(?:\s*-?\s*0\s*(?:"|″|in\.?)?)?/i,
  );
  if (arch) {
    const paperIn = parseInchFactor(arch[1]!);
    if (paperIn && paperIn >= 1 / 64 && paperIn <= 12) {
      const label = `${arch[1]!.replace(/\s+/g, "")}" = 1'-0"`;
      return {
        label,
        cal: calibrationFromReference(paperIn * IN_PT, 1, "foot", label),
      };
    }
  }

  // Engineering: 1" = 20', 1" = 100'-0"
  const eng = clean.match(
    /\b1\s*(?:"|″|in\.?)\s*=\s*(\d+(?:\.\d+)?)\s*(?:'|′|ft\.?)(?:\s*-?\s*0\s*(?:"|″|in\.?)?)?/i,
  );
  if (eng) {
    const feet = Number(eng[1]);
    if (Number.isFinite(feet) && feet >= 1 && feet <= 10000) {
      const label = `1" = ${feet}'`;
      return {
        label,
        cal: calibrationFromReference(IN_PT, feet, "foot", label),
      };
    }
  }

  // Metric ratio: SCALE 1:100 or standalone 1:50 (avoid clock times like 12:30)
  const metric = clean.match(/(?:^|\bSCALE\s*[:\-]?\s*|\s)1\s*:\s*(\d{1,5})(?:\b|$)/i);
  if (metric) {
    const ratio = Number(metric[1]);
    if (Number.isFinite(ratio) && ratio >= 1 && ratio <= 50000) {
      const label = `1:${ratio}`;
      return {
        label,
        cal: calibrationFromReference(1, ratio * MM_PER_PT, "millimeter", label),
      };
    }
  }

  return null;
}

const SHEET_NUMBER_RE = /\b([A-Z]{1,3}[-\s.]?\d{1,3}(?:\.\d{1,2})?[A-Z]?)\b/;

/**
 * Inspect extracted PDF page text runs to heuristically detect a plotted drawing
 * scale and bottom-right title-block sheet number/title for one-click application.
 */
export function detectSheetScaleAndLabel(
  textRuns: readonly DetectableTextRun[],
  pageWidthPt: number,
  pageHeightPt: number,
): SheetAutoDetectResult {
  if (!textRuns.length || pageWidthPt <= 0 || pageHeightPt <= 0) {
    return { scale: null, sheet: null };
  }

  let bestScale: DetectedSheetScale | null = null;
  let bestScaleScore = -1;

  for (const run of textRuns) {
    const parsed = parseScaleCallout(run.text);
    if (!parsed) continue;
    let score = 1;
    if (/scale/i.test(run.text)) score += 3;
    const cx = (run.bounds.minX + run.bounds.maxX) / 2;
    const cy = (run.bounds.minY + run.bounds.maxY) / 2;
    // Prefer lower/right title-block area in Y-up PDF coordinates.
    if (cy <= pageHeightPt * 0.35) score += 2;
    if (cx >= pageWidthPt * 0.55) score += 1;
    if (score > bestScaleScore) {
      bestScaleScore = score;
      bestScale = { ...parsed, sourceText: run.text.trim(), bounds: run.bounds };
    }
  }

  // Title block scan: lower-right corner (rightmost 35%, bottom 28% in Y-up space).
  const minX = pageWidthPt * 0.65;
  const maxY = pageHeightPt * 0.28;
  const cornerRuns = textRuns.filter(
    (r) => r.bounds.maxX >= minX && r.bounds.minY <= maxY && r.text.trim().length > 0,
  );

  let sheet: DetectedSheetLabel | null = null;
  let sheetNumber = "";
  let sheetNumberBounds: DetectableTextRun["bounds"] | null = null;
  for (const r of cornerRuns) {
    const t = r.text.trim();
    if (NTS_RE.test(t) || /scale/i.test(t) || /^\d{1,2}\/\d{1,2}\/\d{2,4}$/.test(t)) continue;
    const m = t.match(SHEET_NUMBER_RE);
    if (!m) continue;
    const candidate = m[1]!.replace(/\s+/g, "").toUpperCase();
    const disc = inferDisciplineFromSheet(candidate);
    if (disc) {
      sheetNumber = candidate;
      sheetNumberBounds = r.bounds;
      break;
    }
  }

  if (sheetNumber) {
    const discipline = inferDisciplineFromSheet(sheetNumber);
    let sheetTitle = "";
    if (sheetNumberBounds) {
      // Pick concise descriptive title near/above the sheet number inside the title block.
      const titleCandidate = cornerRuns
        .filter((r) => {
          const t = r.text.trim();
          return (
            t.length >= 4 &&
            t.length <= 64 &&
            !t.includes(sheetNumber) &&
            !/scale/i.test(t) &&
            !NTS_RE.test(t) &&
            /[A-Za-z]{3,}/.test(t) &&
            !/^\d/.test(t)
          );
        })
        .sort((a, b) => {
          const da = Math.abs(a.bounds.minY - sheetNumberBounds!.maxY);
          const db = Math.abs(b.bounds.minY - sheetNumberBounds!.maxY);
          return da - db;
        })[0];
      if (titleCandidate) sheetTitle = titleCandidate.text.trim();
    }
    sheet = {
      sheetNumber,
      sheetTitle,
      discipline,
      label: sheetTitle ? `${sheetNumber} - ${sheetTitle}` : sheetNumber,
    };
  }

  return { scale: bestScale, sheet };
}
