import { useCallback, useState } from "react";
import { docRegistry, replaceDocumentBytes } from "../../engine/documents/registry";
import { pageSnapshotDataUrl } from "../../engine/pages/pageSnapshot";
import { ocrEngine, ocrPage, type OcrEngineReport } from "../../ipc/commands";
import { useDocumentsStore } from "../../state/documentsStore";
import type { SheetSize } from "../ocrDialogModel";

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

/**
 * OCR dialog pre-flight, text-recognition runner, and scan-skew checker
 * extracted from `App.tsx`, loading OCR/deskew modules on demand.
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
    async (o: { pages: number[]; lang: string; dpi: number; deskew: boolean }) => {
      const docId = useDocumentsStore.getState().activeDocId;
      const rt = docId ? docRegistry.get(docId) : null;
      if (!docId || !rt) {
        setError("Open a document before recognising its text.");
        return;
      }
      try {
        const [
          { runOcr, describeOcr },
          { appendTextLayer },
          { deskewAsync, detectSkewAsync },
          { worthCorrecting },
        ] = await Promise.all([
          import("../../engine/ocr/pipeline"),
          import("../../engine/ocr/textLayer"),
          import("../../engine/ocr/worker"),
          import("../../engine/ocr/pageSkew"),
        ]);
        const result = await runOcr(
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
            onProgress: (done, total) =>
              setNotice(`Recognising text — page ${Math.min(done + 1, total)} of ${total}…`),
            deskew: async (dataUrl) => {
              const bmp = await decodeDataUrlBitmap(dataUrl);
              if (!bmp) return dataUrl;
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
            },
          },
          { targetDpi: o.dpi, deskew: o.deskew },
        );
        setNotice(describeOcr(result));
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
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

  return {
    ocrReq,
    setOcrReq,
    recogniseText,
    runOcrJob,
    checkScanSkew,
  };
}
