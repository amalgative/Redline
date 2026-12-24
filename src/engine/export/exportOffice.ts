/**
 * Word (`.docx`) and PowerPoint (`.pptx`) export runners over the logical PDF document.
 */

import { docRegistry, sourceRendererFor } from "../documents/registry";
import { resolvePageEntry, resolvePageLabel } from "../../state/pageModelStore";
import { EMPTY_SCENE, useSceneStore } from "../../state/sceneStore";
import { extractSchedulesFromPage } from "../schedule/extractSchedules";
import type { TextRun } from "../render/PdfRenderer";
import {
  buildDocxFromPages,
  buildPptxFromSlides,
  type DocxMarkupSummaryInput,
  type DocxPageInput,
  type DocxTableInput,
  type PptxSlideInput,
  type PptxSummaryRow,
} from "./exportOfficeXml";
import { exportPagesAsImages } from "./exportRaster";

/** Group text runs by visual baseline (`|a.y - b.y| <= 3`) and extract larger heading lines. */
function extractMergedHeadings(runs: readonly TextRun[]): { level: 1 | 2; text: string }[] {
  const sizes = runs
    .map((r) => r.height)
    .filter((n) => Number.isFinite(n) && n > 0)
    .sort((a, b) => a - b);
  const medianSize = sizes.length ? sizes[Math.floor(sizes.length / 2)]! : 11;

  const sorted = [...runs]
    .filter((r) => r.str.trim().length > 0 && Number.isFinite(r.x) && Number.isFinite(r.y))
    .sort((a, b) => b.y - a.y || a.x - b.x);

  const lines: { y: number; runs: TextRun[] }[] = [];
  for (const run of sorted) {
    const existing = lines.find((ln) => Math.abs(ln.y - run.y) <= 3);
    if (existing) {
      existing.runs.push(run);
    } else {
      lines.push({ y: run.y, runs: [run] });
    }
  }

  const seenHeadings = new Set<string>();
  const foundHeadings: { level: 1 | 2; text: string }[] = [];
  for (const line of lines) {
    line.runs.sort((a, b) => a.x - b.x);
    const clean = line.runs
      .map((r) => r.str)
      .join(" ")
      .replace(/\s+/g, " ")
      .trim();
    const maxHeight = line.runs.reduce((m, r) => (Number.isFinite(r.height) && r.height > m ? r.height : m), 0);
    if (clean.length >= 3 && clean.length <= 96 && maxHeight >= medianSize * 1.35 && !seenHeadings.has(clean)) {
      seenHeadings.add(clean);
      foundHeadings.push({ level: maxHeight >= medianSize * 1.75 ? 1 : 2, text: clean });
      if (foundHeadings.length >= 6) break;
    }
  }
  return foundHeadings;
}

/** Export the specified logical pages of an open PDF to a Word `.docx` file. */
export async function exportPagesAsDocx(
  docId: string,
  pages: readonly number[],
  opts: {
    title?: string;
    includeImages?: boolean;
    includeTables?: boolean;
    includeMarkupsAppendix?: boolean;
    scale?: number;
    includeMarkups?: boolean;
  } = {},
): Promise<{ bytes: Uint8Array; pagesWithText: number; pageCount: number }> {
  const rt = docRegistry.get(docId);
  const idx = [...new Set(pages)].sort((a, b) => a - b);
  const renderedImages = new Map<number, Uint8Array>();
  const scene = useSceneStore.getState().scenes[docId] ?? EMPTY_SCENE;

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
    let headings: { level: 1 | 2; text: string }[] | undefined;

    if (rt && !entry?.blank) {
      const renderer = sourceRendererFor(rt, entry ?? { source: "self", sourceIndex: page, rotate: 0, id: "" });
      const srcPage = entry?.sourceIndex ?? page;
      try {
        text = (await renderer?.getPageText(srcPage)) ?? "";
      } catch {
        text = "";
      }
      if (renderer) {
        try {
          const runs = await renderer.getPageTextRuns(srcPage);
          const foundHeadings = extractMergedHeadings(runs);
          if (foundHeadings.length > 0) headings = foundHeadings;
          if (opts.includeTables) {
            const subpathsRes = renderer.getPageSubpaths
              ? await renderer.getPageSubpaths(srcPage)
              : { subpaths: [], truncated: false };
            const extracted = extractSchedulesFromPage(runs, subpathsRes.subpaths, page, { pageLabel: label });
            if (extracted.length > 0) {
              tables = extracted.map((t) => ({ title: t.title, headers: t.headers, rows: t.rows }));
            }
          }
        } catch {
          /* fall back to plain page text */
        }
      }
    }
    if (text.trim()) pagesWithText += 1;
    const imgBytes = renderedImages.get(page);
    const dims = imgBytes ? readImageDimensions(imgBytes, "image/jpeg") : undefined;
    const pageMarkups: DocxMarkupSummaryInput[] | undefined = opts.includeMarkupsAppendix
      ? scene.markups
          .filter((m) => m.page === page)
          .map((m) => ({
            page,
            type: m.type,
            subject: m.subject ?? "",
            author: m.author ?? "",
            text: (m.comments || m.subject || "").trim(),
          }))
      : undefined;
    collected.push({
      label,
      text,
      ...(headings?.length ? { headings } : {}),
      ...(imgBytes ? { imageBytes: imgBytes, imageMime: "image/jpeg" as const, widthPx: dims?.widthPx, heightPx: dims?.heightPx } : {}),
      ...(tables?.length ? { tables } : {}),
      ...(pageMarkups?.length ? { markups: pageMarkups } : {}),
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
  opts: {
    scale: number;
    quality: number;
    includeMarkups: boolean;
    baseName: string;
    title?: string;
    includeCoverSlide?: boolean;
    includeNotes?: boolean;
    includeMarkupNotes?: boolean;
    includeSummarySlide?: boolean;
    aspectRatio?: "16:9" | "4:3";
  },
): Promise<{ bytes: Uint8Array; slideCount: number; skippedCount: number }> {
  const rt = docRegistry.get(docId);
  const scene = useSceneStore.getState().scenes[docId] ?? EMPTY_SCENE;
  const res = await exportPagesAsImages(docId, pages, {
    mime: "image/jpeg",
    scale: opts.scale,
    quality: opts.quality,
    includeMarkups: opts.includeMarkups,
    baseName: opts.baseName,
  });
  const includeNotes = opts.includeNotes ?? true;
  const includeMarkupNotes = opts.includeMarkupNotes ?? true;
  const slides: PptxSlideInput[] = [];
  for (const f of res.files) {
    const label = resolvePageLabel(docId, f.page, rt?.pageLabels);
    const dims = readImageDimensions(f.bytes, "image/jpeg");
    const entry = resolvePageEntry(docId, f.page);
    const noteParts: string[] = [];
    let slideTitle: string | undefined;
    if (rt && !entry?.blank) {
      const renderer = sourceRendererFor(rt, entry ?? { source: "self", sourceIndex: f.page, rotate: 0, id: "" });
      const srcPage = entry?.sourceIndex ?? f.page;
      if (includeNotes) {
        try {
          const text = ((await renderer?.getPageText(srcPage)) ?? "").trim();
          if (text) noteParts.push(text);
        } catch {
          /* skip unreadable text layer */
        }
      }
      if (renderer) {
        try {
          const runs = await renderer.getPageTextRuns(srcPage);
          const foundHeadings = extractMergedHeadings(runs);
          if (foundHeadings.length > 0) {
            slideTitle = foundHeadings[0]!.text;
          }
        } catch {
          /* fall back to sheet label */
        }
      }
    }
    if (includeNotes && includeMarkupNotes) {
      const pageMarkups = scene.markups.filter((m) => m.page === f.page);
      if (pageMarkups.length > 0) {
        noteParts.push(
          `--- Markups (${pageMarkups.length}) ---\n` +
            pageMarkups
              .map((m) => `• [${m.subject || m.type}] ${m.author ? `(${m.author}) ` : ""}${m.comments || ""}`.trim())
              .join("\n"),
        );
      }
    }
    const notes = noteParts.join("\n\n").trim();
    slides.push({
      label,
      ...(slideTitle ? { slideTitle } : {}),
      imageBytes: f.bytes,
      mime: "image/jpeg",
      widthPx: dims.widthPx,
      heightPx: dims.heightPx,
      ...(notes ? { notes } : {}),
    });
  }

  const summaryRows: PptxSummaryRow[] = [];
  if (opts.includeSummarySlide) {
    const pageSet = new Set(res.files.map((f) => f.page));
    const counts = new Map<string, { count: number; comments: string[] }>();
    for (const m of scene.markups) {
      if (!pageSet.has(m.page)) continue;
      const key = (m.subject || m.type).trim() || "Markup";
      const cur = counts.get(key) ?? { count: 0, comments: [] };
      cur.count += 1;
      if (m.comments?.trim() && cur.comments.length < 2) cur.comments.push(m.comments.trim());
      counts.set(key, cur);
    }
    for (const [label, info] of counts) {
      summaryRows.push({ label, count: info.count, detail: info.comments.join("; ") });
    }
  }

  const deckTitle = (opts.title || opts.baseName || "Presentation").replace(/\.pdf$/i, "");
  const bytes = buildPptxFromSlides(slides, {
    title: deckTitle,
    includeCoverSlide: opts.includeCoverSlide,
    aspectRatio: opts.aspectRatio,
    summaryRows: summaryRows.length > 0 ? summaryRows : undefined,
  });
  const extraSlides = (opts.includeCoverSlide ? 1 : 0) + (summaryRows.length > 0 ? 1 : 0);
  return {
    bytes,
    slideCount: slides.length + extraSlides,
    skippedCount: res.skipped.length,
  };
}
