import { useCallback, useRef, useState } from "react";
import type { BatchFileResult, BatchOp, BatchSecurityOptions, BatchSlipOptions } from "../../engine/batch/batch";
import type { LinkHit, SheetRef, TextPiece } from "../../engine/batch/batchLink";
import { macroBatchHost } from "../../engine/batch/macroBatchHostRegistry";
import type { MacroBatchFileResult } from "../../engine/batch/batchMacro";
import { conductor } from "../../engine/conductor/conductor";
import { docRegistry } from "../../engine/documents/registry";
import { PdfJsRenderer } from "../../engine/render/PdfJsRenderer";
import { listDirectory, ocrPage, pickFolder, pickSaveDirectory, readPdfBytes, signDocument, writeFileBytes } from "../../ipc/commands";
import { orderedSetEntries } from "../../state/setsStore";
import { currentAuthor } from "../../state/authorStore";
import { useDocumentsStore } from "../../state/documentsStore";
import type { QuantityDeltaRow } from "../../engine/measure/quantityAudit";
import { useAppStore } from "../../state/store";
import { askPassword } from "../../state/passwordStore";
import type { BatchKind } from "../BatchDialog";

interface BatchOperationsDeps {
  setError: (msg: string | null) => void;
}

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

/**
 * Multi-file Automate batch and macro-runner state + handlers extracted from `App.tsx`.
 */
export function useBatchOperations({ setError }: BatchOperationsDeps) {
  const [batchKind, setBatchKind] = useState<BatchKind | null>(null);
  const [batchFiles, setBatchFiles] = useState<string[]>([]);
  const [slipFiles, setSlipFiles] = useState<string[]>([]);
  const [batchRunning, setBatchRunning] = useState<{ index: number; total: number; name: string } | null>(null);
  /**
   * The in-flight §380 comparison, so closing the dialog can stop it.
   *
   * ⚠ Only Batch Compare needs this. The other batches are byte edits measured
   * in milliseconds per file; this one rasterizes every page of every pair, so
   * abandoning the dialog without cancelling leaves minutes of work running and
   * then writes files nobody is waiting for.
   */
  const compareRunRef = useRef<{ cancel: () => void } | null>(null);
  const batchAbortRef = useRef<AbortController | null>(null);
  const cancelBatch = useCallback(() => {
    batchAbortRef.current?.abort();
    compareRunRef.current?.cancel();
  }, []);
  const reportBatchProgress = useCallback(
    (label: string, index: number, total: number, detail: string) => {
      setBatchRunning({ index, total, name: detail });
      useAppStore.getState().setJobProgress({
        id: "batch",
        label,
        current: index + 1,
        total,
        detail,
        cancel: cancelBatch,
      });
    },
    [cancelBatch],
  );
  const clearBatchRunState = useCallback(() => {
    batchAbortRef.current = null;
    compareRunRef.current = null;
    setBatchRunning(null);
    const cur = useAppStore.getState().jobProgress;
    if (cur?.id === "batch") useAppStore.getState().setJobProgress(null);
  }, []);
  const [batchResults, setBatchResults] = useState<BatchFileResult[] | null>(null);
  const [batchSummary, setBatchSummary] = useState<string | null>(null);
  const [slipQuantityDeltas, setSlipQuantityDeltas] = useState<QuantityDeltaRow[] | null>(null);

  const openBatch = useCallback((kind: BatchKind) => {
    setBatchKind(kind);
    setBatchFiles([]);
    setSlipFiles([]);
    setBatchResults(null);
    setBatchSummary(null);
    setSlipQuantityDeltas(null);
  }, []);

  /* ── Automate ▸ Script… — §39.0's macro runner over MANY FILES ──────────── */
  const [macroOpen, setMacroOpen] = useState(false);
  const [macroFiles, setMacroFiles] = useState<string[]>([]);
  const [macroSetInputs, setMacroSetInputs] = useState<{ name: string; bytes: Uint8Array }[] | null>(null);
  const [macroSourceLabel, setMacroSourceLabel] = useState<string | null>(null);
  const [macroText, setMacroText] = useState("");
  const [macroContinue, setMacroContinue] = useState(false);
  const [macroRunning, setMacroRunning] = useState<{ index: number; total: number; name: string } | null>(null);
  const [macroResults, setMacroResults] = useState<MacroBatchFileResult[] | null>(null);
  const [macroSummary, setMacroSummary] = useState<string | null>(null);
  const macroAbortRef = useRef<AbortController | null>(null);

  const openMacroRunner = useCallback(() => {
    setMacroOpen(true);
    setMacroFiles([]);
    setMacroSetInputs(null);
    setMacroSourceLabel(null);
    setMacroResults(null);
    setMacroSummary(null);
  }, []);

  const pickMacroFiles = useCallback((picked: string[]) => {
    setMacroSetInputs(null);
    setMacroSourceLabel(null);
    setMacroFiles(picked);
  }, []);

  const pickMacroFolder = useCallback(async () => {
    try {
      const dir = await pickFolder();
      if (!dir) return;
      const entries = await listDirectory(dir);
      const pdfs = entries
        .filter((e) => !e.isDir && /\.pdf$/i.test(e.name))
        .sort((a, b) => a.name.localeCompare(b.name))
        .map((e) => e.path);
      if (pdfs.length === 0) {
        setError(`No PDF files found in ${dir}.`);
        return;
      }
      setError(null);
      setMacroSetInputs(null);
      setMacroSourceLabel(`Folder: ${dir.split(/[\\/]/).pop() || dir}`);
      setMacroFiles(pdfs);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [setError]);

  const useOpenSetForMacro = useCallback(async () => {
    try {
      const entries = orderedSetEntries();
      if (!entries.length) {
        setError("Open a Set with sheets first.");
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
        setError("None of the open Set's source files could be read.");
        return;
      }
      setError(null);
      setMacroFiles(docs.map((d) => d.name));
      setMacroSetInputs(docs);
      setMacroSourceLabel("Open Set");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [setError]);

  const cancelScriptRun = useCallback(() => {
    macroAbortRef.current?.abort();
  }, []);

  /**
   * Run the macro over the chosen files.
   *
   * ⚠⚠ **The refusals happen BEFORE the folder is chosen**, which is this
   * file's rule for every batch: cancelling must cost nothing, and a run refused
   * after the picker has been answered has spent the user's attention for
   * nothing. The dialog already shows the same sentence — this re-asks the
   * ENGINE rather than trusting the dialog's copy, because the two can only
   * agree if one of them is the authority.
   *
   * ⚠ The previously active document is restored afterwards. Every file the
   * batch opens becomes the active one in turn (that is how the steps reach it),
   * so without this a run leaves the user looking at whatever dockview activated
   * when the last worker closed.
   */
  const runScriptBatch = useCallback(async () => {
    if (!macroFiles.length) return;
    const [{ macroBatchProblem, runMacroBatch, summarizeMacroBatch }, { parseMacro }] = await Promise.all([
      import("../../engine/batch/batchMacro"),
      import("../../engine/macro/macro"),
    ]);
    const parsed = parseMacro(macroText);
    if (!parsed.ok) {
      setError(parsed.error);
      return;
    }
    const problem = macroBatchProblem(parsed.macro, (n) => conductor.has(n));
    if (problem) {
      setError(problem);
      return;
    }
    const host = macroBatchHost();
    if (!host) {
      setError("Running a macro over many files needs a window that can open documents.");
      return;
    }
    const wasActive = useDocumentsStore.getState().activeDocId;
    try {
      setError(null);
      setMacroResults(null);
      setMacroSummary(null);
      const dir = await pickSaveDirectory();
      if (dir === null) return;
      const inputs = macroSetInputs && macroSetInputs.length > 0 ? macroSetInputs : await readBatchFiles(macroFiles);
      const ac = new AbortController();
      macroAbortRef.current = ac;
      const result = await runMacroBatch(inputs, parsed.macro, host, {
        ...(macroContinue ? { continueOnError: true } : {}),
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
          setMacroRunning({ index, total: inputs.length, name });
          useAppStore.getState().setJobProgress({
            id: "macro-batch",
            label: `Script: ${parsed.macro.name}`,
            current: index,
            total: inputs.length,
            detail: name,
            cancel: cancelScriptRun,
          });
        },
      });
      for (const f of result.files) {
        await writeFileBytes(dir ? `${dir}/${f.name}` : f.name, f.bytes);
      }
      setMacroResults(result.results);
      setMacroSummary(summarizeMacroBatch(result));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      macroAbortRef.current = null;
      useAppStore.getState().setJobProgress(null);
      setMacroRunning(null);
      if (wasActive && docRegistry.has(wasActive)) useDocumentsStore.getState().setActiveDoc(wasActive);
    }
  }, [macroFiles, macroSetInputs, macroText, macroContinue, cancelScriptRun, setError]);

  /** §390 — pair each sheet with its new revision and swap the content. */
  const runSlipSheetOp = useCallback(async (opts: BatchSlipOptions = {}) => {
    if (!batchFiles.length || !slipFiles.length) return;
    try {
      setError(null);
      setBatchResults(null);
      const dir = await pickSaveDirectory();
      if (dir === null) return;
      const { runSlipSheet, summarize } = await import("../../engine/batch/batch");
      const targets = await readBatchFiles(batchFiles);
      const replacements = await readBatchFiles(slipFiles);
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
      batchAbortRef.current = ac;
      const result = await runSlipSheet(
        targets,
        replacements,
        (index, name) => reportBatchProgress("Batch Slip Sheet", index, targets.length, name),
        { ...opts, ...(diffPage ? { diffPage } : {}) },
        ac.signal,
      );
      for (const f of result.files) await writeFileBytes(dir ? `${dir}/${f.name}` : f.name, f.bytes);
      setBatchResults(result.results);
      setBatchSummary(summarize(result));
      setSlipQuantityDeltas(result.quantityDeltas ?? null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      clearBatchRunState();
    }
  }, [batchFiles, slipFiles, setError, reportBatchProgress, clearBatchRunState]);

  /** §382 Batch Overlay — stack a group of files, or one file's pages, as layers. */
  const runBatchOverlayOp = useCallback(async (opts?: { name?: string }) => {
    if (!batchFiles.length) return;
    try {
      setError(null);
      setBatchResults(null);
      const dir = await pickSaveDirectory();
      if (dir === null) return;
      const { runBatchOverlay, summarizeOverlay } = await import("../../engine/batch/batchOverlay");
      const inputs = await readBatchFiles(batchFiles);
      const ac = new AbortController();
      batchAbortRef.current = ac;
      reportBatchProgress("Batch Overlay", 0, inputs.length, inputs[0]?.name ?? "");
      const res = await runBatchOverlay(
        inputs,
        { ...(opts?.name?.trim() ? { name: opts.name.trim() } : {}) },
        (index, total, name) => reportBatchProgress("Batch Overlay", index, total, name),
        ac.signal,
      );
      for (const f of res.files) await writeFileBytes(dir ? `${dir}/${f.name}` : f.name, f.bytes);
      // ⚠ One output from many inputs, so the per-file rows report what each
      // input BECAME — a layer, or a failure — rather than a file it produced.
      setBatchResults([
        ...res.layers.map((name) => ({ input: name, outputs: res.files.map((f) => f.name), note: "layer" })),
        ...res.failed.map((f) => ({ input: f.input, outputs: [], error: f.error })),
      ]);
      setBatchSummary(summarizeOverlay(res));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      clearBatchRunState();
    }
  }, [batchFiles, setError, reportBatchProgress, clearBatchRunState]);

  /**
   * §380 Batch Compare — compare two groups of drawings and cloud the differences.
   *
   * ⚠ Unlike every other batch, this one can take minutes: it rasterizes every
   * page of every pair. `batchRunning` drives the dialog's progress line, and the
   * run is cancellable — closing the dialog mid-run must stop the work rather
   * than leave it burning a core and writing files nobody is waiting for.
   */
  const runBatchCompareOp = useCallback(
    async (opts?: { sensitivity?: "low" | "normal" | "high"; autoAlign?: boolean; suffix?: string }) => {
      if (!batchFiles.length || !slipFiles.length) return;
      try {
        setError(null);
        setBatchResults(null);
        // The output folder is chosen BEFORE any work, as with every other batch:
        // cancelling here must cost nothing, and asking after a long run would
        // strand the results.
        const dir = await pickSaveDirectory();
        if (dir === null) return;
        const { runBatchCompare, summarizeCompare } = await import("../../engine/batch/batchCompare");
        const originals = await readBatchFiles(batchFiles);
        const revised = await readBatchFiles(slipFiles);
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
            onProgress: (index, total, name) => reportBatchProgress("Batch Compare", index, total, name),
          },
        );
      compareRunRef.current = run;
      const result = await run.done;
      compareRunRef.current = null;
      for (const f of result.files) await writeFileBytes(dir ? `${dir}/${f.name}` : f.name, f.bytes);
      // ⚠ Mapped into the shared results shape, which carries only name/outputs/
      // error — the per-sheet difference counts live in the summary line, so a
      // sheet that compared clean is still listed rather than vanishing.
      setBatchResults(
        result.results.map((r) => ({
          input: `${r.input} ↔ ${r.comparedWith}`,
          outputs: r.outputs,
          ...(r.error
            ? { error: r.error }
            : r.outputs.length
              ? {}
              // ⚠ A `note`, NOT an error — identical sheets are the answer, not a
              // fault. It still says how many pages were read, so "compared and
              // clean" cannot be mistaken for "never compared".
              : { note: `no differences (${r.pagesCompared} page${r.pagesCompared === 1 ? "" : "s"} compared)` }),
        })),
      );
      setBatchSummary(summarizeCompare(result));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      compareRunRef.current = null;
      clearBatchRunState();
    }
  }, [batchFiles, slipFiles, setError, reportBatchProgress, clearBatchRunState]);

  /**
   * §378 Batch Link — turn every sheet-number reference in a group of files into
   * a link to the sheet it names.
   *
   * ⚠ Text extraction needs a RENDERER, so this lives here rather than in
   * `engine/batch/batchLink.ts`, which stays pure and tested. Each file gets a
   * throwaway renderer; they are destroyed as we go, because a drawing set is
   * eighty files and holding eighty pdf.js documents open would exhaust memory.
   *
   * ⚠ Runs in TWO passes. The index has to be complete before any file is
   * scanned — a reference on the first sheet to the last one must resolve, and a
   * single pass would only ever link backwards.
   */
  const runBatchLinkOp = useCallback(async () => {
    if (!batchFiles.length) return;
    try {
      setError(null);
      setBatchResults(null);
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
        /** The label read FAILED — this file's sheets are absent from the index. */
        labelsFailed: boolean;
      }[] = [];
      const ac = new AbortController();
      batchAbortRef.current = ac;
      // Pass 1: read every file's sheet numbers.
      for (const [i, path] of batchFiles.entries()) {
        if (ac.signal.aborted) break;
        const name = path.split(/[\\/]/).pop() ?? path;
        reportBatchProgress("Batch Link", i, batchFiles.length, name);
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

      // Pass 2: scan each file's text and write its links.
      const results: BatchFileResult[] = [];
      const outFiles: { name: string; bytes: Uint8Array }[] = [];
      for (const [i, f] of loaded.entries()) {
        if (ac.signal.aborted) {
          results.push({ input: f.name, outputs: [], error: "cancelled" });
          continue;
        }
        reportBatchProgress("Batch Link", i, loaded.length, f.name);
        try {
          const r = new PdfJsRenderer();
          await r.load(f.bytes.buffer.slice(f.bytes.byteOffset, f.bytes.byteOffset + f.bytes.byteLength) as ArrayBuffer);
          const hits: LinkHit[] = [];
          /** Pages left unlinked because an input could not be read. */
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
      setBatchResults(results);
      setBatchSummary(summarize({ files: outFiles, results }));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBatchRunning(null);
    }
  }, [batchFiles, setError]);

  const runBatchOp = useCallback(
    async (op: BatchOp) => {
      if (!batchFiles.length) return;
      try {
        setError(null);
        setBatchResults(null);
        const toPrinter =
          op.kind === "print" && "printer" in op.job.target && !!op.job.target.printer
            ? op.job.target.printer
            : null;
        const dir = toPrinter ? "" : await pickSaveDirectory();
        if (dir === null) return;
        const { runBatch, summarize } = await import("../../engine/batch/batch");
        const inputs = await readBatchFiles(batchFiles);
        const ac = new AbortController();
        batchAbortRef.current = ac;
        const result = await runBatch(
          inputs,
          op,
          (index, name) => reportBatchProgress(`Batch ${op.kind}`, index, inputs.length, name),
          ac.signal,
        );
        if (toPrinter && op.kind === "print") {
          const { spoolComposedFiles } = await import("../../engine/print/printRun");
          const spooled = await spoolComposedFiles(
            result.files,
            toPrinter,
            op.job,
            (index, name) => reportBatchProgress("Batch Print", index, result.files.length, name),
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
        setBatchResults(result.results);
        setBatchSummary(summarize(result));
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      } finally {
        clearBatchRunState();
      }
    },
    [batchFiles, setError, reportBatchProgress, clearBatchRunState],
  );

  /** Automate ▸ OCR… — recognise scanned pages across many PDFs. */
  const runBatchOcrOp = useCallback(
    async (opts: BatchOcrOptions) => {
      if (!batchFiles.length) return;
      try {
        setError(null);
        setBatchResults(null);
        const dir = await pickSaveDirectory();
        if (dir === null) return;
        const [{ loadPdfJsOcrDoc, runBatchOcr }, { summarize }, inputs] = await Promise.all([
          import("../../engine/batch/batchOcr"),
          import("../../engine/batch/batch"),
          readBatchFiles(batchFiles),
        ]);
        const ac = new AbortController();
        batchAbortRef.current = ac;
        const res = await runBatchOcr(
          inputs,
          opts,
          {
            loadDoc: loadPdfJsOcrDoc,
            recognise: (imageBase64, lang, dpi, pageRotation) =>
              ocrPage({ imageBase64, lang, dpi, pageRotation }),
            deskew: deskewPngDataUrl,
          },
          (index, total, name) => reportBatchProgress("Batch OCR", index, total, name),
          ac.signal,
        );
        for (const f of res.files) {
          await writeFileBytes(dir ? `${dir}/${f.name}` : f.name, f.bytes);
        }
        setBatchResults(res.results);
        setBatchSummary(summarize(res));
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      } finally {
        clearBatchRunState();
      }
    },
    [batchFiles, setError, reportBatchProgress, clearBatchRunState],
  );

  /** Automate ▸ Sign & Seal… — digitally sign or certify each chosen PDF. */
  const runBatchSignOp = useCallback(
    async (opts: BatchSignOptions) => {
      if (!batchFiles.length) return;
      try {
        setError(null);
        setBatchResults(null);
        const dir = await pickSaveDirectory();
        if (dir === null) return;
        const { summarize } = await import("../../engine/batch/batch");
        const ac = new AbortController();
        batchAbortRef.current = ac;
        const results: BatchFileResult[] = [];
        const outputs: { name: string; bytes: Uint8Array }[] = [];
        for (let i = 0; i < batchFiles.length; i++) {
          const path = batchFiles[i];
          const name = path.split(/[\\/]/).pop() ?? path;
          if (ac.signal.aborted) {
            results.push({ input: name, outputs: [], error: "cancelled" });
            continue;
          }
          reportBatchProgress("Batch Sign & Seal", i, batchFiles.length, name);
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
        setBatchResults(results);
        setBatchSummary(summarize({ files: outputs, results }));
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      } finally {
        clearBatchRunState();
      }
    },
    [batchFiles, setError, reportBatchProgress, clearBatchRunState],
  );

  /** Automate ▸ Batch Security… — encrypt each chosen PDF with AES-256 and permissions. */
  const runBatchSecurityOp = useCallback(
    async (opts: BatchSecurityOptions) => {
      if (!batchFiles.length) return;
      try {
        setError(null);
        setBatchResults(null);
        const dir = await pickSaveDirectory();
        if (dir === null) return;
        const [{ runBatchSecurity, summarize }, inputs] = await Promise.all([
          import("../../engine/batch/batch"),
          readBatchFiles(batchFiles),
        ]);
        const ac = new AbortController();
        batchAbortRef.current = ac;
        const res = await runBatchSecurity(
          inputs,
          opts,
          (index, name) => reportBatchProgress("Batch Security", index, inputs.length, name),
          ac.signal,
        );
        for (const f of res.files) {
          await writeFileBytes(dir ? `${dir}/${f.name}` : f.name, f.bytes);
        }
        setBatchResults(res.results);
        setBatchSummary(summarize(res));
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      } finally {
        clearBatchRunState();
      }
    },
    [batchFiles, setError, reportBatchProgress, clearBatchRunState],
  );

  return {
    batchKind,
    setBatchKind,
    batchFiles,
    setBatchFiles,
    slipFiles,
    setSlipFiles,
    batchRunning,
    cancelBatch,
    compareRunRef,
    batchResults,
    batchSummary,
    slipQuantityDeltas,
    openBatch,
    macroOpen,
    setMacroOpen,
    macroFiles,
    setMacroFiles: pickMacroFiles,
    macroSourceLabel,
    pickMacroFolder,
    useOpenSetForMacro,
    cancelScriptRun,
    macroText,
    setMacroText,
    macroContinue,
    setMacroContinue,
    macroRunning,
    macroResults,
    macroSummary,
    openMacroRunner,
    runScriptBatch,
    runSlipSheetOp,
    runBatchOverlayOp,
    runBatchCompareOp,
    runBatchLinkOp,
    runBatchOp,
    runBatchOcrOp,
    runBatchSignOp,
    runBatchSecurityOp,
  };
}
