import assert from "node:assert/strict";
import { test } from "node:test";
import { collectPunchItems } from "./punchList";
import { buildPunchFlagFromVoiceDraft, parseVoicePunchTranscript } from "./voicePunch";

test("parseVoicePunchTranscript extracts trade, priority, location, and assignee", () => {
  const elec = parseVoicePunchTranscript(
    "Critical electrical issue in Room 204 missing GFCI outlet assign to Apex Electric",
  );
  assert.equal(elec.trade, "Electrical");
  assert.equal(elec.priority, "critical");
  assert.equal(elec.location, "Room 204");
  assert.equal(elec.assignee, "Apex Electric");

  const mech = parseVoicePunchTranscript("HVAC diffuser loose at Corridor 3B minor cosmetic");
  assert.equal(mech.trade, "Mechanical");
  assert.equal(mech.priority, "low");
  assert.equal(mech.location, "Corridor 3B");

  const fp = parseVoicePunchTranscript("Missing sprinkler head near Grid C-4");
  assert.equal(fp.trade, "Fire Protection");
  assert.equal(fp.priority, "high");
  assert.equal(fp.location, "Grid C-4");

  const fin = parseVoicePunchTranscript("Drywall seam needs sanding and paint");
  assert.equal(fin.trade, "Finishes");
  assert.equal(fin.priority, "medium");

  const fallback = parseVoicePunchTranscript("Verify item with GC", "Plumbing");
  assert.equal(fallback.trade, "Plumbing");
  assert.equal(fallback.priority, "medium");
});

test("buildPunchFlagFromVoiceDraft creates a valid FlagMarkup collected by collectPunchItems", () => {
  const draft = parseVoicePunchTranscript(
    "Critical electrical issue in Room 204 missing GFCI outlet assign to Apex Electric",
  );
  const flag = buildPunchFlagFromVoiceDraft(draft, {
    page: 1,
    x: 220,
    y: 340,
    layerId: "layer-1",
    author: "Field Inspector",
    nextNumber: "P-04",
  });
  const collected = collectPunchItems([flag]);
  assert.equal(collected.length, 1);
  assert.equal(collected[0]!.number, "P-04");
  assert.equal(collected[0]!.trade, "Electrical");
  assert.equal(collected[0]!.priority, "critical");
  assert.equal(collected[0]!.assignee, "Apex Electric");
  assert.equal(collected[0]!.page, 1);
  assert.ok(collected[0]!.comments.includes("Room 204"));
});
