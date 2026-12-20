import test from "node:test";
import assert from "node:assert/strict";
import {
  SUBMITTAL_REVIEW_PRESETS,
  buildSubmittalReviewStampTool,
  submittalActionPreset,
} from "./submittalStamps";

test("buildSubmittalReviewStampTool produces a valid composite review block stamp", () => {
  assert.equal(SUBMITTAL_REVIEW_PRESETS.length, 5);
  const tool = buildSubmittalReviewStampTool({
    companyName: "Cascade Structural",
    action: "approved-as-noted",
    specSection: "03 30 00",
    submittalNo: "S-12",
    reviewerName: "J. Doe",
    dateText: "2026-12-19",
  });
  assert.equal(tool.baseTool, "group");
  assert.equal(tool.name, "Submittal: Approved as Noted");
  const markups = (tool as unknown as { markups: { type: string; content?: string }[] }).markups;
  assert.equal(markups.length, 2);
  assert.equal(markups[0]!.type, "rectangle");
  assert.equal(markups[1]!.type, "text");
  assert.ok(markups[1]!.content?.includes("[X] Approved as Noted"));
  assert.ok(markups[1]!.content?.includes("[ ] Rejected"));
  assert.ok(markups[1]!.content?.includes("CASCADE STRUCTURAL"));
  assert.ok(markups[1]!.content?.includes("03 30 00"));
  assert.equal(submittalActionPreset("rejected").color, "#b91c1c");
});
