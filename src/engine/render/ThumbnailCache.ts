/** Renders a LOGICAL page index to a thumbnail Blob — resolves the page-order
 *  model (source page + rotation, or a synthesized blank) outside the cache. */
export type ThumbRenderFn = (index: number, targetWidthPx: number) => Promise<Blob>;

/**
 * Per-document lazy thumbnail cache for the Pages panel. Renders page rasters at
 * a small scale off a provided render function (which resolves the page-order
 * model), one at a time (a sequential queue, newest-request-first) so scrolling a
 * 1000+ page set never saturates the pdf.js worker or blocks the main thread.
 * Cached as object URLs by LOGICAL index with bounded LRU eviction and revoked on
 * eviction / {@link clear} / {@link dispose} — a page-model change clears the
 * whole cache (a logical index then maps to a different source). Lives in the
 * docRegistry, one per open document.
 */
export class ThumbnailCache {
  private readonly render: ThumbRenderFn;
  private maxEntries: number;
  private readonly urls = new Map<number, string>();
  /** Pages queued or in-flight, mapped to their requested target width. */
  private readonly pending = new Map<number, number>();
  private current: number | null = null; // page currently rendering
  private gen = 0; // incremented on clear() so stale in-flight renders drop cleanly
  private currentGen = 0;
  private readonly listeners = new Set<() => void>();
  private disposed = false;

  constructor(render: ThumbRenderFn, opts: { maxEntries?: number } = {}) {
    this.render = render;
    this.maxEntries = Math.max(8, Math.floor(opts.maxEntries ?? 240));
  }

  /** The object URL for a rendered page, or undefined if not ready yet. */
  get(index: number): string | undefined {
    const url = this.urls.get(index);
    if (url !== undefined) {
      // Refresh LRU insertion order on access so visible/recent thumbnails stay resident.
      this.urls.delete(index);
      this.urls.set(index, url);
    }
    return url;
  }

  /** Resize the maximum number of cached thumbnails and evict oldest LRU entries cleanly. */
  setMaxEntries(maxEntries: number): void {
    this.maxEntries = Math.max(8, Math.floor(maxEntries));
    while (this.urls.size > this.maxEntries) {
      const oldestKey = this.urls.keys().next().value;
      if (oldestKey === undefined) break;
      const oldestUrl = this.urls.get(oldestKey);
      this.urls.delete(oldestKey);
      if (oldestUrl !== undefined) URL.revokeObjectURL(oldestUrl);
    }
  }

  /**
   * Ensure a page thumbnail is rendered. No-op if already cached or queued.
   * Newly requested pages jump ahead of the queue (front of the pending map),
   * so the pages the user is currently looking at render first.
   */
  request(index: number, targetWidthPx: number): void {
    if (this.disposed) return;
    if (
      this.urls.has(index) ||
      this.pending.has(index) ||
      (this.current === index && this.currentGen === this.gen)
    ) {
      return;
    }
    this.pending.set(index, targetWidthPx);
    void this.pump();
  }

  /** Drop queued thumbnail requests for pages no longer in the active scroll window. */
  prunePending(keepIndices: ReadonlySet<number>): void {
    for (const index of [...this.pending.keys()]) {
      if (!keepIndices.has(index)) {
        this.pending.delete(index);
      }
    }
  }

  subscribe(cb: () => void): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  /** Revoke every object URL and stop the queue. */
  dispose(): void {
    this.disposed = true;
    this.pending.clear();
    for (const url of this.urls.values()) URL.revokeObjectURL(url);
    this.urls.clear();
    this.listeners.clear();
  }

  /** Drop all cached thumbnails (a page-model change remapped logical indices).
   *  Keeps the cache alive; the panel re-requests visible pages. */
  clear(): void {
    if (this.disposed) return;
    this.gen++;
    this.pending.clear();
    for (const url of this.urls.values()) URL.revokeObjectURL(url);
    this.urls.clear();
    this.emit();
  }

  private emit(): void {
    for (const cb of this.listeners) cb();
  }

  private storeUrl(index: number, url: string): void {
    const existing = this.urls.get(index);
    if (existing !== undefined) {
      URL.revokeObjectURL(existing);
      this.urls.delete(index);
    }
    this.urls.set(index, url);
    while (this.urls.size > this.maxEntries) {
      const oldestKey = this.urls.keys().next().value;
      if (oldestKey === undefined) break;
      const oldestUrl = this.urls.get(oldestKey);
      this.urls.delete(oldestKey);
      if (oldestUrl !== undefined) URL.revokeObjectURL(oldestUrl);
    }
  }

  /** Drain the queue one render at a time (most-recently-requested first). */
  private async pump(): Promise<void> {
    if (this.disposed || this.current !== null) return;
    // Take the most recently added pending page (Map preserves insertion order).
    const next = this.takeLatest();
    if (next === undefined) return;
    const [index, width] = next;
    const renderGen = this.gen;
    this.current = index;
    this.currentGen = renderGen;
    try {
      const blob = await this.render(index, width);
      if (this.disposed || renderGen !== this.gen) {
        return;
      }
      this.storeUrl(index, URL.createObjectURL(blob));
      this.emit();
    } catch {
      /* leave uncached — a later request can retry */
    } finally {
      this.current = null;
      if (!this.disposed && this.pending.size > 0) void this.pump();
    }
  }

  private takeLatest(): [number, number] | undefined {
    let last: number | undefined;
    for (const k of this.pending.keys()) last = k;
    if (last === undefined) return undefined;
    const width = this.pending.get(last)!;
    this.pending.delete(last);
    return [last, width];
  }
}
