import {
  amedLoadDoc,
  amedLoadPdf,
  base64ToArrayBuffer,
  hasTauri,
  readPdfBytes,
  sidecarPath,
} from "./commands";
import { resolveBrowserOpen } from "./browserOpen";
import { parseMarkupsPayload } from "../engine/export/pdf/payloadData";
import type { Markup } from "../engine/scene/markup";

/** Read PDF bytes for an unopened `.pdf` or `.amed` document (desktop or browser FSA). */
export async function readUnopenedDocumentBytes(path: string): Promise<ArrayBuffer> {
  if (/\.amed$/i.test(path)) {
    const b64 = await amedLoadPdf(path);
    if (!b64) throw new Error("This .amed has no embedded PDF");
    return base64ToArrayBuffer(b64);
  }
  if (hasTauri()) return await readPdfBytes(path);
  const res = await resolveBrowserOpen(path, {
    sidecarPath,
    loadPdfCopy: amedLoadPdf,
    loadMarkups: amedLoadDoc,
    fetchPdf: readPdfBytes,
  });
  return res.kind === "copy" ? base64ToArrayBuffer(res.pdfBase64) : res.pdfBytes;
}

/** Read sidecar/embedded markups for an unopened `.pdf` or `.amed` document. */
export async function readUnopenedMarkups(path: string): Promise<Markup[]> {
  const amed = /\.amed$/i.test(path) ? path : await sidecarPath(path);
  const raw = await amedLoadDoc(amed);
  if (!raw) return [];
  return parseMarkupsPayload(raw)?.markups ?? [];
}
