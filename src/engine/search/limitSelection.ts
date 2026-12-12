import type { Gray } from "./visualMatch";
import type { Point } from "../scene/markup";
import type { SubpathBounds } from "../geometry/contentPoints";

/**
 * Limit by Selection (Feature_list.md §1394) — erasing the intruders.
 *
 * > On a vector PDF, this option filters out vector objects that extend out of
 * > the selection rectangle.
 *
 * You drag a box around a symbol to search for. Almost always the box also
 * catches a wall, a dimension line or a leader passing behind it — content that
 * belongs to the drawing, not to the symbol. Left in, the template matches only
 * the places where that same stray line happens to run, and the search returns
 * nothing. This paints those objects back to paper before matching.
 *
 * ## Why the geometry, not the bounds
 *
 * `subpathsOutside` decides WHICH objects intrude, from bounds alone. Erasing
 * needs their actual vertices: a wall crossing the box has a bounding box that
 * covers the whole selection, so filling it would remove the symbol too. That is
 * why `subpathsFromOperatorList` keeps vertices for the subpaths that meet the
 * selection and nothing else.
 *
 * ## Pure by design
 *
 * A raster and some polylines in, a raster out — no canvas. The failure this
 * guards against is erasing the symbol you were searching for, and that is worth
 * a test rather than an eyeball.
 */

export interface EraseOptions {
  /** Raster pixels per canonical point — the scale the Gray was rendered at. */
  scale: number;
  /** Page height in points, for the canonical (Y-up) → raster (Y-down) flip. */
  heightPts: number;
  /**
   * Half-width of the erased stroke, in raster pixels.
   *
   * ⚠ Must exceed the drawn line's own half-width or a hairline of the object
   * survives, and a leftover fragment is worse than the whole line: it still
   * breaks the match, but no longer looks like the thing you meant to remove.
   */
  radius: number;
  /** Value written for paper. */
  paper?: number;
  /**
   * Top-left of the target image within the FULL-PAGE raster, in raster pixels.
   * Defaults to (0,0) — i.e. the target is the whole page.
   *
   * ⚠ This exists so the erase can hit the CROPPED TEMPLATE and nothing else.
   * `runVisualSearch` reuses one `rasterPage` result for both the template and
   * the source page's own scan (`page === sourcePage` is the same object), so
   * erasing in place on the full-page grey would clean the searched page too:
   * the symbol's own instance would then match a cleaned template while every
   * instance on every OTHER page still carried its walls. The template is the
   * only thing §1394 wants cleaned.
   */
  originX?: number;
  originY?: number;
}

/** Canonical point → raster pixel, relative to the target image's origin.
 *  Mirrors `compare/compareRun`'s mapping, offset by the crop. */
function toRaster(p: Point, o: EraseOptions): { x: number; y: number } {
  return {
    x: p.x * o.scale - (o.originX ?? 0),
    y: (o.heightPts - p.y) * o.scale - (o.originY ?? 0),
  };
}

/**
 * Paint `subpaths` back to paper in `img`, in place.
 *
 * Subpaths with no kept vertices are skipped — they did not meet the selection,
 * so there is nothing of them inside the template to erase.
 */
export function eraseSubpaths(
  img: Gray,
  subpaths: readonly SubpathBounds[],
  options: EraseOptions,
): Gray {
  const paper = options.paper ?? 255;
  const r = Math.max(0, Math.round(options.radius));
  for (const s of subpaths) {
    const pts = s.points;
    if (!pts || pts.length < 2) continue;
    for (let i = 0; i + 1 < pts.length; i++) {
      const a = toRaster(pts[i], options);
      const b = toRaster(pts[i + 1], options);
      stroke(img, a, b, r, paper);
    }
  }
  return img;
}

/** A thick line, walked at sub-pixel steps so no gaps are left on a diagonal. */
function stroke(
  img: Gray,
  a: { x: number; y: number },
  b: { x: number; y: number },
  r: number,
  paper: number,
): void {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const dist = Math.hypot(dx, dy);
  // Half-pixel steps: a whole-pixel walk on a near-45° line skips pixels, and
  // the surviving dots read as a dotted version of the line we meant to remove.
  const steps = Math.max(1, Math.ceil(dist * 2));
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    disc(img, a.x + dx * t, a.y + dy * t, r, paper);
  }
}

function disc(img: Gray, cx: number, cy: number, r: number, paper: number): void {
  const x0 = Math.max(0, Math.floor(cx - r));
  const x1 = Math.min(img.width - 1, Math.ceil(cx + r));
  const y0 = Math.max(0, Math.floor(cy - r));
  const y1 = Math.min(img.height - 1, Math.ceil(cy + r));
  const rr = r * r;
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const ddx = x - cx;
      const ddy = y - cy;
      if (r === 0 || ddx * ddx + ddy * ddy <= rr) img.data[y * img.width + x] = paper;
    }
  }
}
