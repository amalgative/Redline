import { test } from "node:test";
import assert from "node:assert/strict";
import { collectRun, UNCAPPED, type ChunkedCallbacks } from "./collect.ts";

/**
 * The collection adapter, tested against a FAKE runner — no pdf.js, no
 * document, no raster. That is the point of writing it over the shape the two
 * real runners share rather than over either one.
 */

/** A runner that emits the given batches, then finishes. */
function fakeRunner(batches: number[][], opts: { cancelAfter?: number; pages?: number } = {}) {
  return (cb: ChunkedCallbacks<number>) => {
    const pages = opts.pages ?? batches.length;
    let done = 0;
    for (const b of batches) {
      if (opts.cancelAfter !== undefined && done >= opts.cancelAfter) {
        cb.onDone(true);
        return { cancel: () => {} };
      }
      cb.onHits(b);
      cb.onProgress(++done, pages);
    }
    cb.onDone(false);
    return { cancel: () => {} };
  };
}

test("an uncapped run returns every hit and reports itself complete", async () => {
  const r = await collectRun(fakeRunner([[1, 2], [3], [4, 5, 6]]));
  assert.deepEqual(r.hits, [1, 2, 3, 4, 5, 6]);
  assert.equal(r.total, 6);
  assert.equal(r.truncated, false);
  assert.equal(r.pagesSearched, 3);
  assert.equal(r.pagesTotal, 3);
  assert.equal(r.cancelled, false);
});

test("⚠ a capped run reports the FULL total, not the capped count", async () => {
  // The whole point: 4 returned out of 9 found must be distinguishable from
  // 4 found. Counting only what fits produces a number shaped like the truth.
  const r = await collectRun(fakeRunner([[1, 2, 3], [4, 5, 6], [7, 8, 9]]), 4);
  assert.equal(r.hits.length, 4);
  assert.deepEqual(r.hits, [1, 2, 3, 4]);
  assert.equal(r.total, 9, "total must count hits past the cap");
  assert.equal(r.truncated, true);
});

test("⚠ counting continues on batches that arrive entirely past the cap", async () => {
  // The regression this guards: `break` out of the inner loop must not stop
  // the outer accumulation. A later page's hits still have to be counted.
  const r = await collectRun(fakeRunner([[1, 2], [3, 4], [5, 6], [7, 8]]), 2);
  assert.deepEqual(r.hits, [1, 2]);
  assert.equal(r.total, 8, "every later batch must still be counted");
  assert.equal(r.truncated, true);
  assert.equal(r.pagesSearched, 4, "and every page must still be visited");
});

test("a cap exactly equal to the hit count is NOT reported as truncated", async () => {
  const r = await collectRun(fakeRunner([[1, 2], [3]]), 3);
  assert.equal(r.total, 3);
  assert.equal(r.hits.length, 3);
  assert.equal(r.truncated, false, "off-by-one here would cry wolf on every exact-fit search");
});

test("a cap of zero returns nothing but still counts, and says it is truncated", async () => {
  const r = await collectRun(fakeRunner([[1, 2, 3]]), 0);
  assert.deepEqual(r.hits, []);
  assert.equal(r.total, 3);
  assert.equal(r.truncated, true);
});

test("a run with no hits at all is complete, not truncated", async () => {
  const r = await collectRun(fakeRunner([[], [], []]), 10);
  assert.deepEqual(r.hits, []);
  assert.equal(r.total, 0);
  assert.equal(r.truncated, false);
  assert.equal(r.pagesSearched, 3, "zero hits over three pages is different from zero pages");
});

test("⚠ a cancelled run RESOLVES with its partial hits rather than rejecting", async () => {
  const r = await collectRun(fakeRunner([[1, 2], [3, 4], [5, 6]], { cancelAfter: 2 }));
  assert.equal(r.cancelled, true);
  assert.deepEqual(r.hits, [1, 2, 3, 4], "partial results are still worth returning");
  assert.equal(r.pagesSearched, 2);
});

test("⚠ pagesSearched < pagesTotal is how a caller sees an incomplete sweep", async () => {
  const r = await collectRun(fakeRunner([[1], [2], [3]], { cancelAfter: 1, pages: 3 }));
  assert.equal(r.pagesSearched, 1);
  assert.equal(r.pagesTotal, 3);
  assert.ok(r.pagesSearched < r.pagesTotal);
});

test("a second onDone is ignored rather than throwing on an already-settled promise", async () => {
  const twice = (cb: ChunkedCallbacks<number>) => {
    cb.onHits([1]);
    cb.onProgress(1, 1);
    cb.onDone(false);
    cb.onDone(true); // a runner that double-fires must not corrupt the answer
    return { cancel: () => {} };
  };
  const r = await collectRun(twice);
  assert.equal(r.cancelled, false, "the FIRST completion wins");
  assert.deepEqual(r.hits, [1]);
});

test("UNCAPPED is the explicit way to ask for everything", async () => {
  const r = await collectRun(fakeRunner([Array.from({ length: 5000 }, (_, i) => i)]), UNCAPPED);
  assert.equal(r.hits.length, 5000);
  assert.equal(r.truncated, false);
});

test("an async runner is awaited, not raced", async () => {
  const asyncRunner = (cb: ChunkedCallbacks<number>) => {
    void (async () => {
      for (const n of [1, 2, 3]) {
        await new Promise((r) => setTimeout(r, 1));
        cb.onHits([n]);
        cb.onProgress(n, 3);
      }
      cb.onDone(false);
    })();
    return { cancel: () => {} };
  };
  const r = await collectRun(asyncRunner);
  assert.deepEqual(r.hits, [1, 2, 3]);
  assert.equal(r.pagesSearched, 3);
});
