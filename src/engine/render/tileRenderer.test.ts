import assert from "node:assert/strict";
import { test } from "node:test";
import {
  MAX_TILE_DIM,
  MAX_TILE_PIXELS,
  clampRenderSurface,
  createRenderSurface,
  detectRenderCapabilities,
  getTileTelemetry,
  planVisibleTiles,
  recordTileRender,
  resetTileTelemetry,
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

test("clampRenderSurface keeps ARCH-E deep-zoom surfaces inside GPU ceilings", () => {
  // ARCH-E 48x36 in = 3456x2592 pt at 4x zoom => 13824x10368 px
  const fit = clampRenderSurface(3456 * 4, 2592 * 4);
  assert.equal(fit.clamped, true);
  assert.ok(fit.width <= MAX_TILE_DIM && fit.height <= MAX_TILE_DIM);
  assert.ok(fit.width * fit.height <= MAX_TILE_PIXELS);
  assert.ok(fit.scale < 1);

  const ok = clampRenderSurface(1024, 768);
  assert.equal(ok.clamped, false);
  assert.equal(ok.scale, 1);
  assert.equal(ok.width, 1024);
  assert.equal(ok.height, 768);
});

test("tile telemetry records renders, fallbacks, clamps, p95, peak bytes, and resets cleanly", () => {
  resetTileTelemetry();
  recordTileRender({ backend: "offscreen-2d", durationMs: 10, width: 1000, height: 1000 });
  recordTileRender({ backend: "canvas-2d", durationMs: 50, width: 2000, height: 1000, fallback: true, clamped: true });
  recordTileRender({ backend: "offscreen-2d", durationMs: 20, width: 500, height: 500, aborted: true });

  const snap = getTileTelemetry();
  assert.equal(snap.renders, 3);
  assert.equal(snap.offscreenHits, 2);
  assert.equal(snap.canvas2dFallbacks, 1);
  assert.equal(snap.clampedCount, 1);
  assert.equal(snap.aborts, 1);
  assert.equal(snap.peakBytes, 2000 * 1000 * 4);
  assert.ok(snap.avgMs > 25 && snap.avgMs < 28);
  assert.equal(snap.p95Ms, 50);

  resetTileTelemetry();
  assert.equal(getTileTelemetry().renders, 0);
  assert.equal(getTileTelemetry().peakBytes, 0);
});
