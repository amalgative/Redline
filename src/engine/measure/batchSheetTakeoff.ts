import { detectSheetDiscipline, type SheetDiscipline } from "./guidedSheetTakeoff.ts";

export interface BatchSheetPlanItem {
  page: number;
  sheetLabel: string;
  discipline: SheetDiscipline;
  disciplineLabel: string;
  eligible: boolean;
  skipReason?: string;
}

export interface BatchSheetRunEntry {
  page: number;
  sheetLabel: string;
  discipline: SheetDiscipline;
  summary: string;
  markupIds: string[];
  status: "done" | "skipped" | "error";
}

const SKIP_SHEET_NUM_RX = /^[A-Z]{1,2}[-.\s]?(?:0\d\d|[5-9]\d\d)(?:\.\d+)?(?:\b|$)/i;
const PLAN_KEYWORD_RX =
  /\b(FLOOR\s+PLAN|FRAMING\s+PLAN|FOUNDATION\s+PLAN|GRADING\s+PLAN|ROOF\s+PLAN|MECHANICAL\s+PLAN|HVAC\s+PLAN|PLUMBING\s+PLAN|LIGHTING\s+PLAN|POWER\s+PLAN|ELECTRICAL\s+PLAN|FIRE\s+ALARM|SITE\s+PLAN|ENLARGED\s+PLAN|REFLECTED\s+CEILING|EXTERIOR\s+ELEVATIONS?|BUILDING\s+ELEVATIONS?)\b/i;
const NON_TAKEOFF_TITLE_RX =
  /\b(COVER\s+SHEET|SHEET\s+INDEX|TITLE\s+SHEET|GENERAL\s+NOTES|ABBREVIATIONS|SYMBOLS?\s+LEGEND|TYPICAL\s+DETAILS?|WALL\s+TYPES?\s+SCHEDULE|DOOR\s+SCHEDULE|WINDOW\s+SCHEDULE|ROOM\s+FINISH\s+SCHEDULE|SPECIFICATIONS?|CODE\s+ANALYSIS|LIFE\s+SAFETY\s+PLAN)\b/i;
const SCHEDULE_ONLY_RX =
  /\b(ROOM\s+FINISH\s+SCHEDULE|DOOR\s+SCHEDULE|WINDOW\s+SCHEDULE|EQUIPMENT\s+SCHEDULE|FIXTURE\s+SCHEDULE|PANEL\s+SCHEDULE|LUMINAIRE\s+SCHEDULE)\b/i;

/**
 * Determine whether a drawing sheet is suitable for automated geometry takeoff
 * versus cover, index, notes, legend, details, or schedule-only sheets.
 */
export function isTakeoffEligibleSheet(
  sheetLabel: string,
  pageText: string,
): { eligible: boolean; skipReason?: string } {
  const lbl = sheetLabel.trim();
  const upperLbl = lbl.toUpperCase();
  const upperTxt = pageText.toUpperCase();

  if (/^G[-.\s]?\d/i.test(lbl) || /\b(COVER\s+SHEET|SHEET\s+INDEX|TITLE\s+SHEET)\b/.test(upperLbl)) {
    return { eligible: false, skipReason: "Cover / general sheet" };
  }

  const hasPlanKeyword = PLAN_KEYWORD_RX.test(upperLbl) || PLAN_KEYWORD_RX.test(upperTxt);

  if (/\b(DETAILS?|SECTIONS?|SCHEDULES?|NOTES|LEGEND|DIAGRAMS?|RISER\s+DIAGRAM)\b/.test(upperLbl) && !hasPlanKeyword) {
    return { eligible: false, skipReason: "Detail / schedule / notes sheet" };
  }

  if (SKIP_SHEET_NUM_RX.test(upperLbl) && !PLAN_KEYWORD_RX.test(upperLbl)) {
    const isSchedulePage = SCHEDULE_ONLY_RX.test(upperTxt) || /SCHEDULES?\b/.test(upperLbl);
    const isCoverOrNotes = NON_TAKEOFF_TITLE_RX.test(upperTxt);
    if (isSchedulePage) return { eligible: false, skipReason: "Schedule sheet (used for lookup)" };
    if (isCoverOrNotes || !hasPlanKeyword) return { eligible: false, skipReason: "Notes / detail / non-plan sheet" };
  }

  if (!hasPlanKeyword && NON_TAKEOFF_TITLE_RX.test(upperTxt)) {
    return { eligible: false, skipReason: "Non-plan reference sheet" };
  }

  return { eligible: true };
}

/**
 * Classify and filter every sheet in a drawing set into an ordered batch
 * Auto-Takeoff plan.
 */
export function planBatchSetTakeoff(
  sheets: readonly { page: number; label: string; text: string }[],
  allowedDisciplines?: readonly SheetDiscipline[],
): BatchSheetPlanItem[] {
  const allowedSet = allowedDisciplines ? new Set(allowedDisciplines) : null;
  return sheets.map((s) => {
    const detected = detectSheetDiscipline(s.label, s.text);
    const elig = isTakeoffEligibleSheet(s.label, s.text);
    if (!elig.eligible) {
      return {
        page: s.page,
        sheetLabel: s.label,
        discipline: detected.discipline,
        disciplineLabel: detected.label,
        eligible: false,
        skipReason: elig.skipReason,
      };
    }
    if (allowedSet && !allowedSet.has(detected.discipline)) {
      return {
        page: s.page,
        sheetLabel: s.label,
        discipline: detected.discipline,
        disciplineLabel: detected.label,
        eligible: false,
        skipReason: `Discipline filtered (${detected.discipline})`,
      };
    }
    return {
      page: s.page,
      sheetLabel: s.label,
      discipline: detected.discipline,
      disciplineLabel: detected.label,
      eligible: true,
    };
  });
}

/**
 * Format batch full-set Auto-Takeoff results into a compact Markdown table with
 * clickable `#page:N` citations.
 */
export function formatBatchTakeoffMarkdown(results: readonly BatchSheetRunEntry[]): string {
  if (!results.length) return "No sheets processed in batch Auto-Takeoff.";
  const lines = [
    "| Sheet | Discipline | Status | Placed |",
    "| :--- | :--- | :--- | ---: |",
  ];
  let totalPlaced = 0;
  for (const r of results) {
    const safeLabel = r.sheetLabel.replace(/\|/g, "/");
    const statusText = r.status === "done" ? "Done" : r.status === "error" ? "Error" : "Skipped";
    totalPlaced += r.markupIds.length;
    lines.push(
      `| [${safeLabel}](#page:${r.page + 1}) | ${r.discipline} | ${statusText} | ${r.markupIds.length} |`,
    );
  }
  lines.push("");
  lines.push(`**Total placed:** ${totalPlaced} markup(s) across ${results.filter((r) => r.status === "done").length} sheet(s).`);
  return lines.join("\n");
}
