import { test } from "node:test";
import assert from "node:assert/strict";
import { armSignPlacement, canonicalRectToPdfRect, disarmSignPlacement } from "./signPlacement.ts";
import { armFieldPlacement, armedFieldType, disarmFieldPlacement } from "../forms/fieldPlacement.ts";
import { applyMatrix, userToCanonical, type Quarter } from "../export/pageTransform.ts";

test("armSignPlacement disarms form field placement cleanly", () => {
  disarmFieldPlacement();
  disarmSignPlacement();

  armFieldPlacement("doc-1", "signature");
  assert.equal(armedFieldType(), "signature");

  armSignPlacement("doc-1");
  assert.equal(armedFieldType(), null, "arming sign placement disarms form field placement");
  disarmSignPlacement();
});

test("canonicalRectToPdfRect maps dragged box cleanly across rotations and offset CropBoxes", () => {
  const box = { x0: 36, y0: 72, x1: 648, y1: 864 }; // 612 x 792 CropBox with non-zero origin
  const dragged = { minX: 100, minY: 200, maxX: 300, maxY: 270 }; // 200 wide x 70 tall visually

  for (const angle of [0, 90, 180, 270, -90, 450]) {
    const pdfRect = canonicalRectToPdfRect(dragged, box, angle);
    assert.ok(pdfRect[0] < pdfRect[2], `x0 < x1 for angle ${angle}: ${pdfRect}`);
    assert.ok(pdfRect[1] < pdfRect[3], `y0 < y1 for angle ${angle}: ${pdfRect}`);

    // Round-trip back to canonical space via Viewport's inverse matrix
    const q = ((((Math.round(angle / 90) * 90) % 360) + 360) % 360) as Quarter;
    const inv = userToCanonical(box, q);
    const c1 = applyMatrix(inv, pdfRect[0], pdfRect[1]);
    const c2 = applyMatrix(inv, pdfRect[2], pdfRect[3]);
    assert.ok(Math.abs(Math.min(c1.x, c2.x) - dragged.minX) < 1e-6);
    assert.ok(Math.abs(Math.min(c1.y, c2.y) - dragged.minY) < 1e-6);
    assert.ok(Math.abs(Math.max(c1.x, c2.x) - dragged.maxX) < 1e-6);
    assert.ok(Math.abs(Math.max(c1.y, c2.y) - dragged.maxY) < 1e-6);
  }
});
