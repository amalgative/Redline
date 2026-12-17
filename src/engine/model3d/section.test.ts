import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_SECTION_STATE,
  formatBoxDimensions,
  sectionPlaneConstant,
} from "./section.ts";

test("sectionPlaneConstant maps [0, 100] percentages linearly across [min, max] with 100% epsilon", () => {
  assert.equal(sectionPlaneConstant(-5, 5, 0), -5);
  assert.equal(sectionPlaneConstant(-5, 5, 50), 0);
  assert.ok(sectionPlaneConstant(-5, 5, 100) > 5);
  assert.equal(sectionPlaneConstant(-5, 5, -20), -5);
  assert.equal(DEFAULT_SECTION_STATE.xPct, 100);
});

test("formatBoxDimensions formats width x height x depth cleanly", () => {
  assert.equal(
    formatBoxDimensions({ min: [0, -1, 2], max: [10, 5.5, 6.25] }),
    "10.00 × 6.50 × 4.25",
  );
  assert.equal(
    formatBoxDimensions({ min: [0, 0, 0], max: [0, 0, 0] }),
    "0.00 × 0.00 × 0.00",
  );
});
