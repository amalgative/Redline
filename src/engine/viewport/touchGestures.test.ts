import assert from "node:assert/strict";
import { test } from "node:test";
import {
  computePinchStep,
  detectDoubleTap,
  isLikelyPalm,
  nextFieldDockPosition,
  recordMultiTouchMove,
  recordMultiTouchStart,
  resolveMultiFingerTap,
  shouldTreatTouchAsPan,
  trackPointerDown,
  trackPointerMove,
  trackPointerUp,
  type ActivePointer,
  type MultiTouchSession,
} from "./touchGestures";

test("pointer map tracks down, move, up, and cancel cleanup cleanly", () => {
  const map = new Map<number, ActivePointer>();
  trackPointerDown(map, { id: 1, x: 100, y: 100, pointerType: "touch" });
  trackPointerDown(map, { id: 2, x: 200, y: 100, pointerType: "touch" });
  assert.equal(map.size, 2);

  const moved = trackPointerMove(map, 1, 120, 110);
  assert.equal(moved.prev?.x, 100);
  assert.equal(moved.next?.x, 120);

  assert.equal(trackPointerUp(map, 1), true);
  assert.equal(trackPointerUp(map, 1), false);
  assert.equal(map.size, 1);
  assert.equal(trackPointerUp(map, 2), true);
  assert.equal(map.size, 0);
});

test("computePinchStep calculates centroid delta and zoom scale ratio", () => {
  const step = computePinchStep(
    { x: 100, y: 100 },
    { x: 200, y: 100 },
    { x: 110, y: 120 },
    { x: 310, y: 120 },
  );
  assert.ok(step);
  assert.equal(step.scaleFactor, 2);
  assert.equal(step.midX, 210);
  assert.equal(step.midY, 120);
  assert.equal(step.dx, 60);
  assert.equal(step.dy, 20);

  // Degenerate zero-span pinch is ignored cleanly.
  assert.equal(
    computePinchStep({ x: 10, y: 10 }, { x: 11, y: 10 }, { x: 20, y: 10 }, { x: 21, y: 10 }),
    null,
  );
});

test("isLikelyPalm filters oversized touch contact areas without blocking stylus or mouse", () => {
  assert.equal(isLikelyPalm({ pointerType: "touch", width: 52, height: 48 }), true);
  assert.equal(isLikelyPalm({ pointerType: "touch", width: 18, height: 18 }), false);
  assert.equal(isLikelyPalm({ pointerType: "pen", width: 80, height: 80 }), false);
  assert.equal(isLikelyPalm({ pointerType: "mouse", width: 80, height: 80 }), false);
});

test("shouldTreatTouchAsPan routes single-finger touch to pan when stylus-only or recent pen", () => {
  assert.equal(
    shouldTreatTouchAsPan("touch", {
      stylusOnlyDraw: true,
      lastPenMs: 0,
      nowMs: 1000,
      activeTool: "pen",
    }),
    true,
  );
  assert.equal(
    shouldTreatTouchAsPan("pen", {
      stylusOnlyDraw: true,
      lastPenMs: 900,
      nowMs: 1000,
      activeTool: "pen",
    }),
    false,
  );
  assert.equal(
    shouldTreatTouchAsPan("touch", {
      stylusOnlyDraw: false,
      lastPenMs: 800,
      nowMs: 1000,
      activeTool: "cloud",
    }),
    true,
  );
  assert.equal(
    shouldTreatTouchAsPan("touch", {
      stylusOnlyDraw: false,
      lastPenMs: 200,
      nowMs: 1000,
      activeTool: "cloud",
    }),
    false,
  );
});

test("detectDoubleTap recognizes rapid second tap within distance threshold", () => {
  const first = { at: 1000, x: 240, y: 360 };
  assert.equal(detectDoubleTap(first, 1180, 248, 366), true);
  assert.equal(detectDoubleTap(first, 1600, 248, 366), false);
  assert.equal(detectDoubleTap(first, 1180, 310, 366), false);
  assert.equal(detectDoubleTap(null, 1180, 248, 366), false);
});

test("resolveMultiFingerTap maps 2-finger tap to undo and 3-finger tap to redo", () => {
  const makeSession = (): MultiTouchSession => ({
    maxFingers: 0,
    startedAt: 0,
    maxDriftPx: 0,
    origins: new Map(),
  });

  // 2-finger quick tap → undo
  const s2 = makeSession();
  recordMultiTouchStart(s2, 1, 100, 100, 1, 1000);
  recordMultiTouchStart(s2, 2, 160, 100, 2, 1015);
  recordMultiTouchMove(s2, 1, 104, 103);
  assert.equal(resolveMultiFingerTap(s2, 1180), "undo");
  assert.equal(s2.maxFingers, 0);
  assert.equal(s2.origins.size, 0);

  // 3-finger quick tap → redo
  const s3 = makeSession();
  recordMultiTouchStart(s3, 1, 100, 100, 1, 2000);
  recordMultiTouchStart(s3, 2, 150, 100, 2, 2010);
  recordMultiTouchStart(s3, 3, 200, 100, 3, 2020);
  assert.equal(resolveMultiFingerTap(s3, 2150), "redo");

  // Slow hold (> 260ms) → null
  const slow = makeSession();
  recordMultiTouchStart(slow, 1, 100, 100, 1, 3000);
  recordMultiTouchStart(slow, 2, 160, 100, 2, 3010);
  assert.equal(resolveMultiFingerTap(slow, 3300), null);

  // Dragged pinch (> 18px drift) → null
  const dragged = makeSession();
  recordMultiTouchStart(dragged, 1, 100, 100, 1, 4000);
  recordMultiTouchStart(dragged, 2, 160, 100, 2, 4010);
  recordMultiTouchMove(dragged, 2, 190, 100);
  assert.equal(resolveMultiFingerTap(dragged, 4120), null);
});

test("nextFieldDockPosition cycles bottom -> left -> right -> bottom", () => {
  assert.equal(nextFieldDockPosition("bottom"), "left");
  assert.equal(nextFieldDockPosition("left"), "right");
  assert.equal(nextFieldDockPosition("right"), "bottom");
});
