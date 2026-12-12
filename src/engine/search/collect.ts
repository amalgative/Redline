/**
 * Collect a chunked, callback-driven search run into a single promised result.
 *
 * `runSearch` and `runVisualSearch` both report hits page-by-page so the panel
 * can fill in as it goes. A conductor action has no stream to fill — it answers
 * once — so it needs the whole run gathered up. This is that adapter, written
 * over the shape both runners share rather than over either one, so the capping
 * and reporting logic below is testable with a fake runner and no pdf.js.
 *
 * ⚠ **The cap reports what it dropped.** `regionsToClouds` drops regions
 * silently and a real sheet turned 73 of them into 17 clouds with nothing said
 * (HANDOFF, open finding 1). A search for "1" on a 21-sheet set produces
 * thousands of hits, and returning the first 500 as if they were all of them is
 * the same defect: the caller cannot tell a complete answer from a clipped one.
 * `total` always counts every hit found; `truncated` says whether `hits` is all
 * of them.
 */

/** The callback contract `runSearch` and `runVisualSearch` both implement. */
export interface ChunkedCallbacks<H> {
  onHits: (hits: H[]) => void;
  onProgress: (done: number, total: number) => void;
  onDone: (cancelled: boolean) => void;
}

/** A runner: hand it callbacks, get back something cancellable. */
export type ChunkedRunner<H> = (cb: ChunkedCallbacks<H>) => { cancel: () => void };

export interface Collected<H> {
  /** At most `maxResults` hits. */
  hits: H[];
  /** ⚠ Every hit the run produced, INCLUDING those past the cap. */
  total: number;
  /** True when `hits.length < total` — the answer is clipped, and says so. */
  truncated: boolean;
  /** Pages actually visited. */
  pagesSearched: number;
  /** Pages the run set out to visit. Differs from `pagesSearched` if it stopped early. */
  pagesTotal: number;
  /** True when the run was cancelled rather than running to completion. */
  cancelled: boolean;
}

/** No cap. Callers that genuinely want everything pass this explicitly. */
export const UNCAPPED = Number.POSITIVE_INFINITY;

/**
 * Drive `start` to completion and gather its hits.
 *
 * ⚠ Resolves rather than rejects on cancellation — a cancelled run has partial
 * results that are still worth returning, flagged by `cancelled`.
 */
export function collectRun<H>(start: ChunkedRunner<H>, maxResults: number = UNCAPPED): Promise<Collected<H>> {
  return new Promise((resolve) => {
    const hits: H[] = [];
    let total = 0;
    let pagesSearched = 0;
    let pagesTotal = 0;
    let settled = false;

    const run = start({
      onHits: (batch) => {
        total += batch.length;
        // Keep filling until the cap, then keep COUNTING. Stopping the count
        // at the cap would make `total` a lie shaped exactly like the truth.
        for (const h of batch) {
          if (hits.length >= maxResults) break;
          hits.push(h);
        }
      },
      onProgress: (done, all) => {
        pagesSearched = done;
        pagesTotal = all;
      },
      onDone: (cancelled) => {
        if (settled) return;
        settled = true;
        resolve({
          hits,
          total,
          truncated: hits.length < total,
          pagesSearched,
          pagesTotal,
          cancelled,
        });
      },
    });

    // A runner that never calls onDone would hang the dispatch for ever. That
    // is the caller's cancel handle, kept so a future timeout can use it; it is
    // deliberately NOT wired to a wall-clock timer here — see the note in
    // `conductor/actions.ts` on why a naive timeout is wrong for a rasterizing
    // run (HANDOFF trap 11).
    void run;
  });
}
