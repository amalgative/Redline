import { test } from "node:test";
import assert from "node:assert/strict";
import {
  MULTIVIEW_COMMANDS,
  balancedFraction,
  directionOf,
  isEnabled,
  toggledDirection,
  type MultiViewCommand,
} from "./multiView.ts";

/**
 * MultiView's decisions (§497-507).
 *
 * ⚠⚠ The tests that earn this file are about the FOUR commands that mean
 * nothing with one pane. Every one of them would "work" — run, change nothing,
 * report no error — and this repo has now paid three times in one day for a
 * control that could not fail. A disabled state is both the honest UI and the
 * probe's negative control.
 */

const one = { panes: 1, hasDocument: true };
const two = { panes: 2, hasDocument: true };

/* ── which way each split goes ───────────────────────────────────────────── */

test("§497 Split Vertical puts the new pane to the RIGHT", () => {
  // "Vertically oriented splits" — a vertical divider, and tall panes. Both
  // readings agree, which is why this one needs no argument.
  assert.equal(directionOf("splitVertical"), "right");
});

test("§499 Split Horizontal puts it BELOW", () => {
  assert.equal(directionOf("splitHorizontal"), "below");
});

test("⚠ the two splits are OPPOSITE — not the same direction twice", () => {
  // A copy-paste that left both as "right" would give a Split Horizontal that
  // splits vertically, and every "did a pane appear?" check would still pass.
  assert.notEqual(directionOf("splitVertical"), directionOf("splitHorizontal"));
});

test("§501 Toggle Split swaps the orientation, and is its own inverse", () => {
  assert.equal(toggledDirection("right"), "below");
  assert.equal(toggledDirection("below"), "right");
  for (const d of ["right", "below"] as const) {
    assert.equal(toggledDirection(toggledDirection(d)), d, "toggling twice must return");
  }
});

/* ── ⚠⚠ what is meaningless with one pane ────────────────────────────────── */

test("⚠⚠ Toggle Split, Switch, Balance and Unsplit are DISABLED with one pane", () => {
  /**
   * There is no split to reorient, nowhere to move the tab, one thing to
   * balance and no split to eliminate. Each would run and change nothing —
   * indistinguishable from broken.
   */
  for (const c of ["toggleSplit", "switch", "balance", "unsplit"] as const) {
    assert.equal(isEnabled(c, one), false, `${c} was live with a single pane`);
  }
});

test("…and ENABLED as soon as there are two", () => {
  // The other half: a permanently-disabled item is just as wrong, and this is
  // what stops the rule above being satisfied by disabling everything.
  for (const c of ["toggleSplit", "switch", "balance", "unsplit"] as const) {
    assert.equal(isEnabled(c, two), true, `${c} stayed dead with two panes`);
  }
});

test("⚠ the SPLIT commands stay live at one pane — that is what they are for", () => {
  assert.equal(isEnabled("splitVertical", one), true);
  assert.equal(isEnabled("splitHorizontal", one), true);
});

test("⚠⚠ with NO document open, every one of them is dead", () => {
  // A split of nothing is nothing. ⚠ Swept over the whole command list rather
  // than spot-checked, so a command added later cannot quietly skip this.
  for (const { command } of MULTIVIEW_COMMANDS) {
    assert.equal(
      isEnabled(command, { panes: 3, hasDocument: false }),
      false,
      `${command} was live with no document`,
    );
  }
});

test("⚠ enablement depends on the pane count, not on the command's spelling", () => {
  // Sweeps the boundary rather than testing 1 and 2 only: an off-by-one at
  // three panes would be invisible above.
  const needsTwo: MultiViewCommand[] = ["toggleSplit", "switch", "balance", "unsplit"];
  for (let panes = 1; panes <= 5; panes++) {
    for (const c of needsTwo) {
      assert.equal(
        isEnabled(c, { panes, hasDocument: true }),
        panes >= 2,
        `${c} at ${panes} panes`,
      );
    }
  }
});

/* ── §505 Balance ────────────────────────────────────────────────────────── */

test("§505 Balance gives every pane an equal share", () => {
  assert.equal(balancedFraction(2), 0.5);
  assert.equal(balancedFraction(4), 0.25);
});

test("⚠ Balance refuses a single pane rather than returning 1", () => {
  // Returning 1 would be arithmetically true and would make Balance look like a
  // command that works when there is nothing for it to do.
  assert.equal(balancedFraction(1), null);
  assert.equal(balancedFraction(0), null);
});

/* ── the command list ────────────────────────────────────────────────────── */

test("⚠ every command in the list has a distinct § and a distinct label", () => {
  // The list is the ONE source the menu and these tests share; a duplicated §
  // means two items citing the same line, which is how a mis-citation starts.
  const sections = MULTIVIEW_COMMANDS.map((c) => c.section);
  const labels = MULTIVIEW_COMMANDS.map((c) => c.label);
  assert.equal(new Set(sections).size, sections.length, `duplicate § in ${sections.join(",")}`);
  assert.equal(new Set(labels).size, labels.length);
  assert.equal(MULTIVIEW_COMMANDS.length, 6, "§497-507 is six commands");
});

test("⚠ isEnabled answers for EVERY command in the list", () => {
  // A command added to the list but missed in the switch would fall through and
  // return undefined, which reads as "disabled" and hides the omission.
  for (const { command } of MULTIVIEW_COMMANDS) {
    assert.equal(typeof isEnabled(command, two), "boolean", `${command} has no rule`);
  }
});
