/**
 * The camera a plot preview looks at its paper through — PORTABLE.
 *
 * ⚠⚠ **Pure geometry, and that is the whole reason it is here.** Panning,
 * zooming and framing a sheet of paper are the same arithmetic in Draft, Editor
 * and Manage; a shared preview component cannot own its own pan and zoom
 * without them, and `portable.test.ts` will not let it reach into
 * `engine/export/` to borrow theirs.
 *
 * ⚠ **So the dependency runs engine → here**, not the other way about.
 * `engine/export/plotCanvas.ts` imports these and re-exports them under the
 * names it always used, which is what let this move without touching a single
 * call site or test. The alternative — a second copy of `paperToDevice` on the
 * portable side — is two implementations of the transform that decides where
 * ink lands, and this repo has spent whole sessions on exactly that shape.
 *
 * ⚠ Nothing here knows what a Drawing, a Layout, a sheet or a PDF is. It knows
 * a rectangle of paper and a canvas.
 */

/** A point on the paper, in the paper's own units. */
export interface PaperPoint {
  x: number;
  y: number;
}

/** A rectangle of paper, in the paper's own units. */
export interface PaperArea {
  min: PaperPoint;
  max: PaperPoint;
}

/**
 * What part of the paper the preview is looking at.
 *
 * A camera rather than a fitted rectangle, because a drafter checking a
 * hairline or a small note has to be able to get close to it — "the whole
 * sheet, fitted" is then one particular camera rather than the only one
 * available.
 */
export interface PreviewCamera {
  /** Device pixels per paper unit. */
  scale: number;
  /** The paper point at the centre of the canvas. */
  center: PaperPoint;
  /** Canvas size in device pixels. */
  width: number;
  height: number;
}

/**
 * The camera that shows all of `rect` with a margin.
 *
 * ⚠ **The margin is a FRACTION**, for the reason `LAYOUT Fit` gives: a fixed
 * border is a hairline on an ARCH-D measured in inches and half the window on an
 * ISO A3 measured in millimetres.
 */
export function fitCamera(
  rect: PaperArea,
  width: number,
  height: number,
  margin = 0.06,
): PreviewCamera {
  const w = Math.max(rect.max.x - rect.min.x, 1e-9);
  const h = Math.max(rect.max.y - rect.min.y, 1e-9);
  const usable = 1 - margin * 2;
  const scale = Math.min((width * usable) / w, (height * usable) / h);
  return {
    scale: scale > 0 ? scale : 1,
    center: { x: (rect.min.x + rect.max.x) / 2, y: (rect.min.y + rect.max.y) / 2 },
    width,
    height,
  };
}

/** Paper units → canvas pixels. The Y axis flips: paper is up, a canvas is down. */
export function paperToDevice(cam: PreviewCamera, p: PaperPoint): PaperPoint {
  return {
    x: cam.width / 2 + (p.x - cam.center.x) * cam.scale,
    y: cam.height / 2 - (p.y - cam.center.y) * cam.scale,
  };
}

/** Canvas pixels → paper units, for a pointer. */
export function deviceToPaper(cam: PreviewCamera, p: PaperPoint): PaperPoint {
  return {
    x: cam.center.x + (p.x - cam.width / 2) / cam.scale,
    y: cam.center.y - (p.y - cam.height / 2) / cam.scale,
  };
}

/**
 * WHERE ON THE PAPER the plot sits (added 2026-08-12; the usual CAD Plot offset).
 *
 * ⚠⚠ **`centered` and the offsets are EXCLUSIVE, as in other CAD programs.**
 * With Center on, the offset is computed rather than typed and the fields are
 * disabled; with it off, the plot's lower-left corner sits `offsetX` / `offsetY`
 * in from the page's. Letting a drafter type an offset AND tick Center gives two
 * answers to one question, and whichever wins, the other reading is on screen
 * looking authoritative.
 */
export interface PlotPlacement {
  /** ⚠ TRUE is the default everywhere — Draft centred, hard-coded, until now. */
  readonly centered: boolean;
  /** From the page's left edge, in the sheet's own paper units. Ignored when centred. */
  readonly offsetX: number;
  /** From the page's BOTTOM edge, in paper units. ⚠ Y is UP, like the page. */
  readonly offsetY: number;
}

/** What every caller had before offsets existed, and still the default. */
export const CENTERED: PlotPlacement = { centered: true, offsetX: 0, offsetY: 0 };

/**
 * Where the sheet's own minimum corner lands ON THE PAGE.
 *
 * ⚠⚠ **The one answer to "where does the sheet sit on the paper".** The preview
 * said something else for a day and what a drafter saw was a blank sheet of
 * paper. Draft's PDF writer used to say `originX = page.min.x - (paperW /
 * factor - sheetW) / 2` and mean this from the other side — **it calls this
 * now**, because an offset added to two copies of one rule is two chances for
 * the picture and the file to disagree about where the ink went, and this repo
 * has paid for that seam twice.
 *
 * ⚠ Centred is still the default. A corner is the one placement that reads as a
 * mistake rather than a decision, and the established CAD programs centre too.
 */
export function sheetOriginOnPage(
  page: PaperArea,
  sheet: PaperArea,
  factor: number,
  placement: PlotPlacement = CENTERED,
): PaperPoint {
  if (!placement.centered) {
    // ⚠ From the page's own minimum corner, which is the WINDOW's corner when a
    // window was picked — not a hard-coded zero. An offset means "in from the
    // edge of the paper", and the paper is whatever this plot produces.
    return {
      x: page.min.x + finite(placement.offsetX),
      y: page.min.y + finite(placement.offsetY),
    };
  }
  return {
    x: page.min.x + (page.max.x - page.min.x - (sheet.max.x - sheet.min.x) * factor) / 2,
    y: page.min.y + (page.max.y - page.min.y - (sheet.max.y - sheet.min.y) * factor) / 2,
  };
}

/**
 * ⚠ A non-finite offset places the sheet nowhere and paints nothing, with no
 * error anywhere — the same failure `scaleFactor` guards against. An empty
 * number box is `NaN` on the way to being a number, and it reaches here.
 */
const finite = (n: number): number => (Number.isFinite(n) ? n : 0);

/**
 * The camera the SHEET is drawn through, derived from the one the page is.
 *
 * ⚠⚠ **Derived, never a second camera.** The preview once held two — the paper
 * through the view's and the sheet through one centred on itself — and they
 * agreed only when the view happened to be centred on the page. This is the
 * inverse of "sheet point → page point", so the sheet cannot land anywhere but
 * where `sheetOriginOnPage` puts it, for any camera at all.
 */
export function sheetCamera(
  cam: PreviewCamera,
  page: PaperArea,
  sheet: PaperArea,
  factor: number,
  placement: PlotPlacement = CENTERED,
): PreviewCamera {
  const origin = sheetOriginOnPage(page, sheet, factor, placement);
  return {
    ...cam,
    scale: cam.scale * factor,
    center: {
      x: sheet.min.x + (cam.center.x - origin.x) / factor,
      y: sheet.min.y + (cam.center.y - origin.y) / factor,
    },
  };
}

/**
 * A point of the PAGE back in the sheet's own coordinates.
 *
 * ⚠ What a plot window is picked in. The drafter drags on the page and means a
 * rectangle of the SHEET; with a paper chosen those are different numbers, and
 * reading the first as the second crops the plot to a rectangle nobody drew.
 */
export function pageToSheet(
  page: PaperArea,
  sheet: PaperArea,
  factor: number,
  p: PaperPoint,
  placement: PlotPlacement = CENTERED,
): PaperPoint {
  const origin = sheetOriginOnPage(page, sheet, factor, placement);
  return { x: sheet.min.x + (p.x - origin.x) / factor, y: sheet.min.y + (p.y - origin.y) / factor };
}

/** Zoom about a fixed pixel, so the paper under the cursor stays under it. */
export function zoomAt(cam: PreviewCamera, at: PaperPoint, factor: number): PreviewCamera {
  const before = deviceToPaper(cam, at);
  const scale = Math.min(Math.max(cam.scale * factor, 1e-6), 1e9);
  const after = deviceToPaper({ ...cam, scale }, at);
  return {
    ...cam,
    scale,
    center: { x: cam.center.x + before.x - after.x, y: cam.center.y + before.y - after.y },
  };
}
