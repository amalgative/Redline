import type { MultiSheetSpecInput, SpecFinding } from "./specCrossCheck";

const CALLOUT_REF_RX =
  /(?:SEE\s+SHEET|REFER\s+TO|DETAIL\s+\d+\/|\b\d+\/)\s*([A-Z]{1,2}[-.]?\d{2,3}(?:\.\d+)?)\b/gi;
const SCALE_RX =
  /\b(?:SCALE|N\.?T\.?S\.?|1\/\d+"\s*=\s*\d+|3\/\d+"\s*=\s*\d+|\d+\s*:\s*(?:10|20|25|50|100|200|500))\b/i;

function normalizeSheetKey(raw: string): string {
  return raw.toUpperCase().replace(/[^A-Z0-9]/g, "");
}

function isGenericPageLabel(label: string): boolean {
  return /\bp\.\s*\d+$/i.test(label.trim()) || /^page\s*\d+$/i.test(label.trim());
}

/**
 * Deterministic multi-sheet construction drawing QA audit checking for:
 * - blank/unscanned sheets with minimal searchable text
 * - duplicate sheet numbers/labels
 * - unreferenced cross-sheet callout targets (when auditing >= 2 sheets)
 * - missing drawing scale notation
 */
export function runSheetQaAudit(sheets: readonly MultiSheetSpecInput[]): SpecFinding[] {
  const findings: SpecFinding[] = [];
  if (sheets.length === 0) return findings;

  const labelBuckets = new Map<string, MultiSheetSpecInput[]>();
  const knownKeys = new Set<string>();
  for (const s of sheets) {
    const key = normalizeSheetKey(s.sheetLabel);
    if (key) knownKeys.add(key);
    if (!key || isGenericPageLabel(s.sheetLabel)) continue;
    const list = labelBuckets.get(key) ?? [];
    list.push(s);
    labelBuckets.set(key, list);
  }

  let seq = 1;
  const push = (
    sheet: MultiSheetSpecInput,
    severity: SpecFinding["severity"],
    title: string,
    requirement: string,
    drawingEvidence: string,
    suggestedAction: string,
  ) => {
    if (findings.length >= 60) return;
    findings.push({
      id: `qa-${sheet.docId}-${sheet.page}-${seq++}`,
      severity,
      specSection: "Sheet QA",
      title,
      requirement,
      drawingEvidence,
      trade: "General",
      suggestedAction,
      source: "local",
      sheetLabel: sheet.sheetLabel,
      docId: sheet.docId,
      page: sheet.page,
    });
  };

  for (const [, dupes] of labelBuckets.entries()) {
    if (dupes.length <= 1) continue;
    const first = dupes[0]!;
    const where = dupes.map((d) => `p.${d.page + 1}`).join(", ");
    push(
      first,
      "critical",
      `Duplicate sheet label detected: ${first.sheetLabel}`,
      "Each sheet in the drawing set must have a unique sheet number/label.",
      `Label "${first.sheetLabel}" appears ${dupes.length} times (${where}).`,
      `Rename duplicate sheet labels so cross-references and hyperlinking stay unambiguous.`,
    );
  }

  const seenMissingCallouts = new Set<string>();
  for (const sheet of sheets) {
    const text = sheet.sheetText.trim();
    if (text.length < 20) {
      push(
        sheet,
        "warning",
        "Sheet has little or no searchable text",
        "Drawing sheets should carry selectable text or OCR for QA and search.",
        `Extracted ${text.length} character${text.length === 1 ? "" : "s"} on ${sheet.sheetLabel}.`,
        "Run OCR on scanned sheets or verify the exported PDF retains vector text.",
      );
      continue;
    }

    if (!SCALE_RX.test(text)) {
      push(
        sheet,
        "info",
        "No drawing scale notation found on sheet",
        "Title blocks or view titles should declare scale (or N.T.S.).",
        `No SCALE / NTS / ratio notation detected in ${sheet.sheetLabel}.`,
        "Verify view scale labels or calibrate viewport scale before takeoff.",
      );
    }

    if (sheets.length >= 2) {
      CALLOUT_REF_RX.lastIndex = 0;
      let m: RegExpExecArray | null;
      while ((m = CALLOUT_REF_RX.exec(text)) !== null) {
        const rawTarget = m[1]!.toUpperCase();
        const targetKey = normalizeSheetKey(rawTarget);
        if (!targetKey || knownKeys.has(targetKey)) continue;
        // Skip matches that appear to be a prefix/suffix of a known label (e.g. A101 matching A-101 already handled).
        const dedupeKey = `${sheet.sheetLabel.toLowerCase()}::${targetKey}`;
        if (seenMissingCallouts.has(dedupeKey)) continue;
        seenMissingCallouts.add(dedupeKey);
        push(
          sheet,
          "warning",
          `Unreferenced callout target ${rawTarget}`,
          "Cross-sheet callouts should resolve to an included sheet in the set.",
          `${sheet.sheetLabel} references "${m[0].trim()}", but ${rawTarget} is not in the audited set.`,
          `Confirm sheet ${rawTarget} is issued or correct the callout tag on ${sheet.sheetLabel}.`,
        );
      }
    }
  }

  if (findings.length === 0) {
    const first = sheets[0]!;
    push(
      first,
      "info",
      "Sheet QA check passed",
      "Checked blank sheets, duplicate labels, scale notations, and cross-sheet callouts.",
      `Audited ${sheets.length} sheet${sheets.length === 1 ? "" : "s"} with no issues flagged.`,
      "No QA action required.",
    );
  }

  return findings;
}
