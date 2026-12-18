import test from "node:test";
import assert from "node:assert/strict";
import { tokenize, operations, emit } from "./contentTokens.ts";
import { removeCoveredImages, type XObjectKind } from "./removeImages.ts";
import type { Rect } from "./removeText.ts";

const bytes = (s: string) => new TextEncoder().encode(s);
const text = (b: Uint8Array) => new TextDecoder().decode(b);

function run(stream: string, rects: Rect[], kinds: Record<string, XObjectKind> = { Im0: "image", Im1: "image", Fm0: "form" }) {
  const src = bytes(stream);
  return removeCoveredImages(src, operations(tokenize(src)), rects, (n) => kinds[n] ?? "unknown");
}
const okOf = <T extends { ok: boolean }>(r: T) => {
  assert.equal(r.ok, true, `refused: ${(r as { reason?: string }).reason}`);
  return r as Extract<T, { ok: true }>;
};

/* An image placed at (100,100) and 50pt square: the unit square scaled and moved. */
const IMG = "q 50 0 0 50 100 100 cm /Im0 Do Q";

test("an image nowhere near a mark is returned BYTE-IDENTICAL", () => {
  const r = okOf(run(IMG, [{ x0: 0, y0: 0, x1: 10, y1: 10 }]));
  assert.equal(r.imagesDropped, 0);
  assert.deepEqual([...r.bytes], [...bytes(IMG)]);
});

test("⚠⚠ an image under a mark is DROPPED — the Do leaves the byte stream", () => {
  const r = okOf(run(IMG, [{ x0: 110, y0: 110, x1: 120, y1: 120 }]));
  assert.equal(r.imagesDropped, 1);
  const out = text(r.bytes);
  assert.ok(!out.includes("/Im0 Do"), `the image must not still be drawn: ${out}`);
  /* ⚠ The graphics state around it is left alone — rule 3. */
  assert.ok(out.includes("50 0 0 50 100 100 cm"), "the placement matrix is not this feature's to rewrite");
  assert.ok(out.includes("q") && out.includes("Q"), "the q/Q pair must stay balanced");
});

test("⚠⚠ the mark is tested against the PLACEMENT, not the image's own pixel size", () => {
  /*
   * ⚠ An image is drawn into the UNIT SQUARE; the CTM alone decides where it
   * lands. A mark at the ORIGIN — where an unplaced unit square would sit —
   * must not match an image placed at (100,100).
   */
  const r = okOf(run(IMG, [{ x0: 0, y0: 0, x1: 2, y1: 2 }]));
  assert.equal(r.imagesDropped, 0, "a mark at the origin must not catch an image placed at 100,100");
  const hit = okOf(run(IMG, [{ x0: 120, y0: 120, x1: 130, y1: 130 }]));
  assert.equal(hit.imagesDropped, 1, "a mark inside the placement must catch it");
});

test("⚠⚠ a mark entirely INSIDE an image still catches it — ink is not on the outline", () => {
  /* The mark is well within the 50pt square and crosses none of its edges. */
  const r = okOf(run(IMG, [{ x0: 120, y0: 120, x1: 125, y1: 125 }]));
  assert.equal(r.imagesDropped, 1, "an edge-only test would miss a mark dropped in the middle of a photo");
});

test("⚠ an image entirely inside a mark is caught too", () => {
  const r = okOf(run(IMG, [{ x0: 0, y0: 0, x1: 500, y1: 500 }]));
  assert.equal(r.imagesDropped, 1);
});

test("⚠ a ROTATED placement is handled — the quad is not axis-aligned", () => {
  /* 90-degree rotation: the unit square maps to x -50..0, y 100..150. */
  const stream = "q 0 50 -50 0 100 100 cm /Im0 Do Q";
  const hit = okOf(run(stream, [{ x0: 60, y0: 120, x1: 70, y1: 130 }]));
  assert.equal(hit.imagesDropped, 1, "the rotated placement covers x 50..100");
  const miss = okOf(run(stream, [{ x0: 120, y0: 120, x1: 130, y1: 130 }]));
  assert.equal(miss.imagesDropped, 0, "…and does NOT cover x 120, which an axis-aligned guess would include");
});

test("⚠⚠ a FORM XObject under a mark REFUSES — it is not descended into", () => {
  const stream = "q 50 0 0 50 100 100 cm /Fm0 Do Q";
  const r = run(stream, [{ x0: 110, y0: 110, x1: 120, y1: 120 }]);
  assert.equal(r.ok, false, "keeping a form leaks its contents and dropping it can erase the page — neither may be chosen silently");
  assert.match((r as { reason: string }).reason, /form XObject/);
  assert.match((r as { reason: string }).reason, /cannot be redacted/);
});

test("⚠ a form NOT under a mark is fine — the refusal is about coverage, not presence", () => {
  const stream = "q 50 0 0 50 100 100 cm /Fm0 Do Q";
  const r = okOf(run(stream, [{ x0: 0, y0: 0, x1: 5, y1: 5 }]));
  assert.deepEqual([...r.bytes], [...bytes(stream)]);
});

test("⚠ an XObject of unknown kind under a mark refuses rather than guessing", () => {
  const stream = "q 50 0 0 50 100 100 cm /Mystery Do Q";
  const r = run(stream, [{ x0: 110, y0: 110, x1: 120, y1: 120 }]);
  assert.equal(r.ok, false);
  assert.match((r as { reason: string }).reason, /unrecognised kind/);
});

test("⚠ q/Q nesting restores the matrix, so a later image is judged in its own space", () => {
  /* Im0 is placed at 100,100; after Q the CTM is identity again, so Im1 sits in
     the unit square at the origin and a mark at 110 must not catch it. */
  const stream = "q 50 0 0 50 100 100 cm /Im0 Do Q /Im1 Do";
  const r = okOf(run(stream, [{ x0: 110, y0: 110, x1: 120, y1: 120 }]));
  assert.equal(r.imagesDropped, 1, "only the placed image is covered");
  assert.ok(text(r.bytes).includes("/Im1 Do"), "the unplaced one must survive");
});

test("⚠⚠ a mark touching nothing changes nothing, on a page full of images", () => {
  const stream = "q 50 0 0 50 0 0 cm /Im0 Do Q q 50 0 0 50 200 200 cm /Im1 Do Q";
  const r = okOf(run(stream, [{ x0: 500, y0: 500, x1: 600, y1: 600 }]));
  assert.equal(r.imagesDropped, 0);
  assert.deepEqual([...r.bytes], [...bytes(stream)]);
});

test("the emitted stream is still tokenizable, and round-trips", () => {
  const r = okOf(run(IMG, [{ x0: 110, y0: 110, x1: 120, y1: 120 }]));
  const toks = tokenize(r.bytes);
  assert.deepEqual([...emit(toks, r.bytes)], [...r.bytes]);
});

test("inline images (BI…EI) covered by a mark are stripped while uncovered ones survive", () => {
  const coveredStream = "q 50 0 0 50 100 100 cm BI\n/CS/G\n/W 2\n/H 1\n/BPC 8\nID \x01\x02\nEI Q";
  const rCov = okOf(run(coveredStream, [{ x0: 110, y0: 110, x1: 120, y1: 120 }]));
  assert.equal(rCov.inlineImagesRemoved, 1);
  assert.equal(rCov.imagesDropped, 1);
  assert.ok(!text(rCov.bytes).includes("BI"), "covered inline image must be removed");
  assert.ok(text(rCov.bytes).includes("Q"), "balanced graphics state operator remains");

  const rMiss = okOf(run(coveredStream, [{ x0: 0, y0: 0, x1: 10, y1: 10 }]));
  assert.equal(rMiss.imagesDropped, 0);
  assert.deepEqual([...rMiss.bytes], [...bytes(coveredStream)]);
});
