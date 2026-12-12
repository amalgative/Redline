import { test } from "node:test";
import assert from "node:assert/strict";
import {
  EMPTY_SELECTION,
  commandScope,
  describeScope,
  isSelected,
  pruneSelection,
  selectAll,
  selectedIndices,
  selectionAfterClick,
  type PageSelection,
} from "./pageSelection.ts";
import { SELF_SOURCE, type PageEntry } from "../../state/pageModelStore.ts";

/**
 * The Pages panel's selection.
 *
 * ⚠⚠ The two tests worth the file are the two that fail SILENTLY: a selection
 * held as indices naming different sheets after a reorder, and a right-click
 * outside the selection acting on the selection anyway. Both delete the wrong
 * pages without erroring.
 */

const model = (n: number): PageEntry[] =>
  Array.from({ length: n }, (_, i) => ({
    id: `p-${i}`,
    source: SELF_SOURCE,
    sourceIndex: i,
    rotate: 0,
  }));

const sel = (ids: string[], anchor: string | null = null): PageSelection => ({ ids, anchor });

/* ── ids, not indices — the reason this is not a Set<number> ─────────────── */

test("⚠⚠ A SELECTION SURVIVES A REORDER AND STILL NAMES THE SAME SHEETS", () => {
  // Held as indices, [3,4] would still be [3,4] after the sheets moved — valid
  // numbers naming different pages, and the next Delete removes the wrong ones
  // with no error at all.
  const before = model(6);
  const s = sel([before[3].id, before[4].id]);
  assert.deepEqual(selectedIndices(s, before), [3, 4]);

  // Page 0 moves to the end: everything shifts down one.
  const after = [...before.slice(1), before[0]];
  assert.deepEqual(selectedIndices(s, after), [2, 3], "the same sheets, at their new indices");
});

test("⚠⚠ a DELETED page falls out of the selection instead of pointing at its replacement", () => {
  const before = model(5);
  const s = sel([before[1].id, before[2].id]);
  const after = before.filter((e) => e.id !== "p-1");
  assert.deepEqual(selectedIndices(s, after), [1], "only the survivor, at its new index");
});

test("⚠ an INSERT above the selection shifts it, and does not join it", () => {
  const before = model(3);
  const s = sel([before[2].id]);
  const inserted: PageEntry = { id: "fresh", source: SELF_SOURCE, sourceIndex: 9, rotate: 0 };
  const after = [before[0], inserted, before[1], before[2]];
  assert.deepEqual(selectedIndices(s, after), [3], "the selected sheet moved from 2 to 3");
});

test("selectedIndices returns ascending indices whatever order the ids are in", () => {
  const m = model(5);
  assert.deepEqual(selectedIndices(sel([m[4].id, m[0].id, m[2].id]), m), [0, 2, 4]);
});

/* ── the click gestures ──────────────────────────────────────────────────── */

test("a plain click selects one page and anchors there", () => {
  const m = model(5);
  const s = selectionAfterClick(EMPTY_SELECTION, m, 2);
  assert.deepEqual(selectedIndices(s, m), [2]);
  assert.equal(s.anchor, m[2].id);
});

test("Ctrl+click adds, and Ctrl+click again removes", () => {
  const m = model(5);
  let s = selectionAfterClick(EMPTY_SELECTION, m, 1);
  s = selectionAfterClick(s, m, 3, { ctrl: true });
  assert.deepEqual(selectedIndices(s, m), [1, 3]);
  s = selectionAfterClick(s, m, 1, { ctrl: true });
  assert.deepEqual(selectedIndices(s, m), [3], "toggled off");
});

test("⚠ Ctrl+click can empty the selection, and that is a valid state", () => {
  // The commands fall back to the current page when nothing is selected, so an
  // empty selection is useful rather than something to prevent.
  const m = model(3);
  let s = selectionAfterClick(EMPTY_SELECTION, m, 0);
  s = selectionAfterClick(s, m, 0, { ctrl: true });
  assert.deepEqual(s.ids, []);
});

test("Shift+click selects the inclusive range from the anchor", () => {
  const m = model(6);
  let s = selectionAfterClick(EMPTY_SELECTION, m, 1);
  s = selectionAfterClick(s, m, 4, { shift: true });
  assert.deepEqual(selectedIndices(s, m), [1, 2, 3, 4]);
});

test("Shift+click ranges BACKWARDS too", () => {
  const m = model(6);
  let s = selectionAfterClick(EMPTY_SELECTION, m, 4);
  s = selectionAfterClick(s, m, 1, { shift: true });
  assert.deepEqual(selectedIndices(s, m), [1, 2, 3, 4]);
});

test("⚠⚠ the ANCHOR DOES NOT MOVE on Shift+click — a second one re-ranges", () => {
  // If shift moved the anchor, shift-clicking 4 then 2 would leave 2-4 selected
  // instead of 1-2: the range would creep from wherever the last one ended
  // rather than from where the user started it.
  const m = model(6);
  let s = selectionAfterClick(EMPTY_SELECTION, m, 1);
  s = selectionAfterClick(s, m, 4, { shift: true });
  s = selectionAfterClick(s, m, 2, { shift: true });
  assert.deepEqual(selectedIndices(s, m), [1, 2], "re-ranged from the original anchor");
  assert.equal(s.anchor, m[1].id);
});

test("⚠ Shift with NO anchor behaves as a plain click", () => {
  // Reachable: the first interaction with a fresh panel. Ranging from an
  // implicit page 0 would select a block the user never indicated.
  const m = model(5);
  const s = selectionAfterClick(EMPTY_SELECTION, m, 3, { shift: true });
  assert.deepEqual(selectedIndices(s, m), [3]);
});

test("⚠ Shift whose ANCHOR PAGE was deleted falls back to a plain click", () => {
  const m = model(5);
  const s = selectionAfterClick({ ids: [], anchor: "gone" }, m, 2, { shift: true });
  assert.deepEqual(selectedIndices(s, m), [2], "not a range from an index that means nothing");
});

test("a click on a page the model does not have changes nothing", () => {
  const m = model(3);
  const s = sel([m[0].id], m[0].id);
  assert.deepEqual(selectionAfterClick(s, m, 99), s);
});

/* ── what a command acts on ──────────────────────────────────────────────── */

test("⚠⚠ RIGHT-CLICKING OUTSIDE THE SELECTION ACTS ON THAT PAGE, NOT THE SELECTION", () => {
  // Getting this backwards is destructive: right-click a sheet away from the
  // selection, choose Delete, and pages the user was not looking at vanish.
  // Acting on the clicked page alone is both expected and the safe direction.
  const m = model(6);
  const s = sel([m[0].id, m[1].id]);
  assert.deepEqual(commandScope(s, m, 4), [4], "the clicked page only");
});

test("right-clicking INSIDE the selection acts on all of it", () => {
  const m = model(6);
  const s = sel([m[0].id, m[1].id, m[5].id]);
  assert.deepEqual(commandScope(s, m, 1), [0, 1, 5]);
});

test("with nothing selected a command acts on the page it was invoked on", () => {
  const m = model(4);
  assert.deepEqual(commandScope(EMPTY_SELECTION, m, 2), [2]);
});

test("isSelected answers per page", () => {
  const m = model(4);
  const s = sel([m[2].id]);
  assert.equal(isSelected(s, m, 2), true);
  assert.equal(isSelected(s, m, 1), false);
  assert.equal(isSelected(s, m, 99), false, "an index the model lacks is not selected");
});

/* ── housekeeping ────────────────────────────────────────────────────────── */

test("selectAll takes every page and anchors on the first", () => {
  const m = model(4);
  const s = selectAll(m);
  assert.deepEqual(selectedIndices(s, m), [0, 1, 2, 3]);
  assert.equal(s.anchor, m[0].id);
});

test("⚠ pruneSelection drops dead ids and returns the SAME OBJECT when nothing changed", () => {
  // Identity matters: this runs on render, and a fresh object every time would
  // churn any memo keyed on the selection.
  const m = model(4);
  const s = sel([m[1].id], m[1].id);
  assert.equal(pruneSelection(s, m), s, "unchanged selections are not re-allocated");

  const shrunk = m.slice(0, 1);
  const pruned = pruneSelection(s, shrunk);
  assert.deepEqual(pruned.ids, []);
  assert.equal(pruned.anchor, null, "an anchor whose page is gone is cleared too");
});

test("⚠ describeScope keeps the spec's noun for one page and counts a real selection", () => {
  // "Copy page 1" was the first version: precise, off-spec, and re-labelling the
  // menu on every scroll. A menu item should say what it will do only when that
  // differs from the obvious.
  assert.equal(describeScope(3), "3 pages");
  assert.equal(describeScope(1), "Pages");
  assert.equal(describeScope(0), "Pages");
});
