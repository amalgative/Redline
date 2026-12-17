import { describeOcr, runOcr } from "../ocr/pipeline";
import { appendTextLayer, type OcrPage } from "../ocr/textLayer";
import { type BatchFileResult, type BatchInput, type BatchResult } from "./batch";

export interface BatchOcrSettings {
  lang: string;
  dpi: number;
  deskew: boolean;
}

export interface BatchOcrDocLoader {
  pageCount: number;
  pageSize: (page: number) => { width: number; height: number } | null;
  existingText: (page: number) => Promise<string>;
  raster: (page: number, scale: number) => Promise<string | null>;
  destroy: () => void;
}

export interface BatchOcrDeps {
  loadDoc: (bytes: ArrayBuffer) => Promise<BatchOcrDocLoader>;
  recognise: (imageBase64: string, lang: string, dpi: number, pageRotation: number) => Promise<OcrPage>;
  deskew?: (pngDataUrl: string) => Promise<string>;
}

/**
 * Shared PdfJsRenderer loader for UI + Conductor batch OCR so both run the
 * exact same rasterization and page-size path.
 */
export async function loadPdfJsOcrDoc(bytes: ArrayBuffer): Promise<BatchOcrDocLoader> {
  const { PdfJsRenderer } = await import("../render/PdfJsRenderer");
  const r = new PdfJsRenderer();
  try {
    await r.load(bytes.slice(0));
    const count = r.pageCount();
    const sizes = new Map<number, { width: number; height: number }>();
    for (let p = 0; p < count; p++) {
      const sz = await r.pageSize(p);
      if (sz) sizes.set(p, { width: sz.width, height: sz.height });
    }
    return {
      pageCount: count,
      pageSize: (p) => sizes.get(p) ?? null,
      existingText: (p) => r.getPageText(p),
      raster: async (p, scale) => {
        const rendered = await r.renderPage(p, scale, 0);
        if (typeof HTMLCanvasElement !== "undefined" && rendered.bitmap instanceof HTMLCanvasElement) {
          return rendered.bitmap.toDataURL("image/png");
        }
        const c = document.createElement("canvas");
        const rs = rendered.renderScale ?? scale;
        c.width = Math.max(1, Math.round(rendered.width * rs));
        c.height = Math.max(1, Math.round(rendered.height * rs));
        const ctx = c.getContext("2d");
        if (!ctx) return null;
        ctx.drawImage(rendered.bitmap, 0, 0, c.width, c.height);
        return c.toDataURL("image/png");
      },
      destroy: () => r.destroy(),
    };
  } catch (err) {
    r.destroy();
    throw err;
  }
}

/** Run OCR sequentially across a list of PDF batch inputs using injected dependencies. */
export async function runBatchOcr(
  inputs: readonly BatchInput[],
  opts: BatchOcrSettings,
  deps: BatchOcrDeps,
  onProgress?: (index: number, total: number, name: string) => void,
  signal?: AbortSignal,
): Promise<BatchResult> {
  const results: BatchFileResult[] = [];
  const files: { name: string; bytes: Uint8Array }[] = [];

  for (let i = 0; i < inputs.length; i++) {
    const input = inputs[i];
    if (signal?.aborted) {
      results.push({ input: input.name, outputs: [], error: "cancelled" });
      continue;
    }
    onProgress?.(i, inputs.length, input.name);
    let doc: BatchOcrDocLoader | null = null;
    try {
      const ab = input.bytes.buffer.slice(
        input.bytes.byteOffset,
        input.bytes.byteOffset + input.bytes.byteLength,
      ) as ArrayBuffer;
      doc = await deps.loadDoc(ab);
      let written: Uint8Array | null = null;
      const res = await runOcr(
        Array.from({ length: doc.pageCount }, (_, p) => p),
        opts.lang,
        {
          pageSize: (p) => doc!.pageSize(p),
          existingText: (p) => doc!.existingText(p),
          raster: (p, scale) => doc!.raster(p, scale),
          recognise: deps.recognise,
          source: () => new Uint8Array(input.bytes),
          append: async (source, byPage) => {
            const appended = await appendTextLayer(source, byPage);
            return { bytes: appended.bytes, wordsPlaced: appended.wordsPlaced };
          },
          write: async (bytes) => {
            written = bytes;
          },
          onProgress: (done, pageTotal) =>
            onProgress?.(i, inputs.length, `${input.name} (p.${Math.min(done + 1, pageTotal)}/${pageTotal})`),
          deskew: deps.deskew,
        },
        { targetDpi: opts.dpi, deskew: opts.deskew, signal },
      );
      if (written) {
        files.push({ name: input.name, bytes: written });
        results.push({ input: input.name, outputs: [input.name], note: describeOcr(res) });
      } else {
        results.push({ input: input.name, outputs: [], note: describeOcr(res) });
      }
    } catch (e) {
      results.push({ input: input.name, outputs: [], error: e instanceof Error ? e.message : String(e) });
    } finally {
      doc?.destroy();
    }
  }

  return { files, results };
}
