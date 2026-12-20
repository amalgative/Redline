import { newId, type CountMarkup } from "../scene/markup";
import type { TextRun } from "../render/PdfRenderer";

export interface ScheduleBBox {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export interface ExtractedSchedule {
  id: string;
  pageIndex: number;
  pageLabel?: string;
  title: string;
  bbox: ScheduleBBox;
  headers: string[];
  rows: string[][];
  source: "grid" | "aligned";
  confidence: number;
}

interface HSeg {
  y: number;
  x1: number;
  x2: number;
}

interface VSeg {
  x: number;
  y1: number;
  y2: number;
}

interface PositionedCell {
  minX: number;
  maxX: number;
  text: string;
}

interface TextLine {
  y: number;
  height: number;
  minX: number;
  maxX: number;
  runs: { run: TextRun; index: number }[];
  cells: PositionedCell[];
}

function rectsOverlap(a: ScheduleBBox, b: ScheduleBBox, pad = 0): boolean {
  return (
    a.maxX + pad >= b.minX &&
    a.minX - pad <= b.maxX &&
    a.maxY + pad >= b.minY &&
    a.minY - pad <= b.maxY
  );
}

function clusterCoords(values: number[], tol = 3): number[] {
  if (values.length === 0) return [];
  const sorted = [...values].sort((a, b) => a - b);
  const clusters: number[][] = [[sorted[0]!]];
  for (let i = 1; i < sorted.length; i++) {
    const v = sorted[i]!;
    const cur = clusters[clusters.length - 1]!;
    const avg = cur.reduce((s, n) => s + n, 0) / cur.length;
    if (v - avg <= tol) {
      cur.push(v);
    } else {
      clusters.push([v]);
    }
  }
  return clusters.map((c) => c.reduce((s, n) => s + n, 0) / c.length);
}

function joinRunsText(items: readonly TextRun[]): string {
  if (items.length === 0) return "";
  const sorted = [...items].sort((a, b) => {
    if (Math.abs(a.y - b.y) > 3.2) return b.y - a.y;
    return a.x - b.x;
  });
  let out = "";
  let prev: TextRun | null = null;
  for (const r of sorted) {
    const txt = r.str.trim();
    if (!txt) continue;
    if (!prev) {
      out = txt;
    } else {
      const sameLine = Math.abs(r.y - prev.y) <= Math.max(3.2, 0.45 * Math.max(r.height, prev.height, 8));
      if (!sameLine) {
        out += " " + txt;
      } else {
        const gap = r.x - (prev.x + prev.width);
        out += gap > 1.2 ? " " + txt : txt;
      }
    }
    prev = r;
  }
  return out.replace(/\s+/g, " ").trim();
}

function extractSegments(subpaths: readonly ScheduleBBox[]): { hSegs: HSeg[]; vSegs: VSeg[] } {
  const hSegs: HSeg[] = [];
  const vSegs: VSeg[] = [];
  for (const s of subpaths) {
    const w = s.maxX - s.minX;
    const h = s.maxY - s.minY;
    if (w < 4 && h < 4) continue;
    if (h <= 4 && w >= 24) {
      hSegs.push({ y: (s.minY + s.maxY) / 2, x1: s.minX, x2: s.maxX });
    } else if (w <= 4 && h >= 12) {
      vSegs.push({ x: (s.minX + s.maxX) / 2, y1: s.minY, y2: s.maxY });
    } else if (w >= 14 && h >= 9 && w <= 2400 && h <= 2400) {
      // Closed CAD table rectangle -> decompose into outer boundary lines.
      hSegs.push({ y: s.minY, x1: s.minX, x2: s.maxX });
      hSegs.push({ y: s.maxY, x1: s.minX, x2: s.maxX });
      vSegs.push({ x: s.minX, y1: s.minY, y2: s.maxY });
      vSegs.push({ x: s.maxX, y1: s.minY, y2: s.maxY });
    }
  }
  return { hSegs, vSegs };
}

function segsConnectH(a: HSeg, b: HSeg): boolean {
  if (Math.abs(a.y - b.y) <= 4) {
    return a.x2 + 4 >= b.x1 && b.x2 + 4 >= a.x1;
  }
  return false;
}

function segsConnectV(a: VSeg, b: VSeg): boolean {
  if (Math.abs(a.x - b.x) <= 4) {
    return a.y2 + 4 >= b.y1 && b.y2 + 4 >= a.y1;
  }
  return false;
}

function segIntersects(h: HSeg, v: VSeg, tol = 4): boolean {
  return v.x >= h.x1 - tol && v.x <= h.x2 + tol && h.y >= v.y1 - tol && h.y <= v.y2 + tol;
}

function detectGridTables(
  runs: readonly TextRun[],
  subpaths: readonly ScheduleBBox[],
  pageIndex: number,
  pageLabel: string | undefined,
  consumedRuns: Set<number>,
): { schedules: ExtractedSchedule[]; bboxes: ScheduleBBox[] } {
  const { hSegs, vSegs } = extractSegments(subpaths);
  if (hSegs.length < 2 || vSegs.length < 1) {
    return { schedules: [], bboxes: [] };
  }

  const totalH = hSegs.length;
  const visited = new Uint8Array(totalH + vSegs.length);
  const schedules: ExtractedSchedule[] = [];
  const bboxes: ScheduleBBox[] = [];

  for (let start = 0; start < totalH; start++) {
    if (visited[start]) continue;
    const queue = [start];
    visited[start] = 1;
    const compH: HSeg[] = [];
    const compV: VSeg[] = [];

    while (queue.length > 0) {
      const idx = queue.pop()!;
      if (idx < totalH) {
        const h = hSegs[idx]!;
        compH.push(h);
        for (let j = 0; j < totalH; j++) {
          if (!visited[j] && segsConnectH(h, hSegs[j]!)) {
            visited[j] = 1;
            queue.push(j);
          }
        }
        for (let k = 0; k < vSegs.length; k++) {
          const vIdx = totalH + k;
          if (!visited[vIdx] && segIntersects(h, vSegs[k]!)) {
            visited[vIdx] = 1;
            queue.push(vIdx);
          }
        }
      } else {
        const v = vSegs[idx - totalH]!;
        compV.push(v);
        for (let j = 0; j < totalH; j++) {
          if (!visited[j] && segIntersects(hSegs[j]!, v)) {
            visited[j] = 1;
            queue.push(j);
          }
        }
        for (let k = 0; k < vSegs.length; k++) {
          const vIdx = totalH + k;
          if (!visited[vIdx] && segsConnectV(v, vSegs[k]!)) {
            visited[vIdx] = 1;
            queue.push(vIdx);
          }
        }
      }
    }

    if (compH.length < 3 || compV.length < 1) continue;
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const h of compH) {
      minX = Math.min(minX, h.x1);
      maxX = Math.max(maxX, h.x2);
      minY = Math.min(minY, h.y);
      maxY = Math.max(maxY, h.y);
    }
    for (const v of compV) {
      minX = Math.min(minX, v.x);
      maxX = Math.max(maxX, v.x);
      minY = Math.min(minY, v.y1);
      maxY = Math.max(maxY, v.y2);
    }
    if (maxX - minX < 60 || maxY - minY < 28) continue;

    // Support open-sided tables with interior vertical/horizontal rules.
    const yLines = clusterCoords([...compH.map((h) => h.y), minY, maxY], 3).sort((a, b) => b - a);
    const xLines = clusterCoords([...compV.map((v) => v.x), minX, maxX], 3).sort((a, b) => a - b);
    const rowCount = yLines.length - 1;
    const colCount = xLines.length - 1;
    if (rowCount < 2 || colCount < 2) continue;

    const bbox: ScheduleBBox = { minX, minY, maxX, maxY };
    const cells: TextRun[][][] = Array.from({ length: rowCount }, () =>
      Array.from({ length: colCount }, () => []),
    );
    const matchedIdx: number[] = [];

    for (let ri = 0; ri < runs.length; ri++) {
      if (consumedRuns.has(ri)) continue;
      const r = runs[ri]!;
      const cx = r.x + Math.max(0, r.width) * 0.5;
      const cy = r.y + Math.max(0, r.height) * 0.4;
      if (cx < minX - 2 || cx > maxX + 2 || cy < minY - 2 || cy > maxY + 2) continue;

      let rIdx = -1;
      for (let i = 0; i < rowCount; i++) {
        if (cy <= yLines[i]! + 2 && cy >= yLines[i + 1]! - 2) {
          rIdx = i;
          break;
        }
      }
      let cIdx = -1;
      for (let j = 0; j < colCount; j++) {
        if (cx >= xLines[j]! - 2 && cx <= xLines[j + 1]! + 2) {
          cIdx = j;
          break;
        }
      }
      if (rIdx >= 0 && cIdx >= 0) {
        cells[rIdx]![cIdx]!.push(r);
        matchedIdx.push(ri);
      }
    }

    const matrix = cells.map((row) => row.map((bucket) => joinRunsText(bucket)));
    const nonEmptyCols: number[] = [];
    for (let c = 0; c < colCount; c++) {
      if (matrix.some((row) => row[c] !== "")) nonEmptyCols.push(c);
    }
    const cleanRows = matrix
      .map((row) => nonEmptyCols.map((c) => row[c]!))
      .filter((row) => row.some((cell) => cell !== ""));

    if (cleanRows.length < 2 || nonEmptyCols.length < 2) continue;

    for (const ri of matchedIdx) consumedRuns.add(ri);
    bboxes.push(bbox);
    schedules.push({
      id: `sched-p${pageIndex + 1}-g${schedules.length + 1}`,
      pageIndex,
      pageLabel,
      title: "",
      bbox,
      headers: cleanRows[0]!.map((h, i) => h || `Column ${i + 1}`),
      rows: cleanRows.slice(1),
      source: "grid",
      confidence: 0.92,
    });
  }

  return { schedules, bboxes };
}

function buildTextLines(runs: readonly TextRun[], consumedRuns: Set<number>): TextLine[] {
  const remaining = runs
    .map((run, index) => ({ run, index }))
    .filter((item) => !consumedRuns.has(item.index) && item.run.str.trim().length > 0);
  if (remaining.length === 0) return [];

  remaining.sort((a, b) => {
    if (Math.abs(a.run.y - b.run.y) > 3.5) return b.run.y - a.run.y;
    return a.run.x - b.run.x;
  });

  const groups: { run: TextRun; index: number }[][] = [];
  for (const item of remaining) {
    const lastGroup = groups[groups.length - 1];
    if (!lastGroup) {
      groups.push([item]);
      continue;
    }
    const ref = lastGroup[0]!.run;
    const tol = Math.max(3, 0.45 * Math.max(ref.height, item.run.height, 8));
    if (Math.abs(item.run.y - ref.y) <= tol) {
      lastGroup.push(item);
    } else {
      groups.push([item]);
    }
  }

  return groups.map((g) => {
    g.sort((a, b) => a.run.x - b.run.x);
    const height = Math.max(...g.map((i) => Math.max(i.run.height, 8)));
    const y = g.reduce((s, i) => s + i.run.y, 0) / g.length;
    const minX = Math.min(...g.map((i) => i.run.x));
    const maxX = Math.max(...g.map((i) => i.run.x + Math.max(0, i.run.width)));

    const cells: PositionedCell[] = [];
    let curRuns: TextRun[] = [g[0]!.run];
    for (let i = 1; i < g.length; i++) {
      const prev = g[i - 1]!.run;
      const next = g[i]!.run;
      const gap = next.x - (prev.x + Math.max(0, prev.width));
      const splitGap = Math.max(10, 1.15 * Math.max(prev.height, next.height, 8));
      if (gap >= splitGap) {
        cells.push({
          minX: curRuns[0]!.x,
          maxX: curRuns[curRuns.length - 1]!.x + curRuns[curRuns.length - 1]!.width,
          text: joinRunsText(curRuns),
        });
        curRuns = [next];
      } else {
        curRuns.push(next);
      }
    }
    if (curRuns.length > 0) {
      cells.push({
        minX: curRuns[0]!.x,
        maxX: curRuns[curRuns.length - 1]!.x + curRuns[curRuns.length - 1]!.width,
        text: joinRunsText(curRuns),
      });
    }

    return {
      y,
      height,
      minX,
      maxX,
      runs: g,
      cells: cells.filter((c) => c.text.length > 0),
    };
  });
}

function detectAlignedTables(
  runs: readonly TextRun[],
  pageIndex: number,
  pageLabel: string | undefined,
  consumedRuns: Set<number>,
  existingBboxes: readonly ScheduleBBox[],
): ExtractedSchedule[] {
  const lines = buildTextLines(runs, consumedRuns);
  if (lines.length < 3) return [];

  const schedules: ExtractedSchedule[] = [];
  let i = 0;
  while (i < lines.length) {
    const startLine = lines[i]!;
    if (startLine.cells.length < 2) {
      i++;
      continue;
    }

    const band: TextLine[] = [startLine];
    let j = i + 1;
    while (j < lines.length) {
      const prev = band[band.length - 1]!;
      const cand = lines[j]!;
      const yGap = prev.y - cand.y;
      const maxGap = Math.max(24, 3.2 * Math.max(prev.height, cand.height));
      const isTightContinuation =
        band.length >= 2 &&
        cand.cells.length === 1 &&
        yGap <= 1.75 * Math.max(prev.height, cand.height) &&
        cand.minX > band[0]!.minX + 12;
      if ((cand.cells.length >= 2 || isTightContinuation) && yGap <= maxGap && cand.maxX >= prev.minX - 60 && cand.minX <= prev.maxX + 60) {
        band.push(cand);
        j++;
      } else {
        break;
      }
    }

    if (band.length >= 3) {
      const colBands: { minX: number; maxX: number }[] = [];
      const allCells = band.flatMap((l) => l.cells).sort((a, b) => a.minX - b.minX);
      for (const c of allCells) {
        const hit = colBands.find((b) => c.minX <= b.maxX + 6 && c.maxX >= b.minX - 6);
        if (hit) {
          hit.minX = Math.min(hit.minX, c.minX);
          hit.maxX = Math.max(hit.maxX, c.maxX);
        } else {
          colBands.push({ minX: c.minX, maxX: c.maxX });
        }
      }

      if (colBands.length >= 2 && colBands.length <= 24) {
        const rawRows = band.map((line) => {
          const out = new Array<string>(colBands.length).fill("");
          for (const cell of line.cells) {
            const center = (cell.minX + cell.maxX) / 2;
            let bestIdx = 0;
            let bestDist = Infinity;
            for (let k = 0; k < colBands.length; k++) {
              const b = colBands[k]!;
              if (center >= b.minX - 6 && center <= b.maxX + 6) {
                bestIdx = k;
                bestDist = 0;
                break;
              }
              const d = Math.min(Math.abs(center - b.minX), Math.abs(center - b.maxX));
              if (d < bestDist) {
                bestDist = d;
                bestIdx = k;
              }
            }
            out[bestIdx] = out[bestIdx] ? `${out[bestIdx]} ${cell.text}` : cell.text;
          }
          return out;
        });

        const keepCols: number[] = [];
        for (let k = 0; k < colBands.length; k++) {
          if (rawRows.some((r) => r[k] !== "")) keepCols.push(k);
        }
        const multiColLines = rawRows.filter((r) => r.filter(Boolean).length >= 2).length;
        const bbox: ScheduleBBox = {
          minX: Math.min(...band.map((l) => l.minX)),
          minY: band[band.length - 1]!.y - 2,
          maxX: Math.max(...band.map((l) => l.maxX)),
          maxY: band[0]!.y + band[0]!.height,
        };

        const overlapsExisting = existingBboxes.some((eb) => rectsOverlap(eb, bbox, 4));
        if (keepCols.length >= 2 && multiColLines >= 3 && !overlapsExisting) {
          const filteredRows = rawRows.map((r) => keepCols.map((c) => r[c]!));
          const mergedRows: string[][] = [];
          for (let ri = 0; ri < filteredRows.length; ri++) {
            const row = filteredRows[ri]!;
            const prevLine = ri > 0 ? band[ri - 1]! : null;
            const curLine = band[ri]!;
            const yGap = prevLine ? prevLine.y - curLine.y : Infinity;
            const filledCount = row.filter(Boolean).length;
            const isWrappedContinuation =
              ri >= 2 &&
              mergedRows.length >= 2 &&
              row[0] === "" &&
              filledCount > 0 &&
              filledCount < Math.max(2, Math.ceil(keepCols.length / 2)) &&
              yGap <= 1.75 * Math.max(prevLine?.height ?? 10, curLine.height);
            if (isWrappedContinuation) {
              const prevRow = mergedRows[mergedRows.length - 1]!;
              for (let c = 0; c < row.length; c++) {
                if (row[c]) prevRow[c] = prevRow[c] ? `${prevRow[c]} ${row[c]}` : row[c]!;
              }
            } else {
              mergedRows.push([...row]);
            }
          }
          for (const l of band) {
            for (const item of l.runs) consumedRuns.add(item.index);
          }
          schedules.push({
            id: `sched-p${pageIndex + 1}-a${schedules.length + 1}`,
            pageIndex,
            pageLabel,
            title: "",
            bbox,
            headers: mergedRows[0]!.map((h, idx) => h || `Column ${idx + 1}`),
            rows: mergedRows.slice(1),
            source: "aligned",
            confidence: 0.72,
          });
        }
      }
    }

    i = Math.max(i + 1, j);
  }

  return schedules;
}

function detectTitleAboveTable(
  bbox: ScheduleBBox,
  runs: readonly TextRun[],
  consumedRuns: Set<number>,
  pageIndex: number,
  seqNum: number,
): string {
  const candidates: TextRun[] = [];
  for (let i = 0; i < runs.length; i++) {
    if (consumedRuns.has(i)) continue;
    const r = runs[i]!;
    if (!r.str.trim()) continue;
    if (
      r.y >= bbox.maxY + 1 &&
      r.y <= bbox.maxY + 42 &&
      r.x + Math.max(0, r.width) >= bbox.minX - 24 &&
      r.x <= bbox.maxX + 24
    ) {
      candidates.push(r);
    }
  }
  if (candidates.length > 0) {
    // Group candidates by baseline Y and pick the lowest line closest to the top border (or containing schedule words).
    const sorted = [...candidates].sort((a, b) => a.y - b.y || a.x - b.x);
    const lines: TextRun[][] = [];
    for (const r of sorted) {
      const last = lines[lines.length - 1];
      if (!last || Math.abs(r.y - last[0]!.y) > 4) {
        lines.push([r]);
      } else {
        last.push(r);
      }
    }
    const lineTexts = lines.map((l) => joinRunsText(l)).filter((t) => t.length >= 3 && t.length <= 90);
    const keywordMatch = lineTexts.find((t) =>
      /\b(schedule|table|panel|door|window|equipment|fixture|finish|bom|legend|summary|notes)\b/i.test(t),
    );
    if (keywordMatch) return keywordMatch;
    if (lineTexts[0]) return lineTexts[0];
  }
  return `Schedule ${seqNum} (Page ${pageIndex + 1})`;
}

/**
 * Extract structured tables / schedules from a PDF page's text runs and vector subpaths.
 */
export function extractSchedulesFromPage(
  runs: readonly TextRun[],
  subpaths: readonly ScheduleBBox[],
  pageIndex: number,
  opts?: { pageLabel?: string; region?: ScheduleBBox },
): ExtractedSchedule[] {
  const region = opts?.region;
  const scopedRuns = region
    ? runs.filter((r) => {
        const cx = r.x + Math.max(0, r.width) * 0.5;
        const cy = r.y + Math.max(0, r.height) * 0.4;
        return cx >= region.minX && cx <= region.maxX && cy >= region.minY && cy <= region.maxY;
      })
    : runs;
  const scopedSubpaths = region ? subpaths.filter((s) => rectsOverlap(s, region, 2)) : subpaths;

  const consumed = new Set<number>();
  const { schedules: gridSchedules, bboxes: gridBboxes } = detectGridTables(
    scopedRuns,
    scopedSubpaths,
    pageIndex,
    opts?.pageLabel,
    consumed,
  );
  const alignedSchedules = detectAlignedTables(
    scopedRuns,
    pageIndex,
    opts?.pageLabel,
    consumed,
    gridBboxes,
  );

  const combined = [...gridSchedules, ...alignedSchedules].sort((a, b) => b.bbox.maxY - a.bbox.maxY);
  return combined.map((sched, idx) => ({
    ...sched,
    title: detectTitleAboveTable(sched.bbox, scopedRuns, consumed, pageIndex, idx + 1),
  }));
}

function escapeCsvCell(value: string): string {
  if (/[",\r\n]/.test(value)) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

export function scheduleToCsv(schedule: { headers: readonly string[]; rows: readonly (readonly string[])[] }): string {
  const lines = [
    schedule.headers.map((h) => escapeCsvCell(String(h ?? ""))).join(","),
    ...schedule.rows.map((row) =>
      schedule.headers.map((_, i) => escapeCsvCell(String(row[i] ?? ""))).join(","),
    ),
  ];
  return lines.join("\r\n") + "\r\n";
}

export function scheduleToTsv(schedule: { headers: readonly string[]; rows: readonly (readonly string[])[] }): string {
  const clean = (s: string) => s.replace(/[\t\r\n]+/g, " ").trim();
  const lines = [
    schedule.headers.map((h) => clean(String(h ?? ""))).join("\t"),
    ...schedule.rows.map((row) =>
      schedule.headers.map((_, i) => clean(String(row[i] ?? ""))).join("\t"),
    ),
  ];
  return lines.join("\n");
}

/**
 * Convert selected schedule rows into takeoff `CountMarkup` items anchored in canonical coordinates.
 */
export function buildMarkupsFromSchedule(
  schedule: { title: string; headers: readonly string[]; rows: readonly (readonly string[])[] },
  opts: { page: number; layerId: string | null; author: string; baseX?: number; baseY?: number },
): CountMarkup[] {
  const baseX = opts.baseX ?? 54;
  const baseY = opts.baseY ?? 680;
  const now = Date.now();
  return schedule.rows
    .map((row, idx) => {
      const lead = String(row[0] ?? "").trim() || `Item ${idx + 1}`;
      const details = schedule.headers
        .slice(1)
        .map((h, ci) => `${h}: ${String(row[ci + 1] ?? "").trim()}`)
        .filter((s) => !s.endsWith(": "))
        .join(" · ");
      const item: CountMarkup = {
        id: newId(),
        type: "count",
        page: opts.page,
        layerId: opts.layerId,
        author: opts.author,
        createdAt: now,
        subject: `${schedule.title}: ${lead}`,
        ...(details ? { comments: details } : {}),
        strokeColor: "#1d4ed8",
        fillColor: "#1d4ed8",
        strokeWidth: 1.5,
        strokeOpacity: 1,
        fillOpacity: 1,
        lineStyle: "solid",
        countStyle: "dot",
        x: baseX + (idx % 8) * 24,
        y: Math.max(48, baseY - Math.floor(idx / 8) * 24),
      };
      return item;
    });
}

/** Promote row `rowIdx` to become the schedule's column headers, dropping rows up to and including it. */
export function promoteRowToHeader(sched: ExtractedSchedule, rowIdx: number): ExtractedSchedule {
  if (rowIdx < 0 || rowIdx >= sched.rows.length) return sched;
  const target = sched.rows[rowIdx]!;
  const colCount = Math.max(sched.headers.length, target.length);
  const headers = Array.from({ length: colCount }, (_, i) => {
    const v = String(target[i] ?? "").trim();
    return v || `Column ${i + 1}`;
  });
  return { ...sched, headers, rows: sched.rows.slice(rowIdx + 1) };
}

/** Merge multiple row indices into the first index (joining non-empty cells with spaces). */
export function mergeScheduleRows(sched: ExtractedSchedule, rowIndices: readonly number[]): ExtractedSchedule {
  const unique = [...new Set(rowIndices.filter((i) => i >= 0 && i < sched.rows.length))].sort((a, b) => a - b);
  if (unique.length < 2) return sched;
  const keepIdx = unique[0]!;
  const dropSet = new Set(unique.slice(1));
  const colCount = Math.max(sched.headers.length, ...unique.map((i) => sched.rows[i]!.length));
  const merged = Array.from({ length: colCount }, (_, c) =>
    unique
      .map((ri) => String(sched.rows[ri]?.[c] ?? "").trim())
      .filter(Boolean)
      .join(" "),
  );
  const rows = sched.rows.flatMap((r, i) => (i === keepIdx ? [merged] : dropSet.has(i) ? [] : [r]));
  return { ...sched, rows };
}

/** Remove columns whose cells are empty across every row. */
export function stripEmptyColumns(sched: ExtractedSchedule): ExtractedSchedule {
  const keepCols: number[] = [];
  for (let c = 0; c < sched.headers.length; c++) {
    if (sched.rows.some((r) => String(r[c] ?? "").trim().length > 0)) keepCols.push(c);
  }
  if (keepCols.length === 0 || keepCols.length === sched.headers.length) return sched;
  return {
    ...sched,
    headers: keepCols.map((c) => sched.headers[c]!),
    rows: sched.rows.map((r) => keepCols.map((c) => r[c] ?? "")),
  };
}

/** Append a new empty column to a schedule. */
export function addScheduleColumn(sched: ExtractedSchedule, name?: string): ExtractedSchedule {
  const label = (name ?? "").trim() || `Column ${sched.headers.length + 1}`;
  return {
    ...sched,
    headers: [...sched.headers, label],
    rows: sched.rows.map((r) => [...r, ""]),
  };
}

/** Delete column `colIdx` from a schedule (keeps at least 1 column). */
export function deleteScheduleColumn(sched: ExtractedSchedule, colIdx: number): ExtractedSchedule {
  if (sched.headers.length <= 1 || colIdx < 0 || colIdx >= sched.headers.length) return sched;
  return {
    ...sched,
    headers: sched.headers.filter((_, i) => i !== colIdx),
    rows: sched.rows.map((r) => r.filter((_, i) => i !== colIdx)),
  };
}

/** Sum columns where at least one cell parses cleanly as a plain number. Returns `null` for non-numeric columns. */
export function computeNumericColumnTotals(sched: Pick<ExtractedSchedule, "headers" | "rows">): (number | null)[] {
  return sched.headers.map((_, c) => {
    let count = 0;
    let sum = 0;
    let bad = false;
    for (const r of sched.rows) {
      const raw = String(r[c] ?? "").replace(/[,$\s]/g, "").trim();
      if (!raw) continue;
      if (!/^-?\d+(\.\d+)?$/.test(raw)) {
        bad = true;
        break;
      }
      sum += Number(raw);
      count++;
    }
    if (bad || count === 0) return null;
    return Math.round(sum * 1000) / 1000;
  });
}
