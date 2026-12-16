import assert from "node:assert/strict";
import { test } from "node:test";
import { RasterQueue } from "./rasterQueue.ts";

interface Deferred {
  promise: Promise<void>;
  resolve: () => void;
}

function deferred(): Deferred {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

test("RasterQueue bounds concurrency, launches prioritized pages in order, and aborts scrolled-out pages", async () => {
  const queue = new RasterQueue(2);
  const started: number[] = [];
  const aborted: number[] = [];
  const gates = new Map<number, Deferred>();

  const starter = async (pg: number, signal: AbortSignal) => {
    started.push(pg);
    signal.addEventListener("abort", () => aborted.push(pg), { once: true });
    const d = deferred();
    gates.set(pg, d);
    await d.promise;
  };

  // Start [2, 3, 4, 5] with maxConcurrent=2 → pages 2 and 3 start, 4 and 5 stay queued.
  queue.sync([2, 3, 4, 5], starter);
  assert.deepEqual(started, [2, 3]);
  assert.deepEqual(aborted, []);

  // Scroll jumps to [10, 11, 2]: page 3 scrolled out (must abort!), 2 stays, 10 launches ahead of 11.
  queue.sync([10, 11, 2], starter);
  assert.deepEqual(aborted, [3]);
  assert.deepEqual(started, [2, 3, 10]);

  // Resolve in-flight page 2 and let queued 11 start, then cancelAll aborts active 10 and 11.
  gates.get(2)!.resolve();
  await new Promise((r) => setTimeout(r, 0));
  assert.ok(started.includes(11));

  queue.cancelAll();
  const abortedSet = new Set<number>(aborted);
  assert.ok(abortedSet.has(10));
  assert.ok(abortedSet.has(11));
});
