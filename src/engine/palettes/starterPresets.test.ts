import assert from "node:assert/strict";
import { test } from "node:test";
import { allCustomHatchPatterns } from "./hatchSets";
import { allCustomLineStyles } from "./lineStyleSets";
import {
  AEC_HATCH_SET_ID,
  AEC_LINE_STYLE_SET_ID,
  BUILTIN_AEC_HATCH_SET,
  BUILTIN_AEC_LINE_STYLE_SET,
  mergeStarterHatchSets,
  mergeStarterLineStyleSets,
} from "./starterPresets";

test("AEC starter line styles normalize cleanly and merge idempotently", () => {
  assert.equal(BUILTIN_AEC_LINE_STYLE_SET.styles.length, 6);
  const all = allCustomLineStyles([BUILTIN_AEC_LINE_STYLE_SET]);
  assert.equal(all.length, 6);
  assert.ok(all.some((s) => s.name.includes("Gas")));
  assert.ok(all.some((s) => s.name.includes("Fence")));

  const once = mergeStarterLineStyleSets([]);
  assert.equal(once.length, 1);
  assert.equal(once[0]!.id, AEC_LINE_STYLE_SET_ID);

  const twice = mergeStarterLineStyleSets(once);
  assert.equal(twice.length, 1);
});

test("AEC starter hatch patterns normalize cleanly and merge idempotently", () => {
  assert.equal(BUILTIN_AEC_HATCH_SET.patterns.length, 6);
  const all = allCustomHatchPatterns([BUILTIN_AEC_HATCH_SET]);
  assert.equal(all.length, 6);
  assert.ok(all.some((p) => p.name.includes("Concrete")));
  assert.ok(all.some((p) => p.name.includes("CMU")));

  const once = mergeStarterHatchSets([]);
  assert.equal(once.length, 1);
  assert.equal(once[0]!.id, AEC_HATCH_SET_ID);

  const twice = mergeStarterHatchSets(once);
  assert.equal(twice.length, 1);
});
