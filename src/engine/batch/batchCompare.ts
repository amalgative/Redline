import { exportAnnotatedPdf } from "../export/exportPdf";
import { describeWriteFailure } from "../documents/encryption";
import { EMPTY_DOC_FLAGS } from "../flags/flags";
import {
  allMarkups,
  pairByIndex,
  runCompare,
  summarize,
  type CompareRun,
  type CompareSummary,
  type PagePair,
} from "../compare/compareRun";
import { bytesSource, type PageRasterSource } from "../compare/rasterSource";
import { DEFAULT_CLOUD_STYLE, type CloudStyle } from "../compare/compareMarkups";
import type { DiffOptions } from "../compare/pixelDiff";
import { matchByBaseName, type BatchInput, type BatchOutput } from "./batch";

/**
 * Batch Compare Documents (Feature_list.md §380).
 *
 * *"The Batch Compare Documents feature compares groups of documents to each
 * other and highlights the differences between them, which are indicated with
 * markups that can be reviewed easily using the Markups list."*
 *
 * Orchestration, not new cleverness: `pixelDiff.ts` decides what a difference
 * is, `compareMarkups.ts` decides where the cloud goes, `rasterSource.ts`
 * supplies the pixels and `matchByBaseName` (shared with Slip Sheet) decides
 * which sheet pairs with which. This file joins them and reports.
 *
 * ## ⚠ The output is ANNOTATIONS, not baked ink
 *
 * The spec's last clause is a requirement, not flavour text: the differences
 * must be "reviewed easily using the Markups list". A batch writes files that
 * are opened LATER, so the clouds have to survive as real PDF annotations —
 * `exportAnnotatedPdf`'s default `"annotations"` mode. ⚠ Batch Apply Stamp
 * deliberately passes `"content"` instead, because a stamp is ink; copying that
 * call would produce a comparison whose Markups List is EMPTY, which is exactly
 * the half-shipped failure this repo keeps hitting. The two modes look identical
 * in the output PDF until someone tries to review it.
 *
 * ## ⚠ Clouds are written onto the REVISED file
 *
 * The revision is the document people mark up and issue; clouding the superseded
 * one would put the review on the sheet nobody opens. This matches the in-app
 * dialog, which applies its markups to the revised document.
 *
 * ## The batch rules, which are not optional here either
 *
 * ⚠ **Never writes over its input** — outputs are new bytes for a caller-chosen
 * directory. ⚠ **A file that fails is REPORTED, never skipped**: a comparison
 * that quietly dropped two of forty pairs looks exactly like one that found no
 * differences in them, and "no differences" is the answer this feature exists to
 * be trusted about.
 */

/** Per-file outcome, in the shape the batch results table already renders. */
export interface BatchCompareFileResult {
  /** The revised file — what the output is named after. */
  input: string;
  /** The original it was compared against, for the report. */
  comparedWith: string;
  outputs: string[];
  error?: string;
  added: number;
  removed: number;
  changed: number;
  /** Page pairs actually compared. */
  pagesCompared: number;
  pagesWithChanges: number;
  /** Pages that could not be rasterized — never silently counted as unchanged. */
  skippedPages: number;
  /** Pages whose sheet sizes differ; their result is noise and says so. */
  mismatchedPages: number;
  /** Pages present in one file and not the other. */
  unpairedPages: number;
  /** Regions dropped by the region cap. */
  droppedRegions: number;
  /**
   * Regions that mapped off the revised page and produced no cloud.
   *
   * ⚠ When this is non-zero, `added + removed + changed` (which count REGIONS)
   * exceeds the clouds actually written into the output file. Measured on a
   * real ARCH-D sheet: 73 regions, 17 clouds. It must reach the summary, or a
   * run that clouded a quarter of the differences reads as one that worked.
   */
  offPageRegions: number;
}

export interface BatchCompareResult {
  files: BatchOutput[];
  results: BatchCompareFileResult[];
  /** Originals with no revision to compare against. */
  unmatchedOriginals: string[];
  /** Revisions nothing was compared against. */
  unusedRevised: string[];
  cancelled: boolean;
}

export interface BatchCompareOptions {
  diff?: Partial<DiffOptions>;
  style?: CloudStyle;
  author: string;
  /**
   * Suffix for the output filename, before `.pdf`.
   *
   * ⚠ Defaults to something VISIBLE. The output is a different document from its
   * input — it carries review markup — and writing it under the input's own name
   * into a folder beside the originals is how a set gets mixed up.
   */
  suffix?: string;
}

export interface BatchCompareRun {
  /**
   * Stop the run.
   *
   * ⚠ Cancellation is a real requirement here, not polish. The other batch
   * operations are byte edits that finish in milliseconds per file; this one
   * RASTERIZES every page of every pair, so a mistaken run over two forty-sheet
   * issues is minutes of work the user cannot otherwise stop. It cancels the
   * in-flight comparison too — the flag alone would only take effect between
   * FILES, and one file is the whole problem.
   */
  cancel: () => void;
  done: Promise<BatchCompareResult>;
}

const stem = (name: string): string => name.replace(/\.pdf$/i, "") || "document";

/**
 * Pair the two groups.
 *
 * A thin, exported wrapper so the dialog can show the pairing — and the
 * unmatched files — BEFORE anything is compared. A batch that reveals it only
 * matched three of forty sheets after twenty minutes of rasterizing has told the
 * user too late to be useful.
 */
export function matchComparePairs(
  originals: readonly BatchInput[],
  revised: readonly BatchInput[],
): {
  pairs: { original: BatchInput; revised: BatchInput }[];
  unmatchedOriginals: string[];
  unusedRevised: string[];
} {
  const m = matchByBaseName(originals, revised);
  return {
    pairs: m.pairs.map((p) => ({ original: p.left, revised: p.right })),
    unmatchedOriginals: m.unmatchedLeft,
    unusedRevised: m.unusedRight,
  };
}

/** Run one pair to completion, and hand back the clouds plus the tallies. */
async function comparePair(
  original: BatchInput,
  revised: BatchInput,
  opts: BatchCompareOptions,
  hold: { run: CompareRun | null; cancelled: boolean },
): Promise<{ bytes: Uint8Array | null; result: Omit<BatchCompareFileResult, "outputs"> }> {
  const base: Omit<BatchCompareFileResult, "outputs"> = {
    input: revised.name,
    comparedWith: original.name,
    added: 0,
    removed: 0,
    changed: 0,
    pagesCompared: 0,
    pagesWithChanges: 0,
    skippedPages: 0,
    mismatchedPages: 0,
    unpairedPages: 0,
    droppedRegions: 0,
    offPageRegions: 0,
  };

  let a: PageRasterSource | null = null;
  let b: PageRasterSource | null = null;
  try {
    a = await bytesSource(original.bytes);
    b = await bytesSource(revised.bytes);

    const { pairs, unpaired } = pairByIndex(a.pageCount, b.pageCount);
    base.unpairedPages = unpaired;
    if (!pairs.length) return { bytes: null, result: base };

    const summary = await runToEnd(a, b, pairs, opts, hold);
    // A run cancelled mid-file must not write a half-clouded output.
    if (hold.cancelled || summary.cancelled) return { bytes: null, result: base };

    const totals = summarize(summary);
    base.added = totals.added;
    base.removed = totals.removed;
    base.changed = totals.changed;
    base.pagesCompared = summary.pages.length;
    base.pagesWithChanges = totals.pagesWithChanges;
    base.skippedPages = totals.skipped;
    base.mismatchedPages = totals.mismatched;
    base.droppedRegions = totals.dropped;
    base.offPageRegions = totals.offPage;

    const markups = allMarkups(summary);
    if (!markups.length) return { bytes: null, result: base };

    // ⚠ "annotations", the exporter's default — see the header. Baking these as
    // content would leave the Markups List empty, which §380 explicitly requires
    // it not to be.
    const ab = revised.bytes.buffer.slice(
      revised.bytes.byteOffset,
      revised.bytes.byteOffset + revised.bytes.byteLength,
    ) as ArrayBuffer;
    const out = await exportAnnotatedPdf(ab, markups, { flags: EMPTY_DOC_FLAGS, markupOutput: "annotations" });
    return { bytes: out, result: base };
  } finally {
    a?.dispose();
    b?.dispose();
  }
}

/**
 * `runCompare`'s callback shape as a promise, so the loop above reads linearly.
 *
 * ⚠ Publishes the live `CompareRun` into `hold` so `cancel()` can reach the
 * comparison that is actually running. Without it, cancelling would only be
 * noticed after the current file finished — and the current file is minutes.
 */
function runToEnd(
  original: PageRasterSource,
  revised: PageRasterSource,
  pages: PagePair[],
  opts: BatchCompareOptions,
  hold: { run: CompareRun | null; cancelled: boolean },
): Promise<CompareSummary> {
  return new Promise<CompareSummary>((resolve) => {
    hold.run = runCompare(
      {
        original,
        revised,
        pages,
        diff: opts.diff,
        style: opts.style ?? DEFAULT_CLOUD_STYLE,
        author: opts.author,
      },
      {
        onProgress: () => undefined,
        onDone: (summary) => {
          hold.run = null;
          resolve(summary);
        },
      },
    );
    // ⚠ Cancelled between files, while this one was being set up: `cancel()`
    // already ran and found no `run` to stop, so honour it here or the batch
    // rasterizes one more whole file after the user asked it to stop.
    if (hold.cancelled) hold.run.cancel();
  });
}

/**
 * Compare two groups of documents, sheet by paired sheet.
 *
 * ⚠ Files are processed one at a time, not in parallel. Every raster already
 * funnels through one queue (pdf.js will not render concurrently), so
 * parallelism would buy nothing but a much larger peak memory footprint — and
 * this runs in the same process as the user's open drawing.
 */
export function runBatchCompare(
  originals: readonly BatchInput[],
  revised: readonly BatchInput[],
  opts: BatchCompareOptions,
  cb: {
    onProgress?: (index: number, total: number, name: string) => void;
  } = {},
): BatchCompareRun {
  const { pairs, unmatchedOriginals, unusedRevised } = matchComparePairs(originals, revised);
  const suffix = opts.suffix ?? "_compared";
  const files: BatchOutput[] = [];
  const results: BatchCompareFileResult[] = [];
  const hold: { run: CompareRun | null; cancelled: boolean } = { run: null, cancelled: false };

  const done = (async (): Promise<BatchCompareResult> => {
    for (let i = 0; i < pairs.length; i++) {
      if (hold.cancelled) break;
      const { original, revised: rev } = pairs[i];
      cb.onProgress?.(i, pairs.length, rev.name);
      try {
        const { bytes, result } = await comparePair(original, rev, opts, hold);
        if (bytes) {
          const name = `${stem(rev.name)}${suffix}.pdf`;
          files.push({ name, bytes });
          results.push({ ...result, outputs: [name] });
        } else {
          // ⚠ No output is NOT an error. Two identical issues of a sheet are the
          // answer this feature exists to give, and writing an unchanged copy of
          // every one of them would bury the sheets that did change.
          results.push({ ...result, outputs: [] });
        }
      } catch (e) {
        // ⚠ Reported, never skipped: one encrypted or corrupt drawing must not
        // take a forty-pair run down, and a batch that silently dropped it looks
        // exactly like one that found no differences on that sheet.
        results.push({
          input: rev.name,
          comparedWith: original.name,
          outputs: [],
          error: describeWriteFailure(e),
          added: 0,
          removed: 0,
          changed: 0,
          pagesCompared: 0,
          pagesWithChanges: 0,
          skippedPages: 0,
          mismatchedPages: 0,
          unpairedPages: 0,
          droppedRegions: 0,
          offPageRegions: 0,
        });
      }
    }
    return { files, results, unmatchedOriginals, unusedRevised, cancelled: hold.cancelled };
  })();

  return {
    cancel: () => {
      hold.cancelled = true;
      // The flag alone only takes effect BETWEEN files; killing the in-flight
      // comparison stops the rasterizing now, which is what Cancel has to mean.
      hold.run?.cancel();
    },
    done,
  };
}

/**
 * One line for the results panel.
 *
 * ⚠ Says what did NOT happen as loudly as what did. "12 files compared" beside
 * six sheets that failed to pair is a report that reads as success.
 */
export function summarizeCompare(r: BatchCompareResult): string {
  const changed = r.results.filter((x) => x.outputs.length).length;
  const identical = r.results.filter((x) => !x.outputs.length && !x.error).length;
  const failed = r.results.filter((x) => x.error).length;
  const diffs = r.results.reduce((n, x) => n + x.added + x.removed + x.changed, 0);

  const parts = [
    `${changed} file${changed === 1 ? "" : "s"} with differences (${diffs} in total)`,
    `${identical} identical`,
  ];
  if (failed) parts.push(`${failed} failed`);
  if (r.unmatchedOriginals.length) parts.push(`${r.unmatchedOriginals.length} original(s) unpaired`);
  if (r.unusedRevised.length) parts.push(`${r.unusedRevised.length} revision(s) unused`);
  const skipped = r.results.reduce((n, x) => n + x.skippedPages, 0);
  if (skipped) parts.push(`${skipped} page(s) unreadable`);
  const mismatched = r.results.reduce((n, x) => n + x.mismatchedPages, 0);
  if (mismatched) parts.push(`${mismatched} page(s) differ in sheet size`);
  // ⚠ Both drop counts reach the summary. Neither used to, and a run that
  // clouded a quarter of the differences it found read exactly like one that
  // worked — `diffs` above counts REGIONS, not the clouds actually written.
  const dropped = r.results.reduce((n, x) => n + x.droppedRegions, 0);
  if (dropped) parts.push(`${dropped} region(s) over the per-page cap, not clouded`);
  const offPage = r.results.reduce((n, x) => n + x.offPageRegions, 0);
  if (offPage) parts.push(`${offPage} region(s) fell outside the revised page, not clouded`);
  if (r.cancelled) parts.push("cancelled");
  return parts.join(" · ");
}
