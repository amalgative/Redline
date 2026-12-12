import { test } from "node:test";
import assert from "node:assert/strict";
import { closedSubpathBounds } from "./apPath.ts";

/**
 * Reading the frame geometry back out of an appearance stream.
 *
 * The case that matters is the one at the bottom: the REAL appearance of the
 * page-1 triangle callout in `BB_test.pdf`, byte for byte. Every other
 * test here exists to pin down one rule that case depends on — that an open
 * subpath (the leader) is excluded, that a fill closes what it fills, and that
 * a curve is bounded by the curve rather than by its control points.
 */

const enc = (s: string) => new TextEncoder().encode(s);
const near = (a: number, b: number, msg: string) =>
  assert.ok(Math.abs(a - b) < 0.001, `${msg}: ${a} ≉ ${b}`);

test("a closed triangle reports its three vertices", () => {
  const b = closedSubpathBounds(enc("10 20 m 30 60 l 50 20 l h S"));
  assert.deepEqual(b, { x0: 10, y0: 20, x1: 50, y1: 60 });
});

test("an OPEN subpath contributes nothing — that is how a leader is excluded", () => {
  assert.equal(closedSubpathBounds(enc("0 0 m 100 100 l 200 0 l S")), null);
});

test("a leader and a frame in one stream yields only the frame", () => {
  // The shape of every Revu callout appearance: leader stroked open, frame closed.
  const b = closedSubpathBounds(
    enc("5 50 m 40 50 l 20 80 l S  100 100 m 60 20 l 140 20 l h S"),
  );
  assert.deepEqual(b, { x0: 60, y0: 20, x1: 140, y1: 100 });
});

test("`re` is a closed subpath in one operator", () => {
  assert.deepEqual(closedSubpathBounds(enc("10 10 40 30 re S")), {
    x0: 10, y0: 10, x1: 50, y1: 40,
  });
});

test("a fill closes EVERY subpath, not just the last one", () => {
  // Regression: collapsing the path into one running subpath dropped the first
  // half of any two-part frame.
  const b = closedSubpathBounds(enc("0 0 m 10 0 l 10 10 l  90 90 m 100 90 l 100 100 l f"));
  assert.deepEqual(b, { x0: 0, y0: 0, x1: 100, y1: 100 });
});

test("`s` closes the subpath it strokes", () => {
  assert.deepEqual(closedSubpathBounds(enc("0 0 m 20 0 l 10 15 l s")), {
    x0: 0, y0: 0, x1: 20, y1: 15,
  });
});

test("`cm` transforms the path, and `Q` puts it back", () => {
  // Scaled ×2 then translated: the inner square must report device coords.
  const b = closedSubpathBounds(enc("q 2 0 0 2 5 5 cm 0 0 10 10 re S Q"));
  assert.deepEqual(b, { x0: 5, y0: 5, x1: 25, y1: 25 });

  // After Q the transform is gone again.
  const b2 = closedSubpathBounds(enc("q 2 0 0 2 5 5 cm 0 0 1 1 re S Q 0 0 10 10 re S"));
  assert.equal(b2!.x1, 10);
});

test("a curve is bounded by the curve, not by its control points", () => {
  // Control points at y=100, but a cubic only reaches 3/4 of the way there.
  const b = closedSubpathBounds(enc("0 0 m 0 100 100 100 100 0 c h S"));
  near(b!.y1, 75, "peak of the cubic");
  assert.equal(b!.x0, 0);
  assert.equal(b!.x1, 100);
});

test("text is not geometry — a caption containing operators draws nothing", () => {
  // The literal string holds what would otherwise scan as a whole triangle.
  assert.equal(
    closedSubpathBounds(enc("BT /Helv 12 Tf (0 0 m 50 50 l 99 0 l h f) Tj ET")),
    null,
  );
});

test("an escaped paren inside a string does not end it early", () => {
  assert.equal(closedSubpathBounds(enc("BT (a\\) 0 0 m 9 9 l h f) Tj ET")), null);
});

test("the page-1 triangle callout of BB_test.pdf", () => {
  // The real appearance stream of annotation /NM CFKR… (Subj "Cloud+",
  // /Shape /Triangle), copied verbatim. /Rect on that annotation is
  // [205.0657 339.5376 323.7895 418.6305] — wider than this on the left,
  // because it also has to enclose the leader. The frame is only the triangle.
  const ap =
    "q 1 0 0 1 0 0 cm 1 1 1 rg 1 0 0 RG " +
    "1 w 253.477 368.9647 m 241.6489 368.9647 l 210.5657 397.1685 l S " +
    "1 w 278.9761 413.1305 m 239.6626 345.0376 l 318.2895 345.0376 l h S " +
    "BT 0 0 0 rg /Helv 12 Tf 1 0 0 1 275.64 364.7287 Tm (#) Tj ET Q";
  const b = closedSubpathBounds(enc(ap));
  assert.ok(b, "the triangle must be found");
  near(b!.x0, 239.6626, "left");
  near(b!.y0, 345.0376, "bottom");
  near(b!.x1, 318.2895, "right");
  near(b!.y1, 413.1305, "top");

  // The leader reaches x=210.57. Including it would have widened the frame by
  // 29pt and put the triangle's apex off-centre.
  assert.ok(b!.x0 > 239, "the leader must not be part of the frame");
});
