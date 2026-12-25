import test from "node:test";
import assert from "node:assert/strict";
import { edgeEnabledMenuIndex, nextEnabledMenuIndex } from "./contextMenuNav";

test("edgeEnabledMenuIndex finds first and last enabled items", () => {
  const items = [{ disabled: true }, {}, { disabled: true }, {}, { disabled: true }];
  assert.equal(edgeEnabledMenuIndex(items, "first"), 1);
  assert.equal(edgeEnabledMenuIndex(items, "last"), 3);
  assert.equal(edgeEnabledMenuIndex([{ disabled: true }], "first"), -1);
  assert.equal(edgeEnabledMenuIndex([], "last"), -1);
});

test("nextEnabledMenuIndex steps forward and backward, skipping disabled items and wrapping", () => {
  const items = [{}, { disabled: true }, {}, { disabled: true }, {}];
  assert.equal(nextEnabledMenuIndex(items, -1, 1), 0);
  assert.equal(nextEnabledMenuIndex(items, -1, -1), 4);
  assert.equal(nextEnabledMenuIndex(items, 0, 1), 2);
  assert.equal(nextEnabledMenuIndex(items, 2, 1), 4);
  assert.equal(nextEnabledMenuIndex(items, 4, 1), 0);
  assert.equal(nextEnabledMenuIndex(items, 0, -1), 4);
  assert.equal(nextEnabledMenuIndex(items, 2, -1), 0);
  assert.equal(nextEnabledMenuIndex([{ disabled: true }, { disabled: true }], 0, 1), -1);
  assert.equal(nextEnabledMenuIndex([], 0, 1), -1);
});
