import { test } from "node:test";
import assert from "node:assert/strict";
import type { FormField } from "../../engine/forms/forms.ts";
import {
  applyFormDrag,
  cursorForFormHandle,
  hitFormField,
  hitFormHandle,
  nextFillableField,
} from "./formFieldInteraction.ts";

function field(over: Partial<FormField> = {}): FormField {
  return {
    id: "f1",
    name: "Field1",
    type: "text",
    page: 0,
    x: 100,
    y: 200,
    width: 120,
    height: 30,
    value: "",
    readOnly: false,
    required: false,
    hidden: false,
    ...over,
  };
}

test("hitFormField matches visible fields on target page and respects includeSignature", () => {
  const txt = field({ id: "t1", type: "text" });
  const hid = field({ id: "h1", type: "text", hidden: true });
  const sig = field({ id: "s1", type: "signature", x: 300, y: 200 });
  const list = [txt, hid, sig];

  assert.equal(hitFormField(list, 0, { x: 110, y: 210 }, false)?.id, "t1");
  assert.equal(hitFormField(list, 1, { x: 110, y: 210 }, false), undefined);
  assert.equal(hitFormField([hid], 0, { x: 110, y: 210 }, true), undefined);
  assert.equal(hitFormField(list, 0, { x: 310, y: 210 }, false), undefined);
  assert.equal(hitFormField(list, 0, { x: 310, y: 210 }, true)?.id, "s1");
});

test("hitFormHandle identifies corner/edge handles before body in Y-up canonical space", () => {
  const rect = { x: 100, y: 200, width: 120, height: 30 };
  assert.equal(hitFormHandle(rect, { x: 100, y: 230 }, 5), "nw");
  assert.equal(hitFormHandle(rect, { x: 220, y: 200 }, 5), "se");
  assert.equal(hitFormHandle(rect, { x: 160, y: 215 }, 5), "body");
  assert.equal(hitFormHandle(rect, { x: 10, y: 10 }, 5), null);
  assert.equal(cursorForFormHandle("nw"), "nwse-resize");
  assert.equal(cursorForFormHandle("body"), "move");
});

test("applyFormDrag translates body and resizes Y-up edges with minSize clamping", () => {
  const orig = { x: 100, y: 200, width: 120, height: 30 };
  assert.deepEqual(applyFormDrag(orig, "body", 15, -10), { x: 115, y: 190, width: 120, height: 30 });
  assert.deepEqual(applyFormDrag(orig, "ne", 20, 10), { x: 100, y: 200, width: 140, height: 40 });
  // Shrinking past opposite corner clamps at minSize (6) without inverting.
  const clamped = applyFormDrag(orig, "nw", 200, -100, 6);
  assert.equal(clamped.width, 6);
  assert.equal(clamped.height, 6);
  assert.equal(clamped.x, 214);
  assert.equal(clamped.y, 200);
});

test("nextFillableField steps forward and backward in row tab order, skipping readonly/hidden/checkboxes", () => {
  const f1 = field({ id: "1", x: 50, y: 500, type: "text" });
  const cb = field({ id: "cb", x: 180, y: 500, type: "checkbox" });
  const ro = field({ id: "ro", x: 250, y: 500, type: "text", readOnly: true });
  const f2 = field({ id: "2", x: 50, y: 400, type: "dropdown" });
  const list = [f2, cb, ro, f1];

  assert.equal(nextFillableField(list, f1, false)?.id, "2");
  assert.equal(nextFillableField(list, f2, false)?.id, "1");
  assert.equal(nextFillableField(list, f1, true)?.id, "2");
  assert.equal(nextFillableField([f1], f1, false), null);
});
