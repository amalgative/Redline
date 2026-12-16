import assert from "node:assert/strict";
import { test } from "node:test";
import { normalizeWheelDelta } from "./wheelDelta.ts";

test("normalizeWheelDelta leaves PIXEL mode untouched and scales LINE and PAGE modes", () => {
  assert.deepEqual(normalizeWheelDelta(12, -30, 0, 800), { dx: 12, dy: -30 });
  assert.deepEqual(normalizeWheelDelta(1, 3, 1, 800), { dx: 40, dy: 120 });
  assert.deepEqual(normalizeWheelDelta(0, 1, 2, 750), { dx: 0, dy: 750 });
  assert.deepEqual(normalizeWheelDelta(0, -1, 2, 40), { dx: 0, dy: -100 });
});
