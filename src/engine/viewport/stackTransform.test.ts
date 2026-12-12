import { test } from "node:test";
import assert from "node:assert/strict";
import { layoutPages, DEFAULT_PAGE_GAP, type PageSize } from "./pageLayout.ts";
import { pageRotationAffine, pageToScreen, screenToPage, screenToPageUnclamped, visibleWindow } from "./stackTransform.ts";
import { applyAffine, rotationAffine, sourceDims } from "./pageRotation.ts";
import { pdfToScreen, screenToPdf, type ViewportState } from "./ViewportTransform.ts";

/**
 * ⚠⚠ **The equivalence is the deliverable.** Wiring `Viewport.tsx` to a stack
 * moves its coordinate mapping off a bare page height, and that is only safe if
 * the new path is provably the old one when there is a single page. So the first
 * test below does not check a few cases — it checks a GRID, against the
 * existing functions, and demands exact agreement.
 *
 * ⚠ A "close enough" tolerance would have been the wrong instrument. These are
 * the same arithmetic composed differently, so they agree to the bit or the
 * composition is wrong; a tolerance would hide exactly the half-pixel drift
 * that shows up as markups sitting slightly off their page.
 */

const PORTRAIT: PageSize = { width: 612, height: 792 };
const LANDSCAPE: PageSize = { width: 792, height: 612 };

/** Deliberately awkward: a fractional scale and a negative pan. */
const VP: ViewportState = { scale: 1.37, offsetX: -84.5, offsetY: 213.25 };

test("⚠⚠ on a SINGLE-page layout this is EXACTLY the existing transform", () => {
  const layout = layoutPages([PORTRAIT], { mode: "single", page: 0 });
  for (let x = 0; x <= 612; x += 51) {
    for (let y = 0; y <= 792; y += 66) {
      const want = pdfToScreen(VP, PORTRAIT.height, x, y);
      const got = pageToScreen(VP, layout, 0, x, y);
      assert.deepEqual(got, want, `pageToScreen disagreed at (${x}, ${y})`);
    }
  }
});

test("⚠⚠ …and so is the inverse, for every point ON the page", () => {
  /**
   * ⚠ "On the page" is the necessary qualifier and the one real difference
   * between the two. `screenToPdf` answers for every screen point because with
   * one page every point is on it by construction; `screenToPage` returns null
   * off the paper, because in a stack "off the page" is a real place. Restrict
   * the grid to the page and the two agree exactly.
   */
  const layout = layoutPages([PORTRAIT], { mode: "single", page: 0 });
  // ⚠ Starts just INSIDE the page, not at 0. Canonical y=0 is the page's BOTTOM
  // edge, and the half-open rule puts that edge outside — see the named test
  // below. Probing it here failed a correct composition, which is the probe bug
  // this comment exists to stop the next reader repeating.
  for (let x = 1; x < 612; x += 51) {
    for (let y = 1; y < 792; y += 66) {
      const screen = pdfToScreen(VP, PORTRAIT.height, x, y);
      const want = screenToPdf(VP, PORTRAIT.height, screen.x, screen.y);
      const got = screenToPage(VP, layout, screen.x, screen.y);
      assert.equal(got?.page, 0);
      assert.ok(
        Math.abs(got!.x - want.x) < 1e-9 && Math.abs(got!.y - want.y) < 1e-9,
        `screenToPage disagreed at (${x}, ${y}): ${JSON.stringify(got)} vs ${JSON.stringify(want)}`,
      );
    }
  }
});

test("⚠ the one difference, pinned: off the paper is NULL, not coordinates", () => {
  // `screenToPdf` cheerfully returns a point beyond the sheet. That is fine
  // with one page and wrong with several, so the difference is deliberate and
  // recorded rather than left for someone to trip over.
  const layout = layoutPages([PORTRAIT], { mode: "single", page: 0 });
  const far = pdfToScreen(VP, PORTRAIT.height, 5000, 5000);
  assert.ok(screenToPdf(VP, PORTRAIT.height, far.x, far.y), "the old one answers anywhere");
  assert.equal(screenToPage(VP, layout, far.x, far.y), null, "the new one refuses off-page");
});

test("⚠⚠ canonical y=0 is the page's BOTTOM EDGE, and the edge is not on the page", () => {
  /**
   * A consequence of `pageAtPoint`'s half-open rule, worth naming because it
   * reads as a bug the first time it is met. The page occupies stack rows
   * `[top, top + height)`, so in canonical terms it holds `y ∈ (0, height]`:
   * the TOP edge is on the page and the BOTTOM edge is not.
   *
   * The asymmetry is the price of two abutting pages never both claiming the
   * boundary between them, which is the property that stops the answer
   * depending on iteration order. It costs the bottommost row of one page, and
   * every hit-test in this app already works in whole points.
   */
  const layout = layoutPages([PORTRAIT], { mode: "single", page: 0 });
  const bottom = pageToScreen(VP, layout, 0, 300, 0)!;
  assert.equal(screenToPage(VP, layout, bottom.x, bottom.y), null, "the bottom edge claimed the page");
  const top = pageToScreen(VP, layout, 0, 300, PORTRAIT.height)!;
  assert.equal(screenToPage(VP, layout, top.x, top.y)?.page, 0, "the top edge must be ON the page");
});

/* ── the stack ────────────────────────────────────────────────────────────── */

test("⚠⚠ a round trip through a STACK returns the same page and point", () => {
  // The property that matters once there is more than one sheet: whatever
  // page a point was expressed on, it comes back on that page.
  const layout = layoutPages([PORTRAIT, LANDSCAPE, PORTRAIT], { mode: "continuous" });
  for (const page of [0, 1, 2]) {
    // ⚠ No (0, 0): that is the bottom-left CORNER, excluded on both axes.
    for (const [x, y] of [[10, 10], [300, 400], [500, 100], [1, 1]] as const) {
      const s = pageToScreen(VP, layout, page, x, y)!;
      const back = screenToPage(VP, layout, s.x, s.y);
      assert.equal(back?.page, page, `page ${page} (${x}, ${y}) came back on page ${back?.page}`);
      assert.ok(Math.abs(back!.x - x) < 1e-9 && Math.abs(back!.y - y) < 1e-9, "the point moved");
    }
  }
});

test("⚠⚠ the same canonical point on two pages lands in DIFFERENT places", () => {
  /**
   * The single-page viewport could not tell these apart — this is the whole
   * reason the layer exists. If the stack offset were dropped, (100, 100) on
   * page 0 and on page 2 would map to one screen point and every page's markups
   * would pile onto the first.
   */
  const layout = layoutPages([PORTRAIT, LANDSCAPE, PORTRAIT], { mode: "continuous" });
  const a = pageToScreen(VP, layout, 0, 100, 100)!;
  const c = pageToScreen(VP, layout, 2, 100, 100)!;
  assert.notEqual(a.y, c.y, "two pages mapped a point to the same screen row");
  const gapPts = 792 + DEFAULT_PAGE_GAP + 612 + DEFAULT_PAGE_GAP;
  assert.ok(Math.abs(c.y - a.y - gapPts * VP.scale) < 1e-9, "the stack offset is not the layout's");
});

test("⚠ a point in the gap resolves to no page", () => {
  const layout = layoutPages([PORTRAIT, PORTRAIT], { mode: "continuous", gap: 40 });
  // Stack y just past the first page's bottom, x on the paper's column.
  const s = { x: VP.offsetX + 300 * VP.scale, y: VP.offsetY + (792 + 20) * VP.scale };
  assert.equal(screenToPage(VP, layout, s.x, s.y), null);
});

test("⚠ a page the layout does not hold maps to null, not to page 0's place", () => {
  // Single mode holds one page. Returning coordinates anyway would draw page
  // 4's markups on top of page 0.
  const layout = layoutPages([PORTRAIT, PORTRAIT], { mode: "single", page: 0 });
  assert.equal(pageToScreen(VP, layout, 1, 10, 10), null);
});

/* ── the window ───────────────────────────────────────────────────────────── */

test("⚠ visibleWindow converts a viewport height into stack points", () => {
  // Scrolled down means a NEGATIVE offsetY, so the window's top is positive.
  const w = visibleWindow({ scale: 2, offsetX: 0, offsetY: -400 }, 600);
  assert.deepEqual(w, { y: 200, height: 300 }, "400/2 down, 600/2 tall");
});

test("⚠⚠ the window agrees with what the transform actually puts on screen", () => {
  /**
   * The check that keeps `visibleWindow` honest rather than plausible: take the
   * window it reports, map its top-left back through `pageToScreen`, and the
   * result must be the top of the viewport. Written because an off-by-a-sign in
   * this one function would scroll the wrong way and still look like a
   * reasonable number.
   */
  const layout = layoutPages([PORTRAIT, PORTRAIT], { mode: "continuous" });
  const vp: ViewportState = { scale: 1.5, offsetX: 0, offsetY: -300 };
  const w = visibleWindow(vp, 900);
  // Stack y = w.y sits at screen y = 0 by construction; express that y as a
  // canonical point on page 0 and map it forward.
  const canonicalY = PORTRAIT.height - w.y;
  const s = pageToScreen(vp, layout, 0, 0, canonicalY)!;
  assert.ok(Math.abs(s.y) < 1e-9, `the window's top mapped to screen y=${s.y}, not 0`);
});

/* ── the two kinds of call site ───────────────────────────────────────────── */

test("⚠⚠ the UNCLAMPED map is EXACTLY screenToPdf — including well off the page", () => {
  /**
   * The half of `Viewport.tsx`'s call sites that must not start refusing.
   * Dragging a markup past the paper's edge has always produced coordinates,
   * and a blanket swap to the refusing version would freeze every drag at the
   * boundary. Checked on a grid that deliberately runs OUTSIDE the page.
   */
  const layout = layoutPages([PORTRAIT], { mode: "single", page: 0 });
  for (let sx = -400; sx <= 1400; sx += 173) {
    for (let sy = -400; sy <= 1600; sy += 197) {
      const want = screenToPdf(VP, PORTRAIT.height, sx, sy);
      const got = screenToPageUnclamped(VP, layout, 0, sx, sy)!;
      assert.ok(
        Math.abs(got.x - want.x) < 1e-9 && Math.abs(got.y - want.y) < 1e-9,
        `disagreed at screen (${sx}, ${sy}): ${JSON.stringify(got)} vs ${JSON.stringify(want)}`,
      );
    }
  }
});

test("⚠⚠ the two maps DISAGREE off the page, and that is the whole point", () => {
  // If they agreed everywhere, one of them would be redundant and the
  // distinction the refactor depends on would not exist.
  const layout = layoutPages([PORTRAIT, PORTRAIT], { mode: "continuous" });
  const inGap = { x: VP.offsetX + 300 * VP.scale, y: VP.offsetY + (792 + 6) * VP.scale };
  assert.equal(screenToPage(VP, layout, inGap.x, inGap.y), null, "hit-testing must refuse the gap");
  const dragged = screenToPageUnclamped(VP, layout, 0, inGap.x, inGap.y);
  assert.equal(dragged?.page, 0);
  assert.ok(dragged!.y < 0, "a point below the page has a NEGATIVE canonical y, not a refusal");
});

test("⚠ the unclamped map still refuses a page the layout does not hold", () => {
  // A caller asking about an off-screen page is a different mistake from a
  // caller asking about an off-page point, and it keeps its own answer.
  const layout = layoutPages([PORTRAIT, PORTRAIT], { mode: "single", page: 0 });
  assert.equal(screenToPageUnclamped(VP, layout, 1, 10, 10), null);
});

/* ── rotation, anchored per page ──────────────────────────────────────────── */

test("⚠⚠ for the page at the stack's ORIGIN this is EXACTLY today's affine", () => {
  /**
   * Same discipline as the transform above: the generalisation is only safe if
   * it is the identity on the case that ships today. Page 0 of any stack starts
   * at stack y=0, so its anchored affine must equal the viewport-anchored one
   * `Viewport.tsx` computes now — for every rotation, to the bit.
   */
  for (const rot of [90, 180, 270] as const) {
    // ⚠ The page is described the way the viewport describes it — the PRESENTED
    // sheet plus the turn that produced it — and `want` is built from the SOURCE
    // dims, which is what `Viewport.tsx` passes `rotationAffine` today
    // (`pageOrient()` returns `sourceDims(page.width, page.height, rotate)`).
    // An earlier version of this test fed the box's own width and height to
    // both sides, so it agreed with itself for any meaning of those numbers.
    const presented = rot === 180 ? LANDSCAPE : { width: 612, height: 792 };
    const { sw, sh } = sourceDims(presented.width, presented.height, rot);
    const layout = layoutPages([{ ...presented, rotate: rot }, PORTRAIT], { mode: "continuous" });
    const want = rotationAffine(VP, rot, sw, sh);
    const got = pageRotationAffine(VP, layout, 0);
    assert.deepEqual(got, want, `page 0 disagreed at ${rot}°`);
  }
});

test("⚠ an unrotated page yields no affine — the caller skips it, as it does now", () => {
  const layout = layoutPages([PORTRAIT], { mode: "single", page: 0 });
  assert.equal(pageRotationAffine(VP, layout, 0), null);
});

test("⚠⚠ a page FURTHER DOWN the stack rotates about ITSELF, not the viewport", () => {
  /**
   * The defect this exists to prevent. Reusing the viewport-anchored affine for
   * page 2 would rotate that sheet about a point roughly two pages above it —
   * the drawing would land somewhere plausible and completely wrong, which is
   * the failure mode this codebase keeps meeting.
   *
   * The check is a property rather than a transcribed matrix: rotating a page
   * about its own origin must leave that origin where the unrotated map puts
   * it, offset only by the rotation's own translation — so the two affines
   * differ by exactly the page's stack offset in screen pixels.
   */
  const turned = { width: 792, height: 612, rotate: 90 as const };
  const layout = layoutPages([turned, turned], { mode: "continuous" });
  const top = pageRotationAffine(VP, layout, 0)!;
  const lower = pageRotationAffine(VP, layout, 1)!;
  assert.notDeepEqual(lower, top, "page 1 reused page 0's rotation centre");
  const dy = (612 + DEFAULT_PAGE_GAP) * VP.scale; // the first page's PRESENTED height
  // `rotationAffine`'s 90° case is e = ox + oy + k·sh, f = oy − ox. Anchoring
  // moves oy by `dy`, so e gains dy and f gains dy — a pure consequence of the
  // substitution, which is what makes this a check and not a copy.
  assert.ok(Math.abs(lower.e - top.e - dy) < 1e-9, `e moved by ${lower.e - top.e}, expected ${dy}`);
  assert.ok(Math.abs(lower.f - top.f - dy) < 1e-9, `f moved by ${lower.f - top.f}, expected ${dy}`);
});

test("⚠ a page the layout does not hold has no affine", () => {
  const layout = layoutPages([PORTRAIT, PORTRAIT], { mode: "single", page: 0 });
  assert.equal(pageRotationAffine(VP, layout, 1), null);
});

/* ── ⚠⚠ a ROTATED page in a STACK ─────────────────────────────────────────── */

/**
 * ⚠⚠ **The check the rotation tests above could not make.** Every one of them
 * fixes a rotation and compares two ways of composing the SAME dimensions — so
 * they agree whatever those dimensions mean. None asks the only question the
 * column actually cares about: **does the sheet land on the box the layout
 * reserved for it?**
 *
 * That is answerable without an oracle. Map the page's own four canonical
 * corners through the pair a caller uses (`pageToScreen`, then the page's
 * rotation affine) and compare the result with the box. A mismatch is a sheet
 * drawn somewhere other than where the stack made room, which at 270° is 180 pt
 * from its slot and in a two-page set is straight through its neighbour.
 *
 * ⚠ Run at scale 1 / offset 0 deliberately: the failure is in POINTS, and a
 * fractional scale would report it in a unit nobody can compare with a page
 * size.
 */
const AT_ORIGIN: ViewportState = { scale: 1, offsetX: 0, offsetY: 0 };

function sheetOnScreen(layout: ReturnType<typeof layoutPages>, page: number) {
  const b = layout.boxes.find((x) => x.page === page)!;
  const aff = pageRotationAffine(AT_ORIGIN, layout, page);
  const pts = [
    [0, 0],
    [b.sourceWidth, 0],
    [0, b.sourceHeight],
    [b.sourceWidth, b.sourceHeight],
  ].map(([x, y]) => {
    const u = pageToScreen(AT_ORIGIN, layout, page, x, y)!;
    return aff ? applyAffine(aff, u.x, u.y) : u;
  });
  const x0 = Math.min(...pts.map((p) => p.x));
  const y0 = Math.min(...pts.map((p) => p.y));
  return { x: x0, y: y0, width: Math.max(...pts.map((p) => p.x)) - x0, height: Math.max(...pts.map((p) => p.y)) - y0 };
}

for (const rotate of [0, 90, 180, 270] as const) {
  test(`⚠⚠ a page rotated ${rotate}° lands on the box the stack reserved for it`, () => {
    // The page BELOW the first, so a rotation anchored at the viewport instead
    // of at the page shows up as a displacement rather than as nothing.
    const turned = rotate === 90 || rotate === 270 ? LANDSCAPE : PORTRAIT;
    const layout = layoutPages([PORTRAIT, { ...turned, rotate }], { mode: "continuous" });
    const b = layout.boxes[1];
    assert.deepEqual(sheetOnScreen(layout, 1), { x: b.x, y: b.y, width: b.width, height: b.height });
  });
}
