import { isPagePreindexed, preindexPageForSearch, type SearchTarget } from "./textSearch";

export interface SetPreindexProgress {
  status: "idle" | "indexing" | "ready" | "cancelled";
  indexed: number;
  total: number;
  newlyIndexed: number;
  elapsedMs: number;
}

export interface SetPreindexHandle {
  cancel: () => void;
  promise: Promise<SetPreindexProgress>;
}

const nowMs = (): number =>
  typeof performance !== "undefined" ? performance.now() : Date.now();

function yieldIdle(): Promise<void> {
  return new Promise<void>((resolve) => {
    const g = globalThis as unknown as {
      requestIdleCallback?: (cb: () => void, opts?: { timeout?: number }) => number;
    };
    if (typeof g.requestIdleCallback === "function") {
      g.requestIdleCallback(() => resolve(), { timeout: 50 });
      return;
    }
    setTimeout(resolve, 0);
  });
}

/** Concise human-readable status label for background set pre-indexing UI badges. */
export function formatPreindexStatus(p: SetPreindexProgress): string {
  if (p.status === "idle") return "";
  if (p.status === "indexing") return `Indexing ${p.indexed}/${p.total}…`;
  if (p.status === "cancelled") return `Stopped ${p.indexed}/${p.total}`;
  return `Indexed ${p.indexed}/${p.total} sheets`;
}

/**
 * Incrementally pre-index pages across a Set or open-doc target list into the
 * search worker cache during idle slices so repeat searches across 1,000+ sheets
 * execute immediately without blocking scrolling or markup tools.
 */
export function startBackgroundSetPreindex(
  targets: readonly SearchTarget[],
  onProgress: (p: SetPreindexProgress) => void,
  opts: {
    batchSize?: number;
    indexPageFn?: (docId: string, page: number) => Promise<boolean>;
    isCachedFn?: (docId: string, page: number) => boolean;
  } = {},
): SetPreindexHandle {
  const batchSize = Math.max(1, Math.floor(opts.batchSize ?? 12));
  const indexFn = opts.indexPageFn ?? preindexPageForSearch;
  const cachedFn = opts.isCachedFn ?? isPagePreindexed;

  const jobs: { docId: string; page: number }[] = [];
  for (const t of targets) {
    for (const page of t.pages) {
      jobs.push({ docId: t.docId, page });
    }
  }

  let cancelled = false;
  const total = jobs.length;
  const t0 = nowMs();

  const run = async (): Promise<SetPreindexProgress> => {
    let indexed = 0;
    let newlyIndexed = 0;
    let sinceYield = 0;

    if (total === 0) {
      const done: SetPreindexProgress = {
        status: "ready",
        indexed: 0,
        total: 0,
        newlyIndexed: 0,
        elapsedMs: 0,
      };
      onProgress(done);
      return done;
    }

    onProgress({ status: "indexing", indexed: 0, total, newlyIndexed: 0, elapsedMs: 0 });

    for (const job of jobs) {
      if (cancelled) {
        const stopped: SetPreindexProgress = {
          status: "cancelled",
          indexed,
          total,
          newlyIndexed,
          elapsedMs: nowMs() - t0,
        };
        onProgress(stopped);
        return stopped;
      }

      if (cachedFn(job.docId, job.page)) {
        indexed++;
        continue;
      }

      const added = await indexFn(job.docId, job.page);
      indexed++;
      if (added) newlyIndexed++;
      sinceYield++;

      if (sinceYield >= batchSize) {
        sinceYield = 0;
        onProgress({
          status: "indexing",
          indexed,
          total,
          newlyIndexed,
          elapsedMs: nowMs() - t0,
        });
        await yieldIdle();
      }
    }

    const done: SetPreindexProgress = {
      status: cancelled ? "cancelled" : "ready",
      indexed,
      total,
      newlyIndexed,
      elapsedMs: nowMs() - t0,
    };
    onProgress(done);
    return done;
  };

  return {
    cancel: () => {
      cancelled = true;
    },
    promise: run(),
  };
}
