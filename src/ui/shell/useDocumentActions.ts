import { useCallback, useState } from "react";
import type { CombineOptions } from "../../engine/documents/combine";
import type { CombineFileEntry } from "../CombineDialog";
import { docRegistry } from "../../engine/documents/registry";
import { uniqueDocumentName } from "../../engine/documents/uniqueName";
import type { SummaryOptions } from "../../engine/export/summaryReport";
import { applyWasteFactor, type SummaryFormat } from "../../engine/export/summaryTemplates";
import { resolveCalibration } from "../../engine/measure/calibration";
import { computeMeasurement, measureAnchor } from "../../engine/measure/measurement";
import { formatArea, formatLength, formatVolume } from "../../engine/measure/format";
import { spaceForMarkup } from "../../engine/spaces/spaces";
import { useSpacesStore } from "../../state/spacesStore";
import type { FlattenScope } from "../../engine/flatten/flatten";
import { pickDocumentSource, pickSaveAnyFile, pickSavePdf, readPdfBytes, writeFileBytes } from "../../ipc/commands";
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

  /** §402 — publish the markups as a formatted PDF, CSV, or Spreadsheet (.xlsx) takeoff report. */
  const generateSummary = useCallback(
    async (opts: SummaryOptions & { format?: SummaryFormat }) => {
      const active = useDocumentsStore.getState().getActive();
      if (!active) return;
      try {
        setError(null);
        setLoading(true);
        const scene = sceneOf(useSceneStore.getState(), active.id);
        const labels = docRegistry.get(active.id)?.pageLabels ?? null;
        const settings = useSettingsStore.getState().settings;
        const calibration = useCalibrationStore.getState().ofDoc(active.id);
        const spaces = useSpacesStore.getState().ofDoc(active.id).spaces;
        const units = settings.units;
        const wastePct = opts.wasteFactorPct ?? 0;

        const spaceOf = (m: typeof scene.markups[number]) =>
          spaces.length ? (spaceForMarkup(spaces, m)?.name ?? "") : "";
        const layerMap = new Map(scene.layers.map((l) => [l.id, l.name]));
        const layerOf = (m: typeof scene.markups[number]) =>
          (m.layerId ? layerMap.get(m.layerId) : undefined) ?? "";
        const measurementOf = (m: typeof scene.markups[number]): string => {
          if (m.type === "count") {
            const c = applyWasteFactor(1, wastePct);
            return Number.isInteger(c) ? `${c} ea` : `${c.toFixed(2)} ea`;
          }
          const anchor = measureAnchor(m);
          const cal = calibration ? resolveCalibration(calibration, m.page ?? 0, anchor ?? undefined) : undefined;
          const meas = computeMeasurement(m, cal);
          if (!meas || !cal) return "";
          const scaled = applyWasteFactor(meas.value, wastePct);
          if (meas.kind === "length") return formatLength(scaled, cal, units);
          if (meas.kind === "area") {
            if (typeof m.depth === "number" && m.depth > 0) {
              return formatVolume(scaled, m.depth, cal, units);
            }
            return formatArea(scaled, cal, units);
          }
          if (meas.kind === "angle") return `${meas.value.toFixed(1)} deg`;
          return "";
        };

        const selectionSet = new Set(scene.selection);
        const scopedMarkups =
          opts.selectedOnly && selectionSet.size > 0
            ? scene.markups.filter((m) => selectionSet.has(m.id))
            : scene.markups;
        const filteredMarkups = opts.onlyWithComments
          ? scopedMarkups.filter((m) => {
              const c = (m as { comments?: string; content?: string }).comments ?? (m as { content?: string }).content ?? "";
              return typeof c === "string" && c.trim().length > 0;
            })
          : scopedMarkups;
        const stem = (active.name || "document").replace(/\.pdf$/i, "");
        const format: SummaryFormat = opts.format ?? "pdf";

        if (format === "csv") {
          const { markupsToCsv } = await import("../../engine/export/markupsExport");
          const csv = markupsToCsv([...filteredMarkups], {
            customColumns: settings.markupCustomColumns,
            calibration,
            columns: opts.columns,
            spaceOf,
            layerOf,
            measurementOf,
          });
          const target = await pickSaveAnyFile(`${stem} — takeoff summary.csv`);
          if (!target) return;
          await writeFileBytes(target, new TextEncoder().encode(csv));
          return;
        }

        if (format === "xlsx") {
          const [{ buildMarkupsXlsx }, { resolveAssemblies, rollupAssemblies }] = await Promise.all([
            import("../../engine/export/exportXlsx"),
            import("../../engine/measure/assemblies"),
          ]);
          const assemblyRollup = rollupAssemblies(
            filteredMarkups,
            resolveAssemblies(settings.takeoffAssemblies),
            calibration,
          );
          const bytes = buildMarkupsXlsx({
            markups: filteredMarkups,
            calibration,
            spaces,
            customColumns: settings.markupCustomColumns,
            assemblyRollup,
            title: opts.title || active.name || "Takeoff Summary",
            columns: opts.columns,
            groupBy: opts.groupBy,
            wasteFactorPct: wastePct,
            includeCoverTotals: opts.includeCoverTotals,
            layerOf,
            ...(opts.estimating ? { estimating: opts.estimating } : {}),
          });
          const target = await pickSaveAnyFile(`${stem} — takeoff summary.xlsx`);
          if (!target) return;
          await writeFileBytes(target, bytes);
          return;
        }

        const { buildSummary, renderSummaryPdf } = await import("../../engine/export/summaryReport");
        const summary = buildSummary(
          scopedMarkups,
          {
            ...opts,
            customColumns: settings.markupCustomColumns,
            calibration,
            spaceOf,
            layerOf,
          },
          (p) => resolvePageLabel(active.id, p, labels),
          measurementOf,
        );
        const bytes = await renderSummaryPdf(
          summary,
          {
            documentName: active.name || "Document",
            title: opts.title,
            generated: new Date().toLocaleString(),
          },
          {
            includePhotos: opts.includePhotos,
            includeCoverTotals: opts.includeCoverTotals,
            columns: opts.columns,
            wasteFactorPct: wastePct,
          },
        );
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
