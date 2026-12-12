/**
 * Where the preview is LOOKING, so a zoom can put it back.
 *
 * ⚠ Its own module rather than lines inside `ChooserThumbnail`, for the reason
 * `fileDialogModel.ts` is one: a component with no DOM in this suite cannot be
 * tested, and this arithmetic was wrong in a way that looked right — see
 * `viewCentre` below. Portable with the shell it belongs to.
 */

/** Where a scroll box is looking, as a fraction of its content. */
export interface ViewCentre {
  cx: number;
  cy: number;
}

/**
 * The fraction of the content currently under the middle of the box.
 *
 * ⚠⚠ **This must be measured BEFORE the content resizes, and it was not.** The
 * old code did the whole thing in one effect keyed on the zoom, which React
 * runs after the new width is already laid out — so it divided by the NEW
 * `scrollWidth` and then multiplied the same number back, an identity that
 * moved the scroll offsets not one pixel. Photographed: from Fit, one zoom to
 * 2× and the panel was looking at the page's top-LEFT CORNER, which is the
 * exact symptom the effect's own comment says it exists to prevent.
 */
export function viewCentre(el: {
  scrollLeft: number;
  scrollTop: number;
  clientWidth: number;
  clientHeight: number;
  scrollWidth: number;
  scrollHeight: number;
}): ViewCentre {
  return {
    cx: (el.scrollLeft + el.clientWidth / 2) / Math.max(1, el.scrollWidth),
    cy: (el.scrollTop + el.clientHeight / 2) / Math.max(1, el.scrollHeight),
  };
}

/**
 * The scroll offsets that put `centre` back under the middle, at whatever size
 * the content is NOW.
 *
 * ⚠ Clamped at zero: at Fit the content is smaller than the box, so the honest
 * answer is negative and the browser would silently take 0 anyway — saying so
 * here keeps the arithmetic testable without a DOM.
 */
export function offsetForCentre(
  centre: ViewCentre,
  el: { clientWidth: number; clientHeight: number; scrollWidth: number; scrollHeight: number },
): { left: number; top: number } {
  return {
    left: Math.max(0, centre.cx * el.scrollWidth - el.clientWidth / 2),
    top: Math.max(0, centre.cy * el.scrollHeight - el.clientHeight / 2),
  };
}

