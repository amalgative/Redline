import test from "node:test";
import assert from "node:assert/strict";
import { tokenize, operations, emit } from "./contentTokens.ts";
import { removeCoveredPaths } from "./removePaths.ts";
import type { Rect } from "./removeText.ts";

const bytes = (s: string) => new TextEncoder().encode(s);
const text = (b: Uint8Array) => new TextDecoder().decode(b);

function run(stream: string, rects: Rect[]) {
  const src = bytes(stream);
  return removeCoveredPaths(src, operations(tokenize(src)), rects);
}
const okOf = <T extends { ok: boolean }>(r: T) => {
  assert.equal(r.ok, true, `refused: ${(r as { reason?: string }).reason}`);
  return r as Extract<T, { ok: true }>;
};

/** Every `x y m|l` pair in an emitted stream, as numbers. */
function points(out: string): [number, number][] {
  return [...out.matchAll(/(-?[\d.]+)\s+(-?[\d.]+)\s+[ml]\b/g)].map((m) => [Number(m[1]), Number(m[2])]);
}

/* A horizontal line from (0,100) to (100,100). */
const LINE = "1 w 0 100 m 100 100 l S";

test("a path nowhere near a mark is returned BYTE-IDENTICAL", () => {
  const src = bytes(LINE);
  const r = okOf(run(LINE, [{ x0: 0, y0: 0, x1: 10, y1: 10 }]));
  assert.equal(r.segmentsClipped, 0);
  assert.equal(r.subpathsDropped, 0);
  assert.deepEqual([...r.bytes], [...src], "an untouched path must come back unchanged, to the byte");
});

test("⚠⚠ a line crossing a mark is CLIPPED, not dropped — both ends survive", () => {
  /* Mark covers x 40..60. The line should become 0..40 and 60..100. */
  const r = okOf(run(LINE, [{ x0: 40, y0: 90, x1: 60, y1: 110 }]));
  assert.equal(r.subpathsDropped, 0, "a straight stroked line must never be dropped whole");
  assert.equal(r.segmentsClipped, 1);
  const pts = points(text(r.bytes));
  assert.deepEqual(pts, [[0, 100], [40, 100], [60, 100], [100, 100]], `expected two surviving pieces, got ${JSON.stringify(pts)}`);
});

test("⚠⚠ NO ink is left inside the mark — the geometry leaves the byte stream", () => {
  const r = okOf(run(LINE, [{ x0: 40, y0: 90, x1: 60, y1: 110 }]));
  const out = text(r.bytes);
  /* Nothing that draws may have an x strictly between 40 and 60. */
  for (const [x] of points(out)) {
    assert.ok(x <= 40 || x >= 60, `a coordinate at x=${x} is inside the mark — the ink was hidden, not removed`);
  }
  assert.ok(!out.includes(" W ") && !out.includes(" W* "), "a redaction must not be implemented as a PDF clipping path — that hides, it does not remove");
});

test("a line entirely under a mark leaves nothing behind", () => {
  const r = okOf(run(LINE, [{ x0: -10, y0: 90, x1: 110, y1: 110 }]));
  assert.equal(points(text(r.bytes)).length, 0, "no segment should survive");
  assert.ok(!text(r.bytes).includes(" S"), "with no path left there is nothing to stroke");
});

test("⚠ only the end of a line is taken when the mark covers only that end", () => {
  const r = okOf(run(LINE, [{ x0: 80, y0: 90, x1: 200, y1: 110 }]));
  assert.deepEqual(points(text(r.bytes)), [[0, 100], [80, 100]], "the free end must keep its original coordinate");
});

test("⚠⚠ a stroked CURVE meeting a mark is subdivided & clipped without dropping the whole path", () => {
  const stream = "0 0 m 50 50 100 50 100 100 c S";
  const mark = { x0: 40, y0: 40, x1: 60, y1: 60 };
  const r = okOf(run(stream, [mark]));
  const out = text(r.bytes);
  assert.equal(r.subpathsDropped, 0);
  assert.ok(r.segmentsClipped >= 1);
  const pts = points(out);
  assert.ok(pts.length >= 2, `surviving exterior curve segments expected, got ${out}`);
  for (const [x, y] of pts) {
    assert.ok(!(x > mark.x0 && x < mark.x1 && y > mark.y0 && y < mark.y1), `point (${x},${y}) sits inside mark`);
  }
  assert.ok(!out.includes(" W ") && !out.includes(" W* "));
});

test("⚠ a cubic Bézier whose chord misses the mark but whose bulge enters it is detected and clipped", () => {
  /* Chord is y=0 (misses y=65..90), but curve apex at t=0.5 reaches y=75 inside the mark. */
  const stream = "0 0 m 0 100 100 100 100 0 c S";
  const mark = { x0: 40, y0: 65, x1: 60, y1: 90 };
  const r = okOf(run(stream, [mark]));
  const out = text(r.bytes);
  assert.equal(r.subpathsDropped, 0);
  assert.ok(r.segmentsClipped >= 1, "curve bulge entering mark must trigger clipping");
  const pts = points(out);
  assert.ok(pts.length >= 2);
  for (const [x, y] of pts) {
    assert.ok(!(x > mark.x0 && x < mark.x1 && y > mark.y0 && y < mark.y1), `point (${x},${y}) sits inside mark`);
  }
});

test("⚠⚠ a partially covered filled rectangle splits into exterior `re` strips while non-rect fills drop whole", () => {
  const partial = okOf(run("10 10 100 100 re f", [{ x0: 50, y0: 50, x1: 60, y1: 60 }]));
  assert.equal(partial.subpathsDropped, 0);
  assert.equal(partial.segmentsClipped, 1);
  const partialOut = text(partial.bytes);
  assert.ok(partialOut.includes(" re"), `expected surviving exterior re strips, got ${partialOut}`);
  const reMatches = [...partialOut.matchAll(/(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)\s+re\b/g)];
  assert.equal(reMatches.length, 4, `expected 4 exterior strips around central hole, got ${partialOut}`);
  for (const m of reMatches) {
    const [rx, ry, rw, rh] = [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4])];
    const xOverlap = Math.min(rx + rw, 60) - Math.max(rx, 50);
    const yOverlap = Math.min(ry + rh, 60) - Math.max(ry, 50);
    assert.ok(xOverlap <= 1e-6 || yOverlap <= 1e-6, `strip (${rx},${ry},${rw},${rh}) still overlaps mark`);
  }

  const whole = okOf(run("10 10 30 30 re f", [{ x0: 0, y0: 0, x1: 50, y1: 50 }]));
  assert.equal(whole.subpathsDropped, 1);
  assert.equal(points(text(whole.bytes)).length, 0);

  const tri = okOf(run("0 0 m 100 0 l 50 100 l f", [{ x0: 40, y0: 20, x1: 60, y1: 40 }]));
  assert.equal(tri.subpathsDropped, 1);
  assert.equal(points(text(tri.bytes)).length, 0);
});

test("⚠ an untouched curved sibling subpath keeps its original `c` tokens verbatim", () => {
  const stream = "0 100 m 100 100 l 0 0 m 10 20 30 20 40 0 c S";
  const r = okOf(run(stream, [{ x0: 40, y0: 90, x1: 60, y1: 110 }]));
  const out = text(r.bytes);
  assert.ok(out.includes("10 20 30 20 40 0 c"), `untouched curved sibling should keep original cubic operator, got:\n${out}`);
});

test("⚠⚠ a CLIPPING path is never touched — altering it changes what everything after is clipped to", () => {
  const stream = "q 0 0 200 200 re W n 0 100 m 100 100 l S Q";
  const src = bytes(stream);
  const r = okOf(run(stream, [{ x0: 40, y0: 90, x1: 60, y1: 110 }]));
  const out = text(r.bytes);
  assert.ok(out.includes("0 0 200 200 re"), `the clip rectangle must survive verbatim: ${out}`);
  assert.ok(out.includes("W n"), "the clip operators must survive");
  /* The stroked line THROUGH the same mark is still clipped, so this is not
     just "nothing happened". */
  assert.equal(r.segmentsClipped, 1);
  assert.notDeepEqual([...r.bytes], [...src], "the drawn line should still have been clipped");
});

test("⚠⚠ a path that is BOTH painted AND used as a clip is left alone", () => {
  /*
   * ⚠⚠ **THIS IS WHAT MAKES `isClip` LOAD-BEARING, AND THE `W n` TEST ABOVE
   * DOES NOT.** There the path survives because `n` paints nothing, so deleting
   * the `isClip` flag entirely leaves that test green — proved by mutation. A
   * `W` followed by a PAINTING operator is legal: the path is stroked and also
   * becomes the clip for everything after it. Rewriting it to remove ink would
   * silently change what the rest of the page is clipped to.
   *
   * Two marks, so this cannot pass by doing nothing: one crosses the clip
   * rectangle's top edge, the other crosses an ordinary line.
   */
  const stream = "q 0 0 200 200 re W S 0 100 m 100 100 l S Q";
  const r = okOf(run(stream, [
    { x0: 90, y0: 190, x1: 110, y1: 210 },
    { x0: 40, y0: 90, x1: 60, y1: 110 },
  ]));
  const out = text(r.bytes);
  assert.ok(out.includes("0 0 200 200 re"), `the clip rectangle must survive verbatim: ${out}`);
  assert.ok(out.includes("W S"), "the clip and its paint operator must survive together");
  /* The CONTROL: the ordinary line through the second mark really was clipped,
     so a pass here is not "the function did nothing". */
  assert.equal(r.segmentsClipped, 1, "the non-clip line must still have been clipped");
  assert.ok(out.includes("40 100 l"), `the ordinary line should stop at the mark: ${out}`);
});

test("⚠ `n` paints nothing, so its path is left alone", () => {
  const stream = "0 100 m 100 100 l n";
  const src = bytes(stream);
  const r = okOf(run(stream, [{ x0: 40, y0: 90, x1: 60, y1: 110 }]));
  assert.deepEqual([...r.bytes], [...src], "a path that paints nothing has no ink to remove");
});

test("⚠⚠ the mark is in PAGE space — a `cm` must be applied before testing", () => {
  /*
   * The line is drawn at y=100 in local space under a 100pt upward translation,
   * so it is at y=200 on the page. A mark at y≈200 must catch it, and a mark at
   * y≈100 must not. ⚠ Ignoring the CTM inverts both answers.
   */
  const stream = "q 1 0 0 1 0 100 cm 0 100 m 100 100 l S Q";
  const hit = okOf(run(stream, [{ x0: 40, y0: 190, x1: 60, y1: 210 }]));
  assert.equal(hit.segmentsClipped, 1, "a mark at the line's PAGE position must clip it");

  const miss = okOf(run(stream, [{ x0: 40, y0: 90, x1: 60, y1: 110 }]));
  assert.equal(miss.segmentsClipped, 0, "a mark at the line's LOCAL position must not — that space is 100pt lower on the page");
  assert.deepEqual([...miss.bytes], [...bytes(stream)]);
});

test("⚠⚠ clipped coordinates are written back in LOCAL space, not page space", () => {
  /* Under the same +100 translation, the surviving endpoints must still read
     as y=100 — writing 200 would move the line up the page by 100pt. */
  const stream = "q 1 0 0 1 0 100 cm 0 100 m 100 100 l S Q";
  const r = okOf(run(stream, [{ x0: 40, y0: 190, x1: 60, y1: 210 }]));
  const ys = points(text(r.bytes)).map(([, y]) => y);
  assert.deepEqual(ys, [100, 100, 100, 100], `coordinates must be inverse-transformed back, got ${JSON.stringify(ys)}`);
  const xs = points(text(r.bytes)).map(([x]) => x);
  assert.deepEqual(xs, [0, 40, 60, 100]);
});

test("⚠ a SCALING cm is inverted correctly too", () => {
  /* 2x scale: local x 0..50 is page x 0..100. A mark at page 40..60 is local
     20..30. */
  const stream = "q 2 0 0 2 0 0 cm 0 50 m 50 50 l S Q";
  const r = okOf(run(stream, [{ x0: 40, y0: 90, x1: 60, y1: 110 }]));
  assert.equal(r.segmentsClipped, 1);
  assert.deepEqual(points(text(r.bytes)), [[0, 50], [20, 50], [30, 50], [50, 50]]);
});

test("⚠ a rectangle's four edges are clipped individually", () => {
  const stream = "0 0 100 100 re S";
  const r = okOf(run(stream, [{ x0: 40, y0: -10, x1: 60, y1: 10 }]));
  assert.equal(r.subpathsDropped, 0, "a STROKED rectangle is clippable — only a filled one is not");
  assert.ok(r.segmentsClipped >= 1);
  for (const [x, y] of points(text(r.bytes))) {
    assert.ok(!(x > 40 && x < 60 && y > -10 && y < 10), `(${x},${y}) is inside the mark`);
  }
});

test("⚠⚠ a mark touching nothing changes nothing, on a page full of paths", () => {
  /* The control: were removal unconditional, every test above still passes. */
  const stream = "0 0 m 10 10 l S 20 20 m 30 30 l S 0 0 50 50 re f";
  const src = bytes(stream);
  const r = okOf(run(stream, [{ x0: 500, y0: 500, x1: 600, y1: 600 }]));
  assert.equal(r.segmentsClipped, 0);
  assert.equal(r.subpathsDropped, 0);
  assert.deepEqual([...r.bytes], [...src]);
});

test("⚠ a subpath that misses the mark survives while its neighbour is clipped", () => {
  const stream = "0 100 m 100 100 l 0 0 m 100 0 l S";
  const r = okOf(run(stream, [{ x0: 40, y0: 90, x1: 60, y1: 110 }]));
  const pts = points(text(r.bytes));
  assert.ok(pts.some(([x, y]) => x === 0 && y === 0), "the untouched subpath must still be there");
  assert.ok(pts.some(([x, y]) => x === 100 && y === 0), "…including its far end");
  for (const [x, y] of pts) assert.ok(!(x > 40 && x < 60 && y > 90 && y < 110), `(${x},${y}) is inside the mark`);
});

test("the emitted stream is still tokenizable, and round-trips", () => {
  const r = okOf(run(LINE, [{ x0: 40, y0: 90, x1: 60, y1: 110 }]));
  const toks = tokenize(r.bytes);
  assert.deepEqual([...emit(toks, r.bytes)], [...r.bytes], "a rewritten stream must satisfy the tokenizer's own round trip");
});
