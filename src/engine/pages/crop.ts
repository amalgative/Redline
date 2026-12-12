import type { PageRotation } from "../../state/pageModelStore";

/**
 * Page cropping geometry (Feature_list.md §261, §742).
 *
 * ## Which space a crop lives in, and why
 *
 * A crop is stored in the **source page's own display space, Y-up** — that is,
 * the page as its intrinsic `/Rotate` shows it, with our extra `PageEntry.rotate`
 * NOT applied. Two reasons:
 *
 * - It is the space the user drags the rectangle in (canonical space is defined
 *   by the rendered page — see `export/pageTransform.ts`), so nothing has to be
 *   converted at pick time.
 * - Leaving our own rotation out means rotating a cropped page rotates the crop
 *   WITH the content, which is what a user expects. Storing it post-rotation
 *   would strand the crop the first time the sheet was turned.
 *
 * ## Why the conversion is needed at all
 *
 * `renderPageRegion` — the only route to rendering a sub-rectangle, since
 * pdf.js's `PageViewport` isn't exported — takes its region in the page's
 * ROTATED display space, **top-down**. So a crop has to be flipped in Y and then
 * turned through the display rotation. Getting either wrong puts the cropped
 * view somewhere plausible but incorrect, which is exactly the kind of bug that
 * survives a casual look, so the mapping lives here on its own and is tested per
 * rotation.
 */

/** A crop rectangle in the source page's display space, Y-up, in PDF points. */
export interface PageCrop {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/** A top-down rectangle in the ROTATED display space, as `renderPageRegion` wants. */
export interface CropRegion {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Smallest crop we accept, in points — below this the result is unusable. */
export const MIN_CROP = 8;

/** Order the corners and clamp to the page, so a backwards drag still crops. */
export function normalizeCrop(c: PageCrop, pageW: number, pageH: number): PageCrop | null {
  const x0 = Math.max(0, Math.min(c.x0, c.x1));
  const x1 = Math.min(pageW, Math.max(c.x0, c.x1));
  const y0 = Math.max(0, Math.min(c.y0, c.y1));
  const y1 = Math.min(pageH, Math.max(c.y0, c.y1));
  if (x1 - x0 < MIN_CROP || y1 - y0 < MIN_CROP) return null;
  return { x0, y0, x1, y1 };
}

/**
 * The displayed size of a cropped page, at a given extra rotation.
 *
 * A quarter turn swaps the axes — the Pages panel and the viewport both size
 * their layout from this, so it has to agree with what the raster actually is.
 */
export function croppedSize(
  crop: PageCrop,
  rotate: PageRotation,
): { width: number; height: number } {
  const w = crop.x1 - crop.x0;
  const h = crop.y1 - crop.y0;
  return rotate === 90 || rotate === 270 ? { width: h, height: w } : { width: w, height: h };
}

/**
 * A crop → the top-down region to render, in the page's ROTATED display space.
 *
 * `pageW`/`pageH` are the page's INTRINSIC display size (its own `/Rotate`
 * applied, ours not) — the same size the crop is expressed against.
 */
export function cropRegion(
  crop: PageCrop,
  pageW: number,
  pageH: number,
  rotate: PageRotation,
): CropRegion {
  // Y-up → top-down, still unrotated by us.
  const x = crop.x0;
  const y = pageH - crop.y1;
  const w = crop.x1 - crop.x0;
  const h = crop.y1 - crop.y0;

  switch (rotate) {
    case 90:
      // Clockwise: the page's top-left corner ends up at the top-right.
      return { x: pageH - y - h, y: x, w: h, h: w };
    case 180:
      return { x: pageW - x - w, y: pageH - y - h, w, h };
    case 270:
      return { x: y, y: pageW - x - w, w: h, h: w };
    default:
      return { x, y, w, h };
  }
}

/**
 * Shift markups so they stay on the content they annotate.
 *
 * Canonical space is anchored to the crop's bottom-left corner, so cropping
 * MOVES the origin: without this every markup on the page slides by the crop
 * offset and lands away from whatever it was pointing at. The inverse is applied
 * when a crop is removed.
 */
export const cropOffset = (crop: PageCrop): { dx: number; dy: number } => ({
  dx: -crop.x0,
  dy: -crop.y0,
});
