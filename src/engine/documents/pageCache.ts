import type { RenderedPage } from "../render/PdfRenderer";

const DEFAULT_MAX_PAGES = 24;
const DEFAULT_MAX_BYTES = 256 * 1024 * 1024;

function estimateBytes(page: RenderedPage): number {
  const bmp = page.bitmap as unknown as { width?: unknown; height?: unknown } | undefined;
  const w = bmp && typeof bmp.width === "number" && bmp.width > 0 ? bmp.width : Math.ceil(page.width * (page.renderScale || 1));
  const h = bmp && typeof bmp.height === "number" && bmp.height > 0 ? bmp.height : Math.ceil(page.height * (page.renderScale || 1));
  return Math.max(0, w * h * 4);
}

function releaseBitmap(page: RenderedPage | undefined): void {
  const bmp = page?.bitmap as unknown as { width?: unknown; height?: unknown } | undefined;
  if (!bmp || typeof bmp !== "object") return;
  try {
    if (typeof bmp.width === "number") bmp.width = 0;
    if (typeof bmp.height === "number") bmp.height = 0;
  } catch {
    // Non-canvas ImageBitmap / test double without writable dimensions
  }
}

/**
 * Bounded LRU cache of rendered PDF page bitmaps with per-pane pin sets so
 * active continuous/split viewports never have visible sheets evicted while
 * off-screen pages in large drawing sets are reclaimed cleanly.
 */
export class PageRasterCache extends Map<number, RenderedPage> {
  private maxPages: number;
  private maxBytes: number;
  private readonly pins = new Map<string, Set<number>>();

  constructor(
    entriesOrLimit?: Iterable<readonly [number, RenderedPage]> | number,
    maxPages = DEFAULT_MAX_PAGES,
    maxBytes = DEFAULT_MAX_BYTES,
  ) {
    super();
    this.maxPages = typeof entriesOrLimit === "number" ? Math.max(1, entriesOrLimit) : Math.max(1, maxPages);
    this.maxBytes = Math.max(1024, maxBytes);
    if (entriesOrLimit && typeof entriesOrLimit !== "number") {
      for (const [k, v] of entriesOrLimit) {
        this.set(k, v);
      }
    }
  }

  override get(page: number): RenderedPage | undefined {
    const val = super.get(page);
    if (val === undefined) return undefined;
    // Refresh recency (oldest = first key, newest = last key)
    super.delete(page);
    super.set(page, val);
    return val;
  }

  override set(page: number, value: RenderedPage): this {
    const prev = super.get(page);
    if (prev && prev.bitmap !== value.bitmap) {
      releaseBitmap(prev);
    }
    super.delete(page);
    super.set(page, value);
    this.evictToBudget(page);
    return this;
  }

  override delete(page: number): boolean {
    const prev = super.get(page);
    const removed = super.delete(page);
    if (removed) releaseBitmap(prev);
    return removed;
  }

  override clear(): void {
    for (const val of super.values()) {
      releaseBitmap(val);
    }
    super.clear();
  }

  setPinned(paneId: string, pages: Iterable<number>): void {
    const set = new Set<number>();
    for (const p of pages) set.add(p);
    if (set.size === 0) this.pins.delete(paneId);
    else this.pins.set(paneId, set);
    this.evictToBudget();
  }

  unpinPane(paneId: string): void {
    if (this.pins.delete(paneId)) {
      this.evictToBudget();
    }
  }

  private isPinned(page: number): boolean {
    for (const set of this.pins.values()) {
      if (set.has(page)) return true;
    }
    return false;
  }

  totalBytes(): number {
    let total = 0;
    for (const val of super.values()) {
      total += estimateBytes(val);
    }
    return total;
  }

  setBudget(maxPages: number, maxBytes: number): void {
    this.maxPages = Math.max(1, Math.floor(maxPages));
    this.maxBytes = Math.max(1024, Math.floor(maxBytes));
    this.evictToBudget();
  }

  private evictToBudget(justSet?: number): void {
    if (this.size <= this.maxPages && this.totalBytes() <= this.maxBytes) return;
    for (const key of Array.from(this.keys())) {
      if (this.size <= this.maxPages && this.totalBytes() <= this.maxBytes) break;
      if (key === justSet || this.isPinned(key)) continue;
      this.delete(key);
    }
  }
}
