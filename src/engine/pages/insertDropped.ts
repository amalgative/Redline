import { PDFDocument } from "pdf-lib";
import {
  classifyDropOrInputFile,
  createPdfFromInputs,
  type ConvertibleFileInput,
  type CreateFromFilesOptions,
} from "../export/createFromFiles";

export interface DroppedPageEntry {
  name: string;
  bytes: Uint8Array;
}

export interface PreparedPageChunk {
  bytes: Uint8Array;
  pageCount: number;
}

export interface PreparedDroppedPages {
  chunks: PreparedPageChunk[];
  totalPages: number;
  acceptedFiles: number;
  skipped: string[];
}

/**
 * Normalize a sequence of dropped external files (PDFs, images, text, Markdown,
 * HTML, CSV) into ordered insertable PDF chunks, preserving the drop order.
 */
export async function prepareDroppedPages(
  entries: readonly DroppedPageEntry[],
  opts: Pick<CreateFromFilesOptions, "transcodeImageToPng"> = {},
): Promise<PreparedDroppedPages> {
  const chunks: PreparedPageChunk[] = [];
  const skipped: string[] = [];
  let acceptedFiles = 0;
  let pendingConvertible: ConvertibleFileInput[] = [];

  const flushConvertible = async () => {
    if (pendingConvertible.length === 0) return;
    const batch = pendingConvertible;
    pendingConvertible = [];
    const res = await createPdfFromInputs(batch, {
      pageSize: "fit-image",
      transcodeImageToPng: opts.transcodeImageToPng,
    });
    if (res.pageCount > 0) {
      chunks.push({ bytes: res.bytes, pageCount: res.pageCount });
      acceptedFiles += res.convertedCount;
    }
    if (res.skipped.length > 0) skipped.push(...res.skipped);
  };

  for (const entry of entries) {
    const kind = classifyDropOrInputFile(entry.name);
    if (kind === "pdf") {
      await flushConvertible();
      try {
        const doc = await PDFDocument.load(entry.bytes, { ignoreEncryption: true });
        const pageCount = Math.max(1, doc.getPageCount());
        chunks.push({ bytes: entry.bytes, pageCount });
        acceptedFiles += 1;
      } catch {
        skipped.push(entry.name);
      }
    } else if (kind !== null && kind !== "amed") {
      pendingConvertible.push({ name: entry.name, bytes: entry.bytes });
    } else {
      skipped.push(entry.name);
    }
  }
  await flushConvertible();

  const totalPages = chunks.reduce((sum, c) => sum + c.pageCount, 0);
  return { chunks, totalPages, acceptedFiles, skipped };
}
