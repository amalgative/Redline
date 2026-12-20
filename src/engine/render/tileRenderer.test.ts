import assert from "node:assert/strict";
import { test } from "node:test";
import {
  createRenderSurface,
  detectRenderCapabilities,
  planVisibleTiles,
} from "./tileRenderer";

test("detectRenderCapabilities runs safely in Node without throwing", () => {
  const caps = detectRenderCapabilities();
  assert.equal(typeof caps.offscreenCanvas, "boolean");
  assert.equal(typeof caps.webgl2, "boolean");
  assert.equal(typeof caps.webgpu, "boolean");
  assert.ok(caps.recommended === "offscreen-2d" || caps.recommended === "canvas-2d");
  assert.ok(caps.summary.length > 0);
});

test("planVisibleTiles clips to ARCH-D sheet bounds, orders center-first, and enforces maxTiles", () => {
  const tiles = planVisibleTiles({
    pageWidth: 2592,
    pageHeight: 1728,
    visibleRect: { x: 400, y: 300, w: 1400, h: 1000 },
    tileSizePt: 512,
    maxTiles: 6,
  });
  assert.equal(tiles.length, 6);
  // First tile must be closest to viewport center (1100, 800)
  const dist = (t: (typeof tiles)[number]) =>
    Math.hypot(t.x + t.w / 2 - 1100, t.y + t.h / 2 - 800);
  for (let i = 1; i < tiles.length; i++) {
    assert.ok(dist(tiles[i]!) >= dist(tiles[i - 1]!) - 0.01);
  }
  for (const t of tiles) {
    assert.ok(t.x >= 0 && t.y >= 0);
    assert.ok(t.x + t.w <= 2592 && t.y + t.h <= 1728);
  }

  // Empty visible rect returns empty list cleanly.
  assert.deepEqual(
    planVisibleTiles({
      pageWidth: 612,
      pageHeight: 792,
      visibleRect: { x: 900, y: 900, w: 100, h: 100 },
    }),
    [],
  );
});

test("createRenderSurface falls back to document.createElement('canvas') when OffscreenCanvas is unavailable", () => {
  const prevDoc = (globalThis as { document?: unknown }).document;
  const prevOff = (globalThis as { OffscreenCanvas?: unknown }).OffscreenCanvas;
  const fakeCtx = {};
  const fakeCanvas = {
    width: 0,
    height: 0,
    getContext: () => fakeCtx,
  };
  (globalThis as { document?: unknown }).document = {
    createElement: (tag: string) => {
      assert.equal(tag, "canvas");
      return fakeCanvas;
    },
  };
  (globalThis as { OffscreenCanvas?: unknown }).OffscreenCanvas = undefined;
  try {
    const surface = createRenderSurface(320.2, 240.8, true);
    assert.equal(surface.backend, "canvas-2d");
    assert.equal(surface.canvas, fakeCanvas);
    assert.equal(fakeCanvas.width, 321);
    assert.equal(fakeCanvas.height, 241);
  } finally {
    (globalThis as { document?: unknown }).document = prevDoc;
    (globalThis as { OffscreenCanvas?: unknown }).OffscreenCanvas = prevOff;
  }
});
