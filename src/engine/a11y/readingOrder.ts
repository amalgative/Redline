/**
 * Visual Reading-Order block builder from pdf.js text runs (`TextRun[]` in
 * canonical PDF user space: Y-up, origin bottom-left).
 *
 * Used by both the visual Reading Order overlay (numbered boxes on the canvas)
 * and the Read Out Loud TTS controller.
 */

import type { TextRun } from "../render/PdfRenderer";

export interface ReadingRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ReadingBlock {
  /** 1-based reading sequence index on this page. */
  index: number;
  page: number;
  text: string;
  rect: ReadingRect;
  runCount: number;
  column: number;
}

interface TextLine {
  text: string;
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  avgH: number;
  runCount: number;
}

function clusterIntoLines(runs: readonly TextRun[]): TextLine[] {
  const usable = runs
    .filter((r) => r.str.trim().length > 0 && Number.isFinite(r.x) && Number.isFinite(r.y))
    .map((r) => ({
      str: r.str,
      x: r.x,
      y: r.y,
      width: Math.max(1, r.width || r.str.length * 4),
      height: Math.max(2, r.height || 10),
    }))
    .sort((a, b) => b.y - a.y || a.x - b.x);

  const buckets: { yRef: number; hRef: number; items: typeof usable }[] = [];
  for (const r of usable) {
    let placed = false;
    for (const b of buckets) {
      const tol = Math.max(r.height, b.hRef) * 0.55;
      if (Math.abs(r.y - b.yRef) <= tol) {
        b.items.push(r);
        placed = true;
        break;
      }
    }
    if (!placed) {
      buckets.push({ yRef: r.y, hRef: r.height, items: [r] });
    }
  }

  const lines: TextLine[] = [];
  for (const b of buckets) {
    const items = b.items.sort((a, c) => a.x - c.x);
    let sub: typeof items = [];

    const emitSegment = (seg: typeof items) => {
      if (seg.length === 0) return;
      let text = "";
      let prevRight = seg[0]!.x;
      let hSum = 0;
      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;

      for (let i = 0; i < seg.length; i++) {
        const it = seg[i]!;
        const h = it.height;
        hSum += h;
        if (i > 0) {
          const gap = it.x - prevRight;
          if (gap > h * 0.22 && text && !text.endsWith(" ") && !it.str.startsWith(" ")) {
            text += " ";
          }
        }
        text += it.str;
        prevRight = Math.max(prevRight, it.x + it.width);
        minX = Math.min(minX, it.x);
        minY = Math.min(minY, it.y);
        maxX = Math.max(maxX, it.x + it.width);
        maxY = Math.max(maxY, it.y + h);
      }

      const clean = text.replace(/\s+/g, " ").trim();
      if (!clean) return;
      lines.push({
        text: clean,
        minX,
        minY,
        maxX,
        maxY,
        avgH: hSum / seg.length,
        runCount: seg.length,
      });
    };

    let segRight = items[0]!.x + items[0]!.width;
    let segH = items[0]!.height;
    sub.push(items[0]!);
    for (let i = 1; i < items.length; i++) {
      const it = items[i]!;
      const gap = it.x - segRight;
      if (gap > Math.max(segH * 3.0, 20)) {
        emitSegment(sub);
        sub = [it];
        segRight = it.x + it.width;
        segH = it.height;
      } else {
        sub.push(it);
        segRight = Math.max(segRight, it.x + it.width);
        segH = Math.max(segH, it.height);
      }
    }
    emitSegment(sub);
  }

  return lines.sort((a, b) => b.maxY - a.maxY || a.minX - b.minX);
}

/**
 * Partition a set of lines into ordered column groups (left-to-right) if a true
 * vertical whitespace gutter (`>= 18 pt`) separates lines occupying overlapping
 * Y bands. Spanning header/footer lines above or below the multi-column band
 * stay full-width before/after the columns.
 */
function orderLinesByColumns(lines: readonly TextLine[]): { line: TextLine; column: number }[] {
  if (lines.length < 4) {
    return lines.map((line) => ({ line, column: 0 }));
  }

  // Merge X intervals across all lines to look for vertical gutters, allowing
  // wide spanning lines (width > 65% of total span) to act as headers/footers.
  const globalMinX = Math.min(...lines.map((l) => l.minX));
  const globalMaxX = Math.max(...lines.map((l) => l.maxX));
  const totalSpan = globalMaxX - globalMinX;
  if (totalSpan < 100) return lines.map((line) => ({ line, column: 0 }));

  const narrowLines = lines.filter((l) => l.maxX - l.minX < totalSpan * 0.62);
  if (narrowLines.length < 4) return lines.map((line) => ({ line, column: 0 }));

  const xIntervals = narrowLines
    .map((l) => [l.minX, l.maxX] as const)
    .sort((a, b) => a[0] - b[0]);

  const mergedX: [number, number][] = [];
  for (const [s, e] of xIntervals) {
    const last = mergedX[mergedX.length - 1];
    if (!last || s - last[1] >= 18) mergedX.push([s, e]);
    else last[1] = Math.max(last[1], e);
  }

  if (mergedX.length < 2) {
    return lines.map((line) => ({ line, column: 0 }));
  }

  // Confirm adjacent horizontal column buckets actually share overlapping Y ranges.
  const colLines: TextLine[][] = mergedX.map(() => []);
  const spanning: TextLine[] = [];
  for (const l of lines) {
    let placed = -1;
    for (let c = 0; c < mergedX.length; c++) {
      const [cs, ce] = mergedX[c]!;
      if (l.minX >= cs - 2 && l.maxX <= ce + 2) {
        placed = c;
        break;
      }
    }
    if (placed >= 0) colLines[placed]!.push(l);
    else spanning.push(l);
  }

  const populated = colLines.filter((cl) => cl.length > 0);
  if (populated.length < 2) {
    return lines.map((line) => ({ line, column: 0 }));
  }

  const colRanges = populated.map((cl) => ({
    minY: Math.min(...cl.map((l) => l.minY)),
    maxY: Math.max(...cl.map((l) => l.maxY)),
  }));
  const yOverlap =
    Math.min(...colRanges.map((r) => r.maxY)) - Math.max(...colRanges.map((r) => r.minY));
  if (yOverlap <= 0) {
    return lines.map((line) => ({ line, column: 0 }));
  }

  const colBandMaxY = Math.max(...colRanges.map((r) => r.maxY));
  const headers = spanning
    .filter((l) => l.minY >= colBandMaxY - 4)
    .sort((a, b) => b.maxY - a.maxY)
    .map((line) => ({ line, column: 0 }));
  const footers = spanning
    .filter((l) => l.minY < colBandMaxY - 4)
    .sort((a, b) => b.maxY - a.maxY)
    .map((line) => ({ line, column: 0 }));

  const body: { line: TextLine; column: number }[] = [];
  populated.forEach((cl, colIdx) => {
    const sorted = [...cl].sort((a, b) => b.maxY - a.maxY || a.minX - b.minX);
    for (const line of sorted) body.push({ line, column: colIdx });
  });

  return [...headers, ...body, ...footers];
}

function mergeColumnLinesIntoBlocks(
  ordered: readonly { line: TextLine; column: number }[],
  page: number,
): ReadingBlock[] {
  const blocks: Omit<ReadingBlock, "index">[] = [];
  let cur: {
    texts: string[];
    minX: number;
    minY: number;
    maxX: number;
    maxY: number;
    avgH: number;
    runCount: number;
    column: number;
  } | null = null;

  const flush = () => {
    if (!cur) return;
    blocks.push({
      page,
      text: cur.texts.join(" ").replace(/\s+/g, " ").trim(),
      rect: {
        x: cur.minX,
        y: cur.minY,
        width: Math.max(1, cur.maxX - cur.minX),
        height: Math.max(1, cur.maxY - cur.minY),
      },
      runCount: cur.runCount,
      column: cur.column,
    });
    cur = null;
  };

  for (const { line, column } of ordered) {
    if (!cur) {
      cur = {
        texts: [line.text],
        minX: line.minX,
        minY: line.minY,
        maxX: line.maxX,
        maxY: line.maxY,
        avgH: line.avgH,
        runCount: line.runCount,
        column,
      };
      continue;
    }

    const vGap = cur.minY - line.maxY;
    const refH = Math.max(cur.avgH, line.avgH);
    const sameCol = column === cur.column;
    const hOverlap = Math.min(cur.maxX, line.maxX) >= Math.max(cur.minX, line.minX) - refH;
    const hRatio = Math.max(cur.avgH, line.avgH) / Math.max(1, Math.min(cur.avgH, line.avgH));

    if (sameCol && hOverlap && hRatio <= 1.45 && vGap >= -refH * 0.4 && vGap <= refH * 1.15) {
      cur.texts.push(line.text);
      cur.minX = Math.min(cur.minX, line.minX);
      cur.minY = Math.min(cur.minY, line.minY);
      cur.maxX = Math.max(cur.maxX, line.maxX);
      cur.maxY = Math.max(cur.maxY, line.maxY);
      cur.avgH = (cur.avgH + line.avgH) / 2;
      cur.runCount += line.runCount;
    } else {
      flush();
      cur = {
        texts: [line.text],
        minX: line.minX,
        minY: line.minY,
        maxX: line.maxX,
        maxY: line.maxY,
        avgH: line.avgH,
        runCount: line.runCount,
        column,
      };
    }
  }
  flush();

  return blocks.map((b, i) => ({ ...b, index: i + 1 }));
}

/**
 * Group pdf.js canonical-space text runs on `page` into numbered reading-order
 * paragraph blocks, handling multi-column layouts with spanning headers/footers.
 */
export function buildReadingOrder(runs: readonly TextRun[], page: number): ReadingBlock[] {
  const lines = clusterIntoLines(runs);
  if (lines.length === 0) return [];
  const ordered = orderLinesByColumns(lines);
  return mergeColumnLinesIntoBlocks(ordered, page);
}
