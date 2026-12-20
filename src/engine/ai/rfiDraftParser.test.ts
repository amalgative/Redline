import { test } from "node:test";
import assert from "node:assert/strict";
import { parseAiRfiDraft } from "./rfiDraftParser.ts";

test("parseAiRfiDraft extracts structured fields from markdown draft", () => {
  const md = [
    "**Subject:** Conduit clearance conflict at Grid B-4",
    "**Spec Section:** 26 05 33",
    "**Discipline:** Electrical",
    "**Question:** Confirm whether the 4-inch feeder conduit should route below the W18 beam.",
    "**Suggested Resolution:** Drop feeder 6 inches and add trapeze hanger.",
  ].join("\n");

  const parsed = parseAiRfiDraft(md);
  assert.equal(parsed.title, "Conduit clearance conflict at Grid B-4");
  assert.equal(parsed.specSection, "26 05 33");
  assert.equal(parsed.trade, "Electrical");
  assert.match(parsed.question, /4-inch feeder conduit/);
  assert.match(parsed.suggestedResolution, /Drop feeder 6 inches/);
});

test("parseAiRfiDraft falls back gracefully on plain prose with inline CSI code", () => {
  const parsed = parseAiRfiDraft("Missing fire-rating detail per 07 84 00 at corridor penetration.");
  assert.match(parsed.title, /Missing fire-rating detail/);
  assert.equal(parsed.specSection, "07 84 00");
  assert.equal(parsed.trade, "General");
});
