import { test } from "node:test";
import assert from "node:assert/strict";
import { scaleMarkupsAbout } from "./transform.ts";
import { groupBounds } from "./align.ts";
import { markupBounds, type Markup } from "./markup.ts";

/**
 * Resizing a GROUP — what a Revu tool-chest stamp does when you drag its handle.
 *
 * The failure this guards against is subtle: scaling each member about its own
 * centre leaves every part the right size but in the wrong place, so the stamp
 * quietly comes apart instead of growing.
 */

const rect = (id: string, x: number, y: number, w: number, h: number): Markup =>
  ({
    id, page: 0, layerId: null, type: "rectangle", x, y, width: w, height: h,
    strokeColor: "#f00", strokeWidth: 1, strokeOpacity: 1, fillColor: null,
    fillOpacity: 1, lineStyle: "solid", author: "", createdAt: 0, subject: "",
    groupId: "g1",
  }) as Markup;

const count = (id: string, x: number, y: number): Markup =>
  ({
    id, page: 0, layerId: null, type: "count", x, y,
    strokeColor: "#f00", strokeWidth: 1, strokeOpacity: 1, fillColor: null,
    fillOpacity: 1, lineStyle: "solid", author: "", createdAt: 0, subject: "",
    groupId: "g1",
  }) as Markup;

test("group bounds are the union of the members", () => {
  const b = groupBounds([rect("a", 10, 10, 20, 20), rect("b", 50, 40, 10, 10)]);
  assert.deepEqual(b, { minX: 10, minY: 10, maxX: 60, maxY: 50 });
});

test("doubling a group doubles its bounds", () => {
  const ms = [rect("a", 0, 0, 10, 10), rect("b", 20, 0, 10, 10)];
  const out = scaleMarkupsAbout(ms, { x: 0, y: 0 }, 2, 2);
  assert.deepEqual(groupBounds(out), { minX: 0, minY: 0, maxX: 60, maxY: 20 });
});

test("members keep their relative positions — the stamp doesn't come apart", () => {
  // The gap between the two parts must scale with everything else.
  const ms = [rect("a", 0, 0, 10, 10), rect("b", 20, 0, 10, 10)];
  const out = scaleMarkupsAbout(ms, { x: 0, y: 0 }, 2, 2);
  const a = markupBounds(out[0]);
  const b = markupBounds(out[1]);
  assert.deepEqual([a.minX, a.maxX], [0, 20], "first part doubled in place");
  assert.deepEqual([b.minX, b.maxX], [40, 60], "second part moved out AND doubled");
  assert.equal(b.minX - a.maxX, 20, "the 10pt gap doubled to 20");
});

test("the anchor point does not move", () => {
  // Dragging the SE grip keeps the NW corner pinned.
  const ms = [rect("a", 10, 10, 20, 20), rect("b", 40, 30, 10, 10)];
  const origin = { x: 10, y: 10 };
  const out = scaleMarkupsAbout(ms, origin, 3, 3);
  const b = groupBounds(out)!;
  assert.deepEqual([b.minX, b.minY], [10, 10], "the dragged-from corner is fixed");
});

test("scaling one axis leaves the other alone", () => {
  const ms = [rect("a", 0, 0, 10, 10)];
  const out = scaleMarkupsAbout(ms, { x: 0, y: 0 }, 3, 1);
  const b = markupBounds(out[0]);
  assert.deepEqual([b.maxX - b.minX, b.maxY - b.minY], [30, 10]);
});

test("a marker keeps its size but still travels with the group", () => {
  // A count dot has no meaningful extent; scaling it would be a lie. It must
  // still move, or it would fall out of the stamp it belongs to.
  const ms = [rect("a", 0, 0, 10, 10), count("dot", 20, 20)];
  const out = scaleMarkupsAbout(ms, { x: 0, y: 0 }, 2, 2);
  const before = markupBounds(ms[1]);
  const after = markupBounds(out[1]);
  assert.equal(after.maxX - after.minX, before.maxX - before.minX, "same size");
  assert.deepEqual(
    [(after.minX + after.maxX) / 2, (after.minY + after.maxY) / 2],
    [40, 40],
    "centre moved to twice its offset from the origin",
  );
});

test("a scale of 1 is a no-op", () => {
  const ms = [rect("a", 3, 4, 5, 6)];
  const out = scaleMarkupsAbout(ms, { x: 0, y: 0 }, 1, 1);
  assert.deepEqual(markupBounds(out[0]), markupBounds(ms[0]));
});

test("a non-finite scale is refused rather than producing NaN geometry", () => {
  const ms = [rect("a", 0, 0, 10, 10)];
  const out = scaleMarkupsAbout(ms, { x: 0, y: 0 }, Number.NaN, 2);
  assert.deepEqual(markupBounds(out[0]), markupBounds(ms[0]), "unchanged, not corrupted");
});
