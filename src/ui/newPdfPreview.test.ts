import { test } from "node:test";
import assert from "node:assert/strict";
import { computePreviewLayout, computeRulerTicks, pointsPerUnit } from "./newPdfPreview.ts";

test("pointsPerUnit converts inches, mm, and pt accurately", () => {
  assert.equal(pointsPerUnit("pt"), 1);
  assert.equal(pointsPerUnit("in"), 72);
  assert.ok(Math.abs(pointsPerUnit("mm") * 25.4 - 72) < 1e-9);
});

test("computePreviewLayout aligns ruler 0 with sheet origin and preserves aspect ratio", () => {
  // US Letter portrait: 8.5 x 11 in -> 612 x 792 pt
  const portrait = computePreviewLayout(612, 792, "in");
  assert.equal(portrait.sheetX, portrait.rulerPx + 14);
  assert.equal(portrait.sheetY, portrait.rulerPx + 14);
  assert.ok(portrait.sheetH > portrait.sheetW);
  assert.ok(Math.abs(portrait.sheetW / portrait.sheetH - 8.5 / 11) < 1e-6);
  assert.ok(Math.abs(portrait.widthUnits - 8.5) < 1e-6);
  assert.ok(Math.abs(portrait.heightUnits - 11) < 1e-6);

  // Landscape flips ratio
  const landscape = computePreviewLayout(792, 612, "in");
  assert.ok(landscape.sheetW > landscape.sheetH);
  assert.ok(Math.abs(landscape.sheetW / landscape.sheetH - 11 / 8.5) < 1e-6);

  // Architectural D (24 x 36 in) scales inside the viewport bounds
  const archD = computePreviewLayout(24 * 72, 36 * 72, "in");
  assert.ok(archD.sheetX + archD.sheetW <= archD.viewW - 14 + 1e-6);
  assert.ok(archD.sheetY + archD.sheetH <= archD.viewH - 14 + 1e-6);
});

test("computeRulerTicks generates bounded readable ticks across in, mm, and pt", () => {
  const inTicks = computeRulerTicks(8.5, "in");
  assert.equal(inTicks.majors[0], 0);
  assert.ok(inTicks.majors.length >= 2 && inTicks.majors.length <= 7);
  assert.ok(inTicks.minors.length > 0);

  // A4 width ~210mm
  const mmTicks = computeRulerTicks(210, "mm");
  assert.equal(mmTicks.majors[0], 0);
  assert.ok(mmTicks.majors.length >= 3 && mmTicks.majors.length <= 7);

  // 792pt
  const ptTicks = computeRulerTicks(792, "pt");
  assert.equal(ptTicks.majors[0], 0);
  assert.ok(ptTicks.majors.length >= 3 && ptTicks.majors.length <= 7);
});
