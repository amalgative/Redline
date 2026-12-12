/**
 * What a redaction mark is, and what a search hit becomes.
 *
 * ⚠⚠ Two of these assertions are about DESTRUCTION, not appearance. Apply
 * deletes what a mark covers, so a box that is too tall or too wide takes text
 * nobody asked to redact — which is the defect `covers()` was written for,
 * arriving from the other end.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  HIT_PAD_FRACTION,
  REDACTION_FILL,
  REDACTION_STROKE,
  REDACTION_SUBJECT,
  REDACTION_TYPE,
  boxFromHitRect,
  redactionFields,
} from "./redactionMark.ts";

test("a redaction mark is black-filled, red-stroked and opaque", () => {
  const f = redactionFields({ page: 0, x: 1, y: 2, width: 3, height: 4 });
  assert.equal(f.type, REDACTION_TYPE);
  assert.equal(f.subject, REDACTION_SUBJECT);
  assert.equal(f.fillColor, REDACTION_FILL);
  assert.equal(f.strokeColor, REDACTION_STROKE);
  assert.equal(f.fillOpacity, 1, "a translucent redaction shows the text it claims to cover");
});

test("⚠⚠ the two values the drawing gestures hard-code are the ones exported here", () => {
  // `tools.ts`'s drag path and `Viewport.tsx`'s text path each write these
  // literals, with a comment saying they must not drift. Search-and-Redact is
  // the third path; if someone changes one, this is what notices.
  assert.equal(REDACTION_FILL, "#000000");
  assert.equal(REDACTION_STROKE, "#ff3b30");
});

test("the box carries the hit's own page", () => {
  const b = boxFromHitRect(4, { minX: 10, minY: 20, maxX: 60, maxY: 32 });
  assert.equal(b?.page, 4, "a hit on page 5 marked on page 1 redacts the wrong sheet");
});

test("⚠⚠ padding is VERTICAL ONLY — widening would eat the neighbouring words", () => {
  const rect = { minX: 100, minY: 200, maxX: 160, maxY: 212 };
  const b = boxFromHitRect(0, rect);
  assert.ok(b);
  assert.equal(b.x, rect.minX, "the left edge must not move");
  assert.equal(b.width, rect.maxX - rect.minX, "the width must not grow");
});

test("⚠ padding covers the ascenders and descenders, proportionally", () => {
  const b = boxFromHitRect(0, { minX: 0, minY: 100, maxX: 50, maxY: 112 });
  assert.ok(b);
  const pad = 12 * HIT_PAD_FRACTION;
  assert.equal(b.y, 100 - pad);
  assert.equal(b.height, 12 + pad * 2);
});

test("…and being a FRACTION, it holds at any font size", () => {
  const small = boxFromHitRect(0, { minX: 0, minY: 0, maxX: 10, maxY: 6 });
  const large = boxFromHitRect(0, { minX: 0, minY: 0, maxX: 100, maxY: 60 });
  assert.ok(small && large);
  assert.equal(small.height / 6, large.height / 60, "a fixed pad would swamp small text");
});

test("⚠ a degenerate rect is DROPPED, not marked", () => {
  // A zero-height "redaction" covers nothing, and Apply would report work it
  // did not do — a count that says 3 removed when 2 were.
  assert.equal(boxFromHitRect(0, { minX: 0, minY: 0, maxX: 10, maxY: 0 }), null);
  assert.equal(boxFromHitRect(0, { minX: 5, minY: 0, maxX: 5, maxY: 10 }), null);
  assert.equal(boxFromHitRect(0, { minX: 10, minY: 0, maxX: 0, maxY: 10 }), null, "inverted");
});

test("the padded box still contains the original rect", () => {
  const rect = { minX: 10, minY: 20, maxX: 60, maxY: 32 };
  const b = boxFromHitRect(0, rect);
  assert.ok(b);
  assert.ok(b.y <= rect.minY && b.y + b.height >= rect.maxY, "the match must be covered");
  assert.ok(b.x <= rect.minX && b.x + b.width >= rect.maxX);
});
