/**
 * Where each page sits when more than one is on screen — the layer continuous
 * scroll needs and the app has never had.
 *
 * ⚠⚠ **`ViewportTransform.ts` calls itself "the single owner of the screen ↔
 * document mapping", and it is — but it maps ONE page.** `pdfToScreen` and
 * `screenToPdf` take a `pageHeight`, and `Viewport.tsx` keeps a `pageIndexRef`
 * ("the page currently shown by this pane") that 46 call sites read. That is
 * why the viewport is single-page: not a missing scroll handler, a missing
 * answer to *"which page is this point on?"*.
 *
 * This module is that answer and nothing else. It computes a STACK — a page box
 * per page in unzoomed stack points — and resolves points against it. It does
 * not render, does not scroll, and does not know what a canvas is, so the hard
 * part is testable before any of `Viewport.tsx` moves.
 *
 * ## Spaces
 *
 * **Stack space**: points, origin at the TOP-LEFT of the whole stack, **Y-DOWN**.
 * That is deliberately the space `ViewportState` already composes with —
 * `screen = offset + scale × stackPoint` — so a caller reaches screen space
 * through the transform that already exists rather than a second one. It is
 * also the space `pdfToScreen`'s affine already speaks: its own header says it
 * maps "a document/bitmap point (x, y measured from the page's TOP-left in
 * points)".
 *
 * ⚠ **Canonical markup space is Y-UP from the page's bottom-left** (plan.md §3)
 * and this module never touches it. `pageAtPoint` hands back a page index and a
 * point local to that page's top-left; converting that to canonical is
 * `pdfToScreen`/`screenToPdf`'s existing job, with the page height this module
 * reports. Flipping Y here would be a second owner of the flip, which is the
 * one thing that file asks callers not to create.
 *
 * ## What this deliberately does not do
 *
 * - **Rotation.** Sizes arrive already presented: a 612×792 page with `/Rotate
 *   90` must be handed in as 792×612. `viewport/pageRotation.ts` owns that, and
 *   a stack that re-applied it would double-rotate.
 * - **Rendering, scrolling, and what a canvas is.** Still none of those.
 *
 * ## ⚠⚠ Spreads are a SECOND AXIS, not two more scroll modes
 *
 * §485-489 offers four view options, and they are the cross product of two
 * independent choices — how many pages sit in a row, and whether the stack
 * scrolls:
 *
 * | | 1-up | 2-up (§485) |
 * |---|---|---|
 * | **`single`** | Single Page | Side-by-Side |
 * | **`continuous`** | Continuous | Continuous Side-by-Side |
 *
 * ⚠ Modelling `side-by-side` as a third `ScrollMode` was the obvious move and
 * it is wrong: `Viewport.tsx` branches on `mode === "continuous"` in eight
 * places, and six of them mean *"is this a scrolling stack?"* — which stays
 * exactly as true for Continuous Side-by-Side as for Continuous. A third mode
 * would have silently taken all six down the wrong path. With `spread` as its
 * own axis those six keep working untouched.
 */

import { sourceDims, type PageRotation } from "./pageRotation";

/**
 * Whether the stack scrolls. `single` shows one row; `continuous` stacks them.
 *
 * ⚠ This is about SCROLLING, not about how many pages are in a row — see
 * {@link SpreadWidth} and this module's header for why those are two axes.
 */
export type ScrollMode = "single" | "continuous";

/** §485 pages per row: one, or a two-page spread. */
export type SpreadWidth = 1 | 2;

/**
 * A page's presented size in points — rotation ALREADY applied — plus the
 * quarter-turn that produced it.
 *
 * ⚠⚠ **`rotate` is not decoration, and leaving it out is what made this module
 * wrong for a rotated page.** Two different sizes are needed and they are not
 * the same size: the STACK needs the presented footprint (a 612×792 sheet with
 * `/Rotate 90` occupies 792×612 of the column) while the coordinate map needs
 * the SOURCE dims, because markups live in unrotated source points and the
 * viewport spins them with a screen affine composed around this transform.
 * With one pair of numbers per box at most one of those can be right.
 *
 * ⚠ Measured, not reasoned: with source dims in the box a 90° page is drawn
 * 180 pt wider than the slot the column made for it; with presented dims the
 * same page is *correct at 90° and 180 pt out of place at 270°*, because the
 * 90° matrix happens to cancel the two errors and the 270° one adds them.
 * `stackTransform.test.ts`'s "lands on the box the stack reserved" tests.
 */
export interface PageSize {
  width: number;
  height: number;
  /** The page's total quarter-turn (baked `/Rotate` + Rotate View). Default 0. */
  rotate?: PageRotation;
}

/**
 * One page's box in stack space (points, Y-down from the stack's top-left).
 *
 * ⚠ `width`/`height` are the PRESENTED footprint — what the sheet covers on
 * screen, and therefore what the column reserves, what a click is tested
 * against and what the scroll extent is built from. `sourceWidth`/
 * `sourceHeight` are the same page unrotated, which is the space markups are
 * stored in. They are equal for every unrotated page, which is why nothing
 * noticed the difference for as long as the viewport showed one page.
 */
export interface PageBox {
  page: number;
  x: number;
  y: number;
  width: number;
  height: number;
  rotate: PageRotation;
  sourceWidth: number;
  sourceHeight: number;
}

export interface PageLayout {
  mode: ScrollMode;
  /** §485 pages per row this layout was built with. */
  spread: SpreadWidth;
  boxes: readonly PageBox[];
  /** Stack extent in points — what the scrollable area is sized from. */
  width: number;
  height: number;
}

/**
 * Gap between pages, in POINTS.
 *
 * ⚠ Points, not screen pixels, so the gap zooms with the paper. A gap fixed in
 * screen pixels stays the same size while the pages grow, which reads as the
 * sheets sliding together as you zoom in — and, more practically, it would make
 * the stack's height depend on the zoom, so every scroll position would have to
 * be recomputed on every zoom step. This keeps the stack a fixed object that
 * the viewport merely looks at.
 */
export const DEFAULT_PAGE_GAP = 12;

export interface LayoutOptions {
  mode: ScrollMode;
  /** Which page `single` mode shows — in 2-up, which SPREAD. Ignored by `continuous`. */
  page?: number;
  /** Points between consecutive pages. */
  gap?: number;
  /** §485 pages per row. 1 (default) or 2 for Side-by-Side. */
  spread?: SpreadWidth;
  /** §489 Show Cover Page — see {@link spreadRows}. Only meaningful at `spread: 2`. */
  coverPage?: boolean;
}

/**
 * §489 **Show Cover Page** — which pages share a row.
 *
 * Returns rows of 0-based page indices. Without a cover the pairs are
 * `(1,2) (3,4) (5,6)` in 1-based page numbers, which is §485's *"even page on
 * the right and the odd page on the left"*. With one, page 1 is alone and the
 * rest become `(2,3) (4,5)`.
 *
 * ## ⚠⚠ Why the cover SHIFTS the pairing instead of preserving parity
 *
 * §485 says the rest *"will exhibit this behavior"*, and that sentence has two
 * readings. Taken as *"keep odd on the left"*, page 2 would sit alone on the
 * right and the pairs would stay `(3,4) (5,6)` — **which makes the option do
 * nothing**: you would have two lone pages and the identical pairing, so a
 * setting whose entire purpose is to change what faces what would change
 * nothing. Read as *"the rest are still shown two-up"*, the pairs shift and
 * page 2 faces page 3 the way they do in the printed document — which is what
 * a cover page is FOR, and what every reader that offers this does.
 *
 * ⚠ The second reading is the only one under which the option has an effect,
 * so it is the one implemented, and `pageLayout.test.ts` pins the rejected
 * reading by name so this is not silently re-litigated.
 *
 * ⚠ A single-page document ignores the cover setting entirely — §489 says *"the
 * first page of a **multi-page** PDF"*, and a lone page reserving a phantom
 * partner would sit off-centre for no reason.
 */
export function spreadRows(count: number, coverPage: boolean): number[][] {
  const rows: number[][] = [];
  let i = 0;
  if (coverPage && count > 1) {
    rows.push([0]);
    i = 1;
  }
  for (; i < count; i += 2) rows.push(i + 1 < count ? [i, i + 1] : [i]);
  return rows;
}

/** The row index holding `page`, or 0 if it is not in the layout. */
export function rowOfPage(rows: readonly number[][], page: number): number {
  const i = rows.findIndex((r) => r.includes(page));
  return i < 0 ? 0 : i;
}

/**
 * Arrange pages into a stack.
 *
 * ⚠⚠ **Pages are CENTRED on the widest one, not left-aligned.** This repo has
 * already been bitten by assuming a uniform page: `tools/canvas-drive`'s trap 2
 * was page 2 of a real set being 792×612 where page 1 is 612×792, and the wrong
 * size scaled every length it measured. A landscape sheet in a portrait set is
 * ordinary in AEC, and left-aligning it puts the drawing off to one side.
 *
 * ⚠ `single` returns exactly one box at the origin, so callers have ONE code
 * path. A mode that returned a different SHAPE of answer would push the
 * branching into every caller, which is how the single-page assumption spread
 * to 46 sites in the first place.
 */
/**
 * One box from one presented size. The source dims are derived here, once, from
 * `pageRotation.ts`'s own swap rule rather than restated — a second copy of
 * "90 and 270 swap" is exactly the duplicate-in-a-different-shape this repo
 * keeps finding.
 */
function box(page: number, x: number, y: number, s: PageSize): PageBox {
  const rotate = s.rotate ?? 0;
  const { sw, sh } = sourceDims(s.width, s.height, rotate);
  return { page, x, y, width: s.width, height: s.height, rotate, sourceWidth: sw, sourceHeight: sh };
}

/**
 * A single-mode layout for ONE sheet whose size is the only size known — numbered with the
 * DOCUMENT page it shows.
 *
 * ## ⛔⛔ Why this exists: every release from 0.7.1 to 0.7.4 showed PAGE 1 on every page
 *
 * The viewport, in single-page view, knows one size — the sheet on screen — and asked
 * `layoutPages([thatSize], { mode: "single", page: currentPage })`. `layoutPages` indexes the
 * list it is given, so it CLAMPED `currentPage` to the list's last index: 0. The one box was
 * numbered page 0 on every page of every document. Everything downstream asks the box which
 * page it is: the raster lookup took page 0's picture, the markup pass drew page 0's markups,
 * the overlays page 0's regions. On page 1 that is right, which is where every probe looked.
 *
 * Both halves were individually correct and separately tested — the clamp has a test saying
 * a stale index must not blank the pane; the caller's comment says the layout "returns the
 * page asked for". The defect was the CALL: a document page index handed to a function that
 * takes an index into a list of one.
 *
 * ▶ So the caller no longer passes a list it does not have. One sheet, its real page.
 * Found 2026-10-03 by a probe for something else (`probe-editparagraph`) and confirmed by the
 * owner on the installed app; first bad commit `4096d594` (2026-08-20), by bisection.
 */
export function layoutOneSheet(size: PageSize, page: number): PageLayout {
  return { mode: "single", spread: 1, boxes: [box(Math.max(0, Math.trunc(page)), 0, 0, size)], width: size.width, height: size.height };
}

export function layoutPages(sizes: readonly PageSize[], opts: LayoutOptions): PageLayout {
  const gap = opts.gap ?? DEFAULT_PAGE_GAP;
  const spread: SpreadWidth = opts.spread === 2 ? 2 : 1;
  if (!sizes.length) return { mode: opts.mode, spread, boxes: [], width: 0, height: 0 };

  if (spread === 2) return layoutSpreads(sizes, opts, gap);

  if (opts.mode === "single") {
    const i = Math.min(Math.max(Math.trunc(opts.page ?? 0), 0), sizes.length - 1);
    const s = sizes[i];
    return {
      mode: "single",
      spread: 1,
      boxes: [box(i, 0, 0, s)],
      width: s.width,
      height: s.height,
    };
  }

  const width = Math.max(...sizes.map((s) => s.width));
  const boxes: PageBox[] = [];
  let y = 0;
  for (let i = 0; i < sizes.length; i++) {
    const s = sizes[i];
    boxes.push(box(i, (width - s.width) / 2, y, s));
    y += s.height;
    if (i < sizes.length - 1) y += gap;
  }
  return { mode: "continuous", spread: 1, boxes, width, height: y };
}

/**
 * §485 Side-by-Side — pages in rows of two.
 *
 * ⚠⚠ **A row with only one page still reserves the other half.** The cover
 * (§489) and a trailing odd page are each alone in their row, and without a
 * phantom slot the row would be half as wide and therefore CENTRED — putting
 * the cover in the middle of the window while every spread below it straddles
 * that same centre line, so the page columns would not line up. Reserving the
 * absent partner's width keeps the cover on the recto and a trailing page on
 * the verso, which is where they sit in the printed document. ⚠ The phantom
 * takes its partner's own width, since there is no page to measure.
 *
 * ⚠ Pages are centred within their row vertically and rows are centred within
 * the stack horizontally — the same "centre, never align" rule the 1-up column
 * follows, and for the same reason: a landscape sheet in a portrait set is
 * ordinary in AEC, and aligning would push it to one side.
 */
function layoutSpreads(
  sizes: readonly PageSize[],
  opts: LayoutOptions,
  gap: number,
): PageLayout {
  const rows = spreadRows(sizes.length, !!opts.coverPage);
  const shown =
    opts.mode === "single"
      ? [rows[rowOfPage(rows, Math.min(Math.max(Math.trunc(opts.page ?? 0), 0), sizes.length - 1))]]
      : rows;

  /** A row's slot widths, with a phantom standing in for an absent partner. */
  const slots = (row: number[]): [number, number] => {
    const w0 = sizes[row[0]].width;
    if (row.length === 2) return [w0, sizes[row[1]].width];
    // Alone: the cover takes the RIGHT slot, a trailing page the LEFT.
    return [w0, w0];
  };
  const rowWidth = (row: number[]) => {
    const [a, b] = slots(row);
    return a + gap + b;
  };
  const rowHeight = (row: number[]) => Math.max(...row.map((p) => sizes[p].height));

  const width = Math.max(...shown.map(rowWidth));
  const boxes: PageBox[] = [];
  let y = 0;
  shown.forEach((row, ri) => {
    const h = rowHeight(row);
    const x0 = (width - rowWidth(row)) / 2;
    const [a] = slots(row);
    // The cover is the only lone page that sits on the RIGHT.
    const isCover = !!opts.coverPage && sizes.length > 1 && row.length === 1 && row[0] === 0;
    row.forEach((pg, ci) => {
      const sz = sizes[pg];
      const x = isCover || ci === 1 ? x0 + a + gap : x0;
      boxes.push(box(pg, x, y + (h - sz.height) / 2, sz));
    });
    y += h;
    if (ri < shown.length - 1) y += gap;
  });

  return { mode: opts.mode, spread: 2, boxes, width, height: y };
}

/** A page's box, or undefined if the layout does not contain that page. */
export function pageBox(layout: PageLayout, page: number): PageBox | undefined {
  return layout.boxes.find((b) => b.page === page);
}

/**
 * Which pages intersect a vertical window of stack space.
 *
 * `overscan` extends the window by that many POINTS in both directions, so a
 * caller can rasterize slightly ahead of the scroll. Returned in page order.
 *
 * ⚠ A window lying entirely inside a gap returns an EMPTY array, and that is
 * correct rather than a degenerate case to smooth over: there is genuinely no
 * page there, and a caller that rendered "the nearest page" would draw a sheet
 * where the user is looking at background.
 */
export function visiblePages(
  layout: PageLayout,
  window: { y: number; height: number },
  overscan = 0,
): number[] {
  const top = window.y - overscan;
  const bottom = window.y + window.height + overscan;
  const out: number[] = [];
  for (const b of layout.boxes) {
    // Touching edges do not count as visible: a page whose bottom is exactly the
    // window's top contributes no pixels.
    if (b.y < bottom && b.y + b.height > top) out.push(b.page);
  }
  return out;
}

/** A point in stack space resolved to a page and that page's local point. */
export interface PageHit {
  page: number;
  /** Offset from the page's own top-left, in points, Y-down. */
  local: { x: number; y: number };
}

/**
 * Which page a stack point falls on, or `null` for the gap and the margins.
 *
 * ⚠⚠ **Returning null is the point of this function.** A click between two
 * sheets belongs to neither, and the single-page viewport had nowhere to
 * express that — every point was on the one page by construction. A tool handed
 * a "nearest page" for a click in the gap would place a markup the user never
 * aimed at, on a sheet they were not pointing at.
 *
 * ⚠ The test is half-open on both axes: a point exactly on a page's right or
 * bottom edge is OUTSIDE it. Otherwise two stacked pages would both claim the
 * boundary, and which one won would depend on the order they were checked in.
 */
export function pageAtPoint(layout: PageLayout, p: { x: number; y: number }): PageHit | null {
  for (const b of layout.boxes) {
    if (p.x >= b.x && p.x < b.x + b.width && p.y >= b.y && p.y < b.y + b.height) {
      return { page: b.page, local: { x: p.x - b.x, y: p.y - b.y } };
    }
  }
  return null;
}

/**
 * The stack Y that puts a page's top edge at the top of the viewport.
 *
 * ⚠ Returns 0 for a page the layout does not hold — including every page but
 * one in `single` mode, where "scroll to page 4" is a mode change rather than a
 * scroll and belongs to the caller.
 */
export function scrollToPage(layout: PageLayout, page: number): number {
  return pageBox(layout, page)?.y ?? 0;
}

/**
 * The page a viewport window is "on" — the one covering most of it.
 *
 * ⚠⚠ **This is what `pageIndexRef` becomes**, and it cannot be "the first
 * visible page": scrolling one pixel past the bottom of page 3 would announce
 * page 4 while the user is still reading page 3, and the page number in the
 * chrome would flicker on every small scroll. Most-covered is stable across
 * exactly that motion.
 *
 * Ties go to the earlier page, so a window split evenly across two sheets does
 * not oscillate as it crosses.
 */
export function dominantPage(layout: PageLayout, window: { y: number; height: number }): number | null {
  let best: { page: number; covered: number } | null = null;
  for (const b of layout.boxes) {
    const covered = Math.min(b.y + b.height, window.y + window.height) - Math.max(b.y, window.y);
    if (covered <= 0) continue;
    if (!best || covered > best.covered) best = { page: b.page, covered };
  }
  return best?.page ?? null;
}
