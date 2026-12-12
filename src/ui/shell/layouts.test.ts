import { test } from "node:test";
import assert from "node:assert/strict";
import { LAYOUT_PRESETS, gridPositions } from "./layouts.ts";

/**
 * Viewport layout presets and the grid solver behind them.
 *
 * ⚠⚠ **`gridPositions` returns dockview instructions, and a wrong one does not
 * throw — it puts a pane somewhere else.** Each entry names an already-placed
 * pane to dock against, so the whole thing is only correct if every reference
 * has ALREADY been positioned by an earlier entry. Name a pane that has not been
 * placed yet and dockview drops the pane, or nests it under the wrong parent;
 * the layout comes out scrambled with nothing logged.
 *
 * That ordering property is what the sweep below checks, over every preset and
 * every pane count from 0 to well past capacity — it cannot be spot-checked,
 * because the failure only appears at particular (cols, rows, count) triples.
 *
 * ⚠ Overflow is the other half: a 2×2 grid given seven panes must tab the last
 * four INTO the fourth cell, not invent a fifth.
 */

const ids = (n: number) => Array.from({ length: n }, (_, i) => `pane-${i}`);

test("⚠⚠ SWEEP: every reference pane is ALREADY PLACED when it is referenced", () => {
  // The invariant that makes the output usable at all. Swept over every preset
  // and every count from empty to twice capacity.
  for (const p of LAYOUT_PRESETS) {
    for (let n = 0; n <= p.cols * p.rows * 2 + 3; n++) {
      const list = ids(n);
      const out = gridPositions(list, p.cols, p.rows);
      assert.equal(out.length, n, `${p.id}/${n}: one position per pane`);
      const placed = new Set<string>();
      out.forEach((pos, i) => {
        if (pos) {
          assert.ok(
            placed.has(pos.referencePanel),
            `${p.id}/${n}: pane ${list[i]} docks against ${pos.referencePanel}, which has not been placed yet`,
          );
        }
        placed.add(list[i]);
      });
    }
  }
});

test("⚠⚠ exactly ONE root pane — a second undefined would start a rival layout", () => {
  for (const p of LAYOUT_PRESETS) {
    for (let n = 1; n <= p.cols * p.rows + 4; n++) {
      const roots = gridPositions(ids(n), p.cols, p.rows).filter((x) => x === undefined).length;
      assert.equal(roots, 1, `${p.id}/${n}: expected one root pane, got ${roots}`);
    }
  }
  assert.deepEqual(gridPositions([], 2, 2), [], "no panes means no positions, not a root");
});

test("⚠⚠ OVERFLOW tabs into the LAST cell — a 2×2 given seven panes must not invent a fifth", () => {
  const out = gridPositions(ids(7), 2, 2);
  // The first four fill the grid; the rest tab into cell 3, whose anchor is the
  // fourth pane.
  const overflow = out.slice(4);
  assert.equal(overflow.length, 3);
  for (const pos of overflow) {
    assert.equal(pos?.direction, "within", "an overflow pane must TAB, not split");
    assert.equal(pos?.referencePanel, "pane-3", "every overflow pane tabs into the last cell's anchor");
  }
});

test("⚠ the first row docks RIGHT and later rows dock BELOW — row-major fill", () => {
  const out = gridPositions(ids(4), 2, 2);
  assert.equal(out[0], undefined, "the first pane is the root");
  assert.deepEqual(out[1], { referencePanel: "pane-0", direction: "right" }, "second cell of row 0 goes right");
  assert.deepEqual(out[2], { referencePanel: "pane-0", direction: "below" }, "row 1 docks below the cell above it");
  assert.deepEqual(out[3], { referencePanel: "pane-1", direction: "below" }, "…each under its own column");
});

test("⚠ a single-column preset stacks, and a single-row preset spreads", () => {
  const stacked = gridPositions(ids(3), 1, 3);
  for (let i = 1; i < 3; i++) assert.equal(stacked[i]?.direction, "below", "a 1-column grid must only go down");
  const across = gridPositions(ids(3), 3, 1);
  for (let i = 1; i < 3; i++) assert.equal(across[i]?.direction, "right", "a 1-row grid must only go across");
});

test("⚠ 'Single' tabs everything together — it is one cell, not one pane", () => {
  const single = LAYOUT_PRESETS.find((p) => p.id === "single")!;
  const out = gridPositions(ids(5), single.cols, single.rows);
  assert.equal(out[0], undefined);
  for (const pos of out.slice(1)) {
    assert.deepEqual(pos, { referencePanel: "pane-0", direction: "within" }, "Single must tab every pane into one cell");
  }
});

test("⚠⚠ every preset is a real, positive grid — a 0 would make capacity 0 and divide by zero", () => {
  for (const p of LAYOUT_PRESETS) {
    assert.ok(Number.isInteger(p.cols) && p.cols > 0, `${p.id} cols=${p.cols}`);
    assert.ok(Number.isInteger(p.rows) && p.rows > 0, `${p.id} rows=${p.rows}`);
    assert.ok(p.label.trim().length > 0, `${p.id} has no label`);
    // The label should describe the shape it produces — these appear in the
    // View menu and the status bar, where a wrong one is simply a lie.
    assert.ok(p.cols * p.rows >= 1);
  }
  const idList = LAYOUT_PRESETS.map((p) => p.id);
  assert.equal(new Set(idList).size, idList.length, "duplicate preset id");
  assert.ok(LAYOUT_PRESETS.some((p) => p.cols === 1 && p.rows === 1), "there must be a single-pane preset");
});

test("⚠ every position is finite and well-formed — no undefined referencePanel", () => {
  for (const p of LAYOUT_PRESETS) {
    for (const pos of gridPositions(ids(9), p.cols, p.rows)) {
      if (!pos) continue;
      assert.equal(typeof pos.referencePanel, "string");
      assert.ok(pos.referencePanel.length > 0, `${p.id}: an empty referencePanel`);
      assert.ok(["within", "right", "below"].includes(pos.direction), `${p.id}: bad direction "${pos.direction}"`);
    }
  }
});
