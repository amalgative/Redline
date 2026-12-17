export interface VirtualWindowOptions {
  totalCount: number;
  scrollTop: number;
  viewportHeight: number;
  rowHeight: number;
  overscan?: number;
  threshold?: number;
  pinnedIndices?: readonly number[];
}

export interface VirtualWindow {
  virtualized: boolean;
  start: number;
  end: number;
  indices: number[];
  pinnedBefore: number[];
  pinnedAfter: number[];
  topSpacerPx: number;
  bottomSpacerPx: number;
}

/**
 * Compute a lightweight vertical virtualization window for large tabular lists.
 * Below `threshold` (or before viewport height is known), returns all indices unvirtualized.
 */
export function computeVirtualWindow(opts: VirtualWindowOptions): VirtualWindow {
  const totalCount = Math.max(0, Math.floor(opts.totalCount));
  const rowHeight = Math.max(1, opts.rowHeight);
  const overscan = Math.max(0, Math.floor(opts.overscan ?? 16));
  const threshold = Math.max(1, Math.floor(opts.threshold ?? 120));

  if (totalCount === 0) {
    return {
      virtualized: false,
      start: 0,
      end: -1,
      indices: [],
      pinnedBefore: [],
      pinnedAfter: [],
      topSpacerPx: 0,
      bottomSpacerPx: 0,
    };
  }

  if (totalCount <= threshold || opts.viewportHeight <= 0) {
    const indices = Array.from({ length: totalCount }, (_, i) => i);
    return {
      virtualized: false,
      start: 0,
      end: totalCount - 1,
      indices,
      pinnedBefore: [],
      pinnedAfter: [],
      topSpacerPx: 0,
      bottomSpacerPx: 0,
    };
  }

  const scrollTop = Math.max(0, opts.scrollTop);
  const firstVisible = Math.max(0, Math.floor(scrollTop / rowHeight));
  const visibleCount = Math.max(1, Math.ceil(opts.viewportHeight / rowHeight));
  const start = Math.max(0, Math.min(totalCount - 1, firstVisible - overscan));
  const end = Math.max(start, Math.min(totalCount - 1, firstVisible + visibleCount + overscan));

  const indices: number[] = [];
  for (let i = start; i <= end; i += 1) indices.push(i);

  const pinnedSet = new Set<number>();
  for (const idx of opts.pinnedIndices ?? []) {
    if (Number.isInteger(idx) && idx >= 0 && idx < totalCount) pinnedSet.add(idx);
  }
  const pinnedBefore = [...pinnedSet].filter((i) => i < start).sort((a, b) => a - b);
  const pinnedAfter = [...pinnedSet].filter((i) => i > end).sort((a, b) => a - b);

  return {
    virtualized: true,
    start,
    end,
    indices,
    pinnedBefore,
    pinnedAfter,
    topSpacerPx: start * rowHeight,
    bottomSpacerPx: Math.max(0, (totalCount - 1 - end) * rowHeight),
  };
}
