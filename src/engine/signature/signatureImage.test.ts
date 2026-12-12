/**
 * The signature IMAGE — trimming, sizing, and the empty cases.
 *
 * ⚠ These are the parts that decide what a placed signature LOOKS like, and
 * every one of them was a way to place something the user could not use: an
 * invisible markup, a name three inches tall, a box of empty margin whose
 * handles do not touch the ink.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  SIGNATURE_MAX_WIDTH,
  SIGNATURE_PLACED_HEIGHT,
  placedSize,
  strokeBounds,
  strokesToPng,
  usableBox,
} from "./signatureImage.ts";

test("bounds hug every point across every stroke", () => {
  const b = strokeBounds([
    [{ x: 10, y: 20 }, { x: 30, y: 5 }],
    [{ x: 2, y: 40 }],
  ]);
  assert.deepEqual(b, { minX: 2, minY: 5, maxX: 30, maxY: 40 });
});

test("bounds of nothing is null — not an empty box at the origin", () => {
  assert.equal(strokeBounds([]), null);
  assert.equal(strokeBounds([[]]), null);
});

test("⚠ a single dot still yields a drawable box", () => {
  // A full stop or the dot of an i is a legitimate mark, and its bounds are
  // zero-sized. Refusing would discard a stroke the user made.
  const b = strokeBounds([[{ x: 5, y: 5 }]]);
  assert.ok(b);
  const box = usableBox(b, 1);
  assert.ok(box.w >= 1 && box.h >= 1);
});

test("⚠⚠ placement is HEIGHT-led, so a long name and a monogram match", () => {
  const long = placedSize(600, 100); // a wide signature
  const short = placedSize(90, 100); // a monogram
  assert.equal(long.height, SIGNATURE_PLACED_HEIGHT);
  assert.equal(short.height, SIGNATURE_PLACED_HEIGHT);
  assert.ok(long.width > short.width, "width follows the image's own ratio");
});

test("⚠ a near-flat scribble is CLAMPED rather than papering the sheet", () => {
  const flat = placedSize(20000, 10);
  assert.equal(flat.width, SIGNATURE_MAX_WIDTH);
});

test("⚠ a very tall, narrow mark does not come out hairline", () => {
  const tall = placedSize(1, 5000);
  assert.ok(tall.width >= 2);
});

test("a degenerate natural size still gives a placeable box", () => {
  const z = placedSize(0, 0);
  assert.ok(z.width > 0 && z.height > 0);
});

/** A canvas stub — enough for the trim arithmetic, no DOM needed. */
function fakeCanvas() {
  const calls: string[] = [];
  return {
    calls,
    make: (w: number, h: number) => ({
      width: w,
      height: h,
      getContext: () =>
        ({
          lineWidth: 0,
          lineCap: "",
          lineJoin: "",
          strokeStyle: "",
          beginPath: () => calls.push("begin"),
          moveTo: (x: number, y: number) => calls.push(`move ${x},${y}`),
          lineTo: (x: number, y: number) => calls.push(`line ${x},${y}`),
          stroke: () => calls.push("stroke"),
        }) as unknown as CanvasRenderingContext2D,
      toDataURL: () => "data:image/png;base64,STUB",
    }),
  };
}

test("nothing drawn produces NO image — an empty signature is not a signature", () => {
  const c = fakeCanvas();
  assert.equal(strokesToPng([], { makeCanvas: c.make }), null);
  assert.equal(strokesToPng([[]], { makeCanvas: c.make }), null);
});

test("⚠⚠ the canvas is TRIMMED to the ink, not to where the user drew", () => {
  // Drawn in the bottom-right of a big pad; the PNG must be the mark's size plus
  // padding, not the pad's. An untrimmed image places the signature small and
  // off-centre inside a much larger invisible box.
  const c = fakeCanvas();
  const png = strokesToPng([[{ x: 300, y: 200 }, { x: 340, y: 210 }]], {
    makeCanvas: c.make,
    lineWidth: 2,
    pad: 4,
  });
  assert.ok(png);
  assert.equal(png.w, 40 + 8, "width = ink span + pad both sides");
  assert.equal(png.h, 10 + 8);
});

test("…and the strokes are re-origined into that trimmed canvas", () => {
  const c = fakeCanvas();
  strokesToPng([[{ x: 300, y: 200 }, { x: 340, y: 210 }]], {
    makeCanvas: c.make,
    lineWidth: 2,
    pad: 4,
  });
  // 300 - (300-4) = 4 — the first point lands at the padding, not at 300.
  assert.ok(c.calls.includes("move 4,4"), `re-origined points expected, got ${c.calls.join(" | ")}`);
  assert.ok(c.calls.includes("line 44,14"));
});

test("⚠ a one-point stroke draws a zero-length line, so the dot appears", () => {
  const c = fakeCanvas();
  strokesToPng([[{ x: 10, y: 10 }]], { makeCanvas: c.make, lineWidth: 2, pad: 4 });
  const moves = c.calls.filter((s) => s.startsWith("move"));
  const lines = c.calls.filter((s) => s.startsWith("line"));
  assert.equal(moves.length, 1);
  assert.equal(lines.length, 1, "round caps only cap a segment that exists");
  assert.equal(moves[0].slice(5), lines[0].slice(5), "the segment is zero-length");
});
