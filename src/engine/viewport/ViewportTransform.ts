/**
 * Viewport transform — the single owner of the screen <-> document mapping.
 *
 * Screen space: CSS pixels of the viewport element, origin top-left, Y-DOWN.
 * Document space (canonical, per plan.md §3): PDF points, origin bottom-left,
 * Y-UP. The Y-flip lives ONLY here — every tool/exporter reads document space
 * and never re-flips.
 *
 * The affine maps a document/bitmap point (x, y measured from the page's TOP-left
 * in points) to screen: screen = offset + scale * point. `pdfToScreen` /
 * `screenToPdf` additionally apply the Y-up flip using the page height.
 */
export interface ViewportState {
  /** 1.0 = 100%. */
  scale: number;
  /** Pan translation in screen (CSS) pixels. */
  offsetX: number;
  offsetY: number;
}

export const MIN_ZOOM = 0.1;
export const MAX_ZOOM = 64;

export const clampScale = (s: number): number =>
  Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, s));

/**
 * Cursor-anchored zoom: keeps the point under (mouseX, mouseY) — in screen CSS
 * px — stationary while the world scales around it.
 */
export function zoomAt(
  vp: ViewportState,
  mouseX: number,
  mouseY: number,
  factor: number,
): ViewportState {
  const newScale = clampScale(vp.scale * factor);
  const k = newScale / vp.scale;
  return {
    scale: newScale,
    offsetX: mouseX - (mouseX - vp.offsetX) * k,
    offsetY: mouseY - (mouseY - vp.offsetY) * k,
  };
}

/** Pan by a screen-space delta. */
export const pan = (vp: ViewportState, dx: number, dy: number): ViewportState => ({
  ...vp,
  offsetX: vp.offsetX + dx,
  offsetY: vp.offsetY + dy,
});

/**
 * Hold the content inside the viewport — the END STOP a scroll has and a pan
 * does not.
 *
 * ⚠⚠ **`pan` is unbounded, and in a continuous column that is user-visible.**
 * The wheel is how C6 scrolls the column, so running off the last sheet is a
 * normal gesture, not an unlucky one: measured on a 21-sheet set, twelve notches
 * put the viewport 100% empty, and it stayed empty through +10 s, through
 * further notches, and through scrolling all the way back — because the way back
 * is as unbounded as the way out and the distance is invisible to the reader.
 * Only Fit page recovered it. Nothing threw; there was simply no paper anywhere
 * near the window.
 *
 * ⚠ **Single-page mode does the same** and is deliberately NOT clamped by this.
 * Panning a drawing off into space is ordinary CAD behaviour that people use,
 * and the wheel there is a pan. In a column the wheel is a SCROLL, and a scroll
 * stops at the ends. That difference is the whole scope of this function.
 *
 * The band per axis, where `span` is the content's on-screen size:
 *   - `span ≥ view` — offset ∈ [view − span, 0]: neither end may pass the frame.
 *   - `span < view` — offset ∈ [0, view − span]: the content is smaller than the
 *     window, so it may sit anywhere in it but may not leave.
 *
 * Both are `[min(0, view − span), max(0, view − span)]`, which is why there is
 * no branch here — the same expression states both cases.
 */
export function clampPan(
  vp: ViewportState,
  content: { width: number; height: number },
  view: { width: number; height: number },
): ViewportState {
  const axis = (offset: number, contentSize: number, viewSize: number): number => {
    const slack = viewSize - contentSize * vp.scale;
    return Math.max(Math.min(slack, 0), Math.min(Math.max(slack, 0), offset));
  };
  return {
    ...vp,
    offsetX: axis(vp.offsetX, content.width, view.width),
    offsetY: axis(vp.offsetY, content.height, view.height),
  };
}

/** Screen (CSS px) -> document (PDF points, Y-up from page bottom-left). */
export function screenToPdf(
  vp: ViewportState,
  pageHeight: number,
  sx: number,
  sy: number,
): { x: number; y: number } {
  const bx = (sx - vp.offsetX) / vp.scale; // from page top-left, Y-down
  const by = (sy - vp.offsetY) / vp.scale;
  return { x: bx, y: pageHeight - by }; // flip to Y-up
}

/** Document (PDF points, Y-up) -> screen (CSS px). */
export function pdfToScreen(
  vp: ViewportState,
  pageHeight: number,
  x: number,
  y: number,
): { x: number; y: number } {
  const by = pageHeight - y; // flip back to Y-down bitmap space
  return { x: vp.offsetX + x * vp.scale, y: vp.offsetY + by * vp.scale };
}

/** Fit a page of the given size into a viewport of (w, h) CSS px, centered. */
export function fitPage(
  pageWidth: number,
  pageHeight: number,
  w: number,
  h: number,
  margin = 24,
): ViewportState {
  const scale = clampScale(
    Math.min((w - margin * 2) / pageWidth, (h - margin * 2) / pageHeight),
  );
  return {
    scale,
    offsetX: (w - pageWidth * scale) / 2,
    offsetY: (h - pageHeight * scale) / 2,
  };
}

/**
 * Fit the page WIDTH to the viewport (fill horizontal), pinned to the top so the
 * page can scroll down. Centered horizontally.
 */
export function fitWidth(
  pageWidth: number,
  _pageHeight: number,
  w: number,
  _h: number,
  margin = 24,
): ViewportState {
  const scale = clampScale((w - margin * 2) / pageWidth);
  return {
    scale,
    offsetX: (w - pageWidth * scale) / 2,
    offsetY: margin,
  };
}

/** Set an absolute zoom level, keeping the given screen anchor stationary. */
export function zoomTo(
  vp: ViewportState,
  anchorX: number,
  anchorY: number,
  targetScale: number,
): ViewportState {
  return zoomAt(vp, anchorX, anchorY, clampScale(targetScale) / vp.scale);
}
