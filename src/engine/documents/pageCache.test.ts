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

test("PageRasterCache also evicts oldest unpinned entries when exceeding maxBytes pixel budget", () => {
  // Each 100x100 bitmap estimates to 40,000 RGBA bytes; maxBytes = 90,000 allows 2 pages.
  const cache = new PageRasterCache(10, 10, 90_000);
  const big = (n: number) => {
    const bmp = { width: 100, height: 100 };
    return {
      page: { bitmap: bmp as unknown as ImageBitmap, width: 100, height: 100, renderScale: 1, __id: n } as unknown as RenderedPage,
      disposed: () => bmp.width === 0 && bmp.height === 0,
    };
  };
  const b0 = big(0);
  const b1 = big(1);
  const b2 = big(2);
  cache.set(0, b0.page);
  cache.set(1, b1.page);
  assert.equal(cache.size, 2);
  cache.set(2, b2.page);
  assert.equal(cache.has(0), false);
  assert.equal(b0.disposed(), true);
  assert.equal(cache.has(1), true);
  assert.equal(cache.has(2), true);
});
