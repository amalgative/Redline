import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_PAGE_GAP, dominantPage, layoutPages, pageAtPoint, pageBox, rowOfPage, scrollToPage, spreadRows, visiblePages, type PageSize, layoutOneSheet } from "./pageLayout.ts";

/**
 * The page-stack layer, tested before any of `Viewport.tsx` moves.
 *
 * ⚠ The sizes below are the real ones from `tools/canvas-drive`: page 1 of the
 * owner's set is 612×792 and **page 2 is 792×612**. That mismatch is trap 2 in
 * that directory's README — assuming a uniform page scaled every length the
 * harness measured and read as a solver bug for an hour. A layout module tested
 * only on identical pages would be the same mistake with a longer fuse.
 */

const PORTRAIT: PageSize = { width: 612, height: 792 };
const LANDSCAPE: PageSize = { width: 792, height: 612 };
const SET = [PORTRAIT, LANDSCAPE, PORTRAIT];

/* ── single mode ──────────────────────────────────────────────────────────── */

test("⚠ single mode yields ONE box at the origin — the same shape, not a special case", () => {
  // The value of returning the same shape: callers get one code path. A mode
  // that answered differently would push branching back into all 46 sites that
  // read `pageIndexRef` today.
  const l = layoutPages(SET, { mode: "single", page: 1 });
  assert.equal(l.boxes.length, 1);
  assert.deepEqual(l.boxes[0], {
    page: 1,
    x: 0,
    y: 0,
    width: 792,
    height: 612,
    // ⚠ An unrotated page's presented and source dims are the same numbers, and
    // that is exactly why nothing caught them being conflated. Spelled out here
    // rather than left implicit so the next reader sees two facts, not one.
    rotate: 0,
    sourceWidth: 792,
    sourceHeight: 612,
  });
  assert.equal(l.width, 792);
  assert.equal(l.height, 612);
});

test("⚠ single mode clamps an out-of-range page rather than yielding nothing", () => {
  // A stale page index outlives a document swap — the app already carries one in
  // a ref. Returning an empty layout would blank the viewport; clamping shows
  // the last page, which is wrong but visible and recoverable.
  assert.equal(layoutPages(SET, { mode: "single", page: 99 }).boxes[0].page, 2);
  assert.equal(layoutPages(SET, { mode: "single", page: -3 }).boxes[0].page, 0);
  assert.equal(layoutPages(SET, { mode: "single", page: 1.7 }).boxes[0].page, 1);
});

test("⛔⛔ ONE sheet is numbered with its DOCUMENT page — not with its index in a list of one", () => {
  // Every release from 0.7.1 to 0.7.4: single-page view asked `layoutPages([size], { page: 6 })`,
  // the clamp above answered page 0, and page 7 was drawn with page 1's picture and markups.
  const l = layoutOneSheet(LANDSCAPE, 6);
  assert.equal(l.mode, "single");
  assert.equal(l.boxes.length, 1);
  assert.equal(l.boxes[0].page, 6, "the sheet on screen is page 7 of the document");
  assert.deepEqual(pageBox(l, 6), l.boxes[0], "asking for the page on screen finds its box");
  assert.equal(pageBox(l, 0), undefined, "…and page 1 is not on screen");
  assert.equal(l.width, 792);
  assert.equal(l.height, 612);
  // ⚠ The control, and the trap: the OLD call still clamps, and is still right for a real list.
  assert.equal(layoutPages([LANDSCAPE], { mode: "single", page: 6 }).boxes[0].page, 0);
});

/* ── the stack ────────────────────────────────────────────────────────────── */

test("⚠⚠ a LANDSCAPE page in a portrait set is centred, not left-aligned", () => {
  // Trap 2, as a layout rule. The stack is as wide as its widest page and every
  // narrower page is centred in it; left-aligning puts a portrait sheet off to
  // one side of a set that contains one landscape drawing.
  const l = layoutPages(SET, { mode: "continuous" });
  assert.equal(l.width, 792, "the stack is as wide as its widest page");
  assert.equal(l.boxes[0].x, 90, "the portrait page is centred: (792 − 612) / 2");
  assert.equal(l.boxes[1].x, 0, "the widest page sets the width, so it starts at 0");
  assert.equal(l.boxes[2].x, 90);
});

test("⚠ pages stack top to bottom with a gap BETWEEN them, not after the last", () => {
  // A trailing gap would leave dead space under the final sheet and make the
  // scrollable height disagree with the content by one gap.
  const l = layoutPages(SET, { mode: "continuous" });
  assert.equal(l.boxes[0].y, 0);
  assert.equal(l.boxes[1].y, 792 + DEFAULT_PAGE_GAP);
  assert.equal(l.boxes[2].y, 792 + DEFAULT_PAGE_GAP + 612 + DEFAULT_PAGE_GAP);
  assert.equal(l.height, 792 + 612 + 792 + DEFAULT_PAGE_GAP * 2, "height carries exactly two gaps");
});

test("⚠ an empty document lays out to nothing, and every reader survives it", () => {
  // A document with no pages is reachable (a failed open, a mid-swap render).
  const l = layoutPages([], { mode: "continuous" });
  assert.deepEqual(l.boxes, []);
  assert.equal(l.height, 0);
  assert.equal(pageAtPoint(l, { x: 0, y: 0 }), null);
  assert.deepEqual(visiblePages(l, { y: 0, height: 500 }), []);
  assert.equal(dominantPage(l, { y: 0, height: 500 }), null);
  assert.equal(scrollToPage(l, 0), 0);
});

/* ── resolving a point ────────────────────────────────────────────────────── */

test("⚠⚠ a point in the GAP belongs to no page — null, not the nearest", () => {
  /**
   * The property the single-page viewport could not express, because every
   * point was on the one page by construction. A tool handed a "nearest page"
   * for a click between two sheets would place a markup the user never aimed
   * at, on a sheet they were not pointing at.
   */
  const l = layoutPages(SET, { mode: "continuous" });
  const inGap = { x: 300, y: 792 + DEFAULT_PAGE_GAP / 2 };
  assert.equal(pageAtPoint(l, inGap), null);
});

test("⚠ a point in the side MARGIN of a narrow page is off-page too", () => {
  // Page 0 is centred at x=90..702 in a 792-wide stack, so x=10 is beside the
  // paper. Same rule as the gap: there is no sheet there.
  const l = layoutPages(SET, { mode: "continuous" });
  assert.equal(pageAtPoint(l, { x: 10, y: 100 }), null);
  assert.ok(pageAtPoint(l, { x: 100, y: 100 }), "x=100 IS on the page — else the test above is vacuous");
});

test("⚠⚠ the local point is relative to the PAGE, not the stack", () => {
  // What makes the result usable: the caller hands it straight to the existing
  // per-page transform with the height this module reports.
  const l = layoutPages(SET, { mode: "continuous" });
  const hit = pageAtPoint(l, { x: 100, y: 792 + DEFAULT_PAGE_GAP + 50 });
  assert.equal(hit?.page, 1);
  assert.deepEqual(hit?.local, { x: 100, y: 50 }, "page 1 starts at x=0, so local x is unchanged");
  const onNarrow = pageAtPoint(l, { x: 100, y: 10 });
  assert.deepEqual(onNarrow?.local, { x: 10, y: 10 }, "page 0 starts at x=90, so 100 is 10 into it");
});

test("⚠ edges are half-open, so two stacked pages never both claim a boundary", () => {
  // Without this the winner depends on iteration order, which is exactly the
  // kind of thing that works until the box list is ever reordered.
  const l = layoutPages([PORTRAIT, PORTRAIT], { mode: "continuous", gap: 0 });
  assert.equal(pageAtPoint(l, { x: 10, y: 791.9 })?.page, 0);
  assert.equal(pageAtPoint(l, { x: 10, y: 792 })?.page, 1, "the shared edge belongs to the lower page");
  assert.equal(pageAtPoint(l, { x: 611.9, y: 10 })?.page, 0);
  assert.equal(pageAtPoint(l, { x: 612, y: 10 }), null, "the right edge is outside the page");
});

/* ── what to render ───────────────────────────────────────────────────────── */

test("⚠ visiblePages returns what the window actually touches, in page order", () => {
  const l = layoutPages(SET, { mode: "continuous" });
  assert.deepEqual(visiblePages(l, { y: 0, height: 400 }), [0]);
  assert.deepEqual(visiblePages(l, { y: 700, height: 400 }), [0, 1], "a window spanning the gap sees both");
  assert.deepEqual(visiblePages(l, { y: 0, height: 5000 }), [0, 1, 2]);
});

test("⚠⚠ a window entirely inside the gap sees NOTHING", () => {
  // Correct rather than degenerate: the user is looking at background. A caller
  // that rendered "the nearest page" would draw a sheet that is not there.
  const l = layoutPages(SET, { mode: "continuous", gap: 40 });
  assert.deepEqual(visiblePages(l, { y: 802, height: 20 }), []);
});

test("⚠ a page touching the window edge is not visible — it contributes no pixels", () => {
  const l = layoutPages([PORTRAIT, PORTRAIT], { mode: "continuous", gap: 0 });
  assert.deepEqual(visiblePages(l, { y: 0, height: 792 }), [0], "page 1 starts exactly where the window ends");
});

test("⚠ overscan is in POINTS and reaches ahead in both directions", () => {
  // So a caller can rasterize just off-screen. Points rather than pages, because
  // "one page ahead" is a different distance for a 792pt sheet and a 612pt one.
  const l = layoutPages(SET, { mode: "continuous" });
  assert.deepEqual(visiblePages(l, { y: 0, height: 400 }), [0]);
  assert.deepEqual(visiblePages(l, { y: 0, height: 400 }, 500), [0, 1], "overscan reached the next page");
});

/* ── which page am I on ───────────────────────────────────────────────────── */

test("⚠⚠ the current page is the MOST COVERED one, not the first visible", () => {
  /**
   * This is what `pageIndexRef` becomes. "First visible" announces page 4 the
   * moment one pixel of it appears, while the user is still reading page 3 —
   * so the page number in the chrome flickers on every small scroll.
   */
  const l = layoutPages(SET, { mode: "continuous" });
  // A 600pt window starting 700 into page 0: 92pt of page 0, then the gap, then
  // page 1. Page 1 covers far more of it.
  assert.equal(dominantPage(l, { y: 700, height: 600 }), 1);
  // …and while most of page 0 is still showing, it stays page 0.
  assert.equal(dominantPage(l, { y: 300, height: 600 }), 0);
});

test("⚠ a tie goes to the earlier page, so a crossing does not oscillate", () => {
  const l = layoutPages([PORTRAIT, PORTRAIT], { mode: "continuous", gap: 0 });
  // 200pt window centred exactly on the boundary: 100pt of each.
  assert.equal(dominantPage(l, { y: 692, height: 200 }), 0);
});

test("⚠ scrollToPage puts a page's TOP at the window top", () => {
  const l = layoutPages(SET, { mode: "continuous" });
  assert.equal(scrollToPage(l, 0), 0);
  assert.equal(scrollToPage(l, 1), 792 + DEFAULT_PAGE_GAP);
  assert.equal(visiblePages(l, { y: scrollToPage(l, 2), height: 100 })[0], 2, "scrolling there shows it");
});

test("⚠ scrollToPage on a page the layout does not hold is 0, not NaN", () => {
  // Every page but one in `single` mode. "Scroll to page 4" there is a mode
  // change, which belongs to the caller — but it must not produce a NaN offset
  // that silently blanks the viewport.
  const l = layoutPages(SET, { mode: "single", page: 0 });
  assert.equal(scrollToPage(l, 2), 0);
  assert.equal(pageBox(l, 2), undefined);
});

/* ── the gap's unit ───────────────────────────────────────────────────────── */

test("⚠⚠ the gap is in POINTS, so the stack height does not depend on the zoom", () => {
  /**
   * A gap fixed in SCREEN pixels would make the stack's height a function of
   * scale, so every scroll position would need recomputing on every zoom step —
   * and the sheets would appear to slide together as you zoom in. Nothing in
   * this module takes a scale at all, which is the structural form of that
   * guarantee.
   */
  const a = layoutPages(SET, { mode: "continuous", gap: 0 });
  const b = layoutPages(SET, { mode: "continuous", gap: 40 });
  assert.equal(b.height - a.height, 80, "two gaps, forty points each");
  assert.equal(a.boxes[1].y, 792, "no gap means the pages abut exactly");
});

/* ── §485 Side-by-Side, and §489 the cover page ──────────────────────────── */

/**
 * ⚠⚠ The test that earns this section is the REJECTED READING of §489. The
 * spec says the pages after the cover *"will exhibit this behavior"*, which can
 * be read as "keep odd on the left" — and under that reading the option changes
 * nothing at all, which is how you know it is the wrong one. It is pinned by
 * name below so it is not silently re-litigated by the next reader.
 */

const P = (n: number): PageSize[] => Array.from({ length: n }, () => ({ width: 600, height: 800 }));

test("§485 without a cover, the pairs are (1,2) (3,4) — odd left, even right", () => {
  assert.deepEqual(spreadRows(6, false), [[0, 1], [2, 3], [4, 5]]);
});

test("§489 with a cover, page 1 is ALONE and the rest SHIFT to (2,3) (4,5)", () => {
  assert.deepEqual(spreadRows(6, true), [[0], [1, 2], [3, 4], [5]]);
});

test("⚠⚠ the REJECTED reading of §489 — parity kept — would make the option a no-op", () => {
  /**
   * Under "keep odd on the left", the cover would give `[0] [1] [2,3] [4,5]`:
   * page 2 alone on the right, and the SAME pairs as with the option off. A
   * setting whose whole purpose is to change what faces what would change
   * nothing but add a second lone page.
   *
   * ⚠ This asserts the pairing genuinely MOVED, which is the only observable
   * difference between the two readings.
   */
  const off = spreadRows(6, false);
  const on = spreadRows(6, true);
  assert.notDeepEqual(on.slice(1), off, "the cover did not shift the pairing");
  assert.deepEqual(on[1], [1, 2], "page 2 must face page 3, as it does in print");
  assert.equal(on.some((r) => r.length === 1 && r[0] === 1), false, "page 2 was left alone");
});

test("⚠ a trailing odd page is alone rather than dropped", () => {
  assert.deepEqual(spreadRows(5, false), [[0, 1], [2, 3], [4]]);
  assert.deepEqual(spreadRows(1, false), [[0]]);
});

test("⚠ a SINGLE-page document ignores the cover setting — §489 says multi-page", () => {
  // A lone page reserving a phantom partner would sit off-centre for no reason.
  assert.deepEqual(spreadRows(1, true), [[0]]);
  assert.deepEqual(spreadRows(2, true), [[0], [1]]);
});

test("spreadRows covers every page exactly once, swept", () => {
  // The arithmetic has four branches; a lost or duplicated page is the failure
  // that would not show on the examples above.
  for (let n = 1; n <= 40; n++) {
    for (const cover of [false, true]) {
      const flat = spreadRows(n, cover).flat();
      assert.deepEqual(flat, [...Array(n).keys()], `n=${n} cover=${cover}`);
    }
  }
});

/* ── the geometry ────────────────────────────────────────────────────────── */

test("§485 a spread puts two pages in ONE row, side by side", () => {
  const l = layoutPages(P(4), { mode: "continuous", spread: 2 });
  const [a, b] = [pageBox(l, 0)!, pageBox(l, 1)!];
  assert.equal(a.y, b.y, "they are on the same row");
  assert.equal(b.x, a.x + a.width + DEFAULT_PAGE_GAP, "and adjacent, a gap apart");
  assert.ok(pageBox(l, 2)!.y > a.y, "the next pair is below");
});

test("⚠⚠ a lone page still reserves its partner's half, so the columns line up", () => {
  /**
   * Without the phantom slot the cover's row would be half as wide and would
   * therefore be CENTRED — putting page 1 across the middle of the window while
   * every spread below straddles that same line. The columns would not align.
   */
  const l = layoutPages(P(5), { mode: "continuous", spread: 2, coverPage: true });
  const cover = pageBox(l, 0)!;
  const verso = pageBox(l, 1)!;
  const recto = pageBox(l, 2)!;
  assert.equal(verso.x, 0, "the spread below starts at the left column");
  assert.equal(recto.x, cover.x, "and the COVER sits in the recto column, not the middle");
  assert.ok(cover.x > verso.x, "the cover is on the right of the row");
});

test("⚠ a TRAILING lone page sits on the verso, where the printed page would be", () => {
  const l = layoutPages(P(5), { mode: "continuous", spread: 2 });
  assert.equal(pageBox(l, 4)!.x, pageBox(l, 0)!.x, "last page shares the left column");
});

test("⚠ mixed page sizes are CENTRED in their row, never aligned", () => {
  // The repo's own trap 2: page 2 of a real set is 792×612 where page 1 is
  // 612×792. Aligning would push the landscape sheet to one side.
  const sizes: PageSize[] = [{ width: 612, height: 792 }, { width: 792, height: 612 }];
  const l = layoutPages(sizes, { mode: "continuous", spread: 2 });
  const a = pageBox(l, 0)!;
  const b = pageBox(l, 1)!;
  assert.equal(a.y + a.height / 2, b.y + b.height / 2, "the two are centred on one line");
});

test("§485 single-mode Side-by-Side shows the spread CONTAINING the asked-for page", () => {
  /**
   * ⚠⚠ **Index 3 and 5, deliberately.** The obvious wrong implementation is
   * `rows[page / 2]`, and with the cover shifting the pairing it agrees with
   * the right one on indices 0, 1, 2 and 4 — so a test using any of those is
   * VACUOUS. This one was written with `page: 2` first and the mutant survived.
   * Rows here are `[0] [1,2] [3,4] [5]`.
   */
  const at = (page: number, coverPage = true) =>
    layoutPages(P(6), { mode: "single", spread: 2, coverPage, page }).boxes.map((b) => b.page);

  assert.deepEqual(at(3), [3, 4], "index 3 is in the third row, not the second");
  assert.deepEqual(at(5), [5], "index 5 is the trailing lone page");
  assert.deepEqual(at(2), [1, 2], "…and the pages that agree either way still hold");
  assert.deepEqual(at(2, false), [2, 3], "without the cover the pairing is unshifted");
});

test("rowOfPage finds the row, and falls back to the first for an unknown page", () => {
  const rows = spreadRows(6, true);
  assert.equal(rowOfPage(rows, 2), 1);
  assert.equal(rowOfPage(rows, 99), 0);
});

test("⚠ the layout reports the spread it was built with, and 1 by default", () => {
  // `Viewport.tsx` branches on `mode`, so the spread has to be readable
  // separately or the two axes collapse again.
  assert.equal(layoutPages(P(2), { mode: "continuous" }).spread, 1);
  assert.equal(layoutPages(P(2), { mode: "continuous", spread: 2 }).spread, 2);
  assert.equal(layoutPages(P(2), { mode: "continuous", spread: 2 }).mode, "continuous");
});

test("⚠ an empty document lays out to nothing in either spread", () => {
  for (const spread of [1, 2] as const) {
    const l = layoutPages([], { mode: "continuous", spread });
    assert.deepEqual(l.boxes, []);
    assert.equal(l.width, 0);
  }
});

test("⚠⚠ every box stays INSIDE the reported stack extent", () => {
  // The extent is what the scrollable area is sized from; a box outside it is a
  // page that cannot be scrolled to.
  for (const cover of [false, true]) {
    const l = layoutPages(P(7), { mode: "continuous", spread: 2, coverPage: cover });
    for (const b of l.boxes) {
      assert.ok(b.x >= 0 && b.x + b.width <= l.width + 0.001, `x out of range (cover=${cover})`);
      assert.ok(b.y >= 0 && b.y + b.height <= l.height + 0.001, `y out of range (cover=${cover})`);
    }
  }
});
