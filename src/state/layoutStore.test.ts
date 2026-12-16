import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import {
  MARKUPS_MAX_H,
  MARKUPS_MIN_H,
  PAGES_THUMB_MAX,
  PAGES_THUMB_MIN,
  useLayoutStore,
} from "./layoutStore.ts";

/**
 * UI layout state — the two clamps and the three-state sort cycle.
 *
 * ⚠⚠ **The clamps are the only thing between a drag and an unusable window.**
 * `setMarkupsHeight` and `setPagesThumbSize` are wired to drag handles, so they
 * receive whatever a pointer produces — including values past either end and,
 * on a fast drag out of the window, NaN. A height of 5000 buries the canvas; a
 * height of −40 collapses it to nothing with no way back, because the handle
 * that would fix it has gone too. Neither throws.
 *
 * So both are swept across their whole range and past both ends, rather than
 * spot-checked at the bounds an author happened to think of.
 *
 * ⚠ **The sort cycle is a state machine** (`asc → desc → off`) with a fourth
 * transition that is easy to miss: clicking a DIFFERENT column must restart at
 * ascending rather than continuing the previous column's phase. Driven as a
 * sequence here, because that is how it fails.
 */

const INITIAL_MARKUPS_COLLAPSED = useLayoutStore.getState().markupsCollapsed;

const s = () => useLayoutStore.getState();

beforeEach(() => {
  useLayoutStore.setState({
    markupsCollapsed: false, markupsHeight: 220, pagesThumbSize: 120,
    markupColVis: {}, markupColOrder: [], markupsSortCol: null, markupsSortDir: 1, markupsGroupBy: null,
  });
});

test("Markups List starts minimized on startup by default", () => {
  assert.equal(INITIAL_MARKUPS_COLLAPSED, true);
});

test("⚠⚠ setMarkupsHeight SWEEP: clamped into range for every input, including past both ends", () => {
  for (let h = -200; h <= 1200; h += 7) {
    s().setMarkupsHeight(h);
    const got = s().markupsHeight;
    assert.ok(got >= MARKUPS_MIN_H && got <= MARKUPS_MAX_H, `height ${h} produced ${got}, outside the range`);
    // Inside the range it must be honoured exactly — a clamp that also rounds
    // would make the drag feel like it sticks.
    if (h >= MARKUPS_MIN_H && h <= MARKUPS_MAX_H) assert.equal(got, h, `height ${h} was altered`);
  }
  s().setMarkupsHeight(MARKUPS_MIN_H);
  assert.equal(s().markupsHeight, MARKUPS_MIN_H, "the minimum itself must be reachable");
  s().setMarkupsHeight(MARKUPS_MAX_H);
  assert.equal(s().markupsHeight, MARKUPS_MAX_H, "the maximum itself must be reachable");
});

test("⚠⚠ setPagesThumbSize SWEEP: same, for the Pages panel thumbnail slider", () => {
  for (let v = -100; v <= 600; v += 3) {
    s().setPagesThumbSize(v);
    const got = s().pagesThumbSize;
    assert.ok(got >= PAGES_THUMB_MIN && got <= PAGES_THUMB_MAX, `size ${v} produced ${got}`);
    if (v >= PAGES_THUMB_MIN && v <= PAGES_THUMB_MAX) assert.equal(got, v, `size ${v} was altered`);
  }
});

test("⚠ the ranges are sane — a min above a max would clamp everything to one value", () => {
  assert.ok(MARKUPS_MIN_H < MARKUPS_MAX_H, "markups height range is inverted");
  assert.ok(PAGES_THUMB_MIN < PAGES_THUMB_MAX, "thumb size range is inverted");
  assert.ok(MARKUPS_MIN_H > 0 && PAGES_THUMB_MIN > 0, "a zero floor collapses the panel irrecoverably");
});

test("⚠⚠ the sort cycle is asc → desc → OFF, and a different column RESTARTS at asc", () => {
  assert.equal(s().markupsSortCol, null, "natural order to begin with");

  s().cycleMarkupSort("subject");
  assert.deepEqual([s().markupsSortCol, s().markupsSortDir], ["subject", 1], "first click sorts ascending");
  s().cycleMarkupSort("subject");
  assert.deepEqual([s().markupsSortCol, s().markupsSortDir], ["subject", -1], "second click reverses");
  s().cycleMarkupSort("subject");
  assert.deepEqual([s().markupsSortCol, s().markupsSortDir], [null, 1], "third click clears to natural order");

  // ⚠ The transition that is easy to lose: switching columns must not inherit
  // the previous column's direction, or the first click on a new column
  // silently sorts descending.
  s().cycleMarkupSort("author");
  s().cycleMarkupSort("author"); // now descending
  s().cycleMarkupSort("page");
  assert.deepEqual([s().markupsSortCol, s().markupsSortDir], ["page", 1], "a new column must start ascending");
});

test("a stated sort — the header menu's Ascending / Descending / Clear — lands as stated", () => {
  s().setMarkupSort("subject", -1);
  assert.deepEqual([s().markupsSortCol, s().markupsSortDir], ["subject", -1], "descending in one step, not two clicks");
  s().setMarkupSort("subject", 1);
  assert.deepEqual([s().markupsSortCol, s().markupsSortDir], ["subject", 1]);
  // ⚠ Clearing must not leave a direction behind for the next column's first click to inherit.
  s().setMarkupSort("page", -1);
  s().setMarkupSort(null, -1);
  assert.deepEqual([s().markupsSortCol, s().markupsSortDir], [null, 1]);
});

test("⚠ the sort cycle RETURNS to its start after three clicks, for any column", () => {
  // A cycle that does not close leaves a column stuck in a state the user
  // cannot clear by clicking.
  for (const col of ["subject", "author", "page", "layer"]) {
    useLayoutStore.setState({ markupsSortCol: null, markupsSortDir: 1 });
    for (let i = 0; i < 3; i++) s().cycleMarkupSort(col);
    assert.deepEqual([s().markupsSortCol, s().markupsSortDir], [null, 1], `${col} did not return to natural order`);
  }
});

test("⚠⚠ setMarkupColVis MERGES — replacing the map would reset every other column", () => {
  s().setMarkupColVis("subject", false);
  s().setMarkupColVis("author", true);
  s().setMarkupColVis("page", false);
  assert.deepEqual(s().markupColVis, { subject: false, author: true, page: false });
  // Re-setting one must leave the rest alone.
  s().setMarkupColVis("subject", true);
  assert.deepEqual(s().markupColVis, { subject: true, author: true, page: false });
});

test("⚠ an ABSENT column is absent, not false — the map holds OVERRIDES only", () => {
  // The store's own comment: a column not in the map falls back to its own
  // `defaultVisible`. Writing `false` for unknown columns would force every new
  // column hidden regardless of its default.
  assert.deepEqual(s().markupColVis, {}, "the override map starts empty");
  s().setMarkupColVis("subject", true);
  assert.ok(!("author" in s().markupColVis), "setting one column must not materialise others");
});

test("⚠ toggleMarkups flips, and setMarkupsCollapsed sets absolutely", () => {
  assert.equal(s().markupsCollapsed, false);
  s().toggleMarkups();
  assert.equal(s().markupsCollapsed, true);
  s().toggleMarkups();
  assert.equal(s().markupsCollapsed, false);
  // The absolute setter must not depend on the current value — it is used to
  // restore a saved layout, where a toggle would land wrong half the time.
  s().setMarkupsCollapsed(true);
  s().setMarkupsCollapsed(true);
  assert.equal(s().markupsCollapsed, true, "setting true twice must stay true");
});

test("⚠ setMarkupColOrder replaces wholesale — the ORDER is a list, not a merge", () => {
  s().setMarkupColOrder(["page", "subject"]);
  assert.deepEqual(s().markupColOrder, ["page", "subject"]);
  s().setMarkupColOrder(["author"]);
  assert.deepEqual(s().markupColOrder, ["author"], "the order must be replaced, not appended to");
  s().setMarkupColOrder([]);
  assert.deepEqual(s().markupColOrder, [], "an empty order means 'natural', not 'unchanged'");
});
