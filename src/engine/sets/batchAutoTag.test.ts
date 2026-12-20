import assert from "node:assert/strict";
import { test } from "node:test";
import { applyBatchTagsToSetOptions, extractSetEntryMetadata } from "./batchAutoTag";
import { DEFAULT_TAG_OPTIONS } from "./tags";

test("extractSetEntryMetadata parses sheet number, revision, and issue date from title block runs", () => {
  const runs = [
    { str: "A-101", x: 2200, y: 120, width: 120, height: 24 },
    { str: "FIRST FLOOR PLAN", x: 2150, y: 80, width: 220, height: 18 },
    { str: "REV 02", x: 2200, y: 50, width: 80, height: 12 },
    { str: "2026-12-15", x: 2200, y: 30, width: 90, height: 12 },
  ];
  const meta = extractSetEntryMetadata(runs, 2592, 1728, "1");
  assert.equal(meta.sheetNumber, "A-101");
  assert.equal(meta.revision, "02");
  assert.equal(meta.issueDate, "2026-12-15");

  const next = applyBatchTagsToSetOptions(DEFAULT_TAG_OPTIONS, [
    { entryKey: "plan.pdf#0", ...meta },
  ]);
  assert.ok(next.tags.some((t) => t.standard === "sheetNumber"));
  assert.ok(next.tags.some((t) => t.standard === "revision"));
  const revTagId = next.tags.find((t) => t.standard === "revision")!.id;
  assert.equal(next.values["plan.pdf#0"]?.[revTagId], "02");
});
