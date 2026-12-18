import {
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFName,
  PDFNull,
  PDFNumber,
  StandardFonts,
  rgb,
  type PDFRef,
} from "pdf-lib";
import { combineDocuments } from "./combine";
import { createPdfFromInputs } from "../export/createFromFiles";
import { bakeOutlines } from "../export/exportPdf";
import { winAnsiSafe } from "../export/winAnsi";
import type { OutlineNode } from "../render/PdfRenderer";

export interface SubmittalItem {
  name: string;
  title: string;
  specSection?: string;
  bytes: Uint8Array;
}

export interface SubmittalOptions {
  projectTitle: string;
  submittalNumber?: string;
  preparedBy?: string;
  includeCover?: boolean;
  includeToc?: boolean;
  includeFooters?: boolean;
  includeBookmarks?: boolean;
  items: readonly SubmittalItem[];
}

export interface SubmittalSectionOffset {
  title: string;
  specSection?: string;
  name: string;
  /** 0-based page index in the output PDF. */
  startPage: number;
  pageCount: number;
}

export interface SubmittalResult {
  bytes: Uint8Array;
  pageCount: number;
  sectionOffsets: SubmittalSectionOffset[];
  linksCreated: number;
}

const LETTER_W = 612;
const LETTER_H = 792;
const TOC_ROWS_PER_PAGE = 22;

function isPdfBytes(name: string, bytes: Uint8Array): boolean {
  if (/\.pdf$/i.test(name)) return true;
  if (bytes.length >= 5) {
    const head = String.fromCharCode(bytes[0]!, bytes[1]!, bytes[2]!, bytes[3]!, bytes[4]!);
    if (head === "%PDF-") return true;
  }
  return false;
}

function truncateToFit(text: string, maxChars: number): string {
  const safe = winAnsiSafe(text).trim();
  if (safe.length <= maxChars) return safe;
  return `${safe.slice(0, Math.max(1, maxChars - 1))}…`;
}

function attachLinkAnnotation(
  doc: PDFDocument,
  sourcePageIdx: number,
  rect: [number, number, number, number],
  targetPageRef: PDFRef,
): void {
  const ctx = doc.context;
  const page = doc.getPage(sourcePageIdx);
  const destArr = PDFArray.withContext(ctx);
  destArr.push(targetPageRef);
  destArr.push(PDFName.of("XYZ"));
  destArr.push(PDFNull);
  destArr.push(PDFNull);
  destArr.push(PDFNull);

  const rectArr = PDFArray.withContext(ctx);
  rectArr.push(PDFNumber.of(rect[0]));
  rectArr.push(PDFNumber.of(rect[1]));
  rectArr.push(PDFNumber.of(rect[2]));
  rectArr.push(PDFNumber.of(rect[3]));

  const borderArr = PDFArray.withContext(ctx);
  borderArr.push(PDFNumber.of(0));
  borderArr.push(PDFNumber.of(0));
  borderArr.push(PDFNumber.of(0));

  const annot = PDFDict.withContext(ctx);
  annot.set(PDFName.of("Type"), PDFName.of("Annot"));
  annot.set(PDFName.of("Subtype"), PDFName.of("Link"));
  annot.set(PDFName.of("Rect"), rectArr);
  annot.set(PDFName.of("Border"), borderArr);
  annot.set(PDFName.of("Dest"), destArr);

  const annotRef = ctx.register(annot);
  let annots = page.node.lookup(PDFName.of("Annots"), PDFArray);
  if (!annots) {
    annots = PDFArray.withContext(ctx);
    page.node.set(PDFName.of("Annots"), annots);
  }
  annots.push(annotRef);
}

/**
 * Assemble a construction submittal package PDF with an optional Cover Sheet,
 * paginated clickable Table of Contents (`/Link` annotations to exact target pages),
 * running footers, and hierarchical PDF outline bookmarks.
 */
export async function buildSubmittalPackage(opts: SubmittalOptions): Promise<SubmittalResult> {
  if (!opts.items.length) {
    throw new Error("Add at least one file to build a submittal package.");
  }

  const normalizedSources: { name: string; title: string; specSection?: string; bytes: Uint8Array }[] = [];
  for (const item of opts.items) {
    let pdfBytes = item.bytes;
    if (!isPdfBytes(item.name, item.bytes)) {
      const converted = await createPdfFromInputs([{ name: item.name, bytes: item.bytes }], {
        pageSize: "letter",
        orientation: "auto",
      });
      if (converted.convertedCount === 0) {
        throw new Error(`Unsupported submittal item format: ${item.name}`);
      }
      pdfBytes = converted.bytes;
    }
    normalizedSources.push({
      name: item.name,
      title: item.title.trim() || item.name.replace(/\.[^.]+$/, ""),
      specSection: item.specSection?.trim() || undefined,
      bytes: pdfBytes,
    });
  }

  const combined = await combineDocuments(
    normalizedSources.map((s) => ({ name: s.name, bytes: s.bytes })),
    { bookmarks: false, attachments: true, layers: true },
  );

  const doc = await PDFDocument.load(combined.bytes);
  const bodyPages = doc.getPages();
  const bodyPageRefs = bodyPages.map((p) => p.ref);

  const includeCover = opts.includeCover ?? true;
  const includeToc = opts.includeToc ?? true;
  const includeFooters = opts.includeFooters ?? true;
  const includeBookmarks = opts.includeBookmarks ?? true;

  // Map active (non-empty) sections to their offset inside bodyPages
  const activeSections: {
    title: string;
    specSection?: string;
    name: string;
    bodyStart: number;
    pageCount: number;
  }[] = [];
  let bodyCursor = 0;
  for (let i = 0; i < normalizedSources.length; i++) {
    const src = normalizedSources[i]!;
    const report = combined.sources[i];
    const pages = report?.pages ?? 0;
    if (pages > 0) {
      activeSections.push({
        title: src.title,
        specSection: src.specSection,
        name: src.name,
        bodyStart: bodyCursor,
        pageCount: pages,
      });
      bodyCursor += pages;
    }
  }

  if (activeSections.length === 0) {
    throw new Error("No readable pages found in the selected submittal items.");
  }

  const coverPages = includeCover ? 1 : 0;
  const tocPages = includeToc ? Math.max(1, Math.ceil(activeSections.length / TOC_ROWS_PER_PAGE)) : 0;
  const frontMatterCount = coverPages + tocPages;

  const sectionOffsets: SubmittalSectionOffset[] = activeSections.map((s) => ({
    title: s.title,
    specSection: s.specSection,
    name: s.name,
    startPage: frontMatterCount + s.bodyStart,
    pageCount: s.pageCount,
  }));

  // Insert cover + TOC pages at the front in order
  let insertAt = 0;
  if (includeCover) {
    doc.insertPage(insertAt++, [LETTER_W, LETTER_H]);
  }
  const tocStartIdx = insertAt;
  for (let p = 0; p < tocPages; p++) {
    doc.insertPage(insertAt++, [LETTER_W, LETTER_H]);
  }

  const regular = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const projectTitle = winAnsiSafe(opts.projectTitle.trim() || "Project Submittal Package");
  const submittalNumber = opts.submittalNumber?.trim() ? winAnsiSafe(opts.submittalNumber.trim()) : undefined;
  const preparedBy = opts.preparedBy?.trim() ? winAnsiSafe(opts.preparedBy.trim()) : undefined;
  const dateLabel = new Date().toISOString().slice(0, 10);
  const totalPages = doc.getPageCount();

  // Render Cover Sheet
  if (includeCover) {
    const cover = doc.getPage(0);
    cover.drawRectangle({ x: 0, y: LETTER_H - 96, width: LETTER_W, height: 96, color: rgb(0.11, 0.12, 0.15) });
    cover.drawRectangle({ x: 0, y: LETTER_H - 101, width: LETTER_W, height: 5, color: rgb(0.75, 0.12, 0.12) });
    cover.drawText("SUBMITTAL PACKAGE", {
      x: 54,
      y: LETTER_H - 48,
      size: 13,
      font: bold,
      color: rgb(0.95, 0.32, 0.32),
    });
    cover.drawText(truncateToFit(projectTitle, 52), {
      x: 54,
      y: LETTER_H - 76,
      size: 20,
      font: bold,
      color: rgb(1, 1, 1),
    });

    let metaY = LETTER_H - 160;
    const drawMeta = (label: string, value: string) => {
      cover.drawText(label, { x: 54, y: metaY, size: 10, font: bold, color: rgb(0.4, 0.42, 0.48) });
      cover.drawText(winAnsiSafe(value), { x: 180, y: metaY, size: 11, font: regular, color: rgb(0.12, 0.13, 0.16) });
      metaY -= 24;
    };
    if (submittalNumber) drawMeta("SUBMITTAL NO.", submittalNumber);
    if (preparedBy) drawMeta("PREPARED BY", preparedBy);
    drawMeta("DATE", dateLabel);
    drawMeta("SECTIONS", `${sectionOffsets.length}`);
    drawMeta("TOTAL PAGES", `${totalPages}`);

    cover.drawRectangle({ x: 54, y: metaY - 6, width: LETTER_W - 108, height: 1, color: rgb(0.84, 0.85, 0.88) });
    cover.drawText("INCLUDED SECTIONS", {
      x: 54,
      y: metaY - 28,
      size: 10,
      font: bold,
      color: rgb(0.35, 0.37, 0.42),
    });
    let listY = metaY - 50;
    const maxPreview = Math.min(sectionOffsets.length, 16);
    for (let i = 0; i < maxPreview; i++) {
      const s = sectionOffsets[i]!;
      const label = s.specSection ? `${i + 1}. [${s.specSection}] ${s.title}` : `${i + 1}. ${s.title}`;
      cover.drawText(truncateToFit(label, 68), {
        x: 60,
        y: listY,
        size: 10,
        font: regular,
        color: rgb(0.18, 0.2, 0.24),
      });
      cover.drawText(`p. ${s.startPage + 1}`, {
        x: LETTER_W - 96,
        y: listY,
        size: 10,
        font: regular,
        color: rgb(0.42, 0.44, 0.5),
      });
      listY -= 19;
    }
    if (sectionOffsets.length > maxPreview) {
      cover.drawText(`+ ${sectionOffsets.length - maxPreview} additional section(s) in Table of Contents`, {
        x: 60,
        y: listY - 4,
        size: 9.5,
        font: regular,
        color: rgb(0.45, 0.47, 0.52),
      });
    }
  }

  // Render Clickable Table of Contents
  let linksCreated = 0;
  if (includeToc) {
    for (let tp = 0; tp < tocPages; tp++) {
      const pageIdx = tocStartIdx + tp;
      const toc = doc.getPage(pageIdx);
      toc.drawText(tp === 0 ? "TABLE OF CONTENTS" : "TABLE OF CONTENTS (CONT.)", {
        x: 48,
        y: LETTER_H - 64,
        size: 16,
        font: bold,
        color: rgb(0.12, 0.13, 0.16),
      });
      toc.drawRectangle({ x: 48, y: LETTER_H - 74, width: LETTER_W - 96, height: 2, color: rgb(0.75, 0.12, 0.12) });

      const headerY = LETTER_H - 100;
      toc.drawText("#", { x: 52, y: headerY, size: 9, font: bold, color: rgb(0.42, 0.44, 0.5) });
      toc.drawText("SPEC", { x: 80, y: headerY, size: 9, font: bold, color: rgb(0.42, 0.44, 0.5) });
      toc.drawText("SECTION TITLE", { x: 160, y: headerY, size: 9, font: bold, color: rgb(0.42, 0.44, 0.5) });
      toc.drawText("PAGE", { x: 522, y: headerY, size: 9, font: bold, color: rgb(0.42, 0.44, 0.5) });
      toc.drawRectangle({ x: 48, y: headerY - 8, width: LETTER_W - 96, height: 0.75, color: rgb(0.84, 0.85, 0.88) });

      const sliceStart = tp * TOC_ROWS_PER_PAGE;
      const sliceEnd = Math.min(activeSections.length, sliceStart + TOC_ROWS_PER_PAGE);
      let rowTop = headerY - 14;
      const rowH = 26;

      for (let i = sliceStart; i < sliceEnd; i++) {
        const sec = activeSections[i]!;
        const offset = sectionOffsets[i]!;
        const rowBottom = rowTop - rowH;
        if ((i - sliceStart) % 2 === 1) {
          toc.drawRectangle({
            x: 48,
            y: rowBottom,
            width: LETTER_W - 96,
            height: rowH,
            color: rgb(0.96, 0.965, 0.98),
          });
        }
        const textY = rowBottom + 8;
        toc.drawText(`${i + 1}`, { x: 52, y: textY, size: 10, font: regular, color: rgb(0.25, 0.27, 0.32) });
        toc.drawText(truncateToFit(sec.specSection || "—", 12), {
          x: 80,
          y: textY,
          size: 10,
          font: regular,
          color: rgb(0.25, 0.27, 0.32),
        });
        toc.drawText(truncateToFit(sec.title, 48), {
          x: 160,
          y: textY,
          size: 10,
          font: bold,
          color: rgb(0.1, 0.24, 0.52),
        });
        toc.drawText(`${offset.startPage + 1}`, {
          x: 526,
          y: textY,
          size: 10,
          font: bold,
          color: rgb(0.2, 0.22, 0.28),
        });

        const targetRef = bodyPageRefs[sec.bodyStart]!;
        attachLinkAnnotation(doc, pageIdx, [48, rowBottom, LETTER_W - 48, rowTop], targetRef);
        linksCreated += 1;
        rowTop = rowBottom;
      }
    }
  }

  // Stamp running footers across all pages
  if (includeFooters) {
    const prefix = submittalNumber ? `${projectTitle} · Submittal ${submittalNumber}` : projectTitle;
    for (let i = 0; i < totalPages; i++) {
      const page = doc.getPage(i);
      const { width } = page.getSize();
      const footer = truncateToFit(`${prefix} · Page ${i + 1} of ${totalPages}`, Math.max(30, Math.floor((width - 72) / 4.8)));
      page.drawText(footer, {
        x: 36,
        y: 14,
        size: 8,
        font: regular,
        color: rgb(0.45, 0.47, 0.52),
      });
    }
  }

  // Bake hierarchical outline bookmarks
  if (includeBookmarks) {
    const outlines: OutlineNode[] = [];
    if (includeCover) {
      outlines.push({ title: "Cover Sheet", pageIndex: 0, bold: true, italic: false, children: [] });
    }
    if (includeToc) {
      outlines.push({ title: "Table of Contents", pageIndex: tocStartIdx, bold: true, italic: false, children: [] });
    }
    for (const sec of sectionOffsets) {
      outlines.push({
        title: sec.specSection ? `${sec.specSection} - ${sec.title}` : sec.title,
        pageIndex: sec.startPage,
        bold: false,
        italic: false,
        children: [],
      });
    }
    bakeOutlines(doc, outlines);
  }

  const bytes = await doc.save();
  return {
    bytes,
    pageCount: totalPages,
    sectionOffsets,
    linksCreated,
  };
}
