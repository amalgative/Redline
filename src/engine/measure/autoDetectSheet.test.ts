import { test } from "node:test";
import assert from "node:assert/strict";
import { detectSheetScaleAndLabel, parseScaleCallout } from "./autoDetectSheet.ts";

test("parseScaleCallout parses architectural, engineering, and metric scales and skips NTS", () => {
  const arch = parseScaleCallout('SCALE: 1/4" = 1\'-0"');
  assert.ok(arch);
  assert.equal(arch.label, '1/4" = 1\'-0"');
  assert.equal(arch.cal.unit, "foot");
  assert.ok(Math.abs(arch.cal.scaleX - 1 / 18) < 1e-6);

  const eng = parseScaleCallout('1" = 20\'');
  assert.ok(eng);
  assert.equal(eng.label, '1" = 20\'');
  assert.ok(Math.abs(eng.cal.scaleX - 20 / 72) < 1e-6);

  const metric = parseScaleCallout("Scale 1:100");
  assert.ok(metric);
  assert.equal(metric.label, "1:100");
  assert.equal(metric.cal.unit, "millimeter");

  assert.equal(parseScaleCallout("NTS"), null);
  assert.equal(parseScaleCallout("NOT TO SCALE"), null);
  assert.equal(parseScaleCallout("REVISED 12/18/2026"), null);
});

test("detectSheetScaleAndLabel prefers title-block scale and extracts sheet number + title", () => {
  const res = detectSheetScaleAndLabel(
    [
      { text: "1:50", bounds: { minX: 100, minY: 600, maxX: 140, maxY: 615 } },
      { text: 'SCALE: 1/4" = 1\'-0"', bounds: { minX: 520, minY: 40, maxX: 640, maxY: 54 } },
      { text: "A-101", bounds: { minX: 680, minY: 28, maxX: 730, maxY: 48 } },
      { text: "FIRST FLOOR PLAN", bounds: { minX: 620, minY: 58, maxX: 750, maxY: 72 } },
    ],
    792,
    612,
  );
  assert.equal(res.scale?.label, '1/4" = 1\'-0"');
  assert.equal(res.sheet?.sheetNumber, "A-101");
  assert.equal(res.sheet?.discipline, "Architectural");
  assert.equal(res.sheet?.sheetTitle, "FIRST FLOOR PLAN");
  assert.equal(res.sheet?.label, "A-101 - FIRST FLOOR PLAN");
});
