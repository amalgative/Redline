import { PDFDocument } from "pdf-lib";
import { splitByFileSize, splitByPageCount } from "../export/pageOps";
import { finishPageSubset, readMarkupsPayload } from "../export/exportPdf";
import { describeSubsetLosses, remapToPageSubset, subsetLostAnything } from "../pages/pageSubset";
import { composePrint } from "../print/compose";
import { planPlotSetRouting, watermarkConfigForPlotProfile, type PlotRoutingMode, type PlotStampProfile } from "./plotSet";
import { describeScaling, type PrintJob } from "../print/job";
import { describeWriteFailure, ENCRYPTED_SKIP_REASON, isEncryptedPdf } from "../documents/encryption";
import { encryptPdfBytes } from "../security/encryptPdf";
import type { Permissions } from "../security/permissions";
import { isEmptyWatermark, type WatermarkConfig } from "../watermark/watermark";
import { getSymbol } from "../symbols/symbols";
import { detectPattern } from "../sets/revisions";
import { isEmptyHeaderFooter, type HeaderFooterConfig } from "../headers/headers";
import { reduceFileSize, repairPdf, formatSize, type OptimizeOptions } from "../documents/optimize";
import { buildSummary, renderSummaryPdf, type SummaryOptions } from "../export/summaryReport";
import { spaceForMarkup } from "../spaces/spaces";
import type { Units } from "../settings/schema";
import { stem } from "./stem";
import {
  readPdfPageLabels,
  runSlipSheetByPageLabel,
  slipSheetDocument,
  type BatchSlipOptions,
  type SlipDiffPageArgs,
  type SlipSheetResult,
} from "./batchSlipSheet";
import type { QuantityDeltaRow } from "../measure/quantityAudit";
import {
  cropNote,
  cropPagesInPlace,
  describePageScope,
  drawHeadersOn,
  headerNote,
  pageScopeProblem,
  rotatePagesInPlace,
  scopedPages,
  scopeNote,
  stampPages,
  watermarkPages,
  type CropInset,
  type Quarter90,
  type StampAnchor,
} from "./batchOps";

export {
  cropNote,
  cropPagesInPlace,
  describePageScope,
  headerNote,
  pageScopeProblem,
  readPdfPageLabels,
  rotatePagesInPlace,
  scopedPages,
  scopeNote,
  stem,
  type BatchSlipOptions,
  type CropInset,
  type Quarter90,
  type SlipDiffPageArgs,
  type StampAnchor,
};

/**
 * Batch operations over MANY FILES (Feature_list.md §364-390, the Automate menu).
 *
 * ⚠ **"Batch" here means several PDFs, not several pages.** Every entry in that
 * menu is phrased "…of multiple PDFs" / "a group of documents", and the Tools
 * menu's stubs were written against it. That is the whole reason these are not
 * simply the Document-menu commands with a loop around them: the single-document
 * ops run against the OPEN document's live scene and page model, while a batch
 * runs against files on disk that were never opened, have no scene, and must not
 * be modified.
 *
 * So a batch operation is a pure function from bytes to bytes, and this module
 * holds no UI, no store and no filesystem access — the caller reads and writes.
 *
 * ⚠ **A batch NEVER writes over its input.** §368 says Split creates new
 * documents "without altering the original", and the same rule is applied to all
 * of them: results go to a caller-chosen directory. Silently rewriting a folder
 * of drawings is not recoverable.
 *
 * ⚠ **A file that fails is REPORTED, never skipped.** A batch that quietly drops
 * the two encrypted files out of forty looks exactly like a batch that worked.
 */

/** One input file: bytes plus the name to base outputs on. */
export interface BatchInput {
  /** Display name / filename stem source, e.g. "A-101.pdf". */
  name: string;
  bytes: Uint8Array;
}

/** One file the batch produced, for the caller to write. */
export interface BatchOutput {
  /** Filename only — the caller joins it to the chosen directory. */
  name: string;
  bytes: Uint8Array;
}

/** What happened to one input. */
export interface BatchFileResult {
  input: string;
  /** Files produced from it (usually one; Split produces several). */
  outputs: string[];
  /** Present when the file could not be processed at all. */
  error?: string;
  /**
   * A non-failure outcome worth stating — "no differences", "no sheet
   * references found".
   *
   * ⚠ Separate from `error` on purpose. Both mean "this file produced nothing",
   * and both were being reported through `error`, which renders them as
   * FAILURES. On Batch Compare that is the exact inversion of the truth: two
   * identical sheets are the answer the feature exists to give, and showing them
   * as errors would train the user to distrust a clean run.
   */
  note?: string;
}

export interface BatchResult {
  files: BatchOutput[];
  results: BatchFileResult[];
  quantityDeltas?: QuantityDeltaRow[];
}

/**
 * Strip a trailing .pdf so outputs can be renamed without doubling it.
 *
 * ⚠ Exported for `batchMacro.ts`, not for general use. Output NAMING is the one
 * thing a second runner in this directory must not decide for itself: a batch
 * that writes `A-101.pdf.pdf` for one operation and `A-101.pdf` for another is
 * two features disagreeing about the same folder.
 */
/** Filename stem (`./stem.ts` holds the shared helper). */


/* ── The batch runner ────────────────────────────────────────────────────── */

export type BatchOp =
  /**
   * ⚠ `pages` is a 1-based range string ("1-3,7,12-"), blank for every page —
   * the same syntax and the same parser as Extract Pages, Split and Print, so
   * there is one thing to learn and one place it can be wrong. See
   * `scopedPages` for what it means across files of different lengths.
   */
  | { kind: "rotate"; by: Quarter90; pages?: string }
  | { kind: "crop"; inset: CropInset; pages?: string }
  | { kind: "split"; mode: "count"; pagesPerFile: number }
  | { kind: "split"; mode: "size"; maxBytes: number }
  /** ⚠ `user`/`title` ride on the op: a batch has no app context to read them
   *  from, and `{user}` resolving to nothing across a whole set is worse than
   *  the caller being asked for it once. */
  | { kind: "headers"; config: HeaderFooterConfig; user?: string; title?: string; pages?: string }
  | { kind: "watermark"; config: WatermarkConfig; pages?: string }
  | {
      kind: "stamp";
      /** A symbol from the stamp library (`engine/symbols`). */
      symbolId: string;
      anchor: StampAnchor;
      /** Points from the page edge. */
      margin: number;
      /** Width in points; height follows the symbol's own aspect. */
      width: number;
      /**
       * §376 — "multiple PDFs OR multiple pages of a multi-paged PDF".
       *
       * ⚠ Was `"all" | "first"`; it is the same range string as `rotate` now.
       * "the first page of each file" is `"1"`, which the old flag could say and
       * nothing else could — a set stamped on its cover sheet AND its revision
       * sheet was not expressible at all.
       */
      pages?: string;
      label?: string;
    }
  /**
   * Batch Print (§404) — compose a print-ready PDF per file.
   *
   * ⚠⚠ **This op COMPOSES; it does not spool.** §H3.1 says Batch Print is a
   * loop, and `runBatch` is a pure bytes-to-bytes function by design — so the
   * loop that sends the results to a printer belongs to the caller, which is
   * also the only place that can report per-file spooler failures. Making this
   * op spool would put an effect inside the one module in the batch subsystem
   * that has no side effects at all.
   *
   * ⚠ **Markups are the FILE'S OWN.** A file in a batch was never opened, has
   * no scene and no calibration cascade, so there is nothing to bake — whatever
   * annotations the PDF already carries are what print. That is the same rule
   * every other batch op follows, and it is why this is not simply
   * `print.batch` over paths.
   */
  | { kind: "print"; job: PrintJob; plotRouting?: PlotRoutingMode; plotStampProfile?: PlotStampProfile }
  | { kind: "reduce"; options: OptimizeOptions }
  | { kind: "repair" }
  | { kind: "flatten"; allowRecovery?: boolean; units?: Units }
  | { kind: "summary"; options: SummaryOptions };


/**
 * What a batch that does NOT go through `runBatch` will do, in one line.
 *
 * ⚠⚠ **These four had no sentence, and the dialog printed the wrong one.** Link,
 * Compare, Overlay and Slip Sheet each run through their own function, so
 * `BatchDialog` builds a PLACEHOLDER `{kind: "rotate", by: 90}` for them —
 * commented "unused" — and then handed that placeholder to `describeOp` for the
 * confirmation line. All four dialogs read **"Rotate every page 90°."**
 * immediately above their Run button: the one sentence a person reads before
 * starting a batch, describing a different operation entirely. Photographed in
 * all four.
 *
 * ⚠ Keyed by the RUN, not by the op, because that is exactly what these four
 * have instead of an op. `batchSummary.test.ts` sweeps the dialog's own
 * placeholders so a fifth cannot be added without a sentence.
 */
export const RUN_SUMMARY = {
  link: "Turn every sheet-number reference into a link to the sheet it names",
  compare: "Cloud the differences between each original and its revision",
  overlay: "Stack the chosen files into one PDF, each as its own layer",
  slip: "Replace each sheet's content with its new revision",
  ocr: "Recognise text on scanned pages and embed an invisible searchable text layer",
  sign: "Apply a digital signature to every chosen PDF and write signed copies",
  security: "Encrypt every chosen PDF with an owner password and document permissions",
} as const;

/** Human description of an op, for the confirmation line and the report. */
export function describeOp(op: BatchOp): string {
  switch (op.kind) {
    case "rotate":
      return `Rotate ${describePageScope(op.pages)} ${op.by}°`;
    case "crop":
      return `Trim ${op.inset.left}/${op.inset.top}/${op.inset.right}/${op.inset.bottom} pt off ${describePageScope(op.pages)}`;
    case "headers":
      return `Draw the header and footer on ${describePageScope(op.pages)}`;
    case "watermark":
      return `Stamp the watermark "${op.config.text}" ${op.config.behind ? "behind" : "over"} ${describePageScope(op.pages)}`;
    case "stamp":
      return `Stamp ${getSymbol(op.symbolId)?.name ?? op.symbolId} on ${describePageScope(op.pages)}`;
    case "split":
      return op.mode === "count"
        ? `Split into files of ${op.pagesPerFile} page(s)`
        : `Split into files of at most ${Math.round(op.maxBytes / 1024 / 1024)} MB`;
    case "print":
      // ⚠ The TARGET is named, because "print" that quietly wrote files is the
      // half-shipped version of §404 and the line a user reads before running
      // is where that has to be unambiguous.
      return "printer" in op.job.target && op.job.target.printer
        ? `Print to ${op.job.target.printer} (${describeScaling(op.job.scaling)})`
        : `Compose a print-ready PDF (${describeScaling(op.job.scaling)})`;
    case "reduce":
      return "Reduce file size by removing unused objects and packing object streams";
    case "repair":
      return "Rebuild the cross-reference table and rewrite each PDF cleanly";
    case "flatten":
      return op.allowRecovery
        ? "Bake embedded markups into page content with persisted recovery metadata"
        : "Bake embedded markups into page content so they cannot be edited";
    case "summary":
      return `Create a markups summary report grouped by ${op.options.groupBy}`;
  }
}

/**
 * Run one operation across many files.
 *
 * Sequential on purpose: each file loads a whole PDF into memory, and a batch is
 * routinely a full drawing set, so running them in parallel trades a modest
 * wall-clock win for the chance of exhausting memory partway through — which
 * would fail the files that had not started yet for no reason of their own.
 *
 * `onProgress` is called before each file so a caller can show which one is in
 * flight; the whole run resolves once, with a per-file report.
 */
export async function runBatch(
  inputs: readonly BatchInput[],
  op: BatchOp,
  onProgress?: (index: number, name: string) => void,
  signal?: AbortSignal,
): Promise<BatchResult> {
  const files: BatchOutput[] = [];
  const results: BatchFileResult[] = [];
  /**
   * ⚠⚠ **A page scope that names no page at all stops EVERY file, before any
   * work.** Not a per-file note: the input is wrong, not the document, and the
   * alternative — which this code did until it was caught — is forty unchanged
   * copies reported as forty successes. See `pageScopeProblem`.
   *
   * ⚠ Asked of the OP's shape rather than of a list of kinds. Rotate and Stamp
   * were that list until Crop and Headers & Footers grew a range too, and a
   * fifth scoped op added to a hand-written list is exactly how the four
   * dialogs came to print `RUN_SUMMARY`'s missing sentence. Every op that has a
   * `pages` field is checked, because having the field IS being scoped.
   */
  const problem = pageScopeProblem("pages" in op ? op.pages : undefined);
  if (problem) {
    return { files: [], results: inputs.map((i) => ({ input: i.name, outputs: [], error: problem })) };
  }
  // ⚠ Resolved ONCE for the run, not per file. A batch over eighty sheets can
  // straddle midnight, and half a set dated the 26th and half the 27th is the
  // kind of thing nobody notices until an audit.
  const stamp = new Date();
  const now = {
    date: stamp.toLocaleDateString(),
    time: stamp.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
    user: "",
    title: "",
  };

  for (let i = 0; i < inputs.length; i++) {
    const input = inputs[i];
    if (signal?.aborted) {
      results.push({ input: input.name, outputs: [], error: "cancelled" });
      continue;
    }
    onProgress?.(i, input.name);
    const base = stem(input.name);
    try {
      if (op.kind === "split") {
        const parts =
          op.mode === "count"
            ? await splitByPageCount(input.bytes, op.pagesPerFile)
            : await splitByFileSize(input.bytes, op.maxBytes);
        // One part means the split did nothing to this file. Reported rather
        // than written out as a pointless copy under a range-suffixed name.
        if (parts.length <= 1) {
          results.push({ input: input.name, outputs: [], error: "already smaller than the split size" });
          continue;
        }
        /**
         * ⚠⚠ **Defect 31's other half.** Splitting produces page SUBSETS, and
         * building one is what loses the page-indexed data: `splitByPageCount`
         * copies page content into fresh documents, so the embedded payload, the
         * `/Link` annotations and the page labels do not come along. Extract Pages
         * had the same hole and the same fix; the difference here is that a batch
         * runs on BYTES with no stores, so the source's own payload has to be read
         * back out of the file (`readMarkupsPayload`) before it can be remapped.
         *
         * ⚠ `null` for any PDF this app did not write, which is the ordinary case
         * — then a part is written exactly as before and nothing is claimed.
         */
        const payload = await readMarkupsPayload(input.bytes);
        const names: string[] = [];
        const lost: string[] = [];
        for (const part of parts) {
          const name = `${base}-p${part.from}-${part.to}.pdf`;
          let bytes = part.bytes;
          if (payload) {
            // 1-based inclusive range → the 0-based source indices this part holds.
            const indices = Array.from({ length: part.to - part.from + 1 }, (_, k) => part.from - 1 + k);
            const { data: sub, report } = remapToPageSubset(
              {
                markups: payload.markups,
                flags: payload.flags,
                links: payload.links,
                spaces: payload.spaces,
                stitch: payload.stitch,
              },
              indices,
            );
            bytes = await finishPageSubset(part.bytes, {
              ...payload,
              markups: [...(sub.markups ?? [])],
              flags: sub.flags ?? payload.flags,
              links: sub.links ?? payload.links,
              spaces: sub.spaces ?? payload.spaces,
              stitch: sub.stitch,
            });
            // ⚠ Per PART, naming the part. "3 flags dropped" against a file split
            // into nine says nothing about which nine pages lost them — the same
            // reason `CopyPlan.skipped` is per sheet rather than per base.
            if (subsetLostAnything(report)) lost.push(`${name}: ${describeSubsetLosses(report)}`);
          }
          files.push({ name, bytes });
          names.push(name);
        }
        results.push({
          input: input.name,
          outputs: names,
          // ⚠ `note`, not `error`: dropping a Space that has no page to sit on is
          // the correct outcome, and reporting it as a failure would train the
          // user to distrust a clean run — the inversion `note` exists to prevent.
          note: lost.length ? lost.join(" · ") : undefined,
        });
        continue;
      }

      if (op.kind === "print") {
        // ⚠ `current: 0` and no selection: a file that was never opened has no
        // current page and nothing selected, so "current"/"selected" would
        // resolve to page 1 / nothing. The dialog only offers All and a range.
        let srcBytes = input.bytes;
        const stampWm = op.plotStampProfile ? watermarkConfigForPlotProfile(op.plotStampProfile) : null;
        if (stampWm) {
          const wmRes = await watermarkPages(srcBytes, stampWm);
          srcBytes = wmRes.bytes;
        }
        let job = op.job;
        let routeNote = "";
        if (op.plotRouting && op.plotRouting !== "actual") {
          const { PDFDocument } = await import("pdf-lib");
          const pdfDoc = await PDFDocument.load(srcBytes, { ignoreEncryption: true });
          const first = pdfDoc.getPages()[0];
          if (first) {
            const sz = first.getSize();
            const plan = planPlotSetRouting(sz, op.plotRouting);
            job = { ...job, scaling: plan.scaling };
            routeNote = ` · ${plan.detectedSizeName} → ${plan.targetMedia.name}`;
          }
        }
        const composed = await composePrint({ bytes: srcBytes, job, ctx: { current: 0, selected: [] } });
        const name = `${base}-print.pdf`;
        files.push({ name, bytes: composed.bytes });
        results.push({
          input: input.name,
          outputs: [name],
          // ⚠ A NOTE, not an error — the file composed. Sheet counts differ
          // from page counts whenever tiling, and a 90-sheet set that quietly
          // became 900 tiles is something to see before it reaches paper.
          note: `${composed.sheets} sheet(s)${composed.tiled ? ` from ${composed.sourcePages} page(s)` : ""}${routeNote}`,
        });
        continue;
      }

      let out: Uint8Array;
      let note: string | undefined;
      if (op.kind === "rotate") {
        const r = await rotatePagesInPlace(input.bytes, op.by, op.pages);
        out = r.bytes;
        note = scopeNote(op.pages, r.turned, r.total, "turned");
      } else if (op.kind === "stamp") {
        const r = await stampPages(input.bytes, op);
        out = r.bytes;
        note = scopeNote(op.pages, r.stamped, r.total, "stamped");
      } else if (op.kind === "watermark") {
        // ⚠ Same refusal shape as headers: nothing to draw is reported, not
        // silently written as an unchanged copy.
        if (isEmptyWatermark(op.config)) {
          results.push({ input: input.name, outputs: [], error: "no watermark text to draw" });
          continue;
        }
        const r = await watermarkPages(input.bytes, op.config, op.pages);
        out = r.bytes;
        note = scopeNote(op.pages, r.marked, r.total, "watermarked");
      } else if (op.kind === "headers") {
        if (isEmptyHeaderFooter(op.config)) {
          results.push({ input: input.name, outputs: [], error: "no header or footer to draw" });
          continue;
        }
        const r = await drawHeadersOn(
          input.bytes,
          op.config,
          input.name,
          { ...now, user: op.user ?? "", title: op.title ?? "" },
          op.pages,
        );
        out = r.bytes;
        note = headerNote(op.pages, r);
      } else if (op.kind === "reduce") {
        const ab = input.bytes.buffer.slice(input.bytes.byteOffset, input.bytes.byteOffset + input.bytes.byteLength) as ArrayBuffer;
        const r = await reduceFileSize(ab, op.options);
        if (r.grew) {
          results.push({
            input: input.name,
            outputs: [],
            note: `already compact (${formatSize(r.before)} → ${formatSize(r.after)} if rewritten; skipped)`,
          });
          continue;
        }
        out = r.bytes;
        note = `saved ${formatSize(r.saved)} (${formatSize(r.before)} → ${formatSize(r.after)})`;
      } else if (op.kind === "repair") {
        const ab = input.bytes.buffer.slice(input.bytes.byteOffset, input.bytes.byteOffset + input.bytes.byteLength) as ArrayBuffer;
        const r = await repairPdf(ab);
        out = r.bytes;
        note = r.notes.join(" ") || undefined;
      } else if (op.kind === "flatten") {
        const payload = await readMarkupsPayload(input.bytes);
        if (!payload || !payload.markups.length) {
          results.push({ input: input.name, outputs: [], note: "no embedded markups to flatten" });
          continue;
        }
        const ab = input.bytes.buffer.slice(input.bytes.byteOffset, input.bytes.byteOffset + input.bytes.byteLength) as ArrayBuffer;
        const { exportAnnotatedPdf } = await import("../export/exportPdf");
        const undrawable: string[] = [];
        out = await exportAnnotatedPdf(ab, payload.markups, {
          layers: payload.layers,
          activeLayerId: payload.activeLayerId,
          calibration: payload.calibration,
          flags: payload.flags,
          links: payload.links,
          spaces: payload.spaces,
          stitch: payload.stitch,
          xfdfVault: payload.xfdfVault,
          headerFooter: payload.headerFooter,
          watermark: payload.watermark,
          units: op.units,
          markupOutput: "content",
          recoverableFlatten: Boolean(op.allowRecovery),
          payloadMarkups: [],
          onUndrawable: (m) => undrawable.push(`${m.type}${m.subject ? ` (${m.subject})` : ""}`),
        });
        const suffix = op.allowRecovery ? " (recoverable)" : "";
        const warn = undrawable.length ? `; ${undrawable.length} undrawable` : "";
        note = `${payload.markups.length} markup${payload.markups.length === 1 ? "" : "s"} flattened${suffix}${warn}`;
      } else if (op.kind === "summary") {
        const payload = await readMarkupsPayload(input.bytes);
        if (!payload || !payload.markups.length) {
          results.push({ input: input.name, outputs: [], note: "no embedded markups found" });
          continue;
        }
        const reportTitle = op.options.title || `${base} — Markups Summary`;
        const layerMap = new Map(payload.layers.map((l) => [l.id, l.name]));
        const spaces = payload.spaces.spaces;
        const summary = buildSummary(
          payload.markups,
          {
            ...op.options,
            title: reportTitle,
            spaceOf: (m) => (spaces.length ? (spaceForMarkup(spaces, m)?.name ?? "") : ""),
            layerOf: (m) => (m.layerId ? layerMap.get(m.layerId) : undefined) ?? "",
          },
          (p) => String(p + 1),
        );
        const reportBytes = await renderSummaryPdf(summary, {
          documentName: input.name,
          title: reportTitle,
          generated: `${now.date} ${now.time}`,
        });
        const name = `${base}-summary.pdf`;
        files.push({ name, bytes: reportBytes });
        results.push({
          input: input.name,
          outputs: [name],
          note: `${summary.total} markup${summary.total === 1 ? "" : "s"}`,
        });
        continue;
      } else {
        const r = await cropPagesInPlace(input.bytes, op.inset, op.pages);
        out = r.bytes;
        // Not an error — the file is still written — but the user must be told
        // which pages were trimmed and which sheets were too small to trim.
        note = cropNote(op.pages, r);
      }
      const name = `${base}.pdf`;
      files.push({ name, bytes: out });
      // ⚠⚠ `note`, NOT `error`. The file was written; `BatchDialog` renders
      // `r.error ? "✕"`, so reporting a skipped-page count through `error` drew
      // a FAILURE cross against a file that cropped fine — while `summarize()`
      // counted it a success, so the dialog contradicted itself. That is exactly
      // the inversion `BatchFileResult.note` was added to prevent, and this line
      // reintroduced it one branch away from the docstring saying so.
      results.push({ input: input.name, outputs: [name], ...(note ? { note } : {}) });
    } catch (e) {
      // An encrypted or corrupt file must not stop the other thirty-nine.
      // ⚠ And it must be reported as what it IS: pdf-lib's own message for an
      // encrypted input recommends `ignoreEncryption: true`, which loads the
      // document with its content streams still encrypted and writes a corrupt
      // sheet. Passing that advice to a user is worse than saying nothing
      // (§H7.2 / ROADMAP:267).
      results.push({
        input: input.name,
        outputs: [],
        error: describeWriteFailure(e),
      });
    }
  }

  return { files, results };
}

/** One-line summary for the dialog: "38 of 40 files → 76 outputs, 2 failed". */
export function summarize(r: BatchResult): string {
  /**
   * ⚠⚠ **FAILED means an ERROR, not an empty output list.** This counted every
   * file that produced nothing as a failure, which is the exact inversion
   * `BatchFileResult.note` was added to prevent — and it survived there, one
   * function away from the docstring saying so. Driven on Batch Link over two
   * sheets that reference nothing: both files were fine, both were correctly
   * recorded with a NOTE ("no sheet references found") by a runner whose own
   * comment says "a sheet that names no other sheet is a normal drawing, not a
   * failed file" — and the line above the list read **"0 of 2 files → 0
   * outputs, 2 failed"**.
   *
   * ⚠ Batch Compare has the same shape and the worse consequence: two identical
   * sheets are the answer that feature exists to give, and calling them
   * failures teaches a reviewer to distrust a clean run.
   */
  const failed = r.results.filter((x) => x.error).length;
  const ok = r.results.length - failed;
  /** Fine, but produced no file — "nothing to do", which is not "went wrong". */
  const quiet = r.results.filter((x) => !x.error && !x.outputs.length).length;
  return (
    `${ok} of ${r.results.length} file${r.results.length === 1 ? "" : "s"} → ` +
    `${r.files.length} output${r.files.length === 1 ? "" : "s"}` +
    (failed ? `, ${failed} failed` : "") +
    (quiet ? `, ${quiet} with nothing to write` : "")
  );
}

/* ── Slip Sheet (§390) ───────────────────────────────────────────────────── */

/**
 * Batch Slip Sheet: "inserts new page revisions or replaces current pages with
 * new revisions for a group of documents."
 *
 * ⚠ **A different implementation from the single-document Slip Sheet, and it has
 * to be.** In the editor that op works through the live page model — it points a
 * `PageEntry` at a new source, which is what keeps the sheet's markups attached.
 * A batch runs over files that were never opened: there is no page model and no
 * scene, so the same trick is unavailable.
 *
 * What carries over instead is the file's own ANNOTATIONS. That is the point of
 * slip-sheeting: a marked-up sheet gets new content and the comments stay. A
 * batch that simply wrote the replacement out under the old name would be a
 * rename, not a slip sheet.
 */

/**
 * Build the reducer that turns a filename into the name it is PAIRED BY: its
 * stem with the group's revision suffix stripped.
 *
 * ⚠⚠ **The scheme is detected ONCE across the whole group, and that is the whole
 * point of this function.** The previous version called `detectPattern([name,
 * name])` per file, which is a silent disaster: `detectPattern` is a SET-level
 * decision — it asks "which revision convention do these names follow" — and
 * handing it one duplicated name defeats the very guard that makes it safe. That
 * guard rejects a pattern which collapses every name to one base (a common
 * prefix, not a revision scheme) but only fires for more than two names, so with
 * `[name, name]` it never fired at all. The result:
 *
 *     A-101.pdf → "a"      A-102.pdf → "a"      A-999.pdf → "a"
 *
 * Every sheet in an ordinary drawing set reduced to its discipline letter, so
 * they all "paired" with whichever file happened to be first. On Slip Sheet that
 * means **every sheet in the issue is replaced with A-101's content** — silent,
 * catastrophic, and exactly the failure `detectPattern`'s own docstring warns
 * about. Detecting once over the real group lets the guard do its job.
 *
 * ⚠ And `explicitOnly`: pairing strips only KEYWORD revisions (`_Rev B`, `_R2`).
 * See the note on `detectPattern` — the loose "bare trailing token" rule cannot
 * tell a sheet number from a revision, and a mispair is far worse than a
 * non-pair, which is reported.
 */
export function baseNamerFor(names: readonly string[]): (name: string) => string {
  const re = detectPattern(names, { explicitOnly: true });
  return (name: string): string => {
    const stem = name.replace(/\.[^.]+$/, "");
    if (!re) return stem.toLowerCase();
    const m = re.exec(stem);
    return (m?.[1] ?? stem).trim().toLowerCase();
  };
}

/**
 * Pair two groups of files by {@link baseNameOf}.
 *
 * ⚠ Shared by Slip Sheet (§390) and Batch Compare (§380) rather than written
 * twice. Both take two groups of drawings and have to answer the same question —
 * "which sheet in this issue is the same sheet as that one" — and a set whose
 * revisions pair for one feature and not the other would be indefensible.
 *
 * ⚠ A base name appearing twice on the right keeps the FIRST. There is one
 * counterpart per sheet, and silently preferring the later file would pair
 * against a revision the user may not have meant. Unmatched entries on BOTH
 * sides are returned separately, because they need different actions: an
 * unmatched left is a sheet with nothing to compare against, an unused right is
 * a sheet nobody asked about.
 */
export function matchByBaseName<T extends { name: string }>(
  left: readonly T[],
  right: readonly T[],
): { pairs: { left: T; right: T }[]; unmatchedLeft: string[]; unusedRight: string[] } {
  // ⚠ ONE reducer, built from BOTH groups. They are two issues of the same set,
  // so they share a naming convention — and detecting per group would judge each
  // on too few names. See `baseNamerFor` for what per-NAME detection cost.
  const baseOf = baseNamerFor([...left.map((f) => f.name), ...right.map((f) => f.name)]);

  const byBase = new Map<string, T>();
  for (const r of right) {
    const key = baseOf(r.name);
    if (!byBase.has(key)) byBase.set(key, r);
  }

  const pairs: { left: T; right: T }[] = [];
  const unmatchedLeft: string[] = [];
  const used = new Set<string>();
  for (const l of left) {
    const key = baseOf(l.name);
    const r = byBase.get(key);
    if (r) {
      pairs.push({ left: l, right: r });
      used.add(key);
    } else unmatchedLeft.push(l.name);
  }
  const unusedRight = right.filter((r) => !used.has(baseOf(r.name))).map((r) => r.name);
  return { pairs, unmatchedLeft, unusedRight };
}

export interface BatchSecurityOptions {
  ownerPassword: string;
  userPassword?: string;
  permissions: Permissions;
}

/**
 * Encrypt a group of PDFs with AES-256 (V5/R6) password and `/P` permissions,
 * reporting already-encrypted files cleanly rather than failing the batch.
 */
export async function runBatchSecurity(
  inputs: readonly BatchInput[],
  opts: BatchSecurityOptions,
  onProgress?: (index: number, name: string) => void,
  signal?: AbortSignal,
): Promise<BatchResult> {
  const files: BatchOutput[] = [];
  const results: BatchFileResult[] = [];
  for (let i = 0; i < inputs.length; i++) {
    const inp = inputs[i];
    if (signal?.aborted) {
      results.push({ input: inp.name, outputs: [], error: "cancelled" });
      continue;
    }
    onProgress?.(i, inp.name);
    const outName = `${stem(inp.name)}.pdf`;
    try {
      const ab = inp.bytes.buffer.slice(inp.bytes.byteOffset, inp.bytes.byteOffset + inp.bytes.byteLength) as ArrayBuffer;
      if (await isEncryptedPdf(ab)) {
        results.push({ input: inp.name, outputs: [], error: ENCRYPTED_SKIP_REASON });
        continue;
      }
      const outBytes = await encryptPdfBytes(ab, {
        ownerPassword: opts.ownerPassword,
        userPassword: opts.userPassword ?? "",
        permissions: opts.permissions,
      });
      files.push({ name: outName, bytes: outBytes });
      results.push({ input: inp.name, outputs: [outName] });
    } catch (e) {
      results.push({ input: inp.name, outputs: [], error: describeWriteFailure(e) });
    }
  }
  return { files, results };
}

/** Pair each target with its replacement, by name once the revision is stripped. */
export function matchSlipSheets(
  targets: readonly BatchInput[],
  replacements: readonly BatchInput[],
): {
  pairs: { target: BatchInput; replacement: BatchInput }[];
  unmatchedTargets: string[];
  unusedReplacements: string[];
} {
  const m = matchByBaseName(targets, replacements);
  return {
    pairs: m.pairs.map((p) => ({ target: p.left, replacement: p.right })),
    unmatchedTargets: m.unmatchedLeft,
    unusedReplacements: m.unusedRight,
  };
}

/**
 * Swap one file's page CONTENT for another's, keeping the target's annotations.
 *
 * ⚠ The page's `/Contents` is CLEARED before the replacement is drawn. pdf-lib's
 * `drawPage` appends, so without this the new revision would be painted on top
 * of the old one — which on a drawing reads as a printing fault rather than as a
 * bug, and would survive review.
 *
 * ⚠ Pages beyond the replacement's length are left untouched rather than
 * deleted. A shorter new issue means those sheets were not reissued; deleting
 * them would throw away drawings nobody asked to remove.
 */
export async function slipSheetFile(
  targetBytes: Uint8Array,
  replacementBytes: Uint8Array,
  opts: BatchSlipOptions = {},
): Promise<SlipSheetResult> {
  const doc = await PDFDocument.load(targetBytes, { updateMetadata: false });
  const src = await PDFDocument.load(replacementBytes, { updateMetadata: false });
  const available = Math.min(doc.getPageCount(), src.getPageCount());
  const plan = Array.from({ length: available }, (_, i) => ({
    targetPage: i,
    replacement: { name: "replacement.pdf", bytes: replacementBytes },
    replacementPage: i,
  }));
  return slipSheetDocument(targetBytes, plan, opts);
}

/**
 * Run a slip sheet across a group of documents.
 *
 * Its own entry point rather than a `BatchOp`: every other operation transforms
 * ONE list of files, and this one pairs two. Forcing it into that shape would
 * make the common case carry a field it never uses.
 */
export async function runSlipSheet(
  targets: readonly BatchInput[],
  replacements: readonly BatchInput[],
  onProgress?: (index: number, name: string) => void,
  opts: BatchSlipOptions = {},
  signal?: AbortSignal,
): Promise<BatchResult> {
  if (opts.matchBy === "pageLabel") {
    const baseOf = baseNamerFor([...targets.map((f) => f.name), ...replacements.map((f) => f.name)]);
    return runSlipSheetByPageLabel(targets, replacements, baseOf, opts, onProgress);
  }
  const { pairs, unmatchedTargets, unusedReplacements } = matchSlipSheets(targets, replacements);
  const files: BatchOutput[] = [];
  const results: BatchFileResult[] = [];
  const quantityDeltas: QuantityDeltaRow[] = [];

  for (let i = 0; i < pairs.length; i++) {
    const { target, replacement } = pairs[i];
    if (signal?.aborted) {
      results.push({ input: target.name, outputs: [], error: "cancelled" });
      continue;
    }
    onProgress?.(i, target.name);
    try {
      const r = await slipSheetFile(target.bytes, replacement.bytes, opts);
      files.push({ name: `${stem(target.name)}.pdf`, bytes: r.bytes });
      const notes: string[] = [];
      if (r.kept) notes.push(`${r.replaced} page(s) replaced, ${r.kept} left as they were`);
      if (r.supersededAdded) notes.push(`${r.supersededAdded} superseded kept`);
      if (r.cloudsAdded) notes.push(`${r.cloudsAdded} diff cloud(s) added`);
      if (r.quantityDelta?.length) {
        quantityDeltas.push(...r.quantityDelta);
        notes.push(`${r.quantityDelta.length} quantity delta(s)`);
      }
      results.push({
        input: target.name,
        outputs: [`${stem(target.name)}.pdf`],
        ...(r.kept ? { error: notes.join("; ") } : notes.length ? { note: notes.join("; ") } : {}),
      });
    } catch (e) {
      results.push({ input: target.name, outputs: [], error: describeWriteFailure(e) });
    }
  }
  // Both kinds of leftover are REPORTED. A sheet nobody reissued and a revision
  // that matched nothing are different problems, and silence hides both.
  for (const name of unmatchedTargets) {
    results.push({ input: name, outputs: [], error: "no replacement with a matching sheet name" });
  }
  for (const name of unusedReplacements) {
    results.push({ input: name, outputs: [], error: "this revision matched no sheet in the set" });
  }
  return { files, results, ...(quantityDeltas.length ? { quantityDeltas } : {}) };
}
