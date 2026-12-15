import { decodePDFRawStream, PDFArray, PDFDict, PDFDocument, PDFName, PDFRawStream, PDFRef } from "pdf-lib";
import { canonicalToUser, normalizeQuarter, type PdfBox } from "../export/pageTransform";
import { assertNotSigned } from "../forms/formValues";
import { operations, tokenize } from "../redaction/contentTokens";
import { encodePng } from "../scan/scanToPdf";
import type { Bitmap } from "./deskew";

/**
 * `spec_hard.md` §H4a — applying scan straightening / despeckle safely.
 *
 * Replaces a purely scanned page's content stream with a corrected PNG raster
 * while preserving page geometry (`/MediaBox`, `/CropBox`, `/Rotate`) and
 * `/Annots`. Pages containing vector drawing operators or visible text are
 * refused rather than silently flattened to pixels.
 */

const VECTOR_PAINT_OPS = new Set(["S", "s", "f", "F", "f*", "B", "B*", "b", "b*", "sh"]);
const TEXT_SHOW_OPS = new Set(["Tj", "TJ", "'", '"']);

export type PageRasterSafety =
  | { safe: true; hasInvisibleOcr: boolean }
  | { safe: false; reason: string };

export interface PageCleanReplacement {
  /** 0-based page index. */
  page: number;
  bitmap: Bitmap;
  angle: number;
  despeckled: boolean;
}

export interface PageCleanApplied {
  page: number;
  angle: number;
  despeckled: boolean;
  clearedOcrLayer: boolean;
}

export interface PageCleanResult {
  bytes: Uint8Array;
  applied: PageCleanApplied[];
  skipped: { page: number; reason: string }[];
}

function streamsOf(doc: PDFDocument, o: unknown): PDFRawStream[] {
  const v = doc.context.lookup(o as PDFRef);
  if (v instanceof PDFRawStream) return [v];
  if (v instanceof PDFArray) return v.asArray().flatMap((x) => streamsOf(doc, x));
  return [];
}

function scanContentStreams(
  doc: PDFDocument,
  streams: PDFRawStream[],
  resources: PDFDict | undefined,
  pageNumber1Based: number,
  seenForms: Set<PDFRawStream>,
): { hasImage: boolean; hasInvisibleOcr: boolean; unsafeReason: string | null } {
  let hasImage = false;
  let hasInvisibleOcr = false;

  const inspectStream = (raw: PDFRawStream, res: PDFDict | undefined): string | null => {
    let bytes: Uint8Array;
    try {
      bytes = decodePDFRawStream(raw).decode();
    } catch {
      return `Page ${pageNumber1Based} has an unreadable content stream and was skipped.`;
    }
    const tokens = tokenize(bytes);
    if (tokens.some((t) => t.kind === "inlineImage")) {
      hasImage = true;
    }
    const xobjects = res?.lookupMaybe(PDFName.of("XObject"), PDFDict);
    // Graphics state stack for `q`/`Q` tracking of `Tr` (text rendering mode).
    const trStack: boolean[] = [];
    let invisibleText = false;

    for (const op of operations(tokens)) {
      if (op.op === "q") {
        trStack.push(invisibleText);
        continue;
      }
      if (op.op === "Q") {
        if (trStack.length > 0) invisibleText = trStack.pop()!;
        continue;
      }
      if (op.op === "Tr") {
        const mode = op.operands.find((t) => t.kind === "number")?.value;
        invisibleText = mode === 3;
        continue;
      }
      if (VECTOR_PAINT_OPS.has(op.op)) {
        return (
          `Page ${pageNumber1Based} contains vector drawings — straightening replaces the page with a ` +
          `raster image and would flatten vector artwork, so it was skipped.`
        );
      }
      if (TEXT_SHOW_OPS.has(op.op)) {
        if (invisibleText) {
          hasInvisibleOcr = true;
        } else {
          return (
            `Page ${pageNumber1Based} contains selectable vector text — straightening replaces the page with ` +
            `a raster image and would flatten it, so it was skipped.`
          );
        }
        continue;
      }
      if (op.op === "Do") {
        const nameTok = op.operands.find((t) => t.kind === "name");
        const name = nameTok ? String(nameTok.value) : "";
        const target = name ? doc.context.lookup(xobjects?.get(PDFName.of(name))) : undefined;
        if (target instanceof PDFRawStream) {
          const subtype = target.dict.get(PDFName.of("Subtype"))?.toString();
          if (subtype === "/Image") {
            hasImage = true;
          } else if (subtype === "/Form" && !seenForms.has(target)) {
            seenForms.add(target);
            const formRes = target.dict.lookupMaybe(PDFName.of("Resources"), PDFDict) ?? res;
            const err = inspectStream(target, formRes);
            if (err) return err;
          }
        }
      }
    }
    return null;
  };

  for (const s of streams) {
    const err = inspectStream(s, resources);
    if (err) return { hasImage, hasInvisibleOcr, unsafeReason: err };
  }

  return { hasImage, hasInvisibleOcr, unsafeReason: null };
}

function checkLoadedPageSafety(doc: PDFDocument, pageIndex: number): PageRasterSafety {
  const page = doc.getPages()[pageIndex];
  const n = pageIndex + 1;
  if (!page) {
    return { safe: false, reason: `Page ${n} does not exist in this document.` };
  }
  const streams = streamsOf(doc, page.node.get(PDFName.of("Contents")));
  if (streams.length === 0) {
    return { safe: false, reason: `Page ${n} has no scanned image to straighten.` };
  }
  const scan = scanContentStreams(doc, streams, page.node.Resources(), n, new Set());
  if (scan.unsafeReason) {
    return { safe: false, reason: scan.unsafeReason };
  }
  if (!scan.hasImage) {
    return { safe: false, reason: `Page ${n} has no scanned image to straighten.` };
  }
  return { safe: true, hasInvisibleOcr: scan.hasInvisibleOcr };
}

/**
 * Inspect whether `pageIndex` is a pure scanned image page safe to replace
 * with a deskewed/despeckled raster. Refuses pages with vector geometry or
 * visible text so CAD drawings are never silently flattened to pixels.
 */
export async function classifyPageRasterSafety(
  pdfBytes: ArrayBuffer | Uint8Array,
  pageIndex: number,
): Promise<PageRasterSafety> {
  const doc = await PDFDocument.load(pdfBytes, { updateMetadata: false, throwOnInvalidObject: false });
  return checkLoadedPageSafety(doc, pageIndex);
}

/** Batch variant loading the PDF once across all `pages`. */
export async function classifyPagesRasterSafety(
  pdfBytes: ArrayBuffer | Uint8Array,
  pages: readonly number[],
): Promise<Map<number, PageRasterSafety>> {
  const doc = await PDFDocument.load(pdfBytes, { updateMetadata: false, throwOnInvalidObject: false });
  const out = new Map<number, PageRasterSafety>();
  for (const p of pages) out.set(p, checkLoadedPageSafety(doc, p));
  return out;
}

/**
 * Replace the image content stream on scanned pages with straightened/cleaned
 * lossless PNG rasters, refusing signed documents and non-scanned pages.
 */
export async function replacePageRasters(
  pdfBytes: ArrayBuffer | Uint8Array,
  replacements: readonly PageCleanReplacement[],
): Promise<PageCleanResult> {
  const buf =
    pdfBytes instanceof Uint8Array
      ? (pdfBytes.buffer.slice(pdfBytes.byteOffset, pdfBytes.byteOffset + pdfBytes.byteLength) as ArrayBuffer)
      : pdfBytes;
  await assertNotSigned(buf, "Straightening scanned pages");

  const doc = await PDFDocument.load(buf, { updateMetadata: false, throwOnInvalidObject: false });
  const pages = doc.getPages();
  const applied: PageCleanApplied[] = [];
  const skipped: { page: number; reason: string }[] = [];

  for (const rep of replacements) {
    const safety = checkLoadedPageSafety(doc, rep.page);
    if (!safety.safe) {
      skipped.push({ page: rep.page, reason: safety.reason });
      continue;
    }
    const page = pages[rep.page];
    if (!page) continue;

    const pngBytes = await encodePng(rep.bitmap);
    const img = await doc.embedPng(pngBytes);
    const crop = page.getCropBox();
    const box: PdfBox = {
      x0: crop.x,
      y0: crop.y,
      x1: crop.x + crop.width,
      y1: crop.y + crop.height,
    };
    const rot = normalizeQuarter(page.getRotation().angle);
    const m = canonicalToUser(box, rot);
    const cw = rot === 90 || rot === 270 ? crop.height : crop.width;
    const ch = rot === 90 || rot === 270 ? crop.width : crop.height;

    const streamText =
      `q\n` +
      `${m[0]} ${m[1]} ${m[2]} ${m[3]} ${m[4]} ${m[5]} cm\n` +
      `${cw} 0 0 ${ch} 0 0 cm\n` +
      `/Im0 Do\n` +
      `Q\n`;
    const contentRef = doc.context.register(doc.context.flateStream(streamText));
    const xobjDict = doc.context.obj({ Im0: img.ref });
    const resDict = doc.context.obj({
      ProcSet: [PDFName.of("PDF"), PDFName.of("ImageC"), PDFName.of("ImageB"), PDFName.of("ImageI")],
      XObject: xobjDict,
    });
    const resRef = doc.context.register(resDict);
    page.node.set(PDFName.of("Contents"), contentRef);
    page.node.set(PDFName.of("Resources"), resRef);

    applied.push({
      page: rep.page,
      angle: rep.angle,
      despeckled: rep.despeckled,
      clearedOcrLayer: safety.hasInvisibleOcr,
    });
  }

  return {
    bytes: await doc.save(),
    applied,
    skipped,
  };
}

/** One sentence summarising what `replacePageRasters` did and skipped. */
export function describePageClean(result: Pick<PageCleanResult, "applied" | "skipped">): string {
  const n = result.applied.length;
  const parts: string[] = [];
  if (n > 0) {
    const clearedOcr = result.applied.some((a) => a.clearedOcrLayer);
    const despeckled = result.applied.some((a) => a.despeckled);
    const verb = despeckled ? "straightened and despeckled" : "straightened";
    parts.push(`${n} scanned page${n === 1 ? "" : "s"} ${verb}.`);
    if (clearedOcr) {
      parts.push("Previous OCR text on updated pages was cleared — re-run Recognise Text (OCR) to re-index.");
    }
  } else {
    parts.push("No scanned pages were changed.");
  }
  if (result.skipped.length > 0) {
    const s = result.skipped.length;
    parts.push(`${s} page${s === 1 ? "" : "s"} skipped: ${result.skipped[0]!.reason}`);
  }
  return parts.join(" ");
}
