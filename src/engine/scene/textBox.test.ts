import { test } from "node:test";
import assert from "node:assert/strict";
import { placeEditedTextBox } from "./textBox.ts";

/**
 * The box placement rule. The real-file end of it is
 * `textBox.stamp.test.ts`, which takes its frames from `BB_test.pdf`
 * rather than from numbers typed here.
 */

/** A bubble label as `BB_test.pdf` page 0 actually delivers one. */
const BUBBLE = { x: 230.7, y: 287.4, width: 42.9, height: 19.8, vAlign: "middle" as const };
/** An ordinary top-aligned paragraph. */
const PARA = { x: 100, y: 500, width: 200, height: 40 };

test("⚠⚠ a framed stamp label does not move or resize when its text changes", () => {
  // The reported defect: "adding to the label moves the text box".
  const grown = placeEditedTextBox(BUBBLE, { width: 120, height: 60 }, { fit: true });
  assert.deepEqual(grown, { x: 230.7, y: 287.4, width: 42.9, height: 19.8 });
});

test("⚠⚠ …and its CENTRE is therefore fixed, which is what the glyph is drawn from", () => {
  // Stated as the property rather than the four numbers, because the centre is
  // what the reader sees drift. A top-left re-anchor moves the centre by half
  // the height delta and half the width delta.
  const centre = (b: { x: number; y: number; width: number; height: number }) =>
    [b.x + b.width / 2, b.y + b.height / 2];
  const before = centre(BUBBLE);
  for (const measured of [{ width: 120, height: 60 }, { width: 8, height: 9 }, { width: 42.9, height: 19.8 }]) {
    assert.deepEqual(centre(placeEditedTextBox(BUBBLE, measured, { fit: true })), before,
      `centre moved for measured ${JSON.stringify(measured)}`);
  }
});

test("an ordinary text box keeps its TOP edge and grows downward", () => {
  // Today's behaviour, pinned so the fix above cannot quietly change it. In
  // canonical y-up coords the top is y + height.
  const top = PARA.y + PARA.height;
  const grown = placeEditedTextBox(PARA, { width: 220, height: 75 }, { fit: true });
  assert.equal(grown.y + grown.height, top, "the top edge moved");
  assert.equal(grown.height, 75);
  assert.equal(grown.width, 220);
  assert.equal(grown.x, 100, "x is never changed for a top-anchored box");
});

test("…and SHRINKS upward from the same top edge", () => {
  // The other direction, because a rule that only grows can be wrong by a sign
  // and still pass a grow-only test.
  const top = PARA.y + PARA.height;
  const shrunk = placeEditedTextBox(PARA, { width: 50, height: 12 }, { fit: true });
  assert.equal(shrunk.y + shrunk.height, top);
  assert.equal(shrunk.y, top - 12);
});

test("⚠ vAlign 'top' and an ABSENT vAlign behave identically", () => {
  // Absent is the PDF default and what every text markup we author has. If these
  // ever diverge, the framed branch has captured ordinary text by accident.
  const measured = { width: 220, height: 75 };
  assert.deepEqual(
    placeEditedTextBox({ ...PARA, vAlign: "top" }, measured, { fit: true }),
    placeEditedTextBox(PARA, measured, { fit: true }),
  );
});

test("⚠ an unchanged measurement is a no-op for BOTH branches", () => {
  // Opening the editor and closing it without typing must not move anything.
  // This is the case the old code got wrong even with no edit at all, because
  // the editor's 80 pt minimum display width was written back as the box width.
  assert.deepEqual(
    placeEditedTextBox(PARA, { width: PARA.width, height: PARA.height }, { fit: true }),
    { x: PARA.x, y: PARA.y, width: PARA.width, height: PARA.height },
  );
  assert.deepEqual(
    placeEditedTextBox(BUBBLE, { width: BUBBLE.width, height: BUBBLE.height }, { fit: true }),
    { x: BUBBLE.x, y: BUBBLE.y, width: BUBBLE.width, height: BUBBLE.height },
  );
});

test("⚠⚠ a KEPT-SIZE box neither resizes nor moves — the 80 pt display floor is gone", () => {
  // Defect 3: the old commit took the width from the editor, whose display width
  // is floored at 80 px so a narrow box stays typeable. A 50 pt box the user drew
  // widened to 80 pt on every edit, with no text change at all.
  const NARROW = { x: 100, y: 500, width: 50, height: 40 };
  const box = placeEditedTextBox(NARROW, { width: 80, height: 14.4 }, { fit: false });
  assert.deepEqual(box, NARROW, "a kept-size box was resized by editing its text");
});

test("…and fit-to-text on the SAME box still refits it", () => {
  // Or the branch above would have turned fit-to-text off for everyone.
  const NARROW = { x: 100, y: 500, width: 50, height: 40 };
  const box = placeEditedTextBox(NARROW, { width: 80, height: 14.4 }, { fit: true });
  assert.equal(box.width, 80);
  assert.equal(box.height, 14.4);
  assert.equal(box.y + box.height, NARROW.y + NARROW.height, "the top edge moved");
});

test("⚠ a framed label ignores `fit` in BOTH directions", () => {
  // The frame wins over the fit flag: `autoSize` is absent on every imported
  // label, so `fit` arrives true for exactly the boxes that must not move.
  const BUB = { x: 230.7, y: 287.4, width: 42.9, height: 19.8, vAlign: "middle" as const };
  for (const fit of [true, false]) {
    assert.deepEqual(
      placeEditedTextBox(BUB, { width: 200, height: 90 }, { fit }),
      { x: 230.7, y: 287.4, width: 42.9, height: 19.8 },
      `framed label moved with fit=${fit}`,
    );
  }
});
