import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_SNAP_ON, NO_SNAP, anySnap, snapKindsOf, snapPatch, snapSummary, toggleSnap, toggleSnapKind, type SnapBehavior } from "./snapToggle.ts";
import { parseSettings } from "./schema.ts";

/** The status bar's Snap button — the decision. The button itself is `probe-snapbutton.mjs`. */

const b = (grid: boolean, markup: boolean, content: boolean, remembered = NO_SNAP): SnapBehavior => ({
  snapToGrid: grid,
  snapToMarkup: markup,
  snapToContent: content,
  snapRemembered: remembered,
});

test("⛔ off, then on again, gives back exactly the kinds that were on", () => {
  const start = b(true, false, true);
  const off = toggleSnap(start);
  assert.deepEqual(snapKindsOf(off), NO_SNAP, "the button did not turn every kind off");
  const on = toggleSnap(off);
  assert.deepEqual(snapKindsOf(on), { grid: true, markup: false, content: true });
});

test("with nothing ever remembered the button turns on OBJECT snapping — markups and content, not the grid", () => {
  const on = toggleSnap(b(false, false, false));
  assert.deepEqual(snapKindsOf(on), DEFAULT_SNAP_ON);
  assert.equal(on.snapToGrid, false, "a grid snap with no grid showing moves things to places nobody can see");
});

test("⚠ the note is written by ANY route from some to none — unticking the last kind in a menu counts", () => {
  const one = b(false, true, false);
  const none = toggleSnapKind(one, "markup");
  assert.ok(!anySnap(snapKindsOf(none)));
  assert.deepEqual(none.snapRemembered, { grid: false, markup: true, content: false });
  assert.deepEqual(snapKindsOf(toggleSnap(none)), { grid: false, markup: true, content: false }, "the button did not bring back the kind the menu turned off");
});

test("⚠ the note is NEVER an empty set, and changing kinds while on does not touch it", () => {
  const remembered = { grid: true, markup: false, content: false };
  const start = b(false, true, true, remembered);
  assert.deepEqual(toggleSnapKind(start, "grid").snapRemembered, remembered, "some → some rewrote the note");
  assert.deepEqual(snapPatch(b(false, false, false, remembered), NO_SNAP).snapRemembered, remembered, "none → none emptied the note");
});

test("a kind ticked while snapping is off turns the button on with just that kind", () => {
  const on = toggleSnapKind(b(false, false, false, { grid: true, markup: true, content: true }), "content");
  assert.deepEqual(snapKindsOf(on), { grid: false, markup: false, content: true });
});

test("the tooltip says what is on, in words", () => {
  assert.equal(snapSummary(NO_SNAP), "Snapping is off — click to turn it on");
  assert.equal(snapSummary({ grid: false, markup: true, content: true }), "Snapping to markups and PDF content — click to turn it off");
  assert.equal(snapSummary({ grid: true, markup: true, content: true }), "Snapping to grid, markups and PDF content — click to turn it off");
  assert.equal(snapSummary({ grid: true, markup: false, content: false }), "Snapping to grid — click to turn it off");
});

test("settings: the note and the status-bar switch survive a round trip, and old settings get the defaults", () => {
  const old = parseSettings({});
  assert.deepEqual(old.behavior.snapRemembered, NO_SNAP, "a settings file from before this had a note");
  assert.equal(old.layout.statusBar.snap, true, "the Snap button is not shown by default");
  const kept = parseSettings({ behavior: { snapRemembered: { grid: true, markup: false, content: true } }, layout: { statusBar: { snap: false } } });
  assert.deepEqual(kept.behavior.snapRemembered, { grid: true, markup: false, content: true });
  assert.equal(kept.layout.statusBar.snap, false);
  // A damaged note is dropped field by field, never thrown on.
  assert.deepEqual(parseSettings({ behavior: { snapRemembered: { grid: "yes", markup: true } } }).behavior.snapRemembered, { grid: false, markup: true, content: false });
});
