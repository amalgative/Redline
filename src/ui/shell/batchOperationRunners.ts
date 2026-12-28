import type { MutableRefObject } from "react";
import type { BatchFileResult, BatchOp, BatchSecurityOptions, BatchSlipOptions } from "../../engine/batch/batch";
import type { LinkHit, SheetRef, TextPiece } from "../../engine/batch/batchLink";
import { macroBatchHost } from "../../engine/batch/macroBatchHostRegistry";
import type { MacroBatchFileResult } from "../../engine/batch/batchMacro";
import { conductor } from "../../engine/conductor/conductor";
import { docRegistry } from "../../engine/documents/registry";
import { PdfJsRenderer } from "../../engine/render/PdfJsRenderer";
import {
  listDirectory,
  ocrPage,
  pickFolder,
  pickSaveDirectory,
  readPdfBytes,
  signDocument,
  writeFileBytes,
} from "../../ipc/commands";
import { orderedSetEntries } from "../../state/setsStore";
import { currentAuthor } from "../../state/authorStore";
import { useDocumentsStore } from "../../state/documentsStore";
import type { QuantityDeltaRow } from "../../engine/measure/quantityAudit";
import { useAppStore } from "../../state/store";
import { askPassword } from "../../state/passwordStore";

export interface BatchOcrOptions {
  lang: string;
  dpi: number;
  deskew: boolean;
}

export interface BatchSignOptions {
  id: string;
  passphrase: string;
  name: string;
  reason: string;
  location: string;
  timestampUrl: string;
  certify: string;
}

export interface BatchRunnerContext {
  batchFiles: string[];
  slipFiles: string[];
  batchAbortRef: MutableRefObject<AbortController | null>;
  compareRunRef: MutableRefObject<{ cancel: () => void } | null>;
  setError: (msg: string | null) => void;
  setBatchResults: (rows: BatchFileResult[] | null) => void;
  setBatchSummary: (msg: string | null) => void;
  setBatchRunning: (state: { index: number; total: number; name: string } | null) => void;
  setSlipQuantityDeltas: (rows: QuantityDeltaRow[] | null) => void;
  reportBatchProgress: (label: string, index: number, total: number, detail: string) => void;
  clearBatchRunState: () => void;
}

export interface MacroRunnerContext {
  macroFiles: string[];
  macroSetInputs: { name: string; bytes: Uint8Array }[] | null;
  macroText: string;
  macroContinue: boolean;
  macroAbortRef: MutableRefObject<AbortController | null>;
  cancelScriptRun: () => void;
  setError: (msg: string | null) => void;
  setMacroFiles: (files: string[]) => void;
  setMacroSetInputs: (inputs: { name: string; bytes: Uint8Array }[] | null) => void;
  setMacroSourceLabel: (label: string | null) => void;
  setMacroRunning: (state: { index: number; total: number; name: string } | null) => void;
  setMacroResults: (rows: MacroBatchFileResult[] | null) => void;
  setMacroSummary: (msg: string | null) => void;
}

async function deskewPngDataUrl(dataUrl: string): Promise<string> {
  const img = new Image();
  await new Promise<void>((res, rej) => {
    img.onload = () => res();
    img.onerror = () => rej(new Error("the page raster could not be decoded"));
    img.src = dataUrl;
  });
  const c = document.createElement("canvas");
  c.width = img.naturalWidth;
  c.height = img.naturalHeight;
  const ctx = c.getContext("2d", { willReadFrequently: true });
  if (!ctx) return dataUrl;
  ctx.drawImage(img, 0, 0);
  const bmp = ctx.getImageData(0, 0, c.width, c.height);
  const [{ deskewAsync, detectSkewAsync }, { worthCorrecting }] = await Promise.all([
    import("../../engine/ocr/worker"),
    import("../../engine/ocr/pageSkew"),
  ]);
  const angle = await detectSkewAsync(bmp);
  if (!worthCorrecting(angle)) return dataUrl;
  const straight = await deskewAsync(bmp, -angle);
  const out = document.createElement("canvas");
  out.width = straight.width;
  out.height = straight.height;
  const octx = out.getContext("2d");
  if (!octx) return dataUrl;
  octx.putImageData(new ImageData(straight.data, straight.width, straight.height), 0, 0);
  return out.toDataURL("image/png");
}

/** Read multiple PDF files from disk as `{ name, bytes }` batch inputs. */
async function readBatchFiles(paths: string[]) {
  const out = [];
  for (const path of paths) {
    out.push({ name: path.split(/[\\/]/).pop() ?? path, bytes: new Uint8Array(await readPdfBytes(path)) });
  }
  return out;
}

export async function pickMacroFolderRun(ctx: Pick<MacroRunnerContext, "setError" | "setMacroSetInputs" | "setMacroSourceLabel" | "setMacroFiles">) {
  try {
    const dir = await pickFolder();
    if (!dir) return;
    const entries = await listDirectory(dir);
    const pdfs = entries
      .filter((e) => !e.isDir && /\.pdf$/i.test(e.name))
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((e) => e.path);
    if (pdfs.length === 0) {
      ctx.setError(`No PDF files found in ${dir}.`);
      return;
    }
    ctx.setError(null);
    ctx.setMacroSetInputs(null);
    ctx.setMacroSourceLabel(`Folder: ${dir.split(/[\\/]/).pop() || dir}`);
    ctx.setMacroFiles(pdfs);
  } catch (e) {
    ctx.setError(e instanceof Error ? e.message : String(e));
  }
}

export async function useOpenSetForMacroRun(ctx: Pick<MacroRunnerContext, "setError" | "setMacroSetInputs" | "setMacroSourceLabel" | "setMacroFiles">) {
  try {
    const entries = orderedSetEntries();
    if (!entries.length) {
      ctx.setError("Open a Set with sheets first.");
      return;
    }
    const { readSetEntrySource } = await import("../../engine/print/printRun");
    const seen = new Set<string>();
    const docs: { name: string; bytes: Uint8Array }[] = [];
    for (const e of entries) {
      const key = e.path || e.docId || e.fileName;
      if (seen.has(key)) continue;
      seen.add(key);
      const bytes = await readSetEntrySource(e);
      if (bytes) docs.push({ name: e.fileName, bytes });
    }
    if (!docs.length) {
      ctx.setError("None of the open Set's source files could be read.");
      return;
    }
    ctx.setError(null);
    ctx.setMacroFiles(docs.map((d) => d.name));
    ctx.setMacroSetInputs(docs);
    ctx.setMacroSourceLabel("Open Set");
  } catch (e) {
    ctx.setError(e instanceof Error ? e.message : String(e));
  }
}

export async function executeScriptBatch(ctx: MacroRunnerContext) {
  if (!ctx.macroFiles.length) return;
  const [{ macroBatchProblem, runMacroBatch, summarizeMacroBatch }, { parseMacro }] = await Promise.all([
    import("../../engine/batch/batchMacro"),
    import("../../engine/macro/macro"),
  ]);
  const parsed = parseMacro(ctx.macroText);
  if (!parsed.ok) {
    ctx.setError(parsed.error);
    return;
  }
  const problem = macroBatchProblem(parsed.macro, (n) => conductor.has(n));
  if (problem) {
    ctx.setError(problem);
    return;
  }
  const host = macroBatchHost();
  if (!host) {
    ctx.setError("Running a macro over many files needs a window that can open documents.");
    return;
  }
  const wasActive = useDocumentsStore.getState().activeDocId;
  try {
    ctx.setError(null);
    ctx.setMacroResults(null);
    ctx.setMacroSummary(null);
    const dir = await pickSaveDirectory();
    if (dir === null) return;
    const inputs =
      ctx.macroSetInputs && ctx.macroSetInputs.length > 0 ? ctx.macroSetInputs : await readBatchFiles(ctx.macroFiles);
    const ac = new AbortController();
    ctx.macroAbortRef.current = ac;
    const result = await runMacroBatch(inputs, parsed.macro, host, {
      ...(ctx.macroContinue ? { continueOnError: true } : {}),
      signal: ac.signal,
      secret: (req) =>
        askPassword({
          name: `step ${req.index + 1} — ${req.action}`,
          reason: "macro",
          attempt: 1,
          question:
            `This macro's step ${req.index + 1} (${req.action}) needs the ${req.field}. ` +
            `Macro files never store passwords, so it was not saved with the recording.`,
        }),
      onProgress: (index, name) => {
        ctx.setMacroRunning({ index, total: inputs.length, name });
        useAppStore.getState().setJobProgress({
          id: "macro-batch",
          label: `Script: ${parsed.macro.name}`,
          current: index,
          total: inputs.length,
          detail: name,
          cancel: ctx.cancelScriptRun,
        });
      },
    });
    for (const f of result.files) {
      await writeFileBytes(dir ? `${dir}/${f.name}` : f.name, f.bytes);
    }
    ctx.setMacroResults(result.results);
    ctx.setMacroSummary(summarizeMacroBatch(result));
  } catch (e) {
    ctx.setError(e instanceof Error ? e.message : String(e));
  } finally {
    ctx.macroAbortRef.current = null;
    useAppStore.getState().setJobProgress(null);
    ctx.setMacroRunning(null);
    if (wasActive && docRegistry.has(wasActive)) useDocumentsStore.getState().setActiveDoc(wasActive);
  }
}

export async function executeSlipSheetOp(ctx: BatchRunnerContext, opts: BatchSlipOptions = {}) {
  if (!ctx.batchFiles.length || !ctx.slipFiles.length) return;
  try {
    ctx.setError(null);
    ctx.setBatchResults(null);
    const dir = await pickSaveDirectory();
    if (dir === null) return;
    const { runSlipSheet, summarize } = await import("../../engine/batch/batch");
    const targets = await readBatchFiles(ctx.batchFiles);
    const replacements = await readBatchFiles(ctx.slipFiles);
    const author = currentAuthor();
    const diffPage = opts.autoCloudDiffs
      ? async (args: {
          oldBytes: Uint8Array;
          oldPage: number;
          newBytes: Uint8Array;
          newPage: number;
          outPage: number;
        }) => {
          const [{ allMarkups, runCompare }, { bytesSource }] = await Promise.all([
            import("../../engine/compare/compareRun"),
            import("../../engine/compare/rasterSource"),
          ]);
          const [origSrc, revSrc] = await Promise.all([
            bytesSource(args.oldBytes),
            bytesSource(args.newBytes),
          ]);
          try {
            const summary = await new Promise<import("../../engine/compare/compareRun").CompareSummary>((resolve) => {
              runCompare(
                {
                  original: origSrc,
                  revised: revSrc,
                  pages: [{ original: args.oldPage, revised: args.newPage }],
                  author,
                },
                { onProgress: () => {}, onDone: resolve },
              );
            });
            return allMarkups(summary).map((m) => ({ ...m, page: args.outPage }));
          } finally {
            origSrc.dispose?.();
            revSrc.dispose?.();
          }
        }
      : undefined;
    const ac = new AbortController();
    ctx.batchAbortRef.current = ac;
    const result = await runSlipSheet(
      targets,
      replacements,
      (index, name) => ctx.reportBatchProgress("Batch Slip Sheet", index, targets.length, name),
      { ...opts, ...(diffPage ? { diffPage } : {}) },
      ac.signal,
    );
    for (const f of result.files) await writeFileBytes(dir ? `${dir}/${f.name}` : f.name, f.bytes);
    ctx.setBatchResults(result.results);
    ctx.setBatchSummary(summarize(result));
    ctx.setSlipQuantityDeltas(result.quantityDeltas ?? null);
  } catch (e) {
    ctx.setError(e instanceof Error ? e.message : String(e));
  } finally {
    ctx.clearBatchRunState();
  }
}

export async function executeBatchOverlayOp(ctx: BatchRunnerContext, opts?: { name?: string }) {
  if (!ctx.batchFiles.length) return;
  try {
    ctx.setError(null);
    ctx.setBatchResults(null);
    const dir = await pickSaveDirectory();
    if (dir === null) return;
    const { runBatchOverlay, summarizeOverlay } = await import("../../engine/batch/batchOverlay");
    const inputs = await readBatchFiles(ctx.batchFiles);
    const ac = new AbortController();
    ctx.batchAbortRef.current = ac;
    ctx.reportBatchProgress("Batch Overlay", 0, inputs.length, inputs[0]?.name ?? "");
    const res = await runBatchOverlay(
      inputs,
      { ...(opts?.name?.trim() ? { name: opts.name.trim() } : {}) },
      (index, total, name) => ctx.reportBatchProgress("Batch Overlay", index, total, name),
      ac.signal,
    );
    for (const f of res.files) await writeFileBytes(dir ? `${dir}/${f.name}` : f.name, f.bytes);
    ctx.setBatchResults([
      ...res.layers.map((name) => ({ input: name, outputs: res.files.map((f) => f.name), note: "layer" })),
      ...res.failed.map((f) => ({ input: f.input, outputs: [], error: f.error })),
    ]);
    ctx.setBatchSummary(summarizeOverlay(res));
  } catch (e) {
    ctx.setError(e instanceof Error ? e.message : String(e));
  } finally {
    ctx.clearBatchRunState();
  }
}

export async function executeBatchCompareOp(
  ctx: BatchRunnerContext,
  opts?: { sensitivity?: "low" | "normal" | "high"; autoAlign?: boolean; suffix?: string },
) {
  if (!ctx.batchFiles.length || !ctx.slipFiles.length) return;
  try {
    ctx.setError(null);
    ctx.setBatchResults(null);
    const dir = await pickSaveDirectory();
    if (dir === null) return;
    const { runBatchCompare, summarizeCompare } = await import("../../engine/batch/batchCompare");
    const originals = await readBatchFiles(ctx.batchFiles);
    const revised = await readBatchFiles(ctx.slipFiles);
    const sens =
      opts?.sensitivity === "low"
        ? { tolerance: 4, minPixels: 24 }
        : opts?.sensitivity === "high"
          ? { tolerance: 1, minPixels: 6 }
          : { tolerance: 2, minPixels: 12 };
    const diffOpts = {
      ...sens,
      ...(opts?.autoAlign !== undefined ? { maxShift: opts.autoAlign ? 24 : 0 } : {}),
    };
    const suffix = opts?.suffix?.trim();
    const run = runBatchCompare(
      originals,
      revised,
      {
        author: currentAuthor(),
        diff: diffOpts,
        ...(suffix ? { suffix } : {}),
      },
      {
        onProgress: (index, total, name) => ctx.reportBatchProgress("Batch Compare", index, total, name),
      },
    );
    ctx.compareRunRef.current = run;
    const result = await run.done;
    ctx.compareRunRef.current = null;
    for (const f of result.files) await writeFileBytes(dir ? `${dir}/${f.name}` : f.name, f.bytes);
    ctx.setBatchResults(
      result.results.map((r) => ({
        input: `${r.input} ↔ ${r.comparedWith}`,
        outputs: r.outputs,
        ...(r.error
          ? { error: r.error }
          : r.outputs.length
            ? {}
            : { note: `no differences (${r.pagesCompared} page${r.pagesCompared === 1 ? "" : "s"} compared)` }),
      })),
    );
    ctx.setBatchSummary(summarizeCompare(result));
  } catch (e) {
    ctx.setError(e instanceof Error ? e.message : String(e));
  } finally {
    ctx.compareRunRef.current = null;
    ctx.clearBatchRunState();
  }
}

export async function executeBatchLinkOp(ctx: BatchRunnerContext) {
  if (!ctx.batchFiles.length) return;
  try {
    ctx.setError(null);
    ctx.setBatchResults(null);
    const dir = await pickSaveDirectory();
    if (dir === null) return;
    const [
      { buildSheetIndex, findSheetReferences, writeSheetLinks },
      { linkPiecesForPage },
      { summarize },
    ] = await Promise.all([
      import("../../engine/batch/batchLink"),
      import("../../engine/batch/linkPieces"),
      import("../../engine/batch/batch"),
    ]);

    const loaded: {
      name: string;
      bytes: Uint8Array;
      labels: (string | null)[];
      pages: number;
      labelsFailed: boolean;
    }[] = [];
    const ac = new AbortController();
    ctx.batchAbortRef.current = ac;
    for (const [i, path] of ctx.batchFiles.entries()) {
      if (ac.signal.aborted) break;
      const name = path.split(/[\\/]/).pop() ?? path;
      ctx.reportBatchProgress("Batch Link", i, ctx.batchFiles.length, name);
      const bytes = new Uint8Array(await readPdfBytes(path));
      const r = new PdfJsRenderer();
      await r.load(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer);
      let labels: (string | null)[] = [];
      let labelsFailed = false;
      try {
        labels = (await r.pageLabels()) ?? [];
      } catch {
        labelsFailed = true;
      }
      loaded.push({ name, bytes, labels, pages: r.pageCount(), labelsFailed });
      r.destroy();
    }

    const sheets: SheetRef[] = [];
    for (const f of loaded) {
      for (let p = 0; p < f.pages; p++) {
        const label = (f.labels[p] ?? "").trim() || (f.pages === 1 ? f.name.replace(/\.[^.]+$/, "") : "");
        if (label) sheets.push({ sheet: label, file: f.name, page: p });
      }
    }
    const index = buildSheetIndex(sheets);

    const results: BatchFileResult[] = [];
    const outFiles: { name: string; bytes: Uint8Array }[] = [];
    for (const [i, f] of loaded.entries()) {
      if (ac.signal.aborted) {
        results.push({ input: f.name, outputs: [], error: "cancelled" });
        continue;
      }
      ctx.reportBatchProgress("Batch Link", i, loaded.length, f.name);
      try {
        const r = new PdfJsRenderer();
        await r.load(f.bytes.buffer.slice(f.bytes.byteOffset, f.bytes.byteOffset + f.bytes.byteLength) as ArrayBuffer);
        const hits: LinkHit[] = [];
        const unreadable: { geometry: number[]; text: number[] } = { geometry: [], text: [] };
        for (let p = 0; p < f.pages; p++) {
          let geo;
          try {
            geo = await r.pageGeometry(p);
          } catch {
            unreadable.geometry.push(p);
            continue;
          }
          let runs;
          try {
            runs = await r.getPageTextRuns(p);
          } catch {
            unreadable.text.push(p);
            continue;
          }
          const pieces: TextPiece[] = linkPiecesForPage(runs, geo);
          const selfSheet = (f.labels[p] ?? "").trim() || f.name.replace(/\.[^.]+$/, "");
          hits.push(...findSheetReferences(pieces, p, index, { file: f.name, sheet: selfSheet }));
        }
        r.destroy();
        const written = await writeSheetLinks(f.bytes, hits, f.name);
        const gaps: string[] = [];
        if (unreadable.geometry.length) {
          gaps.push(
            `${unreadable.geometry.length} page(s) left unlinked — the page geometry could not ` +
              `be read, and a link placed without it would open the wrong part of the sheet`,
          );
        }
        if (unreadable.text.length) {
          gaps.push(`${unreadable.text.length} page(s) left unlinked — the text could not be read`);
        }
        if (f.labelsFailed) {
          gaps.push(`this file's sheet numbers could not be read, so nothing links TO its sheets`);
        }
        const note = (base: string) => [base, ...gaps].filter(Boolean).join("; ");
        if (written.written) {
          outFiles.push({ name: f.name, bytes: written.bytes });
          results.push({
            input: f.name,
            outputs: [f.name],
            ...(gaps.length ? { note: note("").replace(/^; /, "") } : {}),
          });
        } else {
          results.push({ input: f.name, outputs: [], note: note("no sheet references found") });
        }
      } catch (e) {
        results.push({ input: f.name, outputs: [], error: e instanceof Error ? e.message : String(e) });
      }
    }

    for (const f of outFiles) await writeFileBytes(dir ? `${dir}/${f.name}` : f.name, f.bytes);
    ctx.setBatchResults(results);
    ctx.setBatchSummary(summarize({ files: outFiles, results }));
  } catch (e) {
    ctx.setError(e instanceof Error ? e.message : String(e));
  } finally {
    ctx.setBatchRunning(null);
  }
}

export async function executeBatchOp(ctx: BatchRunnerContext, op: BatchOp) {
  if (!ctx.batchFiles.length) return;
  try {
    ctx.setError(null);
    ctx.setBatchResults(null);
    const toPrinter =
      op.kind === "print" && "printer" in op.job.target && !!op.job.target.printer
        ? op.job.target.printer
        : null;
    const dir = toPrinter ? "" : await pickSaveDirectory();
    if (dir === null) return;
    const { runBatch, summarize } = await import("../../engine/batch/batch");
    const inputs = await readBatchFiles(ctx.batchFiles);
    const ac = new AbortController();
    ctx.batchAbortRef.current = ac;
    const result = await runBatch(
      inputs,
      op,
      (index, name) => ctx.reportBatchProgress(`Batch ${op.kind}`, index, inputs.length, name),
      ac.signal,
    );
    if (toPrinter && op.kind === "print") {
      const { spoolComposedFiles } = await import("../../engine/print/printRun");
      const spooled = await spoolComposedFiles(
        result.files,
        toPrinter,
        op.job,
        (index, name) => ctx.reportBatchProgress("Batch Print", index, result.files.length, name),
      );
      const failed = new Map(spooled.filter((x) => !x.ok).map((x) => [x.name, x.error ?? "spooling failed"]));
      for (const r of result.results) {
        const bad = r.outputs.map((n) => failed.get(n)).find(Boolean);
        if (bad) {
          r.error = bad;
          r.outputs = [];
        }
      }
      result.files = result.files.filter((f) => !failed.has(f.name));
    } else {
      for (const f of result.files) {
        await writeFileBytes(dir ? `${dir}/${f.name}` : f.name, f.bytes);
      }
    }
    ctx.setBatchResults(result.results);
    ctx.setBatchSummary(summarize(result));
  } catch (e) {
    ctx.setError(e instanceof Error ? e.message : String(e));
  } finally {
    ctx.clearBatchRunState();
  }
}

export async function executeBatchOcrOp(ctx: BatchRunnerContext, opts: BatchOcrOptions) {
  if (!ctx.batchFiles.length) return;
  try {
    ctx.setError(null);
    ctx.setBatchResults(null);
    const dir = await pickSaveDirectory();
    if (dir === null) return;
    const [{ loadPdfJsOcrDoc, runBatchOcr }, { summarize }, inputs] = await Promise.all([
      import("../../engine/batch/batchOcr"),
      import("../../engine/batch/batch"),
      readBatchFiles(ctx.batchFiles),
    ]);
    const ac = new AbortController();
    ctx.batchAbortRef.current = ac;
    const res = await runBatchOcr(
      inputs,
      opts,
      {
        loadDoc: loadPdfJsOcrDoc,
        recognise: (imageBase64, lang, dpi, pageRotation) =>
          ocrPage({ imageBase64, lang, dpi, pageRotation }),
        deskew: deskewPngDataUrl,
      },
      (index, total, name) => ctx.reportBatchProgress("Batch OCR", index, total, name),
      ac.signal,
    );
    for (const f of res.files) {
      await writeFileBytes(dir ? `${dir}/${f.name}` : f.name, f.bytes);
    }
    ctx.setBatchResults(res.results);
    ctx.setBatchSummary(summarize(res));
  } catch (e) {
    ctx.setError(e instanceof Error ? e.message : String(e));
  } finally {
    ctx.clearBatchRunState();
  }
}

export async function executeBatchSignOp(ctx: BatchRunnerContext, opts: BatchSignOptions) {
  if (!ctx.batchFiles.length) return;
  try {
    ctx.setError(null);
    ctx.setBatchResults(null);
    const dir = await pickSaveDirectory();
    if (dir === null) return;
    const { summarize } = await import("../../engine/batch/batch");
    const ac = new AbortController();
    ctx.batchAbortRef.current = ac;
    const results: BatchFileResult[] = [];
    const outputs: { name: string; bytes: Uint8Array }[] = [];
    for (let i = 0; i < ctx.batchFiles.length; i++) {
      const path = ctx.batchFiles[i];
      const name = path.split(/[\\/]/).pop() ?? path;
      if (ac.signal.aborted) {
        results.push({ input: name, outputs: [], error: "cancelled" });
        continue;
      }
      ctx.reportBatchProgress("Batch Sign & Seal", i, ctx.batchFiles.length, name);
      try {
        const raw = await readPdfBytes(path);
        const outputPath = dir ? `${dir}/${name}` : name;
        await signDocument({
          pdf: new Uint8Array(raw),
          outputPath,
          id: opts.id,
          passphrase: opts.passphrase,
          name: opts.name,
          reason: opts.reason,
          location: opts.location,
          timestampUrl: opts.timestampUrl,
          certify: opts.certify,
        });
        outputs.push({ name, bytes: new Uint8Array(0) });
        results.push({ input: name, outputs: [name], note: opts.certify ? "certified" : "signed" });
      } catch (e) {
        results.push({ input: name, outputs: [], error: e instanceof Error ? e.message : String(e) });
      }
    }
    ctx.setBatchResults(results);
    ctx.setBatchSummary(summarize({ files: outputs, results }));
  } catch (e) {
    ctx.setError(e instanceof Error ? e.message : String(e));
  } finally {
    ctx.clearBatchRunState();
  }
}

export async function executeBatchSecurityOp(ctx: BatchRunnerContext, opts: BatchSecurityOptions) {
  if (!ctx.batchFiles.length) return;
  try {
    ctx.setError(null);
    ctx.setBatchResults(null);
    const dir = await pickSaveDirectory();
    if (dir === null) return;
    const [{ runBatchSecurity, summarize }, inputs] = await Promise.all([
      import("../../engine/batch/batch"),
      readBatchFiles(ctx.batchFiles),
    ]);
    const ac = new AbortController();
    ctx.batchAbortRef.current = ac;
    const res = await runBatchSecurity(
      inputs,
      opts,
      (index, name) => ctx.reportBatchProgress("Batch Security", index, inputs.length, name),
      ac.signal,
    );
    for (const f of res.files) {
      await writeFileBytes(dir ? `${dir}/${f.name}` : f.name, f.bytes);
    }
    ctx.setBatchResults(res.results);
    ctx.setBatchSummary(summarize(res));
  } catch (e) {
    ctx.setError(e instanceof Error ? e.message : String(e));
  } finally {
    ctx.clearBatchRunState();
  }
}
