/**
 * Priority, concurrency-bounded raster queue with AbortSignal cancellation for
 * pages that scroll out of the visible viewport + overscan window.
 */
export class RasterQueue {
  private readonly maxConcurrent: number;
  private readonly inFlight = new Map<number, AbortController>();
  private pending: number[] = [];
  private starter: ((page: number, signal: AbortSignal) => Promise<void>) | null = null;

  constructor(maxConcurrent = 3) {
    this.maxConcurrent = Math.max(1, maxConcurrent);
  }

  /** Reconcile desired visible/overscan pages against active and queued renders. */
  sync(
    prioritizedPages: readonly number[],
    start: (page: number, signal: AbortSignal) => Promise<void>,
  ): void {
    this.starter = start;
    const wanted: number[] = [];
    const wantedSet = new Set<number>();
    for (const pg of prioritizedPages) {
      if (!wantedSet.has(pg)) {
        wantedSet.add(pg);
        wanted.push(pg);
      }
    }

    for (const [pg, controller] of Array.from(this.inFlight.entries())) {
      if (!wantedSet.has(pg)) {
        this.inFlight.delete(pg);
        controller.abort();
      }
    }

    this.pending = wanted.filter((pg) => !this.inFlight.has(pg));
    this.pump();
  }

  /** Abort all in-flight renders and clear any queued pages. */
  cancelAll(): void {
    this.pending = [];
    this.starter = null;
    for (const controller of this.inFlight.values()) {
      controller.abort();
    }
    this.inFlight.clear();
  }

  private pump(): void {
    if (!this.starter) return;
    while (this.inFlight.size < this.maxConcurrent && this.pending.length > 0) {
      const pg = this.pending.shift()!;
      if (this.inFlight.has(pg)) continue;
      const controller = new AbortController();
      this.inFlight.set(pg, controller);
      void this.starter(pg, controller.signal)
        .catch(() => {})
        .finally(() => {
          if (this.inFlight.get(pg) === controller) {
            this.inFlight.delete(pg);
          }
          this.pump();
        });
    }
  }
}
