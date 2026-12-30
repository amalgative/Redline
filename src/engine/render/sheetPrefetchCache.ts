import { docRegistry, sourceRendererFor } from "../documents/registry";
import { resolvePageEntry } from "../../state/pageModelStore";

export interface PrefetchEntry {
  bitmap: CanvasImageSource;
  width: number;
  height: number;
  bytes: number;
  ts: number;
}

const MAX_ENTRIES = 8;
const MAX_BYTES = 64 * 1024 * 1024;

/**
 * Bounded LRU cache of pre-warmed 1× base-scale sheet rasters for sub-20ms
 * sheet flipping and instant Hover Detail Peek rendering without competing
 * with active `pdf.js` viewport renders.
 */
export class SheetPrefetchCache {
  private readonly map = new Map<string, PrefetchEntry>();
  private totalBytes = 0;
  private readonly maxEntries: number;
  private readonly maxBytes: number;

  constructor(maxEntries = MAX_ENTRIES, maxBytes = MAX_BYTES) {
    this.maxEntries = Math.max(1, maxEntries);
    this.maxBytes = Math.max(1024 * 1024, maxBytes);
  }

  static key(docId: string, page: number, scale = 1, rotation = 0, cropKey = ""): string {
    return `${docId}::${page}::${scale}::${rotation}::${cropKey}`;
  }

  get(key: string): PrefetchEntry | null {
    const hit = this.map.get(key);
    if (!hit) return null;
    // Refresh LRU recency
    this.map.delete(key);
    hit.ts = Date.now();
    this.map.set(key, hit);
    return hit;
  }

  set(key: string, entry: Omit<PrefetchEntry, "ts">): void {
    const existing = this.map.get(key);
    if (existing) {
      this.disposeBitmap(existing.bitmap);
      this.totalBytes -= existing.bytes;
      this.map.delete(key);
    }
    if (entry.bytes > this.maxBytes) {
      this.disposeBitmap(entry.bitmap);
      return;
    }
    while (
      this.map.size >= this.maxEntries ||
      this.totalBytes + entry.bytes > this.maxBytes
    ) {
      const oldestKey = this.map.keys().next().value;
      if (oldestKey === undefined) break;
      const oldest = this.map.get(oldestKey)!;
      this.map.delete(oldestKey);
      this.totalBytes -= oldest.bytes;
      this.disposeBitmap(oldest.bitmap);
    }
    this.map.set(key, { ...entry, ts: Date.now() });
    this.totalBytes += entry.bytes;
  }

  evictDoc(docId: string): number {
    const prefix = `${docId}::`;
    let removed = 0;
    for (const [k, v] of [...this.map.entries()]) {
      if (k.startsWith(prefix)) {
        this.map.delete(k);
        this.totalBytes -= v.bytes;
        this.disposeBitmap(v.bitmap);
        removed++;
      }
    }
    return removed;
  }

  clear(): void {
    for (const v of this.map.values()) this.disposeBitmap(v.bitmap);
    this.map.clear();
    this.totalBytes = 0;
  }

  stats(): { entries: number; bytes: number } {
    return { entries: this.map.size, bytes: this.totalBytes };
  }

  private disposeBitmap(bmp: CanvasImageSource): void {
    try {
      if (typeof ImageBitmap !== "undefined" && bmp instanceof ImageBitmap) {
        bmp.close();
      }
    } catch {
      // Ignore already-closed bitmaps
    }
  }
}

export const sheetPrefetchCache = new SheetPrefetchCache();

let idleTimer: ReturnType<typeof setTimeout> | null = null;
let activeEpoch = 0;

/** Cancel any pending background sheet prefetch immediately (e.g. on scroll/zoom/page switch). */
export function cancelAdjacentSheetPrefetch(): void {
  activeEpoch++;
  if (idleTimer !== null) {
    clearTimeout(idleTimer);
    idleTimer = null;
  }
}

/**
 * Schedule serialized idle prefetch of adjacent (`page+1`, `page-1`) and linked
 * detail target sheets at 1× base resolution with `{ cleanup: false }`.
 */
export function scheduleAdjacentSheetPrefetch(
  docId: string,
  currentPage: number,
  pageCount: number,
  linkedTargetPages: readonly number[] = [],
): void {
  cancelAdjacentSheetPrefetch();
  if (!docId || pageCount <= 1) return;
  const epoch = activeEpoch;

  const candidates: number[] = [];
  const pushPage = (p: number) => {
    if (p >= 0 && p < pageCount && p !== currentPage && !candidates.includes(p)) {
      candidates.push(p);
    }
  };
  pushPage(currentPage + 1);
  pushPage(currentPage - 1);
  for (const lp of linkedTargetPages.slice(0, 2)) pushPage(lp);
  if (candidates.length === 0) return;

  idleTimer = setTimeout(() => {
    idleTimer = null;
    void (async () => {
      for (const p of candidates) {
        if (epoch !== activeEpoch) return;
        const key = SheetPrefetchCache.key(docId, p, 1, 0, "");
        if (sheetPrefetchCache.get(key)) continue;
        const rt = docRegistry.get(docId);
        if (!rt) return;
        const entry = resolvePageEntry(docId, p);
        if (entry?.blank) continue;
        const renderer = (entry && sourceRendererFor(rt, entry)) || rt.renderer;
        try {
          const rendered = await renderer.renderPage(entry?.sourceIndex ?? p, 1, entry?.rotate ?? 0, {
            cleanup: false,
          });
          if (epoch !== activeEpoch) {
            if (typeof ImageBitmap !== "undefined" && rendered.bitmap instanceof ImageBitmap) {
              rendered.bitmap.close();
            }
            return;
          }
          const bytes = Math.max(1, Math.round(rendered.width) * Math.round(rendered.height) * 4);
          sheetPrefetchCache.set(key, {
            bitmap: rendered.bitmap,
            width: rendered.width,
            height: rendered.height,
            bytes,
          });
        } catch {
          // Best-effort background warmup only
        }
        await new Promise((r) => setTimeout(r, 40));
      }
    })();
  }, 180);
}
