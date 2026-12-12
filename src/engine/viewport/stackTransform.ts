import { pageBox, pageAtPoint, type PageLayout } from "./pageLayout";
import { invertAffine, rotationAffine, type Affine } from "./pageRotation";
import type { ViewportState } from "./ViewportTransform";

/**
 * The screen ↔ document mapping when the viewport holds a STACK of pages.
 *
 * ⚠⚠ **This does not replace `ViewportTransform.ts`, and must not.** That file
 * is the single owner of the affine and of the Y-flip, and every rule here is
 * its rule composed with a page box from `pageLayout.ts`. The composition is
 * proved rather than asserted: `stackTransform.test.ts` checks these against
 * `pdfToScreen` / `screenToPdf` over a grid of points and requires **exact**
 * agreement for a single-page layout. That equivalence is the whole point —
 * the later change to `Viewport.tsx` moves 46 call sites, and it is only safe
 * if the new path is provably the old one when there is one page.
 *
 * ## The one difference, and it is deliberate
 *
 * `screenToPdf` answers for EVERY screen point, because with one page every
 * point is on it by construction — a click past the paper's edge returns
 * coordinates off the page and callers live with it. {@link screenToPage}
 * returns `null` instead. In a stack "off the page" is a real place: the gap
 * between two sheets, or the margin beside a narrow one. A caller that took
 * the nearest page would place a markup on a sheet the user was not pointing
 * at.
 */

/** A point on a specific page, in canonical space (points, Y-UP from its bottom-left). */
export interface PagePoint {
  page: number;
  x: number;
  y: number;
}

/**
 * Canonical point on a page → screen (CSS px).
 *
 * Returns `null` for a page the layout does not hold — in `single` mode that is
 * every page but the one on show, and drawing it would put another sheet's
 * markups on top of this one.
 */
export function pageToScreen(
  vp: ViewportState,
  layout: PageLayout,
  page: number,
  x: number,
  y: number,
): { x: number; y: number } | null {
  const b = pageBox(layout, page);
  if (!b) return null;
  // Flip Y-up→Y-down WITHIN the page, then offset by the page's place in the
  // stack. Doing it in that order is what makes this identical to `pdfToScreen`
  // when the box is at the origin.
  //
  // ⚠⚠ **`sourceHeight`, not `height`.** This answers for the page drawn
  // UNROTATED at the stack's pan/zoom — {@link pageRotationAffine} is what
  // spins the result into the presented box — so the flip is over the source
  // sheet. Using the presented height puts a 90° page 180 pt out and, worse,
  // *cancels* against a matching error in the affine at 90° while adding to it
  // at 270°: right on the rotation everything is tested with, wrong on the one
  // it is not.
  const sx = b.x + x;
  const sy = b.y + (b.sourceHeight - y);
  return { x: vp.offsetX + sx * vp.scale, y: vp.offsetY + sy * vp.scale };
}

/**
 * Screen (CSS px) → the page under it and the canonical point on that page, or
 * `null` when the point is not on any page.
 */
export function screenToPage(
  vp: ViewportState,
  layout: PageLayout,
  sx: number,
  sy: number,
): PagePoint | null {
  const stack = { x: (sx - vp.offsetX) / vp.scale, y: (sy - vp.offsetY) / vp.scale };
  // ⚠⚠ WHICH page first, on the PRESENTED footprint — that rect is what the
  // sheet actually covers on screen, so it is the only thing a raw pointer
  // position can be tested against. Un-rotating first is impossible: the
  // inverse affine is per-page, and the page is what is being asked for.
  const hit = pageAtPoint(layout, stack);
  if (!hit) return null;
  const b = pageBox(layout, hit.page)!;
  if (!b.rotate) return { page: hit.page, x: hit.local.x, y: b.sourceHeight - hit.local.y };
  // Then un-rotate, in SCREEN space, with that page's own affine — the exact
  // inverse of what the viewport composed on the way out. `screenToPageUnclamped`
  // finishes the job in source space, and cannot refuse: the point is on the page.
  const aff = pageRotationAffine(vp, layout, hit.page)!;
  const u = invertAffine(aff, sx, sy);
  return screenToPageUnclamped(vp, layout, hit.page, u.x, u.y);
}

/**
 * Screen → canonical coordinates on a **named** page, whether or not the point
 * is on it.
 *
 * ⚠⚠ **The refactor of `Viewport.tsx` is not a mechanical swap, and this is
 * why.** Its transform call sites are two kinds, and they want opposite
 * answers:
 *
 *   - **hit-testing** — "what did the user click?" — wants
 *     {@link screenToPage}, which refuses in the gap and the margins, because
 *     the alternative is placing a markup on a sheet nobody was pointing at.
 *   - **dragging** — "where has this markup been moved to?" — wants THIS,
 *     because a markup dragged past the page edge, or a rubber-band pulled into
 *     the margin, must keep producing coordinates. Returning null there would
 *     freeze the drag at the paper's edge.
 *
 * A blanket replacement of `screenToPdf` with the refusing version would break
 * every drag at exactly the boundary the refusing version exists to police.
 * Naming both is what turns a pile of judgement calls into a choice between two
 * documented functions.
 *
 * ⚠ **"46 call sites" was wrong and appeared here twice.** 46 is the number of
 * `pageIndexRef` uses — WHICH page is shown. The coordinate transform is 13
 * sites, and the component funnels almost all of them through two helpers.
 *
 * ⚠ Returns null only for a page the layout does not hold — that is a caller
 * asking about a page that is not on screen, which is a different mistake.
 */
export function screenToPageUnclamped(
  vp: ViewportState,
  layout: PageLayout,
  page: number,
  sx: number,
  sy: number,
): PagePoint | null {
  const b = pageBox(layout, page);
  if (!b) return null;
  const stackX = (sx - vp.offsetX) / vp.scale;
  const stackY = (sy - vp.offsetY) / vp.scale;
  // ⚠ `sourceHeight` — see `pageToScreen`. The caller has already inverted the
  // page's rotation affine (that is what makes this the exact inverse), so the
  // point arriving here is in the UNROTATED sheet's space.
  return { page, x: stackX - b.x, y: b.sourceHeight - (stackY - b.y) };
}

/**
 * The stack window a viewport of `height` CSS px is showing, in stack points.
 *
 * ⚠ Feeds `visiblePages` and `dominantPage`, which is why it lives beside them
 * rather than in the component: converting a viewport size into stack space is
 * the transform's business, and a component doing it inline is how the same
 * arithmetic ends up written three slightly different ways.
 */
export function visibleWindow(vp: ViewportState, height: number): { y: number; height: number } {
  return { y: -vp.offsetY / vp.scale, height: height / vp.scale };
}

/**
 * A page's rotation affine, anchored at THAT PAGE rather than at the viewport.
 *
 * ⚠⚠ **This is the last thing standing between the stack and continuous mode,
 * and it is smaller than it looked.** `rotationAffine` bakes `vp.offsetX` /
 * `vp.offsetY` straight into the matrix — it rotates about the VIEWPORT origin,
 * which is correct precisely because the single-page viewport puts the page
 * there. `Viewport.tsx` computes it once, from "the page"'s rotation, and a
 * stack can hold pages with different `/Rotate` values sitting at different
 * stack offsets.
 *
 * The generalisation is a substitution, not a new derivation: a page whose box
 * starts at `(bx, by)` in stack points has its own screen origin at
 * `(offsetX + bx·scale, offsetY + by·scale)`. Feed that to the existing
 * function and every case falls out unchanged — which is why this defers to it
 * rather than restating three rotation matrices that would then have two homes.
 *
 * ⚠ `rotationAffine`'s `sw`/`sh` are the PRESENTED dims, and so are a
 * `PageBox`'s width and height (`pageLayout.ts` takes sizes with rotation
 * already applied). The two agree by construction; they did not have to, and
 * checking that was the point of reading the derivation instead of guessing.
 *
 * Returns null for an unrotated page — the caller skips the affine entirely,
 * exactly as it does today — and for a page the layout does not hold.
 */
export function pageRotationAffine(
  vp: ViewportState,
  layout: PageLayout,
  page: number,
): Affine | null {
  const b = pageBox(layout, page);
  if (!b) return null;
  const anchored: ViewportState = {
    scale: vp.scale,
    offsetX: vp.offsetX + b.x * vp.scale,
    offsetY: vp.offsetY + b.y * vp.scale,
  };
  // ⚠⚠ **SOURCE dims, and the rotation comes from the BOX.** `rotationAffine`'s
  // own header says its `sw`/`sh` are the source dims; the note that used to sit
  // here claimed a `PageBox`'s width and height were those "by construction",
  // which was never checked and is false for every rotated page. The rotation
  // used to be a parameter, which let a caller hand in a turn the layout had not
  // been built with — two owners of one fact, and the box is the one that also
  // reserved the space.
  return rotationAffine(anchored, b.rotate, b.sourceWidth, b.sourceHeight);
}
