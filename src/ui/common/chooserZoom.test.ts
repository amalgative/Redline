import { test } from "node:test";
import assert from "node:assert/strict";
import { offsetForCentre, viewCentre } from "./chooserZoom.ts";

/**
 * Zooming the chooser's preview must keep looking at the same thing.
 *
 * ⚠⚠ **The bug these exist for produced NO wrong number — it produced the same
 * number twice.** The centre was measured and restored in one effect keyed on
 * the zoom, which React runs after the new width is laid out, so both halves
 * divided and multiplied by the same `scrollWidth` and the offsets never moved.
 * Seen by photographing the panel: from Fit, one zoom to 2× and it was looking
 * at the page's top-left corner.
 *
 * ⚠ These pin the arithmetic. That `holdCentre` is CALLED before the state
 * changes — the actual fix — has no DOM here to be checked in, and was seen in
 * the built app instead.
 */

/** A 260×340 panel with the page fitted inside it: no overflow, no scroll. */
const FIT = {
  scrollLeft: 0,
  scrollTop: 0,
  clientWidth: 260,
  clientHeight: 340,
  scrollWidth: 260,
  scrollHeight: 340,
};
/** The same panel with the image at 2×. */
const TWICE = { clientWidth: 260, clientHeight: 340, scrollWidth: 520, scrollHeight: 680 };

test("⚠ at Fit the middle of the panel is the middle of the page", () => {
  assert.deepEqual(viewCentre(FIT), { cx: 0.5, cy: 0.5 });
});

test("⚠⚠ zooming from Fit keeps the CENTRE, not the corner", () => {
  const { left, top } = offsetForCentre(viewCentre(FIT), TWICE);
  assert.equal(left, 130, "0.5 × 520 − 130 — half the overflow, so the middle stays put");
  assert.equal(top, 170);
  // The corner is what the broken version produced, so say so out loud.
  assert.notEqual(left, 0);
});

test("⚠⚠ measuring AFTER the resize is an identity — the shape of the original defect", () => {
  /**
   * This is the old code, written out: take the centre from the NEW layout and
   * put it back into the NEW layout. Whatever the scroll offsets are, they are
   * exactly what comes out — which is why nothing looked wrong in the source.
   */
  const after = { ...TWICE, scrollLeft: 41, scrollTop: 7 };
  const { left, top } = offsetForCentre(viewCentre(after), after);
  assert.equal(left, 41);
  assert.equal(top, 7);
});

test("⚠ a centre taken while panned to the bottom-right survives the zoom", () => {
  const panned = { ...TWICE, scrollLeft: 260, scrollTop: 340 };
  const centre = viewCentre(panned);
  assert.deepEqual(centre, { cx: 0.75, cy: 0.75 });
  const at4x = { clientWidth: 260, clientHeight: 340, scrollWidth: 1040, scrollHeight: 1360 };
  assert.deepEqual(offsetForCentre(centre, at4x), { left: 650, top: 850 });
});

test("⚠ zooming back OUT past fit clamps at zero rather than going negative", () => {
  // Fit is where the content is smaller than the box; the browser would take 0
  // silently, and a negative here would be a number no reader could check.
  assert.deepEqual(offsetForCentre({ cx: 0.5, cy: 0.5 }, FIT), { left: 0, top: 0 });
  assert.deepEqual(offsetForCentre({ cx: 0, cy: 0 }, TWICE), { left: 0, top: 0 });
});

test("⚠ an unlaid-out box (zero size) does not divide by zero", () => {
  const empty = {
    scrollLeft: 0,
    scrollTop: 0,
    clientWidth: 0,
    clientHeight: 0,
    scrollWidth: 0,
    scrollHeight: 0,
  };
  assert.deepEqual(viewCentre(empty), { cx: 0, cy: 0 });
});
