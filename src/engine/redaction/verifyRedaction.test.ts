import test from "node:test";
import assert from "node:assert/strict";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { verifyRedactionBurn } from "./verifyRedaction.ts";
import { buildSanitizeDiff, type SanitizeFinding } from "../documents/sanitize.ts";

test("verifyRedactionBurn detects residual tokens and passes when clean", async () => {
  const doc = await PDFDocument.create();
  const page = doc.addPage([612, 792]);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  page.drawText("SECRET-99", { x: 40, y: 700, size: 12, font });
  const bytes = await doc.save();

  const dirty = await verifyRedactionBurn(bytes, [{ page: 0, coveredText: ["SECRET-99"] }]);
  assert.equal(dirty.passed, false);
  assert.equal(dirty.residualCount, 1);

  const clean = await verifyRedactionBurn(bytes, [{ page: 0, coveredText: ["GONE-42"] }]);
  assert.equal(clean.passed, true);
  assert.equal(clean.residualCount, 0);
});

test("buildSanitizeDiff computes before/after/removed per category", () => {
  const before: SanitizeFinding[] = [
    { id: "metadata", label: "Metadata", note: "", count: 3, present: true },
    { id: "javascript", label: "JavaScript", note: "", count: 1, present: true },
  ];
  const after: SanitizeFinding[] = [
    { id: "metadata", label: "Metadata", note: "", count: 0, present: false },
    { id: "javascript", label: "JavaScript", note: "", count: 0, present: false },
  ];
  const diff = buildSanitizeDiff(before, after);
  assert.equal(diff.length, 2);
  assert.deepEqual(diff[0], { key: "metadata", label: "Metadata", before: 3, after: 0, removed: 3 });
  assert.deepEqual(diff[1], { key: "javascript", label: "JavaScript", before: 1, after: 0, removed: 1 });
});
