export interface BatchSheetItem {
  docId: string;
  page: number;
  sheetLabel: string;
  text: string;
}

export interface BatchSheetResult {
  docId: string;
  page: number;
  sheetLabel: string;
  ok: boolean;
  output: string;
  error?: string;
}

export interface BatchSheetProgress {
  done: number;
  total: number;
  current: string;
}

/**
 * Run a prompt sequentially across multiple drawing sheets with progress
 * reporting and `AbortSignal` cancellation. Errors on one sheet are recorded
 * cleanly without aborting the remaining sheets.
 */
export async function runBatchSheetPrompt(
  sheets: readonly BatchSheetItem[],
  prompt: string,
  runOne: (sheet: BatchSheetItem, prompt: string, signal?: AbortSignal) => Promise<string>,
  opts: {
    signal?: AbortSignal;
    onProgress?: (p: BatchSheetProgress) => void;
    maxSheets?: number;
  } = {},
): Promise<{ results: BatchSheetResult[]; cancelled: boolean }> {
  const target = sheets.slice(0, Math.max(1, opts.maxSheets ?? 40));
  const results: BatchSheetResult[] = [];
  let cancelled = false;

  for (let i = 0; i < target.length; i++) {
    if (opts.signal?.aborted) {
      cancelled = true;
      break;
    }
    const sheet = target[i]!;
    opts.onProgress?.({ done: i, total: target.length, current: sheet.sheetLabel });
    try {
      const output = await runOne(sheet, prompt, opts.signal);
      results.push({
        docId: sheet.docId,
        page: sheet.page,
        sheetLabel: sheet.sheetLabel,
        ok: true,
        output: output.trim(),
      });
    } catch (e) {
      if (opts.signal?.aborted) {
        cancelled = true;
        break;
      }
      results.push({
        docId: sheet.docId,
        page: sheet.page,
        sheetLabel: sheet.sheetLabel,
        ok: false,
        output: "",
        error: e instanceof Error ? e.message : String(e),
      });
    }
  }

  opts.onProgress?.({ done: results.length, total: target.length, current: "" });
  return { results, cancelled };
}

/** Format aggregated multi-sheet batch prompt results as a Markdown table. */
export function formatBatchSheetMarkdown(
  prompt: string,
  results: readonly BatchSheetResult[],
  cancelled = false,
): string {
  if (results.length === 0) {
    return cancelled ? "Batch sheet run cancelled before any sheet finished." : "No sheets processed.";
  }
  const okCount = results.filter((r) => r.ok).length;
  const errCount = results.length - okCount;
  const lines = [
    `### Multi-Sheet Prompt Results`,
    ``,
    `**Prompt:** ${prompt.slice(0, 140)}`,
    `**Summary:** ${okCount} ok · ${errCount} failed${cancelled ? " · cancelled early" : ""}`,
    ``,
    `| Sheet | Status | Finding |`,
    `| --- | --- | --- |`,
  ];
  for (const r of results) {
    const clean = (r.ok ? r.output : r.error ?? "Failed")
      .replace(/[\r\n|]+/g, " ")
      .trim()
      .slice(0, 160);
    lines.push(`| ${r.sheetLabel} | ${r.ok ? "OK" : "Error"} | ${clean || "—"} |`);
  }
  return lines.join("\n");
}
