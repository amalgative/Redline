/**
 * Word (`.docx`) and PowerPoint (`.pptx`) export runners over the logical PDF document.
 */

import { docRegistry, sourceRendererFor } from "../documents/registry";
import { resolvePageEntry, resolvePageLabel } from "../../state/pageModelStore";
import { extractSchedulesFromPage } from "../schedule/extractSchedules";
import {
  buildDocxFromPages,
  buildPptxFromSlides,
  type DocxPageInput,
  type DocxTableInput,
  type PptxSlideInput,
} from "./exportOfficeXml";
import { exportPagesAsImages } from "./exportRaster";

/** Export the specified logical pages of an open PDF to a Word `.docx` file. */
export async function exportPagesAsDocx(
  docId: string,
  pages: readonly number[],
  opts: {
    title?: string;
    includeImages?: boolean;
    includeTables?: boolean;
    scale?: number;
    includeMarkups?: boolean;
  } = {},
): Promise<{ bytes: Uint8Array; pagesWithText: number; pageCount: number }> {
  const rt = docRegistry.get(docId);
  const idx = [...new Set(pages)].sort((a, b) => a - b);
  const renderedImages = new Map<number, Uint8Array>();

  if (opts.includeImages && idx.length > 0) {
    const raster = await exportPagesAsImages(docId, idx, {
      mime: "image/jpeg",
      scale: opts.scale ?? 1.5,
      quality: 0.85,
      includeMarkups: opts.includeMarkups ?? true,
      baseName: opts.title || "Document",
    });
    for (const f of raster.files) renderedImages.set(f.page, f.bytes);
  }

  const collected: DocxPageInput[] = [];
  let pagesWithText = 0;

  for (const page of idx) {
    const label = resolvePageLabel(docId, page, rt?.pageLabels);
    const entry = resolvePageEntry(docId, page);
    let text = "";
    let tables: DocxTableInput[] | undefined;

    if (rt && !entry?.blank) {
      const renderer = sourceRendererFor(rt, entry ?? { source: "self", sourceIndex: page, rotate: 0, id: "" });
      const srcPage = entry?.sourceIndex ?? page;
      try {
        text = (await renderer?.getPageText(srcPage)) ?? "";
      } catch {
        text = "";
      }
      if (opts.includeTables && renderer) {
        try {
          const runs = await renderer.getPageTextRuns(srcPage);
          const subpathsRes = renderer.getPageSubpaths
            ? await renderer.getPageSubpaths(srcPage)
            : { subpaths: [], truncated: false };
          const extracted = extractSchedulesFromPage(runs, subpathsRes.subpaths, page, { pageLabel: label });
          if (extracted.length > 0) {
            tables = extracted.map((t) => ({ title: t.title, headers: t.headers, rows: t.rows }));
          }
        } catch {
          tables = undefined;
        }
      }
    }
    if (text.trim()) pagesWithText += 1;
    const imgBytes = renderedImages.get(page);
    const dims = imgBytes ? readImageDimensions(imgBytes, "image/jpeg") : undefined;
    collected.push({
      label,
      text,
      ...(imgBytes ? { imageBytes: imgBytes, imageMime: "image/jpeg" as const, widthPx: dims?.widthPx, heightPx: dims?.heightPx } : {}),
      ...(tables?.length ? { tables } : {}),
    });
  }

  const title = (opts.title || "Document").replace(/\.pdf$/i, "");
  return {
    bytes: buildDocxFromPages(collected, title),
    pagesWithText,
    pageCount: collected.length,
  };
}

function readImageDimensions(bytes: Uint8Array, mime: "image/jpeg" | "image/png"): { widthPx: number; heightPx: number } {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (mime === "image/png" && bytes.length >= 24) {
    return { widthPx: view.getUint32(16), heightPx: view.getUint32(20) };
  }
  let i = 2;
  while (i + 9 < bytes.length) {
    if (bytes[i] !== 0xff) break;
    const marker = bytes[i + 1]!;
    if (marker === 0xc0 || marker === 0xc2) {
      return { heightPx: view.getUint16(i + 5), widthPx: view.getUint16(i + 7) };
    }
    if (marker === 0xd8 || marker === 0xd9 || marker === 0x00) {
      i += 2;
      continue;
    }
    const len = view.getUint16(i + 2);
    if (len < 2) break;
    i += 2 + len;
  }
  return { widthPx: 1200, heightPx: 900 };
}

/** Export the specified logical pages of an open PDF to a PowerPoint `.pptx` file. */
export async function exportPagesAsPptx(
  docId: string,
  pages: readonly number[],
  opts: { scale: number; quality: number; includeMarkups: boolean; baseName: string },
): Promise<{ bytes: Uint8Array; slideCount: number; skippedCount: number }> {
  const rt = docRegistry.get(docId);
  const res = await exportPagesAsImages(docId, pages, {
    mime: "image/jpeg",
    scale: opts.scale,
    quality: opts.quality,
    includeMarkups: opts.includeMarkups,
    baseName: opts.baseName,
  });
  const slides: PptxSlideInput[] = [];
  for (const f of res.files) {
    const label = resolvePageLabel(docId, f.page, rt?.pageLabels);
    const dims = readImageDimensions(f.bytes, "image/jpeg");
    const entry = resolvePageEntry(docId, f.page);
    let notes = "";
    if (rt && !entry?.blank) {
      const renderer = sourceRendererFor(rt, entry ?? { source: "self", sourceIndex: f.page, rotate: 0, id: "" });
      try {
        notes = ((await renderer?.getPageText(entry?.sourceIndex ?? f.page)) ?? "").trim();
      } catch {
        notes = "";
      }
    }
    slides.push({
      label,
      imageBytes: f.bytes,
      mime: "image/jpeg",
      widthPx: dims.widthPx,
      heightPx: dims.heightPx,
      ...(notes ? { notes } : {}),
    });
  }
  return {
    bytes: buildPptxFromSlides(slides),
    slideCount: slides.length,
    skippedCount: res.skipped.length,
  };
}
