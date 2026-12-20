import test from "node:test";
import assert from "node:assert/strict";
import {
  computeFormAlignRects,
  computeFormDistributeRects,
  computeFormMatchSizeRects,
  reorderTabOrder,
  snapFormRectToGuides,
} from "./formDesign";

test("formDesign aligns, distributes, matches sizes, snaps, and reorders tab order", () => {
  const fields = [
    { id: "a", x: 10, y: 10, width: 100, height: 20 },
    { id: "b", x: 40, y: 50, width: 60, height: 30 },
    { id: "c", x: 110, y: 90, width: 80, height: 20 },
  ];

  const aligned = computeFormAlignRects(fields, "left");
  assert.equal(aligned.get("b")?.x, 10);
  assert.equal(aligned.get("c")?.x, 10);

  const dist = computeFormDistributeRects(fields, "v");
  assert.equal(Math.round(dist.get("b")!.y + dist.get("b")!.height / 2), 60);

  const matched = computeFormMatchSizeRects(fields, "both", "a");
  assert.equal(matched.get("b")?.width, 100);
  assert.equal(matched.get("b")?.height, 20);

  const snapped = snapFormRectToGuides(
    { id: "d", x: 13, y: 102, width: 40, height: 20 },
    fields,
    { tolerancePt: 6 },
  );
  assert.equal(snapped.rect.x, 10);
  assert.equal(snapped.guideX, 10);

  assert.deepEqual(reorderTabOrder(["a", "b", "c"], 2, 0), ["c", "a", "b"]);
});
