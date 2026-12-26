import { test } from "node:test";
import assert from "node:assert/strict";
import { buildRunIndex } from "./textMatch.ts";
import {
  cachePagesInSearchWorker,
  evictDocFromSearchWorker,
  matchCachedPagesAsync,
  matchPagesBatchAsync,
} from "./textSearchWorker.ts";
import { tileGridForImage } from "./visualMatch.ts";
import { matchRunsForPage, searchRegex } from "./textSearch.ts";
import { PageRasterCache } from "../documents/pageCache.ts";
import { ThumbnailCache } from "../render/ThumbnailCache.ts";
import { computeVirtualWindow } from "../ui/virtualWindow.ts";
import type { RenderedPage, TextRun } from "../render/PdfRenderer.ts";

test("matchPagesBatchAsync scales cleanly across 2,000 pages", async () => {
  const pages = Array.from({ length: 2000 }, (_, i) => {
    const runs: TextRun[] = [
      { str: `Sheet A-${i + 1}`, x: 10, y: 10, width: 80, height: 12 },
      { str: i % 100 === 0 ? "CONDUIT SCHEDULE" : "FLOOR PLAN", x: 100, y: 10, width: 120, height: 12 },
    ];
    return { docId: "bidset", page: i, index: buildRunIndex(runs) };
  });

  const hits = await matchPagesBatchAsync(pages, "CONDUIT SCHEDULE", "giu");
  assert.equal(hits.length, 20);
  assert.equal(hits[0]!.page, 0);
  assert.equal(hits[19]!.page, 1900);
});

test("binary-search rectsForSpan resolves exact rects in a 4,000-run sheet", () => {
  const runs: TextRun[] = [];
  for (let i = 0; i < 4000; i++) {
    runs.push({
      str: i === 17 || i === 2150 || i === 3992 ? "KEYNOTE-42" : `ITEM-${i}`,
      x: i * 10,
      y: 25,
      width: 9,
      height: 11,
    });
  }
  const re = searchRegex("KEYNOTE-42", {
    searchPages: true,
    searchMarkups: false,
    caseSensitive: true,
    wholeWords: false,
  })!;
  const hits = matchRunsForPage("doc", 0, runs, re);
  assert.equal(hits.length, 3);
  assert.equal(hits[0]!.bounds.minX, 17 * 10);
  assert.equal(hits[1]!.bounds.minX, 2150 * 10);
  assert.equal(hits[2]!.bounds.minX, 3992 * 10);
});

test("PageRasterCache.setBudget and ThumbnailCache.setMaxEntries evict down to new limits", async () => {
  const makePage = (): RenderedPage => ({
    bitmap: { width: 100, height: 100 } as unknown as CanvasImageSource,
    width: 100,
    height: 100,
    renderScale: 1,
  });

  const rasterCache = new PageRasterCache(undefined, 32, 64 * 1024 * 1024);
  for (let i = 0; i < 16; i++) rasterCache.set(i, makePage());
  rasterCache.setPinned("pane-1", [0, 1]);
  assert.equal(rasterCache.size, 16);
  rasterCache.setBudget(6, 64 * 1024 * 1024);
  assert.equal(rasterCache.size, 6);
  assert.ok(rasterCache.has(0) && rasterCache.has(1), "pinned pages remain resident after shrink");

  const blobs = new Map<number, string>();
  let seq = 0;
  const origRevoke = URL.revokeObjectURL;
  const origCreate = URL.createObjectURL;
  const revoked: string[] = [];
  URL.createObjectURL = () => {
    const id = `blob:thumb-${seq++}`;
    return id;
  };
  URL.revokeObjectURL = (u: string) => {
    revoked.push(u);
  };
  try {
    const thumbs = new ThumbnailCache(
      async (index) => {
        blobs.set(index, "ok");
        return new Blob([new Uint8Array([1])]);
      },
      { maxEntries: 30 },
    );
    for (let i = 0; i < 14; i++) {
      thumbs.request(i, 96);
    }
    await new Promise((r) => setTimeout(r, 40));
    thumbs.setMaxEntries(8);
    assert.ok(revoked.length >= 6, `expected >= 6 evicted thumbnails, got ${revoked.length}`);
    thumbs.dispose();
  } finally {
    URL.createObjectURL = origCreate;
    URL.revokeObjectURL = origRevoke;
  }
});

test("cachePagesInSearchWorker supports repeat cached queries and eviction across 1,000+ pages", async () => {
  const pages = Array.from({ length: 1005 }, (_, i) => ({
    docId: "large-set",
    page: i,
    index: buildRunIndex([
      { str: i % 250 === 0 ? "VALVE-TAG-9" : `SHEET-${i}`, x: 10, y: 10, width: 80, height: 12 },
    ]),
  }));
  await cachePagesInSearchWorker(pages);
  const pageNums = pages.map((p) => p.page);
  const hits = await matchCachedPagesAsync("large-set", pageNums, "VALVE-TAG-9", "giu");
  assert.equal(hits.length, 5); // 0, 250, 500, 750, 1000 (all 1005 fit in 1024 LRU)
  evictDocFromSearchWorker("large-set");
  const after = await matchCachedPagesAsync("large-set", pageNums, "VALVE-TAG-9", "giu");
  assert.equal(after.length, 0);
});

test("tileGridForImage covers oversized sheets completely with overlap", () => {
  const tiles = tileGridForImage(3600, 2400, 1536, 128);
  assert.ok(tiles.length >= 6);
  const maxX = Math.max(...tiles.map((t) => t.x + t.w));
  const maxY = Math.max(...tiles.map((t) => t.y + t.h));
  assert.equal(maxX, 3600);
  assert.equal(maxY, 2400);
  assert.ok(tiles[1]!.x < tiles[0]!.x + tiles[0]!.w, "adjacent horizontal tiles must overlap");
});

test("1,000-page search cache, raster cache sweep, and 2,000-markup virtual window stay bounded and fast", async () => {
  // (a) 1,000-page worker index cache + 5 repeat queries < 500ms total
  const pages = Array.from({ length: 1000 }, (_, i) => ({
    docId: "bench-1000",
    page: i,
    index: buildRunIndex([
      { str: i % 100 === 0 ? "FIRE-DAMPER-A" : `PLAN-SHEET-${i}`, x: 10, y: 10, width: 90, height: 12 },
    ]),
  }));
  await cachePagesInSearchWorker(pages);
  const pageNums = pages.map((p) => p.page);
  try {
    const t0 = performance.now();
    for (let q = 0; q < 5; q++) {
      const hits = await matchCachedPagesAsync("bench-1000", pageNums, "FIRE-DAMPER-A", "giu");
      assert.equal(hits.length, 10);
    }
    const elapsedMs = performance.now() - t0;
    assert.ok(elapsedMs < 500, `5 repeat cached 1,000-page queries took ${elapsedMs.toFixed(1)}ms (expected < 500ms)`);
  } finally {
    evictDocFromSearchWorker("bench-1000");
  }
  const evicted = await matchCachedPagesAsync("bench-1000", pageNums, "FIRE-DAMPER-A", "giu");
  assert.equal(evicted.length, 0);

  // (b) 1,000-page scroll sweep through PageRasterCache (maxPages = 24, maxBytes = 256 MiB)
  const makePage = (): RenderedPage => ({
    bitmap: { width: 1024, height: 768 } as unknown as CanvasImageSource,
    width: 1024,
    height: 768,
    renderScale: 1,
  });
  const raster = new PageRasterCache(undefined, 24, 256 * 1024 * 1024);
  raster.setPinned("main", [0, 1]);
  for (let i = 0; i < 1000; i++) {
    raster.set(i, makePage());
    assert.ok(raster.size <= 24, `raster cache grew to ${raster.size} entries at page ${i}`);
  }
  assert.ok(raster.has(0) && raster.has(1), "pinned pages must stay resident across 1,000-page sweep");

  // (c) computeVirtualWindow across 2,000 markups stays <= 60 rows and fast under parallel CI load
  computeVirtualWindow({
    totalCount: 2000,
    scrollTop: 0,
    viewportHeight: 420,
    rowHeight: 28,
    overscan: 8,
  });
  const vt0 = performance.now();
  const win = computeVirtualWindow({
    totalCount: 2000,
    scrollTop: 14000,
    viewportHeight: 420,
    rowHeight: 28,
    overscan: 8,
  });
  const vElapsed = performance.now() - vt0;
  assert.equal(win.virtualized, true);
  assert.ok(win.end - win.start + 1 <= 60, `virtual window rendered ${win.end - win.start + 1} rows (expected <= 60)`);
  assert.ok(vElapsed < 50, `computeVirtualWindow took ${vElapsed.toFixed(2)}ms (expected < 50ms)`);
});
