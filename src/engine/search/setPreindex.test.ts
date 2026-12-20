import assert from "node:assert/strict";
import { test } from "node:test";
import { buildRunIndex } from "./textMatch";
import {
  cachePagesInSearchWorker,
  evictDocFromSearchWorker,
  matchCachedPagesAsync,
} from "./textSearchWorker";
import {
  formatPreindexStatus,
  startBackgroundSetPreindex,
  type SetPreindexProgress,
} from "./setPreindex";

test("startBackgroundSetPreindex indexes 1,200 sheets incrementally, skips cached, and supports cancel", async () => {
  const cached = new Set<string>();
  const progressEvents: SetPreindexProgress[] = [];
  const targets = [
    {
      docId: "set-1200",
      pages: Array.from({ length: 1200 }, (_, i) => i),
    },
  ];

  const handle = startBackgroundSetPreindex(
    targets,
    (p) => progressEvents.push(p),
    {
      batchSize: 100,
      isCachedFn: (docId, page) => cached.has(`${docId}:${page}`),
      indexPageFn: async (docId, page) => {
        cached.add(`${docId}:${page}`);
        return true;
      },
    },
  );
  const done = await handle.promise;
  assert.equal(done.status, "ready");
  assert.equal(done.indexed, 1200);
  assert.equal(done.total, 1200);
  assert.equal(done.newlyIndexed, 1200);
  assert.ok(progressEvents.length >= 10);
  assert.equal(formatPreindexStatus(done), "Indexed 1200/1200 sheets");

  // Re-running skips all warm cached pages cleanly.
  const second = await startBackgroundSetPreindex(targets, () => {}, {
    batchSize: 100,
    isCachedFn: (docId, page) => cached.has(`${docId}:${page}`),
    indexPageFn: async () => true,
  }).promise;
  assert.equal(second.status, "ready");
  assert.equal(second.newlyIndexed, 0);

  // Cancellation stops before completing all jobs.
  let seen = 0;
  const cancelHandle = startBackgroundSetPreindex(
    [{ docId: "cancel-doc", pages: Array.from({ length: 500 }, (_, i) => i) }],
    () => {},
    {
      batchSize: 10,
      isCachedFn: () => false,
      indexPageFn: async () => {
        seen++;
        if (seen >= 25) cancelHandle.cancel();
        return true;
      },
    },
  );
  const stopped = await cancelHandle.promise;
  assert.equal(stopped.status, "cancelled");
  assert.ok(stopped.indexed < 500);
  assert.equal(formatPreindexStatus(stopped), `Stopped ${stopped.indexed}/500`);
});

test("cached worker search across 1,200 sheets completes repeat queries quickly", async () => {
  const pages = Array.from({ length: 1200 }, (_, i) => ({
    docId: "set-warm-1200",
    page: i,
    index: buildRunIndex([
      {
        str: i % 120 === 0 ? "STRUCTURAL BEAM SCHEDULE" : `DETAIL SHEET ${i + 1}`,
        x: 10,
        y: 10,
        width: 140,
        height: 12,
      },
    ]),
  }));
  await cachePagesInSearchWorker(pages);
  const pageNums = pages.map((p) => p.page);
  try {
    const t0 = performance.now();
    const hits = await matchCachedPagesAsync("set-warm-1200", pageNums, "STRUCTURAL BEAM", "giu");
    const elapsed = performance.now() - t0;
    assert.equal(hits.length, 10);
    assert.ok(elapsed < 250, `Expected < 250ms repeat search over 1,200 sheets, got ${elapsed.toFixed(1)}ms`);
  } finally {
    evictDocFromSearchWorker("set-warm-1200");
  }
});
