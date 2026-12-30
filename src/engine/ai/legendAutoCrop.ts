import type { TextRun } from "../render/PdfRenderer";
import type { SearchRect } from "../search/textSearch";
import type { LegendCountQueueItem } from "./legendAutoCountLoop";

function normalizeToken(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

function scoreRunForLegendItem(run: TextRun, item: LegendCountQueueItem): number {
  const txt = normalizeToken(run.str);
  if (!txt) return 0;
  const code = normalizeToken(item.code);
  const name = normalizeToken(item.symbolName);
  if (code && code.length >= 2 && (txt === code || txt.startsWith(`${code} `))) {
    return 100 + Math.min(20, code.length * 3);
  }
  if (name && txt === name) return 95;
  if (name && txt.includes(name)) return 85;
  if (name && name.includes(txt) && txt.length >= 4) return 65;

  const words = name.split(" ").filter((w) => w.length >= 3);
  if (words.length === 0) return 0;
  let hits = 0;
  for (const w of words) {
    if (txt.includes(w)) hits++;
  }
  return hits > 0 ? Math.round((hits / words.length) * 60) : 0;
}

/**
 * Given unsampled legend queue items and the PDF text runs on a legend sheet,
 * locate each item's row text and infer the adjacent symbol graphic cell
 * (preferring the graphic column immediately to the left of the label, with
 * right-side fallback when left hits the margin or another text column).
 */
export function autoCropLegendSymbolsFromRuns(opts: {
  queue: readonly LegendCountQueueItem[];
  runs: readonly TextRun[];
  pageWidthPts: number;
  pageHeightPts: number;
  symbolCellWidthPts?: number;
  symbolCellHeightPts?: number;
}): Map<string, SearchRect> {
  const out = new Map<string, SearchRect>();
  if (opts.queue.length === 0 || opts.runs.length === 0) return out;
  const cellW = Math.max(14, opts.symbolCellWidthPts ?? 28);
  const cellH = Math.max(14, opts.symbolCellHeightPts ?? 22);
  const padX = 4;

  const clampRect = (minX: number, minY: number, maxX: number, maxY: number): SearchRect | null => {
    const x0 = Math.max(2, Math.min(opts.pageWidthPts - 8, minX));
    const y0 = Math.max(2, Math.min(opts.pageHeightPts - 8, minY));
    const x1 = Math.max(x0 + 8, Math.min(opts.pageWidthPts - 2, maxX));
    const y1 = Math.max(y0 + 8, Math.min(opts.pageHeightPts - 2, maxY));
    if (x1 - x0 < 8 || y1 - y0 < 8) return null;
    return { minX: x0, minY: y0, maxX: x1, maxY: y1 };
  };

  const hasTextOverlap = (r: SearchRect, ignoreRun: TextRun): boolean => {
    for (const o of opts.runs) {
      if (o === ignoreRun || !o.str.trim()) continue;
      const ox0 = o.x;
      const oy0 = o.y;
      const ox1 = o.x + Math.max(1, o.width);
      const oy1 = o.y + Math.max(1, o.height);
      if (ox1 > r.minX + 2 && ox0 < r.maxX - 2 && oy1 > r.minY + 2 && oy0 < r.maxY - 2) {
        return true;
      }
    }
    return false;
  };

  for (const item of opts.queue) {
    if (item.sampled) continue;
    let bestRun: TextRun | null = null;
    let bestScore = 0;
    for (const r of opts.runs) {
      const sc = scoreRunForLegendItem(r, item);
      if (sc > bestScore) {
        bestScore = sc;
        bestRun = r;
      }
    }
    if (!bestRun || bestScore < 35) continue;

    const midY = bestRun.y + Math.max(8, bestRun.height) / 2;
    const h = Math.max(cellH, bestRun.height * 1.6);
    const minY = midY - h / 2;
    const maxY = midY + h / 2;

    // Prefer left of the label (standard AEC legend table: [Symbol] | [Description])
    const leftRect = clampRect(bestRun.x - padX - cellW, minY, bestRun.x - padX, maxY);
    if (leftRect && bestRun.x - padX >= cellW * 0.6 && !hasTextOverlap(leftRect, bestRun)) {
      out.set(item.key, leftRect);
      continue;
    }

    // Fallback: immediately right of the label/code
    const rightStart = bestRun.x + Math.max(8, bestRun.width) + padX;
    const rightRect = clampRect(rightStart, minY, rightStart + cellW, maxY);
    if (rightRect && !hasTextOverlap(rightRect, bestRun)) {
      out.set(item.key, rightRect);
      continue;
    }

    if (leftRect) {
      out.set(item.key, leftRect);
    }
  }

  return out;
}

/**
 * Automatically crop visual templates for unsampled legend queue items on
 * `(docId, page)` using PDF text run geometry + `captureVisualTemplatePatch`.
 */
export async function runAutoCropLegendQueue(
  docId: string,
  page: number,
  queue: readonly LegendCountQueueItem[],
): Promise<{ queue: LegendCountQueueItem[]; croppedCount: number }> {
  const { docRegistry, sourceRendererFor } = await import("../documents/registry");
  const { resolvePageEntry } = await import("../../state/pageModelStore");
  const { captureVisualTemplatePatch } = await import("../search/visualSearch");
  const { encodeGrayPatch } = await import("../../state/visualTemplateStore");

  const rt = docRegistry.get(docId);
  if (!rt) return { queue: [...queue], croppedCount: 0 };
  const entry = resolvePageEntry(docId, page);
  if (entry?.blank) return { queue: [...queue], croppedCount: 0 };
  const renderer = (entry && sourceRendererFor(rt, entry)) || rt.renderer;
  const srcPage = entry?.sourceIndex ?? page;

  const [size, runs] = await Promise.all([
    renderer.pageSize(srcPage).catch(() => ({ width: 612, height: 792 })),
    renderer.getPageTextRuns
      ? renderer.getPageTextRuns(srcPage).catch(() => [] as TextRun[])
      : Promise.resolve([] as TextRun[]),
  ]);

  const rects = autoCropLegendSymbolsFromRuns({
    queue,
    runs,
    pageWidthPts: size.width,
    pageHeightPts: size.height,
  });

  let croppedCount = 0;
  const next: LegendCountQueueItem[] = [];
  for (const item of queue) {
    if (item.sampled) {
      next.push(item);
      continue;
    }
    const rect = rects.get(item.key);
    if (!rect) {
      next.push(item);
      continue;
    }
    try {
      const captured = await captureVisualTemplatePatch(docId, page, rect);
      if (captured) {
        const enc = encodeGrayPatch(captured.gray);
        croppedCount++;
        next.push({
          ...item,
          sampled: true,
          ...(captured.previewDataUrl ? { previewDataUrl: captured.previewDataUrl } : {}),
          patchWidth: enc.width,
          patchHeight: enc.height,
          patchGrayBase64: enc.base64,
        });
        continue;
      }
    } catch {
      // Skip uncapturable crop cleanly
    }
    next.push(item);
  }
  return { queue: next, croppedCount };
}
