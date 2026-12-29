import { currentOutline } from "../../engine/bookmarks/outlineState";
import { history } from "../../engine/commands/history";
import { AddMarkupsCommand } from "../../engine/commands/markupCommands";
import { conductor } from "../../engine/conductor/conductor";
import type { CombineOptions } from "../../engine/documents/combine";
import { docRegistry, replaceDocumentBytes } from "../../engine/documents/registry";
import { uniqueDocumentName } from "../../engine/documents/uniqueName";
import type { MarkupsExportFormat } from "../../engine/export/markupsExport";
import { buildPageSpace } from "../../engine/export/pageSpace";
import { parseMarkupsPayload } from "../../engine/export/pdf/payloadData";
import type { SummaryOptions } from "../../engine/export/summaryReport";
import { applyWasteFactor, type SummaryFormat } from "../../engine/export/summaryTemplates";
import type { FlattenScope } from "../../engine/flatten/flatten";
import { resolveCalibration } from "../../engine/measure/calibration";
import { formatArea, formatLength, formatVolume } from "../../engine/measure/format";
import { computeMeasurement, measureAnchor } from "../../engine/measure/measurement";
import { selectedIndices } from "../../engine/pages/pageSelection";
import { pageSnapshotDataUrl } from "../../engine/pages/pageSnapshot";
import type { PrintJob } from "../../engine/print/job";
import type { OutlineNode } from "../../engine/render/PdfRenderer";
import { markupBounds, newId, type Markup } from "../../engine/scene/markup";
import { spaceForMarkup } from "../../engine/spaces/spaces";
import {
  ocrEngine,
  ocrPage,
  pickDocumentSource,
  pickSaveAnyFile,
  pickSavePdf,
  pickTextFile,
  readPdfBytes,
  saveTextViaPicker,
  writeFileBytes,
  type OcrEngineReport,
} from "../../ipc/commands";
import { useCalibrationStore } from "../../state/calibrationStore";
import { useConfirmStore } from "../../state/confirmStore";
import { useDocumentsStore } from "../../state/documentsStore";
import { useFlagsStore } from "../../state/flagsStore";
import { pdfaFontSourceNow } from "../../state/fontStore";
import { useLinksStore } from "../../state/linksStore";
import { useOcrQueueStore } from "../../state/ocrQueueStore";
import { resolvePageLabel, usePageModelStore } from "../../state/pageModelStore";
import { usePageSelectionStore } from "../../state/pageSelectionStore";
import { sceneOf, useSceneStore } from "../../state/sceneStore";
import { useSetsStore } from "../../state/setsStore";
import { useSettingsStore } from "../../state/settingsStore";
import { useSpacesStore } from "../../state/spacesStore";
import { useAppStore } from "../../state/store";
import { useXfdfVaultStore } from "../../state/xfdfVaultStore";
import type { CombineFileEntry } from "../CombineDialog";
import type { LabelSource } from "../CreatePageLabelsDialog";
import type { OcrPreviewResult, SheetSize } from "../ocrDialogModel";
import { fileNameOf } from "./appDocumentHelpers";

/* ── OCR & scan skew/straightening runners ───────────────────────────────── */

async function decodeDataUrlBitmap(dataUrl: string, willReadFrequently = true): Promise<ImageData | null> {
  const img = new Image();
  await new Promise<void>((res, rej) => {
    img.onload = () => res();
    img.onerror = () => rej(new Error("the page raster could not be decoded"));
    img.src = dataUrl;
  });
  const c = document.createElement("canvas");
  c.width = img.naturalWidth;
  c.height = img.naturalHeight;
  const ctx = c.getContext("2d", { willReadFrequently });
  if (!ctx) return null;
  ctx.drawImage(img, 0, 0);
  return ctx.getImageData(0, 0, c.width, c.height);
}

async function deskewDataUrl(dataUrl: string): Promise<string> {
  const bmp = await decodeDataUrlBitmap(dataUrl);
  if (!bmp) return dataUrl;
  const [{ detectSkewAsync, deskewAsync }, { worthCorrecting }] = await Promise.all([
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

export async function runRecogniseText(deps: {
  setError: (msg: string | null) => void;
  setNotice: (msg: string | null) => void;
  setOcrReq: (req: { engine: OcrEngineReport; sheets: SheetSize[]; textChars: Map<number, number> } | null) => void;
}) {
  const docId = useDocumentsStore.getState().activeDocId;
  const rt = docId ? docRegistry.get(docId) : null;
  if (!docId || !rt) {
    deps.setError("Open a document before recognising its text.");
    return;
  }
  deps.setNotice("Checking the OCR engine…");
  const engine: OcrEngineReport = await ocrEngine().catch((e) => ({
    available: false,
    version: null,
    languages: [] as string[],
    reason: e instanceof Error ? e.message : String(e),
  }));

  const { trimmedChars } = await import("../../engine/ocr/pipeline");
  const count = useDocumentsStore.getState().getActive()?.pageCount ?? 0;
  const sheets: SheetSize[] = [];
  const textChars = new Map<number, number>();
  if (count > 0) deps.setNotice(`Checking ${count} page${count === 1 ? "" : "s"}…`);
  for (let p = 0; p < count; p++) {
    const cached = rt.pageSizes.get(p);
    if (cached) {
      sheets.push({ page: p, width: cached.width, height: cached.height });
    } else {
      try {
        const s = await rt.renderer.pageSize(p);
        if (s) sheets.push({ page: p, width: s.width, height: s.height });
      } catch {
        /* omitted — cannot size page */
      }
    }
    try {
      textChars.set(p, trimmedChars(await rt.renderer.getPageText(p)));
    } catch {
      /* omitted, not zeroed — unread text cannot promise an OCR candidate */
    }
  }
  deps.setNotice(null);
  deps.setOcrReq({ engine, sheets, textChars });
}

export async function executeOcrJob(
  o: { pages: number[]; lang: string; dpi: number; deskew: boolean; exportPdfA?: boolean },
  deps: { setError: (msg: string | null) => void; setNotice: (msg: string | null) => void },
) {
  const activeDoc = useDocumentsStore.getState().getActive();
  const docId = activeDoc?.id ?? null;
  const rt = docId ? docRegistry.get(docId) : null;
  if (!docId || !rt || !activeDoc) {
    deps.setError("Open a document before recognising its text.");
    return;
  }
  try {
    const [{ describeOcr }, { createOcrQueueController, runOcrQueue }, { appendTextLayer }] = await Promise.all([
      import("../../engine/ocr/pipeline"),
      import("../../engine/ocr/ocrQueue"),
      import("../../engine/ocr/textLayer"),
    ]);
    const controller = createOcrQueueController();
    useOcrQueueStore.getState().setJob(
      { docId, docName: activeDoc.name, done: 0, total: o.pages.length, status: "running" },
      controller,
    );
    const result = await runOcrQueue(
      o.pages,
      o.lang,
      {
        pageSize: (p) => rt.pageSizes.get(p) ?? null,
        existingText: (p) => rt.renderer.getPageText(p),
        raster: (p, scale) => pageSnapshotDataUrl(docId, p, { includeMarkups: false, scale }),
        recognise: (imageBase64, l, dpi, pageRotation) => ocrPage({ imageBase64, lang: l, dpi, pageRotation }),
        source: () => new Uint8Array(rt.pdfBytes.slice(0)),
        append: async (source, byPage) => {
          const r = await appendTextLayer(source, byPage);
          return { bytes: r.bytes, wordsPlaced: r.wordsPlaced };
        },
        write: async (bytes) => {
          await replaceDocumentBytes(
            docId,
            bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer,
          );
        },
        onProgress: (done, total) => {
          const curPage = Math.min(done + 1, total);
          useAppStore.getState().setJobProgress({
            id: "ocr",
            label: "Recognising text (OCR)",
            current: curPage,
            total,
            detail: `Page ${curPage} of ${total}`,
            cancel: () => controller.cancelKeepingCompleted(),
          });
        },
        deskew: deskewDataUrl,
      },
      controller,
      {
        targetDpi: o.dpi,
        deskew: o.deskew,
        chunkSize: 5,
        onChunkCommit: (completedPages) => {
          useOcrQueueStore.getState().markPagesCompleted(docId, completedPages);
        },
        onStateChange: (prog) => {
          useOcrQueueStore.getState().updateProgress(docId, prog.done, prog.total, prog.paused, prog.completedPages);
        },
      },
    );
    let suffix = "";
    if (o.exportPdfA && result.status === "done") {
      const { convertToPdfA } = await import("../../engine/pdfa/convertPdfA");
      const fonts = await pdfaFontSourceNow();
      const pdfa = await convertToPdfA(new Uint8Array(rt.pdfBytes.slice(0)), {
        producer: "Amalgative Redline",
        nowMs: Date.now(),
        fonts,
        standard: "PDF/A-2b",
      });
      if (pdfa.status === "converted") {
        const suggested = activeDoc.name.replace(/\.pdf$/i, "") + "-ocr-pdfa2b.pdf";
        const dest = await pickSavePdf(suggested);
        if (dest !== null) {
          await writeFileBytes(dest || suggested, pdfa.bytes);
          suffix = " Saved PDF/A-2b copy.";
        }
      } else if (pdfa.status === "refused") {
        suffix = ` PDF/A-2b refused (${pdfa.document.join(", ") || "font issue"}).`;
      } else {
        suffix = " PDF/A-2b needs font substitution approval — use Save a Copy as PDF/A…";
      }
    }
    deps.setNotice(
      result.status === "cancelled"
        ? `OCR stopped — kept ${result.completedPages.length} completed page${result.completedPages.length === 1 ? "" : "s"}.`
        : describeOcr(result) + suffix,
    );
  } catch (e) {
    deps.setError(e instanceof Error ? e.message : String(e));
  } finally {
    useOcrQueueStore.getState().setJob(null, null);
    const cur = useAppStore.getState().jobProgress;
    if (cur?.id === "ocr") useAppStore.getState().setJobProgress(null);
  }
}

export async function runCheckScanSkew(deps: {
  setError: (msg: string | null) => void;
  setNotice: (msg: string | null) => void;
}) {
  const docId = useDocumentsStore.getState().activeDocId;
  const rt = docId ? docRegistry.get(docId) : null;
  if (!docId || !rt) {
    deps.setError("Open a document before checking it for skew.");
    return;
  }
  deps.setNotice("Measuring skew…");
  try {
    const { describeSkew, detectPageSkew } = await import("../../engine/ocr/pageSkew");
    const count = useDocumentsStore.getState().getActive()?.pageCount ?? 0;
    const pages = Array.from({ length: count }, (_, i) => i);
    const results = await detectPageSkew(docId, pages, (dataUrl) => decodeDataUrlBitmap(dataUrl));
    deps.setNotice(describeSkew(results));
  } catch (e) {
    deps.setError(e instanceof Error ? e.message : String(e));
  }
}

export async function runStraightenScans(deps: {
  setError: (msg: string | null) => void;
  setNotice: (msg: string | null) => void;
}) {
  const docId = useDocumentsStore.getState().activeDocId;
  const rt = docId ? docRegistry.get(docId) : null;
  if (!docId || !rt) {
    deps.setError("Open a document before straightening scanned pages.");
    return;
  }
  deps.setNotice("Checking pages for vector artwork and scan skew…");
  try {
    const [
      { signedFields, signedRefusal },
      { classifyPagesRasterSafety, describePageClean, replacePageRasters },
      { detectPageSkew, SQUARE_ENOUGH_DEG, worthCorrecting },
      { deskewAsync, despeckleAsync },
    ] = await Promise.all([
      import("../../engine/forms/formValues"),
      import("../../engine/ocr/pageClean"),
      import("../../engine/ocr/pageSkew"),
      import("../../engine/ocr/worker"),
    ]);

    const signed = await signedFields(rt.pdfBytes.slice(0));
    if (signed.length > 0) {
      deps.setNotice(null);
      deps.setError(signedRefusal(signed, "Straightening scanned pages"));
      return;
    }

    const count = useDocumentsStore.getState().getActive()?.pageCount ?? 0;
    const allPages = Array.from({ length: count }, (_, i) => i);
    const safety = await classifyPagesRasterSafety(rt.pdfBytes.slice(0), allPages);
    const safePages: number[] = [];
    const unsafe: { page: number; reason: string }[] = [];
    for (const p of allPages) {
      const s = safety.get(p);
      if (s?.safe) safePages.push(p);
      else if (s) unsafe.push({ page: p, reason: s.reason });
    }

    if (safePages.length === 0) {
      deps.setNotice(
        unsafe.length > 0
          ? `No scanned image pages to straighten. ${unsafe[0]!.reason}`
          : "This document has no scanned image pages to straighten.",
      );
      return;
    }

    const skews = await detectPageSkew(docId, safePages, (url) => decodeDataUrlBitmap(url));
    const targets = skews.filter((r) => worthCorrecting(r.angle));
    if (targets.length === 0) {
      const skipTail =
        unsafe.length > 0 ? ` ${unsafe.length} non-scanned page${unsafe.length === 1 ? "" : "s"} skipped.` : "";
      const noun = safePages.length === 1 ? "scanned page is" : "scanned pages are";
      deps.setNotice(`All ${safePages.length} ${noun} already square within ${SQUARE_ENOUGH_DEG}°.${skipTail}`);
      return;
    }

    const worst = targets.reduce((a, b) => (Math.abs(b.angle!) > Math.abs(a.angle!) ? b : a));
    const skipNote =
      unsafe.length > 0
        ? ` ${unsafe.length} page${unsafe.length === 1 ? "" : "s"} with vector or selectable-text content will be skipped.`
        : "";
    deps.setNotice(null);
    const answer = await useConfirmStore.getState().askThreeWay({
      message:
        `${targets.length} scanned page${targets.length === 1 ? "" : "s"} ` +
        `${targets.length === 1 ? "is" : "are"} skewed (worst: page ${worst.page + 1} at ${worst.angle!.toFixed(1)}°).` +
        `${skipNote} Rewrites those scanned pages in place (markups stay intact).`,
      confirmLabel: "Straighten",
      denyLabel: "Straighten + Despeckle",
    });
    if (answer === "cancel") return;
    const applyDespeckle = answer === "deny";

    const replacements: {
      page: number;
      bitmap: { data: Uint8ClampedArray; width: number; height: number };
      angle: number;
      despeckled: boolean;
    }[] = [];

    for (let idx = 0; idx < targets.length; idx++) {
      const t = targets[idx]!;
      deps.setNotice(`Straightening scanned page ${idx + 1} of ${targets.length}…`);
      const url = await pageSnapshotDataUrl(docId, t.page, { includeMarkups: false, scale: 300 / 72 });
      if (!url) continue;
      const bmp = await decodeDataUrlBitmap(url);
      if (!bmp) continue;
      let next = await deskewAsync({ data: bmp.data, width: bmp.width, height: bmp.height }, -t.angle!);
      if (applyDespeckle) {
        const cleaned = await despeckleAsync(next);
        next = cleaned.image;
      }
      replacements.push({ page: t.page, bitmap: next, angle: t.angle!, despeckled: applyDespeckle });
    }

    if (replacements.length === 0) {
      deps.setNotice("No scanned pages could be rasterized to straighten.");
      return;
    }

    const result = await replacePageRasters(rt.pdfBytes.slice(0), replacements);
    if (result.applied.length > 0) {
      await replaceDocumentBytes(
        docId,
        result.bytes.buffer.slice(result.bytes.byteOffset, result.bytes.byteOffset + result.bytes.byteLength) as ArrayBuffer,
      );
    }
    deps.setNotice(describePageClean({ applied: result.applied, skipped: [...unsafe, ...result.skipped] }));
  } catch (e) {
    deps.setNotice(null);
    deps.setError(e instanceof Error ? e.message : String(e));
  }
}

export async function runPreviewOcrPage(o: {
  page: number;
  lang: string;
  dpi: number;
  deskew: boolean;
}): Promise<OcrPreviewResult> {
  const docId = useDocumentsStore.getState().activeDocId;
  const rt = docId ? docRegistry.get(docId) : null;
  if (!docId || !rt) {
    throw new Error("Open a document before previewing OCR.");
  }
  const [{ base64Of, dpiFromRaster, refusalFor }, { MIN_CONFIDENCE }] = await Promise.all([
    import("../../engine/ocr/pipeline"),
    import("../../engine/ocr/textLayer"),
  ]);
  const size = rt.pageSizes.get(o.page) ?? (await rt.renderer.pageSize(o.page));
  if (!size) {
    throw new Error(`Page ${o.page + 1} has no readable size.`);
  }
  const existing = await rt.renderer.getPageText(o.page);
  const refused = refusalFor(o.page, existing);
  if (refused) {
    return { page: o.page, effectiveDpi: o.dpi, words: 0, sampleText: "", skippedReason: refused };
  }
  let url = await pageSnapshotDataUrl(docId, o.page, { includeMarkups: false, scale: o.dpi / 72 });
  if (url && o.deskew) {
    url = await deskewDataUrl(url).catch(() => url);
  }
  const b64 = url ? base64Of(url) : null;
  if (!b64) {
    throw new Error(`Page ${o.page + 1} could not be rasterized.`);
  }
  const ocr = await ocrPage({ imageBase64: b64, lang: o.lang, dpi: o.dpi, pageRotation: 0 });
  const effectiveDpi = dpiFromRaster(ocr.imageDimensions.width, size.width);
  const lines = ocr.lines
    .map((l) =>
      l.words
        .filter((w) => w.confidence >= MIN_CONFIDENCE)
        .map((w) => w.text.trim())
        .filter(Boolean)
        .join(" "),
    )
    .filter(Boolean);
  const words = ocr.lines.reduce(
    (n, l) => n + l.words.filter((w) => w.confidence >= MIN_CONFIDENCE && w.text.trim().length > 0).length,
    0,
  );
  const full = lines.join("\n");
  const sampleText = full.length > 600 ? `${full.slice(0, 600)}…` : full;
  return { page: o.page, effectiveDpi, words, sampleText };
}

/* ── Document creation, summary, flatten/unflatten & combine runners ─────── */

export async function runNewFromTemplate(deps: {
  openDocumentNames: () => string[];
  openBytes: (name: string, pdfBytes: ArrayBuffer) => Promise<string | null>;
  setError: (msg: string | null) => void;
}) {
  try {
    deps.setError(null);
    const src = await pickDocumentSource();
    if (!src) return;
    const bytes = src.kind === "path" ? await readPdfBytes(src.path) : src.bytes;
    const base = (src.kind === "path" ? fileNameOf(src.path) : src.name).replace(/\.pdf$/i, "");
    await deps.openBytes(uniqueDocumentName(`${base} (from template).pdf`, deps.openDocumentNames()), bytes);
  } catch (e) {
    deps.setError(e instanceof Error ? e.message : String(e));
  }
}

export async function runCreateNewPdf(
  opts: { width: number; height: number; pageCount: number },
  deps: {
    openDocumentNames: () => string[];
    finishOpen: (
      buf: ArrayBuffer,
      opts: { path: string | null; amedPath: string | null; name: string; markupsRaw: string | null },
    ) => Promise<string>;
    setError: (msg: string | null) => void;
    setLoading: (busy: boolean) => void;
  },
) {
  try {
    deps.setError(null);
    deps.setLoading(true);
    const { createBlankPdf } = await import("../../engine/export/newPdf");
    const bytes = await createBlankPdf(opts);
    const buf = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
    const name = uniqueDocumentName("Untitled.pdf", deps.openDocumentNames());
    await deps.finishOpen(buf, { path: null, amedPath: null, name, markupsRaw: null });
  } catch (e) {
    deps.setError(e instanceof Error ? e.message : String(e));
  } finally {
    deps.setLoading(false);
  }
}

export async function runGenerateSummary(
  opts: SummaryOptions & { format?: SummaryFormat },
  deps: { setError: (msg: string | null) => void; setLoading: (busy: boolean) => void },
) {
  const active = useDocumentsStore.getState().getActive();
  if (!active) return;
  try {
    deps.setError(null);
    deps.setLoading(true);
    const scene = sceneOf(useSceneStore.getState(), active.id);
    const labels = docRegistry.get(active.id)?.pageLabels ?? null;
    const settings = useSettingsStore.getState().settings;
    const calibration = useCalibrationStore.getState().ofDoc(active.id);
    const spaces = useSpacesStore.getState().ofDoc(active.id).spaces;
    const units = settings.units;
    const wastePct = opts.wasteFactorPct ?? 0;

    const spaceOf = (m: (typeof scene.markups)[number]) =>
      spaces.length ? (spaceForMarkup(spaces, m)?.name ?? "") : "";
    const layerMap = new Map(scene.layers.map((l) => [l.id, l.name]));
    const layerOf = (m: (typeof scene.markups)[number]) =>
      (m.layerId ? layerMap.get(m.layerId) : undefined) ?? "";
    const measurementOf = (m: (typeof scene.markups)[number]): string => {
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
    deps.setError(e instanceof Error ? e.message : String(e));
  } finally {
    deps.setLoading(false);
  }
}

export async function runFlattenMarkups(
  scope: FlattenScope,
  allowRecovery: boolean,
  deps: { setError: (msg: string | null) => void; setLoading: (busy: boolean) => void },
) {
  const active = useDocumentsStore.getState().getActive();
  const rt = active ? docRegistry.get(active.id) : undefined;
  if (!active || !rt) return;
  const docId = active.id;
  try {
    deps.setError(null);
    deps.setLoading(true);
    const { flattenDocument } = await import("../../engine/flatten/flattenRun");
    const outcome = await flattenDocument(docId, scope, allowRecovery);
    if (outcome.undrawable.length > 0) {
      deps.setError(
        `Flattened ${outcome.flattened} markup(s), but ${outcome.undrawable.length} could not be drawn: ${outcome.undrawable.join(", ")}.`,
      );
    }
  } catch (e) {
    deps.setError(e instanceof Error ? e.message : String(e));
  } finally {
    deps.setLoading(false);
  }
}

export async function runUnflattenMarkups(deps: {
  setError: (msg: string | null) => void;
  setLoading: (busy: boolean) => void;
}) {
  const active = useDocumentsStore.getState().getActive();
  const rt = active ? docRegistry.get(active.id) : undefined;
  if (!active || !rt) return;
  const docId = active.id;
  try {
    deps.setError(null);
    deps.setLoading(true);
    const { unflattenDocument } = await import("../../engine/flatten/flattenRun");
    await unflattenDocument(docId);
  } catch (e) {
    deps.setError(e instanceof Error ? e.message : String(e));
  } finally {
    deps.setLoading(false);
  }
}

export async function executeCombine(
  files: readonly CombineFileEntry[],
  options: CombineOptions,
  deps: {
    openPath: (path: string) => Promise<unknown>;
    setCombineError: (msg: string | null) => void;
    setCombineBusy: (busy: boolean) => void;
    setCombineOpen: (open: boolean) => void;
    setNotice: (msg: string | null) => void;
  },
) {
  deps.setCombineError(null);
  const target = await pickSavePdf("Combined.pdf");
  if (!target) return;
  deps.setCombineBusy(true);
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
    deps.setCombineOpen(false);
    deps.setNotice([`Combined ${r.pages} page(s) into ${target}.`, ...r.notes].join(" "));
    await deps.openPath(target);
  } catch (e) {
    deps.setCombineError(e instanceof Error ? e.message : String(e));
  } finally {
    deps.setCombineBusy(false);
  }
}

/* ── Markups export / import runners ─────────────────────────────────────── */

export async function executeExportMarkups(
  format: MarkupsExportFormat | "xlsx",
  deps: { setError: (msg: string | null) => void; setNotice: (msg: string | null) => void },
) {
  const active = useDocumentsStore.getState().getActive();
  if (!active) return;
  try {
    deps.setError(null);
    const scene = sceneOf(useSceneStore.getState(), active.id);
    const base = (active.name || "markups").replace(/\.pdf$/i, "");
    if (format === "xlsx") {
      const [{ buildMarkupsXlsx }, { resolveAssemblies, rollupAssemblies }] = await Promise.all([
        import("../../engine/export/exportXlsx"),
        import("../../engine/measure/assemblies"),
      ]);
      const calibration = useCalibrationStore.getState().ofDoc(active.id);
      const settings = useSettingsStore.getState().settings;
      const assemblyRollup = rollupAssemblies(
        scene.markups,
        resolveAssemblies(settings.takeoffAssemblies),
        calibration,
      );
      const bytes = buildMarkupsXlsx({
        markups: scene.markups,
        calibration,
        spaces: useSpacesStore.getState().ofDoc(active.id).spaces,
        customColumns: settings.markupCustomColumns,
        assemblyRollup,
        title: active.name || base,
      });
      const target = await pickSaveAnyFile(`${base}-markups.xlsx`);
      if (!target) return;
      await writeFileBytes(
        target,
        bytes,
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      );
      deps.setNotice(`Exported ${scene.markups.length} markup${scene.markups.length === 1 ? "" : "s"} to ${target}.`);
      return;
    }
    const { serializeMarkups, MARKUPS_EXPORT_META } = await import("../../engine/export/markupsExport");
    const meta = MARKUPS_EXPORT_META[format];
    let text: string;
    if (format === "xfdf") {
      const [{ exportXfdf }, pageSpace] = await Promise.all([
        import("../../engine/export/xfdf"),
        buildPageSpace(active.id, scene.markups),
      ]);
      const res = exportXfdf(scene.markups, {
        pageSpace,
        href: active.name || undefined,
        foreign: useXfdfVaultStore.getState().ofDoc(active.id),
      });
      text = res.xml;
      if (res.skipped.length) {
        const total = res.skipped.reduce((n, s) => n + s.count, 0);
        deps.setError(
          `Exported ${scene.markups.length - total} of ${scene.markups.length} markups. ` +
            `Not yet supported in XFDF: ` +
            res.skipped.map((s) => `${s.count}× ${s.type}`).join(", ") +
            ". Use JSON for a full round-trip.",
        );
      }
    } else {
      const cal = useCalibrationStore.getState().ofDoc(active.id);
      text = serializeMarkups(
        format,
        {
          markups: scene.markups,
          layers: scene.layers,
          activeLayerId: scene.activeLayerId,
          calibration: cal,
          flags: useFlagsStore.getState().ofDoc(active.id),
          links: useLinksStore.getState().ofDoc(active.id),
          spaces: useSpacesStore.getState().ofDoc(active.id),
          xfdfVault: useXfdfVaultStore.getState().ofDoc(active.id),
        },
        {
          customColumns: useSettingsStore.getState().settings.markupCustomColumns,
          calibration: cal,
        },
      );
    }
    await saveTextViaPicker(`${base}-markups.${meta.ext}`, meta.ext, text, meta.mime);
  } catch (e) {
    deps.setError(e instanceof Error ? e.message : String(e));
  }
}

export async function executeImportMarkups(deps: { setError: (msg: string | null) => void }) {
  const active = useDocumentsStore.getState().getActive();
  if (!active) return;
  try {
    deps.setError(null);
    const raw = await pickTextFile(".json,.xfdf,application/json,application/vnd.adobe.xfdf");
    if (!raw) return;
    let markups: Markup[];
    if (/^\s*<\?xml|<xfdf[\s>]/.test(raw)) {
      const { parseXfdf } = await import("../../engine/export/xfdf");
      const probe = parseXfdf(raw, { newId });
      const space = await buildPageSpace(active.id, probe.markups);
      const res = parseXfdf(raw, { pageSpace: space, newId });
      markups = res.markups;
      useXfdfVaultStore.getState().add(active.id, res.foreign);
      if (!markups.length && !res.foreign.length) {
        throw new Error("No importable annotations in that XFDF.");
      }
      if (res.skipped.length) {
        deps.setError(
          `Imported ${markups.length}. ` +
            res.skipped.map((s) => `${s.count}× <${s.tag}>`).join(", ") +
            ` can't be edited here, but ${res.skipped.length === 1 ? "it is" : "they are"} ` +
            `preserved and will be written back on export.`,
        );
      }
    } else {
      const payload = parseMarkupsPayload(JSON.parse(raw));
      if (!payload) throw new Error("Unrecognised markups file (expected JSON or XFDF)");
      markups = payload.markups;
    }
    const layerId = sceneOf(useSceneStore.getState(), active.id).activeLayerId;
    const imported = markups.map((m) => ({ ...m, id: newId(), layerId }));
    if (imported.length) history.execute(new AddMarkupsCommand(active.id, imported));
  } catch (e) {
    deps.setError(e instanceof Error ? e.message : String(e));
  }
}

/* ── Print runners ───────────────────────────────────────────────────────── */

function selectedPageIndicesFor(docId: string): number[] {
  const sel = usePageSelectionStore.getState().byDoc[docId];
  return sel ? selectedIndices(sel, usePageModelStore.getState().modelOf(docId)) : [];
}

export async function executePrintSetCompose(
  job: PrintJob,
  setSetCollation: (label: string | null) => void,
) {
  const set = useSetsStore.getState().set;
  if (!set) throw new Error("No Set is open.");
  const [{ composeSetForPrint }, { describeCollation }] = await Promise.all([
    import("../../engine/print/printRun"),
    import("../../engine/sets/printSet"),
  ]);
  const r = await composeSetForPrint(set, job);
  setSetCollation(describeCollation(r.collation));
  return r;
}

export async function executeRunSetPrint(
  job: PrintJob,
  deps: { setError: (msg: string | null) => void; setNotice: (msg: string | null) => void },
) {
  const set = useSetsStore.getState().set;
  if (!set) return;
  try {
    deps.setError(null);
    deps.setNotice(null);
    const [{ composeSetForPrint, spoolComposedFiles }, { describeCollation }] = await Promise.all([
      import("../../engine/print/printRun"),
      import("../../engine/sets/printSet"),
    ]);
    const r = await composeSetForPrint(set, job);
    if ("printer" in job.target && job.target.printer) {
      const [spooled] = await spoolComposedFiles(
        [{ name: `${set.name}.pdf`, bytes: r.bytes }],
        job.target.printer,
        job,
      );
      if (!spooled.ok) throw new Error(spooled.error ?? "Spooling failed.");
      deps.setNotice(`Sent ${r.sheets} sheet(s) of "${set.name}" to ${job.target.printer}. ${describeCollation(r.collation)}.`);
    } else {
      deps.setError("Choose a printer, or use Save print-ready PDF.");
    }
  } catch (e) {
    deps.setError(e instanceof Error ? e.message : String(e));
  }
}

export async function executeSaveSetPrintReady(
  job: PrintJob,
  deps: { setError: (msg: string | null) => void; setNotice: (msg: string | null) => void },
) {
  const set = useSetsStore.getState().set;
  if (!set) return;
  try {
    deps.setError(null);
    deps.setNotice(null);
    const [{ composeSetForPrint }, { describeCollation }] = await Promise.all([
      import("../../engine/print/printRun"),
      import("../../engine/sets/printSet"),
    ]);
    const r = await composeSetForPrint(set, job);
    const target = await pickSavePdf(`${set.name} — print.pdf`);
    if (!target) return;
    await writeFileBytes(target, r.bytes);
    deps.setNotice(`Saved ${r.sheets} sheet(s) to ${target}. ${describeCollation(r.collation)}.`);
  } catch (e) {
    deps.setError(e instanceof Error ? e.message : String(e));
  }
}

export async function executeRunPrint(
  job: PrintJob,
  deps: { setError: (msg: string | null) => void; setNotice: (msg: string | null) => void },
) {
  const active = useDocumentsStore.getState().getActive();
  if (!active) return;
  try {
    deps.setError(null);
    deps.setNotice(null);
    const { runPrintJob } = await import("../../engine/print/printRun");
    const r = await runPrintJob(active.id, job, {
      current: active.currentPage,
      selected: selectedPageIndicesFor(active.id),
    });
    const bits = [`Sent ${r.sheets} sheet${r.sheets === 1 ? "" : "s"} to ${r.target}.`];
    if (r.note) bits.push(r.note);
    if (r.ignoredOptions?.length) bits.push(`This platform ignored: ${r.ignoredOptions.join(", ")}.`);
    deps.setNotice(bits.join(" "));
  } catch (e) {
    deps.setError(e instanceof Error ? e.message : String(e));
  }
}

export async function executeSavePrintReady(
  job: PrintJob,
  deps: { setError: (msg: string | null) => void; setNotice: (msg: string | null) => void },
) {
  const active = useDocumentsStore.getState().getActive();
  if (!active) return;
  try {
    deps.setError(null);
    deps.setNotice(null);
    const target = await pickSavePdf(`${(active.name || "document").replace(/\.pdf$/i, "")}-print.pdf`);
    if (!target) return;
    const { runPrintJob } = await import("../../engine/print/printRun");
    const r = await runPrintJob(
      active.id,
      { ...job, target: { savePdf: target } },
      { current: active.currentPage, selected: selectedPageIndicesFor(active.id) },
    );
    deps.setNotice([`Saved ${r.sheets} sheet${r.sheets === 1 ? "" : "s"} to ${target}.`, r.note].filter(Boolean).join(" "));
  } catch (e) {
    deps.setError(e instanceof Error ? e.message : String(e));
  }
}

/* ── Page label derivation runners ───────────────────────────────────────── */

export async function executeApplyRegionLabels(
  rect: { minX: number; minY: number; maxX: number; maxY: number },
  indices: number[],
  deps: { setError: (msg: string | null) => void; setLoading: (busy: boolean) => void },
) {
  const active = useDocumentsStore.getState().getActive();
  const rt = active ? docRegistry.get(active.id) : undefined;
  if (!active || !rt || !indices.length) return;
  try {
    deps.setError(null);
    deps.setLoading(true);
    const b = { x: rect.minX, y: rect.minY, width: rect.maxX - rect.minX, height: rect.maxY - rect.minY };
    const labels: { page: number; label: string }[] = [];
    for (const page of indices) {
      const text = await rt.renderer.getPageTextInRegion(page, b);
      if (text) labels.push({ page, label: text });
    }
    if (!labels.length) {
      deps.setError("No text found in that region on the selected pages.");
      return;
    }
    await conductor.dispatch("page.setLabels", { docId: active.id, labels });
  } catch (e) {
    deps.setError(e instanceof Error ? e.message : String(e));
  } finally {
    deps.setLoading(false);
  }
}

export async function executeCreatePageLabels(
  source: LabelSource,
  indices: number[],
  deps: { setError: (msg: string | null) => void; setLoading: (busy: boolean) => void },
) {
  const active = useDocumentsStore.getState().getActive();
  const rt = active ? docRegistry.get(active.id) : undefined;
  if (!active || !rt || !indices.length) return;
  if (source === "region") {
    const scene = sceneOf(useSceneStore.getState(), active.id);
    const sel = scene.markups.find((m) => m.id === scene.selection[0]);
    if (!sel) {
      deps.setError("Select a single rectangle to use as the label region.");
      return;
    }
    await executeApplyRegionLabels(markupBounds(sel), indices, deps);
    return;
  }
  try {
    deps.setError(null);
    deps.setLoading(true);
    const want = new Set(indices);
    const labels: { page: number; label: string }[] = [];
    const outline = await currentOutline(active.id);
    const firstByPage = new Map<number, string>();
    const walk = (nodes: OutlineNode[]) => {
      for (const n of nodes) {
        if (n.pageIndex != null && n.title && !firstByPage.has(n.pageIndex)) {
          firstByPage.set(n.pageIndex, n.title);
        }
        if (n.children.length) walk(n.children);
      }
    };
    if (outline) walk(outline);
    for (const [page, title] of firstByPage) if (want.has(page)) labels.push({ page, label: title });
    if (!labels.length) {
      deps.setError("No bookmarks point to the selected pages.");
      return;
    }
    await conductor.dispatch("page.setLabels", { docId: active.id, labels });
  } catch (e) {
    deps.setError(e instanceof Error ? e.message : String(e));
  } finally {
    deps.setLoading(false);
  }
}
