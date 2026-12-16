import assert from "node:assert/strict";
import { test } from "node:test";
import type { RenderedPage } from "../render/PdfRenderer.ts";
import { PageRasterCache } from "./pageCache.ts";

function fakePage(w = 612, h = 792): RenderedPage & { disposed: () => boolean } {
  const canvas = { width: w, height: h };
  return {
    bitmap: canvas as unknown as CanvasImageSource,
    width: w,
    height: h,
    renderScale: 1,
    disposed: () => canvas.width === 0 && canvas.height === 0,
  };
}

test("PageRasterCache evicts oldest unpinned pages in LRU order and refreshes recency on get()", () => {
  const cache = new PageRasterCache(3);
  const p0 = fakePage();
  const p1 = fakePage();
  const p2 = fakePage();
  const p3 = fakePage();

  cache.set(0, p0);
  cache.set(1, p1);
  cache.set(2, p2);
  // Touch page 0 so page 1 becomes the least recently used.
  assert.equal(cache.get(0), p0);
  cache.set(3, p3);

  assert.equal(cache.size, 3);
  assert.equal(cache.has(0), true);
  assert.equal(cache.has(1), false);
  assert.equal(p1.disposed(), true);
  assert.equal(p0.disposed(), false);
  assert.equal(p2.disposed(), false);
  assert.equal(p3.disposed(), false);
});

test("PageRasterCache respects multi-pane pins and clears canvas backing stores on clear()", () => {
  const cache = new PageRasterCache(2);
  const p0 = fakePage();
  const p1 = fakePage();
  const p2 = fakePage();

  cache.setPinned("pane-a", [0]);
  cache.setPinned("pane-b", [1]);
  cache.set(0, p0);
  cache.set(1, p1);
  // Both 0 and 1 are pinned by active panes — inserting 2 keeps them pinned.
  cache.set(2, p2);
  assert.equal(cache.has(0), true);
  assert.equal(cache.has(1), true);
  assert.equal(cache.has(2), true);

  // Unpinning pane-a frees page 0 for LRU eviction down to cap 2.
  cache.unpinPane("pane-a");
  assert.equal(cache.has(0), false);
  assert.equal(p0.disposed(), true);
  assert.equal(cache.has(1), true);
  assert.equal(cache.has(2), true);

  cache.clear();
  assert.equal(cache.size, 0);
  assert.equal(p1.disposed(), true);
  assert.equal(p2.disposed(), true);
});
