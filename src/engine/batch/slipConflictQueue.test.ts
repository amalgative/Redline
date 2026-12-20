import { test } from "node:test";
import assert from "node:assert/strict";
import {
  SLIP_CONFLICT_TAG,
  buildConflictResolvePatch,
  isSlipConflictMarkup,
} from "./slipConflictQueue";

test("isSlipConflictMarkup detects exact conflict tag", () => {
  assert.equal(isSlipConflictMarkup({ comments: `Check door swing\n${SLIP_CONFLICT_TAG}` }), true);
  assert.equal(isSlipConflictMarkup({ comments: SLIP_CONFLICT_TAG }), true);
  assert.equal(isSlipConflictMarkup({ comments: "Normal comment" }), false);
  assert.equal(isSlipConflictMarkup({ comments: undefined }), false);
});

test("buildConflictResolvePatch strips tag, preserves user notes, and sets status", () => {
  const accepted = buildConflictResolvePatch(
    { comments: `Field verified\n${SLIP_CONFLICT_TAG}` },
    "accept",
  );
  assert.equal(accepted.comments, "Field verified");
  assert.equal(accepted.status, "Accepted");

  const reviewed = buildConflictResolvePatch({ comments: SLIP_CONFLICT_TAG }, "reviewed");
  assert.equal(reviewed.comments, "");
  assert.equal(reviewed.status, "Completed");
});
