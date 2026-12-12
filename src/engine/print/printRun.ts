import { docRegistry, exportSourcesFor } from "../documents/registry";
import { usePageModelStore, resolvePageLabel } from "../../state/pageModelStore";
import { useSceneStore, sceneOf } from "../../state/sceneStore";
import { useCalibrationStore } from "../../state/calibrationStore";
import { useSettingsStore } from "../../state/settingsStore";
import { useDocumentsStore } from "../../state/documentsStore";
import { exportAnnotatedPdf } from "../export/exportPdf";
import { resolveExportLabels } from "../export/exportContext";
import { EMPTY_DOC_FLAGS } from "../flags/flags";
import { effectiveHidden } from "../scene/layer";
import { buildSummary, renderSummaryPdf, DEFAULT_SUMMARY_OPTIONS } from "../export/summaryReport";
import { measureLabelText } from "../measure/labelText";
import { tempDir } from "@tauri-apps/api/path";
import { desktopOnly, hasTauri, readPdfBytes, writeFileBytes } from "../../ipc/commands";
import { collateSet, describeCollation, patchContentless,
         type CollatedSet, type PrintSetOptions } from "../sets/printSet";
import type { PdfSet, SetEntry } from "../sets/sets";
import { composePrint, EmptySelectionError, type ComposeResult } from "./compose";
import { spool, spoolOptionsFor, unsupportedSpoolOptions } from "./spool";
import type { PrintJob } from "./job";
import type { Markup } from "../scene/markup";

/**
 * Printing as an engine operation — the store-facing half of §H3.
 *
 * ⚠ Extracted on `flattenRun.ts`'s discipline so the conductor and the Print
 * dialog compose the SAME document. `compose.ts` stays pure bytes-to-bytes; this
 * is the only place that reads a store.
 */

export interface PrintComposeResult extends ComposeResult {
  /**
   * Markups deliberately left off the paper, and why.
   *
   * ⚠⚠ **Reported, never silent.** A markup missing from a print is invisible
   * by definition — you cannot tell a drawing that omitted something from one
   * that never had it — and the two reasons are different mistakes: `hidden` is
   * a view toggle the user may have forgotten, `noPrint` is a layer they
   * deliberately marked. The dialog can say so before the paper is spent.
   */
  excluded: { hidden: number; noPrint: number };
}

/**
 * Which markups reach the paper.
 *
 * ⚠⚠ **THIS IS WHERE TWO LONG-STANDING PROMISES ARE FINALLY KEPT, and both were
 * documented as waiting for exactly this subsystem:**
 *
 *  - `exportPdf.ts` (its `NOTE:` above the markup bake) states that `hidden` is *"a live canvas view toggle
 *    only — a saved/exported PDF includes ALL markups (hidden ones drawn too).
 *    Honoring hidden/printable is a print-time concern for the future print
 *    subsystem."* Saving is right to include them (the markup stays live in the
 *    payload); PAPER is not, because ink cannot be toggled back off.
 *  - `Layer.printable` is commented *"Phase 5 print subsystem honors this"*, and
 *    the Layers panel has shipped a **"Do not print" toggle with an icon, a
 *    tooltip and aria labels since before this module existed** — a control that
 *    has never once changed what came out of a printer.
 *
 * ⚠ `content.hiddenLayers` is typed as the literal `false` for this reason: it
 * is not a setting, it is a statement. Hidden means hidden.
 */
export function printableMarkups(
  markups: readonly Markup[],
  layers: readonly { id: string; visible: boolean; printable: boolean }[],
  content: PrintJob["content"],
): { kept: Markup[]; excluded: { hidden: number; noPrint: number } } {
  if (!content.markups) {
    return { kept: [], excluded: { hidden: 0, noPrint: 0 } };
  }
  const byId = new Map(layers.map((l) => [l.id, l]));
  const noPrintLayers = new Set(layers.filter((l) => !l.printable).map((l) => l.id));
  const kept: Markup[] = [];
  let hidden = 0;
  let noPrint = 0;
  for (const m of markups) {
    // ⚠ Order matters only for the COUNT, not the outcome: a markup that is
    // both hidden and on a no-print layer is reported once, as hidden, because
    // that is the reason the user is most likely to have forgotten.
    if (effectiveHidden(m, byId as never)) {
      hidden++;
      continue;
    }
    if (m.layerId != null && noPrintLayers.has(m.layerId)) {
      noPrint++;
      continue;
    }
    kept.push(m);
  }
  return { kept, excluded: { hidden, noPrint } };
}

/**
 * Compose the exact bytes a print job will spool.
 *
 * ⚠ Markups are baked as page CONTENT, not as annotations: a printer driver may
 * or may not render annotations, and "may or may not" is not a property a
 * drawing issued for construction can have.
 *
 * ⚠ Measurement VALUES are baked, for the same reason `flattenDocument` bakes
 * them — paper has no embedded payload to recalculate from, so the ink is the
 * only record of what was measured.
 */
export async function composeDocumentForPrint(
  docId: string,
  job: PrintJob,
  ctx: { current: number; selected: readonly number[] },
): Promise<PrintComposeResult> {
  const rt = docRegistry.get(docId);
  if (!rt) throw new Error(`Document ${docId} has no runtime — it is not open.`);
  const scene = sceneOf(useSceneStore.getState(), docId);
  const pageModel = usePageModelStore.getState().modelOf(docId);
  const calibration = useCalibrationStore.getState().ofDoc(docId);
  const units = useSettingsStore.getState().settings.units;

  const { kept, excluded } = printableMarkups(scene.markups, scene.layers, job.content);

  const baked = await exportAnnotatedPdf(rt.pdfBytes.slice(0), kept, {
    layers: scene.layers,
    activeLayerId: scene.activeLayerId,
    calibration,
    pageModel,
    sources: exportSourcesFor(docId),
    pageLabels: await resolveExportLabels(docId),
    flags: EMPTY_DOC_FLAGS,
    markupOutput: "content",
    units,
  });

  const labels = rt.pageLabels ?? null;
  const sheetNames = pageModel.map((_, i) => resolvePageLabel(docId, i, labels));

  let appendix: Uint8Array | undefined;
  if (job.content.comments === "summary-appendix") {
    // ⚠ The EXISTING summary, not a second one — the appendix and the Summary
    // panel are meant to be the same report, and two renderers would drift.
    const summary = buildSummary(
      kept,
      { ...DEFAULT_SUMMARY_OPTIONS, onlyWithComments: true },
      (p) => resolvePageLabel(docId, p, labels) ?? String(p + 1),
      (m) => measureLabelText(m, calibration, units)?.value ?? "",
    );
    if (summary.total > 0) {
      appendix = await renderSummaryPdf(summary, {
        documentName:
          useDocumentsStore.getState().documents.find((d) => d.id === docId)?.name ?? "",
        title: "Markup summary",
        // ⚠ Stamped by the caller, never read from the clock inside the engine —
        // `headerCtxFor`'s rule, so a composed job is reproducible in a test.
        generated: new Date().toLocaleString(),
      });
    }
  }

  const composed = await composePrint({
    bytes: baked,
    job,
    ctx,
    sheetNames,
    appendix,
  });
  return { ...composed, excluded };
}

export interface PrintRunOutcome {
  sheets: number;
  sourcePages: number;
  tiled: boolean;
  excluded: { hidden: number; noPrint: number };
  /** Where it went: a printer queue, or the path a PDF was written to. */
  target: string;
  /** The spooler's own reply, when it was spooled. */
  spoolerMessage?: string;
  /**
   * Options this platform silently ignored — see `unsupportedSpoolOptions`.
   *
   * ⚠ Reported rather than dropped: a user who asked for three collated
   * double-sided copies on Windows gets one single-sided copy, and being told
   * afterwards is the difference between a limitation and a lie.
   */
  ignoredOptions?: string[];
  /** Markups left off the paper, in words, when any were. */
  note?: string;
}

/**
 * Compose and then either write or spool.
 *
 * ⚠ **Composing and sending are ONE call on purpose.** Spooling bytes that were
 * composed from a different job — an earlier preview, say — is the failure mode
 * where the paper disagrees with what the user approved, and keeping them apart
 * invites exactly that.
 */
export async function runPrintJob(
  docId: string,
  job: PrintJob,
  ctx: { current: number; selected: readonly number[] },
): Promise<PrintRunOutcome> {
  const r = await composeDocumentForPrint(docId, job, ctx);
  const excludedNote = describeExcluded(r.excluded);

  if ("savePdf" in job.target) {
    const path = job.target.savePdf;
    if (!path) throw new Error("No output path was given for the print-ready PDF.");
    await writeFileBytes(path, r.bytes);
    return {
      sheets: r.sheets, sourcePages: r.sourcePages, tiled: r.tiled, excluded: r.excluded,
      target: path, note: excludedNote,
    };
  }

  // ⚠ Spooling needs a FILE — `lp` takes a path, not a stream. It goes to the
  // OS temp directory rather than beside the document: a print is not an
  // artifact the user asked to keep, and writing one next to their drawing set
  // leaves litter in a folder they did not choose.
  const tmp = await tempPdfPath(docId);
  await writeFileBytes(tmp, r.bytes);
  const opts = spoolOptionsFor(job, docName(docId));
  const spoolerMessage = await spool(tmp, job.target.printer, opts);
  const ignored = unsupportedSpoolOptions(job);
  return {
    sheets: r.sheets, sourcePages: r.sourcePages, tiled: r.tiled, excluded: r.excluded,
    target: job.target.printer, spoolerMessage,
    ...(ignored.length ? { ignoredOptions: ignored } : {}),
    note: excludedNote,
  };
}

/** Markups left off the paper, in words a dialog can show verbatim. */
export function describeExcluded(e: { hidden: number; noPrint: number }): string | undefined {
  const parts: string[] = [];
  if (e.hidden) parts.push(`${e.hidden} hidden`);
  if (e.noPrint) parts.push(`${e.noPrint} on no-print layers`);
  if (!parts.length) return undefined;
  const n = e.hidden + e.noPrint;
  return `${n} markup${n === 1 ? "" : "s"} not printed (${parts.join(", ")}).`;
}

function docName(docId: string): string {
  return useDocumentsStore.getState().documents.find((d) => d.id === docId)?.name ?? "Document";
}

async function tempPdfPath(docId: string): Promise<string> {
  // ⚠ Sanitised, not trusted: a document name reaches a filesystem path here,
  // and names carry slashes, quotes and worse. Everything outside
  // word/dot/dash is replaced rather than escaped.
  const safe = docName(docId).replace(/[^\w.-]+/g, "_").slice(0, 60) || "print";
  // ⚠ Before `tempDir`, which dereferences the Tauri runtime unguarded — the
  // friendly check in `spool` came too late to be reached (2026-09-14).
  if (!hasTauri()) throw desktopOnly("Printing");
  const dir = (await tempDir()).replace(/[\\/]+$/, "");
  return `${dir}/amalgative-print-${safe}-${docId.slice(0, 8)}.pdf`;
}

/** One file's fate in a batch spool. */
export interface BatchSpoolOutcome {
  /** The composed output's name, as `runBatch` produced it. */
  name: string;
  ok: boolean;
  /** The spooler's own reply, on success. */
  message?: string;
  /** The spooler's own message, on failure. */
  error?: string;
}

/**
 * Send an already-composed batch to a printer, one file at a time.
 *
 * ⚠⚠ **Separate from `runBatch` on purpose, and this is the seam §H3.1's *"Batch
 * Print is a loop"* was pointing at.** `runBatch` is the one module in the batch
 * subsystem with no side effects — a pure bytes-to-bytes function, which is what
 * lets forty files be gated without a printer. Spooling is an effect, so it
 * lives out here, in the layer that already owns the filesystem and the report.
 *
 * ⚠ **Every file gets an outcome, and one failure never stops the rest.** A
 * queue that goes offline halfway through a forty-drawing run must leave
 * thirty-nine rows saying what happened, not an exception and a blank report —
 * the same rule `runBatch` itself follows (`ROADMAP.md:267`).
 *
 * ⚠ Sequential, matching `runBatch`: forty concurrent `lp` calls is not faster
 * than the printer, and it interleaves the queue unpredictably.
 */
export async function spoolComposedFiles(
  files: readonly { name: string; bytes: Uint8Array }[],
  printer: string,
  job: PrintJob,
  onProgress?: (index: number, name: string) => void,
): Promise<BatchSpoolOutcome[]> {
  const out: BatchSpoolOutcome[] = [];
  if (!hasTauri()) throw desktopOnly("Printing"); // before `tempDir` — see tempPdfPath
  const dir = (await tempDir()).replace(/[\\/]+$/, "");
  for (let i = 0; i < files.length; i++) {
    const f = files[i];
    onProgress?.(i, f.name);
    try {
      // ⚠ Sanitised: the name came from a filename on disk, and it is about to
      // become one again.
      const safe = f.name.replace(/[^\w.-]+/g, "_").slice(0, 80) || "print.pdf";
      const path = `${dir}/amalgative-batch-${i}-${safe}`;
      await writeFileBytes(path, f.bytes);
      const message = await spool(path, printer, spoolOptionsFor(job, f.name));
      out.push({ name: f.name, ok: true, ...(message ? { message } : {}) });
    } catch (e) {
      out.push({ name: f.name, ok: false, error: e instanceof Error ? e.message : String(e) });
    }
  }
  return out;
}

/**
 * Print Set (§1194) — collate a Set, then compose it like any other print.
 *
 * ⚠ **Composed through the SAME `composePrint`**, so scaling, tiling, banners
 * and the 1:1 default are the code the Print dialog already uses. A second print
 * path for Sets would be a second place for `actual` to quietly become `fit`.
 *
 * ⚠ The collation is `sets/printSet.ts`, which touches no filesystem; the file
 * reading lives here, where it already does for everything else.
 */
/**
 * Resolve one Set entry to source bytes.
 *
 * ⚠ An entry can point at an OPEN document or at a path on disk; a Set survives
 * a restart by path, so both are normal and neither is a fallback.
 *
 * ⚠⚠ Exported because **Publish ▸ Combine (§1188) collates through the same
 * `collateSet`** rather than growing its own combiner — see
 * `sets/publish.ts`'s header for the near-duplicate that was written and
 * deleted on 2026-08-06. This reader is the impure half; `sets/printSet.ts`
 * touches no filesystem and must stay that way, which is why this lives here
 * and not beside `collateSet`.
 */
export async function readSetEntrySource(e: SetEntry): Promise<Uint8Array | null> {
  const rt = e.docId ? docRegistry.get(e.docId) : undefined;
  const raw = rt ? new Uint8Array(rt.pdfBytes) : e.path ? new Uint8Array(await readPdfBytes(e.path)) : null;
  return raw ? await patchContentless(raw) : null;
}

export async function composeSetForPrint(
  set: PdfSet,
  job: PrintJob,
  options: Partial<PrintSetOptions> = {},
): Promise<PrintComposeResult & { collation: CollatedSet }> {
  const collation = await collateSet(set, readSetEntrySource, options);
  if (!collation.printed.length) {
    // ⚠ A refusal, not an empty job — the same rule `composePrint` follows. The
    // message names the reason, since "nothing printed" from a Set with sheets
    // in it is otherwise baffling.
    throw new EmptySelectionError(
      `Nothing in this Set could be printed (${describeCollation(collation)}).`,
    );
  }
  // ⚠ `pages: "all"` over the COLLATED document: the Set's own selection already
  // happened, and applying a page range on top would index into the collated
  // stack rather than into any sheet the user can name.
  const composed = await composePrint({
    bytes: collation.bytes,
    job: { ...job, pages: "all" },
    ctx: { current: 0, selected: [] },
    sheetNames: collation.printed.map((e) => e.pageLabel || null),
  });
  return { ...composed, excluded: { hidden: 0, noPrint: 0 }, collation };
}
