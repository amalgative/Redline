import { test } from "node:test";
import assert from "node:assert/strict";
import {
  REDACT_PATTERN_PRESETS,
  loadCustomRedactPresets,
  saveCustomRedactPresets,
  summarizeRedactionQueue,
} from "./redactPresets.ts";

test("REDACT_PATTERN_PRESETS compile cleanly and summarizeRedactionQueue aggregates pages", () => {
  assert.ok(REDACT_PATTERN_PRESETS.length >= 10);
  for (const preset of REDACT_PATTERN_PRESETS) {
    const re = new RegExp(preset.pattern, "i");
    assert.ok(re instanceof RegExp, preset.id);
  }

  const summary = summarizeRedactionQueue([
    { id: "r1", page: 2 },
    { id: "r2", page: 0 },
    { id: "r3", page: 2 },
  ]);
  assert.equal(summary.total, 3);
  assert.deepEqual(summary.pages, [
    { page: 0, count: 1 },
    { page: 2, count: 2 },
  ]);

  saveCustomRedactPresets([{ id: "custom-1", label: "Badge", pattern: "BADGE-\\d+" }]);
  assert.deepEqual(loadCustomRedactPresets(), []);
});
