import { docRegistry } from "../documents/registry";
import { detectSheetScaleAndLabel } from "../measure/autoDetectSheet";
import type { TextRun } from "../render/PdfRenderer";
import type { SetEntry } from "./sets";
import { tagKey, type SetTag, type StandardTag, type TagOptions } from "./tags";

export interface BatchTagExtractResult {
  entryKey: string;
  sheetNumber: string;
  sheetName: string;
  discipline: string;
  revision: string;
  issueDate: string;
}

const REV_RE = /\b(?:rev(?:ision)?\.?\s*[:#-]?\s*)([A-Z0-9][A-Z0-9.-]{0,6})\b/i;
const DATE_RE = /\b(\d{4}-\d{2}-\d{2}|\d{1,2}\/\d{1,2}\/\d{2,4})\b/;

/** Extract sheet metadata from title-block text runs on a drawing page. */
export function extractSetEntryMetadata(
  runs: readonly TextRun[],
  pageWidth: number,
  pageHeight: number,
  fallbackLabel: string,
): Omit<BatchTagExtractResult, "entryKey"> {
  const mapped = runs.map((r) => ({
    text: r.str,
    bounds: { minX: r.x, minY: r.y, maxX: r.x + r.width, maxY: r.y + r.height },
  }));
  const detected = detectSheetScaleAndLabel(mapped, pageWidth, pageHeight);
  const joined = runs.map((r) => r.str).join(" ");
  const revMatch = REV_RE.exec(joined);
  const dateMatch = DATE_RE.exec(joined);

  return {
    sheetNumber: detected.sheet?.sheetNumber?.trim() || fallbackLabel,
    sheetName: detected.sheet?.sheetTitle?.trim() || "",
    discipline: detected.sheet?.discipline?.trim() || "",
    revision: revMatch ? revMatch[1]!.toUpperCase() : "",
    issueDate: dateMatch ? dateMatch[1]! : "",
  };
}

const STANDARD_ENSURE: readonly { standard: StandardTag; name: string }[] = [
  { standard: "sheetNumber", name: "Sheet Number" },
  { standard: "sheetName", name: "Sheet Name" },
  { standard: "discipline", name: "Discipline" },
  { standard: "revision", name: "Revision" },
];

/**
 * Merge extracted title-block tags into Set `TagOptions` without clobbering
 * unrelated custom tags. Ensures standard tag columns exist.
 */
export function applyBatchTagsToSetOptions(
  prev: TagOptions,
  results: readonly BatchTagExtractResult[],
): TagOptions {
  const tags: SetTag[] = [...prev.tags];
  for (const spec of STANDARD_ENSURE) {
    if (!tags.some((t) => t.standard === spec.standard)) {
      tags.push({
        id: spec.standard,
        name: spec.name,
        type: "text",
        standard: spec.standard,
      });
    }
  }
  const sheetNumId = tags.find((t) => t.standard === "sheetNumber")!.id;
  const sheetNameId = tags.find((t) => t.standard === "sheetName")!.id;
  const discId = tags.find((t) => t.standard === "discipline")!.id;
  const revId = tags.find((t) => t.standard === "revision")!.id;

  const values: Record<string, Record<string, string>> = { ...prev.values };
  for (const r of results) {
    const existing = { ...(values[r.entryKey] ?? {}) };
    if (r.sheetNumber) existing[sheetNumId] = r.sheetNumber;
    if (r.sheetName) existing[sheetNameId] = r.sheetName;
    if (r.discipline) existing[discId] = r.discipline;
    if (r.revision) existing[revId] = r.revision;
    values[r.entryKey] = existing;
  }

  return { ...prev, tags, values };
}

/** Run title-block auto-tagging across every open sheet in a Set. */
export async function autoTagOpenSetEntries(
  entries: readonly SetEntry[],
  prevTags: TagOptions,
): Promise<{ nextTags: TagOptions; taggedCount: number; skippedCount: number }> {
  const results: BatchTagExtractResult[] = [];
  let skippedCount = 0;

  for (const entry of entries) {
    if (!entry.docId) {
      skippedCount++;
      continue;
    }
    const rt = docRegistry.get(entry.docId);
    if (!rt) {
      skippedCount++;
      continue;
    }
    try {
      const [runs, sz] = await Promise.all([
        rt.renderer.getPageTextRuns(entry.pageIndex),
        rt.renderer.pageSize(entry.pageIndex),
      ]);
      const meta = extractSetEntryMetadata(runs, sz.width, sz.height, entry.pageLabel || String(entry.pageIndex + 1));
      results.push({ entryKey: tagKey(entry), ...meta });
    } catch {
      skippedCount++;
    }
  }

  return {
    nextTags: results.length > 0 ? applyBatchTagsToSetOptions(prevTags, results) : prevTags,
    taggedCount: results.length,
    skippedCount,
  };
}
