import * as pdfjs from "pdfjs-dist";
import { hasTauri, readFileBytes } from "./commands";

/**
 * Page 1 of a PDF, as an object URL — the editor's half of the chooser preview.
 *
 * ⚠ **This is the part that is NOT portable, and that is the design.**
 * `ChooserThumbnail` owns the loading, the cancellation and the empty state;
 * this owns "what a file in THIS app looks like". Draft's equivalent renders a
 * drawing and shares none of this code, which is exactly why the shell can be
 * back-ported without dragging pdf.js along with it.
 *
 * ⚠ **The worker is `PdfJsRenderer`'s.** Importing that module for its side
 * effect sets `GlobalWorkerOptions.workerSrc`; setting it a second time here
 * would be a second copy of a decision that already has an owner — and getting
 * it wrong yields a viewer that silently falls back to decoding on the main
 * thread and stutters.
 */
import "../engine/render/PdfJsRenderer";

/** Longest edge of the rendered thumbnail, in CSS pixels. */
const MAX_EDGE = 260;

/** A rendered page, and how many the document has — so the shell can offer ‹ ›. */
export interface PdfThumb {
  url: string;
  pages: number;
}

export async function pdfThumbnail(
  path: string,
  signal: AbortSignal,
  page = 1,
): Promise<PdfThumb | null> {
  // ⚠ Only PDFs. An `.amed` is a SQLite project whose PDF lives inside it, and
  // handing those bytes to pdf.js produces a decode error per keystroke while
  // walking a folder of them.
  if (!/\.pdf$/i.test(path)) return null;
  if (!hasTauri()) return null;

  const bytes = await readFileBytes(path);
  if (signal.aborted) return null;

  const task = pdfjs.getDocument({ data: new Uint8Array(bytes) });
  // ⚠ Abort DESTROYS the load task. Letting it run to completion off-screen is
  // what makes a fast walk down a directory cost one full parse per file — and
  // `FHES_Bid_Set_Drawings.pdf` in this repo's own fixtures is 57 MB.
  const onAbort = () => void task.destroy();
  signal.addEventListener("abort", onAbort, { once: true });
  try {
    const doc = await task.promise;
    try {
      if (signal.aborted) return null;
      // ⚠ Clamped, not trusted: the shell holds a page number across a
      // selection change for one render, so a 4-page file can be asked for
      // page 12 and pdf.js would throw where "show page 4" is the answer.
      const n = Math.min(Math.max(1, Math.floor(page)), doc.numPages);
      const pdfPage = await doc.getPage(n);
      const base = pdfPage.getViewport({ scale: 1 });
      const viewport = pdfPage.getViewport({
        scale: MAX_EDGE / Math.max(base.width, base.height),
      });
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.ceil(viewport.width));
      canvas.height = Math.max(1, Math.ceil(viewport.height));
      const ctx = canvas.getContext("2d");
      if (!ctx) return null;
      // A PDF page is transparent where nothing is drawn; without this the sheet
      // reads as a hole in a dark dialog rather than as paper.
      ctx.fillStyle = "#fff";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      await pdfPage.render({ canvas: ctx.canvas, canvasContext: ctx, viewport }).promise;
      if (signal.aborted) return null;
      const blob = await new Promise<Blob | null>((res) => canvas.toBlob(res, "image/png"));
      // ⚠ A null from `toBlob` is a FAILURE, not "nothing to show" — it is the
      // one path here that resolved null on a live signal, which the shell
      // rendered as "No PDF preview" on a perfectly good PDF. Throwing routes
      // it to the failure state instead, where it is at least legible.
      if (!blob) throw new Error(`${path}: could not encode the preview`);
      return { url: URL.createObjectURL(blob), pages: doc.numPages };
    } finally {
      await doc.loadingTask.destroy();
    }
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
}
