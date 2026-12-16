import { useCallback, useState } from "react";
import type { CombineOptions } from "../../engine/documents/combine";
import type { CombineFileEntry } from "../CombineDialog";
import { docRegistry } from "../../engine/documents/registry";
import { uniqueDocumentName } from "../../engine/documents/uniqueName";
import type { SummaryOptions } from "../../engine/export/summaryReport";
import type { FlattenScope } from "../../engine/flatten/flatten";
import { pickDocumentSource, pickSavePdf, readPdfBytes, writeFileBytes } from "../../ipc/commands";
import { useCalibrationStore } from "../../state/calibrationStore";
import { useDocumentsStore } from "../../state/documentsStore";
import { resolvePageLabel } from "../../state/pageModelStore";
import { sceneOf, useSceneStore } from "../../state/sceneStore";
import { useSettingsStore } from "../../state/settingsStore";
import { fileNameOf } from "./appDocumentHelpers";

interface DocumentActionsDeps {
  openDocumentNames: () => string[];
  openPath: (path: string) => Promise<unknown>;
  openBytes: (name: string, pdfBytes: ArrayBuffer) => Promise<string | null>;
  finishOpen: (
    buf: ArrayBuffer,
    opts: { path: string | null; amedPath: string | null; name: string; markupsRaw: string | null },
  ) => Promise<string>;
  setError: (msg: string | null) => void;
  setNotice: (msg: string | null) => void;
  setLoading: (busy: boolean) => void;
}

/**
 * Document creation, markup summary, flatten/unflatten, and combine modal/handlers
 * extracted from `App.tsx`.
 */
export function useDocumentActions({
  openDocumentNames,
  openPath,
  openBytes,
  finishOpen,
  setError,
  setNotice,
  setLoading,
}: DocumentActionsDeps) {
  const [combineOpen, setCombineOpen] = useState(false);
  const [combineBusy, setCombineBusy] = useState(false);
  const [combineError, setCombineError] = useState<string | null>(null);

  const newFromTemplate = useCallback(async () => {
    try {
      setError(null);
      const src = await pickDocumentSource();
      if (!src) return;
      const bytes = src.kind === "path" ? await readPdfBytes(src.path) : src.bytes;
      const base = (src.kind === "path" ? fileNameOf(src.path) : src.name).replace(/\.pdf$/i, "");
      await openBytes(uniqueDocumentName(`${base} (from template).pdf`, openDocumentNames()), bytes);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [openBytes, openDocumentNames, setError]);

  const createNewPdf = useCallback(
    async (opts: { width: number; height: number; pageCount: number }) => {
      try {
        setError(null);
        setLoading(true);
        const { createBlankPdf } = await import("../../engine/export/newPdf");
        const bytes = await createBlankPdf(opts);
        const buf = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
        const name = uniqueDocumentName("Untitled.pdf", openDocumentNames());
        await finishOpen(buf, { path: null, amedPath: null, name, markupsRaw: null });
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      } finally {
        setLoading(false);
      }
    },
    [finishOpen, openDocumentNames, setError, setLoading],
  );

  /** §402 — publish the markups as a PDF report. */
  const generateSummary = useCallback(
    async (opts: SummaryOptions) => {
      const active = useDocumentsStore.getState().getActive();
      if (!active) return;
      try {
        setError(null);
        setLoading(true);
        const scene = sceneOf(useSceneStore.getState(), active.id);
        const labels = docRegistry.get(active.id)?.pageLabels ?? null;
        const { buildSummary, renderSummaryPdf } = await import("../../engine/export/summaryReport");
        const summary = buildSummary(
          scene.markups,
          {
            ...opts,
            customColumns: useSettingsStore.getState().settings.markupCustomColumns,
            calibration: useCalibrationStore.getState().ofDoc(active.id),
          },
          (p) => resolvePageLabel(active.id, p, labels),
        );
        const bytes = await renderSummaryPdf(
          summary,
          {
            documentName: active.name || "Document",
            title: opts.title,
            generated: new Date().toLocaleString(),
          },
          { includePhotos: opts.includePhotos },
        );
        const stem = (active.name || "document").replace(/\.pdf$/i, "");
        const target = await pickSavePdf(`${stem} — markups summary.pdf`);
        if (!target) return;
        await writeFileBytes(target, bytes);
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      } finally {
        setLoading(false);
      }
    },
    [setError, setLoading],
  );

  const flattenMarkups = useCallback(
    async (scope: FlattenScope, allowRecovery: boolean) => {
      const active = useDocumentsStore.getState().getActive();
      const rt = active ? docRegistry.get(active.id) : undefined;
      if (!active || !rt) return;
      const docId = active.id;
      try {
        setError(null);
        setLoading(true);
        const { flattenDocument } = await import("../../engine/flatten/flattenRun");
        const outcome = await flattenDocument(docId, scope, allowRecovery);
        if (outcome.undrawable.length > 0) {
          setError(
            `Flattened ${outcome.flattened} markup(s), but ${outcome.undrawable.length} could not be drawn: ${outcome.undrawable.join(", ")}.`,
          );
        }
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      } finally {
        setLoading(false);
      }
    },
    [setError, setLoading],
  );

  /** §297 — put back exactly what the last recoverable flatten took. */
  const unflattenMarkups = useCallback(async () => {
    const active = useDocumentsStore.getState().getActive();
    const rt = active ? docRegistry.get(active.id) : undefined;
    if (!active || !rt) return;
    const docId = active.id;
    try {
      setError(null);
      setLoading(true);
      const { unflattenDocument } = await import("../../engine/flatten/flattenRun");
      await unflattenDocument(docId);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, [setError, setLoading]);

  /** File ▸ Combine… — read the chosen PDFs, staple them, write, then OPEN it. */
  const runCombine = useCallback(
    async (files: readonly CombineFileEntry[], options: CombineOptions) => {
      setCombineError(null);
      const target = await pickSavePdf("Combined.pdf");
      if (!target) return;
      setCombineBusy(true);
      try {
        const sources = [];
        for (const item of files) {
          sources.push({
            name: item.path.split(/[\\/]/).pop() ?? item.path,
            bytes: new Uint8Array(await readPdfBytes(item.path)),
            ...(item.rotate ? { rotate: item.rotate } : {}),
          });
        }
        const { combineDocuments } = await import("../../engine/documents/combine");
        const r = await combineDocuments(sources, options);
        await writeFileBytes(target, r.bytes);
        setCombineOpen(false);
        setNotice([`Combined ${r.pages} page(s) into ${target}.`, ...r.notes].join(" "));
        await openPath(target);
      } catch (e) {
        setCombineError(e instanceof Error ? e.message : String(e));
      } finally {
        setCombineBusy(false);
      }
    },
    [openPath, setNotice],
  );

  return {
    combineOpen,
    setCombineOpen,
    combineBusy,
    combineError,
    setCombineError,
    newFromTemplate,
    createNewPdf,
    generateSummary,
    flattenMarkups,
    unflattenMarkups,
    runCombine,
  };
}
