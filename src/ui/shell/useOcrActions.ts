import { useCallback, useState } from "react";
import { docRegistry, replaceDocumentBytes } from "../../engine/documents/registry";
import { pageSnapshotDataUrl } from "../../engine/pages/pageSnapshot";
import { ocrEngine, ocrPage, type OcrEngineReport } from "../../ipc/commands";
import { useConfirmStore } from "../../state/confirmStore";
import { useDocumentsStore } from "../../state/documentsStore";
import { pdfaFontSourceNow } from "../../state/fontStore";
import { useOcrQueueStore } from "../../state/ocrQueueStore";
import { useAppStore } from "../../state/store";
import type { OcrPreviewResult, SheetSize } from "../ocrDialogModel";

interface OcrActionsDeps {
  setError: (msg: string | null) => void;
  setNotice: (msg: string | null) => void;
}

/** Decode a PNG data URL to canvas `ImageData` for OCR deskew/skew detection. */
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

/**
 * OCR dialog pre-flight, preview, text-recognition runner, and scan
 * skew/straightening actions extracted from `App.tsx`, loading OCR/deskew
 * modules on demand.
 */
export function useOcrActions({ setError, setNotice }: OcrActionsDeps) {
  const [ocrReq, setOcrReq] = useState<{
    engine: OcrEngineReport;
    sheets: SheetSize[];
    /** §H4d's `ocr.estimate` input — trimmed extractable characters per page. */
    textChars: Map<number, number>;
  } | null>(null);

  const recogniseText = useCallback(async () => {
    const docId = useDocumentsStore.getState().activeDocId;
    const rt = docId ? docRegistry.get(docId) : null;
    if (!docId || !rt) {
      setError("Open a document before recognising its text.");
      return;
    }
    setNotice("Checking the OCR engine…");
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
    if (count > 0) setNotice(`Checking ${count} page${count === 1 ? "" : "s"}…`);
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
    setNotice(null);
    setOcrReq({ engine, sheets, textChars });
  }, [setError, setNotice]);

  const runOcrJob = useCallback(
    async (o: { pages: number[]; lang: string; dpi: number; deskew: boolean; exportPdfA?: boolean }) => {
      const activeDoc = useDocumentsStore.getState().getActive();
      const docId = activeDoc?.id ?? null;
      const rt = docId ? docRegistry.get(docId) : null;
      if (!docId || !rt || !activeDoc) {
        setError("Open a document before recognising its text.");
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
            const { pickSavePdf, writeFileBytes } = await import("../../ipc/commands");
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
        setNotice(
          result.status === "cancelled"
            ? `OCR stopped — kept ${result.completedPages.length} completed page${result.completedPages.length === 1 ? "" : "s"}.`
            : describeOcr(result) + suffix,
        );
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      } finally {
        useOcrQueueStore.getState().setJob(null, null);
        const cur = useAppStore.getState().jobProgress;
        if (cur?.id === "ocr") useAppStore.getState().setJobProgress(null);
      }
    },
    [setError, setNotice],
  );

  const checkScanSkew = useCallback(async () => {
    const docId = useDocumentsStore.getState().activeDocId;
    const rt = docId ? docRegistry.get(docId) : null;
    if (!docId || !rt) {
      setError("Open a document before checking it for skew.");
      return;
    }
    setNotice("Measuring skew…");
    try {
      const { describeSkew, detectPageSkew } = await import("../../engine/ocr/pageSkew");
      const count = useDocumentsStore.getState().getActive()?.pageCount ?? 0;
      const pages = Array.from({ length: count }, (_, i) => i);
      const results = await detectPageSkew(docId, pages, (dataUrl) => decodeDataUrlBitmap(dataUrl));
      setNotice(describeSkew(results));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [setError, setNotice]);

  const straightenScans = useCallback(async () => {
    const docId = useDocumentsStore.getState().activeDocId;
    const rt = docId ? docRegistry.get(docId) : null;
    if (!docId || !rt) {
      setError("Open a document before straightening scanned pages.");
      return;
    }
    setNotice("Checking pages for vector artwork and scan skew…");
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
        setNotice(null);
        setError(signedRefusal(signed, "Straightening scanned pages"));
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
        setNotice(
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
        setNotice(`All ${safePages.length} ${noun} already square within ${SQUARE_ENOUGH_DEG}°.${skipTail}`);
        return;
      }

      const worst = targets.reduce((a, b) => (Math.abs(b.angle!) > Math.abs(a.angle!) ? b : a));
      const skipNote =
        unsafe.length > 0
          ? ` ${unsafe.length} page${unsafe.length === 1 ? "" : "s"} with vector or selectable-text content will be skipped.`
          : "";
      setNotice(null);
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
        setNotice(`Straightening scanned page ${idx + 1} of ${targets.length}…`);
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
        setNotice("No scanned pages could be rasterized to straighten.");
        return;
      }

      const result = await replacePageRasters(rt.pdfBytes.slice(0), replacements);
      if (result.applied.length > 0) {
        await replaceDocumentBytes(
          docId,
          result.bytes.buffer.slice(result.bytes.byteOffset, result.bytes.byteOffset + result.bytes.byteLength) as ArrayBuffer,
        );
      }
      setNotice(describePageClean({ applied: result.applied, skipped: [...unsafe, ...result.skipped] }));
    } catch (e) {
      setNotice(null);
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [setError, setNotice]);

  const previewOcrPage = useCallback(
    async (o: { page: number; lang: string; dpi: number; deskew: boolean }): Promise<OcrPreviewResult> => {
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
    },
    [],
  );

  return {
    ocrReq,
    setOcrReq,
    recogniseText,
    runOcrJob,
    previewOcrPage,
    checkScanSkew,
    straightenScans,
  };
}
