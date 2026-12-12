/**
 * The loupe — a floating lens that magnifies the sheet under the cursor.
 *
 * The owner's ruling, 2026-09-07 (`docs/OWNER_ASKS.md` item 3, previously the whole
 * of an unanswered ask): **a floating lens that FOLLOWS THE CURSOR, at a FIXED
 * magnification.** Not a docked panel, not a window that stays where it is put.
 *
 * ⚠ **The factor is fixed on purpose, and the reason is the register.** An
 * adjustable factor means a settings key, settings keys are register CORPUS, so
 * it would change how the row is EVIDENCED as well as what the feature does.
 * The simpler evidence was chosen deliberately.
 *
 * ⚠ **The geometry lives here rather than in `Viewport.tsx` for the reason
 * `moveInList` does**: "logic that no instrument can see is logic that ships
 * unproved". `Viewport.tsx` is 4,875 lines and renders to a canvas — nothing in
 * this repo can unit-test a rectangle computed inside it. Here, a test can.
 */

/**
 * How much bigger the lens draws the sheet.
 *
 * ⚠⚠ **NEVER inline this number, and never assert against a literal.** The
 * probe asserts `ratio === LOUPE_FACTOR`, so the factor is retunable in one line
 * without invalidating its own oracle — a probe pinned to `4` would have to be
 * edited to change a product decision, and an oracle you edit to make a change
 * pass is not an oracle.
 */
export const LOUPE_FACTOR = 4;

/** The lens's on-screen diameter, in CSS pixels. */
export const LOUPE_SIZE_PX = 180;

export interface PageBox {
  width: number;
  height: number;
}

export interface Region {
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * The page-space rectangle the lens shows, for a cursor at `cx, cy` in page
 * points on a sheet rendered at `viewScale` screen pixels per point.
 *
 * ⚠⚠ **NEAR AN EDGE THE REGION IS SHIFTED, NOT SHRUNK, AND THAT IS THE WHOLE
 * CORRECTNESS ARGUMENT.** Clamping by narrowing the rectangle would keep the
 * lens full of pixels while quietly changing the magnification — the sheet would
 * be drawn at a different factor in the corners than in the middle, which looks
 * like nothing at all and is measurable only by the ratio this feature exists to
 * provide. Shifting keeps `w`/`h` constant, so the factor is constant, and the
 * lens simply stops following the cursor once it reaches the edge.
 *
 * ⚠ A sheet SMALLER than the lens's footprint is the one case where the region
 * cannot be both full-size and inside the page. The page wins: `w`/`h` are
 * capped at the page, the origin goes to 0, and the caller draws it letterboxed
 * rather than magnified past the factor. Reported by `clamped` so a caller — and
 * a test — can tell that case from the ordinary one instead of inferring it.
 */
export function loupeRegion(
  cx: number,
  cy: number,
  viewScale: number,
  page: PageBox,
  factor: number = LOUPE_FACTOR,
  sizePx: number = LOUPE_SIZE_PX,
): Region & { clamped: boolean } {
  // Screen pixels the lens covers ÷ (pixels per point × magnification) = points.
  const span = sizePx / (Math.max(0.01, viewScale) * Math.max(1, factor));
  const w = Math.min(span, page.width);
  const h = Math.min(span, page.height);
  const rawX = cx - w / 2;
  const rawY = cy - h / 2;
  const x = Math.min(Math.max(rawX, 0), Math.max(0, page.width - w));
  const y = Math.min(Math.max(rawY, 0), Math.max(0, page.height - h));
  return { x, y, w, h, clamped: x !== rawX || y !== rawY || w < span || h < span };
}

/**
 * The render scale to hand `renderPageRegion` so the region fills the lens.
 *
 * ⚠ This is the product of the view's own scale and the factor, NOT the factor
 * alone. Passing the factor by itself renders the region at 4 px per point
 * regardless of how far the user is already zoomed in — so the lens would
 * magnify at deep zoom and SHRINK the sheet at fit-to-width, which is the
 * failure that reads as "the loupe is broken at some zoom levels".
 */
export const loupeRenderScale = (viewScale: number, factor: number = LOUPE_FACTOR): number =>
  Math.max(0.01, viewScale) * Math.max(1, factor);
