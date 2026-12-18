import { test } from "node:test";
import assert from "node:assert/strict";
import { buildRunIndex } from "./textMatch.ts";
import { matchPagesBatchAsync } from "./textSearchWorker.ts";
import { matchRunsForPage, searchRegex } from "./textSearch.ts";
import { PageRasterCache } from "../documents/pageCache.ts";
import { ThumbnailCache } from "../render/ThumbnailCache.ts";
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
