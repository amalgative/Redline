import type { Markup } from "../scene/markup";
import type { ScaleCalibration } from "./calibration";
import type { Units } from "../settings/schema";
import { computeMeasurement } from "./measurement";
import { convertArea, convertLength } from "./units";
import { areaUnitLabel, formatArea, formatLength, lengthUnitLabel } from "./format";

/**
 * Dynamic Legends (Feature_list.md §141, §1814) — the aggregation.
 *
 * > dynamic legends (live summary tables on page)
 * > Legend: Creates a Markups Legend specific to the tools in the tool set.
 *
 * One row per SUBJECT, with a colour swatch, a count, and the total quantity
 * where the markups in that row measure something. "Dynamic" is the whole point:
 * nothing is stored, so a legend is recomputed from the scene every time it is
 * drawn and cannot go stale after an edit.
 *
 * Pure — markups in, rows out — so the totals are unit-tested rather than
 * eyeballed off a sheet.
 *
 * ## ⚠ Why SUBJECT and not tool
 *
 * §1814 phrases a legend as "specific to the tools in the tool set", but the
 * scene records a markup's SUBJECT, not which tool drew it (a length placed by
 * the Takeoff hanger and one drawn by hand are the same thing afterwards).
 * Subject is also what the Markups List already groups and totals by, so a
 * legend keyed on anything else would disagree with the list beside it — two
 * different numbers for one sheet, which is worse than a slightly different
 * grouping from Revu's.
 */

export interface LegendRow {
  /** The subject this row totals, exactly as the Markups List groups it. */
  subject: string;
  /** Swatch colour — the commonest stroke colour among the row's markups. */
  color: string;
  count: number;
  /**
   * Formatted total, or null when the row's markups measure nothing (a note, a
   * stamp) or the page has no scale.
   */
  total: string | null;
}

export interface LegendOptions {
  /** Drop rows whose markups measure nothing, leaving a pure takeoff legend. */
  measurementsOnly: boolean;
  /** Cap the rows drawn; the remainder is reported, never silently dropped. */
  maxRows: number;
}

export const DEFAULT_LEGEND_OPTIONS: LegendOptions = {
  measurementsOnly: false,
  maxRows: 20,
};

export interface Legend {
  rows: LegendRow[];
  /** Rows beyond `maxRows`, so the overlay can say "+3 more" rather than lie. */
  hiddenRows: number;
}

/** The commonest value in a list — the swatch colour for a mixed row. */
function commonest(values: string[]): string {
  const tally = new Map<string, number>();
  for (const v of values) tally.set(v, (tally.get(v) ?? 0) + 1);
  let best = values[0] ?? "#888888";
  let bestN = 0;
  for (const [v, n] of tally) {
    if (n > bestN) {
      bestN = n;
      best = v;
    }
  }
  return best;
}

/**
 * Summarise `markups` into legend rows.
 *
 * ⚠ Totals come from `computeMeasurement`, the same call the labels and the
 * Markups List use — so a declared slope (§966) and any cutouts (§645) are
 * already in the number. A legend that recomputed geometry itself would drift
 * from the labels on the very same sheet.
 */
export function buildLegend(
  markups: readonly Markup[],
  /**
   * One calibration for every markup — or, for a legend spanning pages, a RESOLVER giving each
   * markup its own page's (§141 placed legend, 2026-10-02). ⚠ Measuring a sheet at 1:50 with the
   * scale of a sheet at 1:100 doubles its lengths, and the legend would print that confidently.
   */
  cal: ScaleCalibration | undefined | ((m: Markup) => ScaleCalibration | undefined),
  units: Units,
  options: Partial<LegendOptions> = {},
): Legend {
  const opt = { ...DEFAULT_LEGEND_OPTIONS, ...options };

  interface Bucket {
    subject: string;
    colors: string[];
    count: number;
    lengths: number;
    areas: number;
    hasMeasurement: boolean;
    calibrated: boolean;
    /** The calibration the bucket's totals are FORMATTED in — the first one that measured. */
    cal: ScaleCalibration | undefined;
  }
  const buckets = new Map<string, Bucket>();
  const calOf = typeof cal === "function" ? cal : () => cal;

  for (const m of markups) {
    if (m.hidden) continue;
    const subject = (m.subject || "").trim() || "(no subject)";
    let b = buckets.get(subject);
    if (!b) {
      b = { subject, colors: [], count: 0, lengths: 0, areas: 0, hasMeasurement: false, calibrated: false, cal: undefined };
      buckets.set(subject, b);
    }
    b.count++;
    b.colors.push(m.strokeColor);
    const mCal = calOf(m);
    const meas = computeMeasurement(m, mCal);
    if (meas) {
      b.hasMeasurement = true;
      b.calibrated = b.calibrated || meas.calibrated;
      if (meas.calibrated && !b.cal) b.cal = mCal;
      /*
       * ⚠ Each page's value is in ITS calibration's unit; the row prints in the bucket's. A
       * page calibrated in metres summed raw into a row printed in feet would be off by 3.28×,
       * and the legend would print it with confidence — so it is converted first.
       */
      const into = meas.calibrated && mCal && b.cal && mCal.unit !== b.cal.unit;
      if (meas.kind === "length") b.lengths += into ? convertLength(meas.value, mCal!.unit, b.cal!.unit) : meas.value;
      else if (meas.kind === "area") b.areas += into ? convertArea(meas.value, mCal!.unit, b.cal!.unit) : meas.value;
    }
  }

  let rows: LegendRow[] = [...buckets.values()].map((b) => ({
    subject: b.subject,
    color: commonest(b.colors),
    count: b.count,
    total: formatTotal(b, b.cal ?? (typeof cal === "function" ? undefined : cal), units),
  }));

  if (opt.measurementsOnly) rows = rows.filter((r) => r.total !== null);
  // Biggest groups first — a legend is read for what dominates the sheet.
  rows.sort((a, b) => b.count - a.count || a.subject.localeCompare(b.subject));

  const hiddenRows = Math.max(0, rows.length - opt.maxRows);
  return { rows: rows.slice(0, opt.maxRows), hiddenRows };
}

function formatTotal(
  b: { lengths: number; areas: number; hasMeasurement: boolean; calibrated: boolean },
  cal: ScaleCalibration | undefined,
  units: Units,
): string | null {
  if (!b.hasMeasurement) return null;
  // ⚠ A subject holding BOTH lengths and areas gets both, joined — rather than
  // picking one and quietly discarding the other half of the takeoff.
  const parts: string[] = [];
  if (b.lengths > 0) {
    parts.push(
      b.calibrated && cal
        ? formatLength(b.lengths, cal, units)
        : `${b.lengths.toFixed(1)} pt`,
    );
  }
  if (b.areas > 0) {
    parts.push(
      b.calibrated && cal ? formatArea(b.areas, cal, units) : `${b.areas.toFixed(1)} pt²`,
    );
  }
  return parts.length ? parts.join(" · ") : null;
}

/** Column header for the quantity column, given what the page is calibrated in. */
export function legendUnitsNote(cal: ScaleCalibration | undefined, units: Units): string {
  return cal ? `${lengthUnitLabel(units)} / ${areaUnitLabel(units)}` : "uncalibrated";
}
