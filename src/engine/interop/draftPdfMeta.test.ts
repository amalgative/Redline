import test from "node:test";
import assert from "node:assert/strict";
import { PDFDocument } from "pdf-lib";
import {
  draftSheetToCalibration,
  parseDraftPlotPdfKeywords,
  readDraftPlotPdfMeta,
} from "./draftPdfMeta.ts";

function buildKeywords(units: string, sheets: unknown[]): string {
  return [
    "amalgative:draft-meta=v1",
    `amalgative:units=${encodeURIComponent(units)}`,
    `amalgative:sheets=${encodeURIComponent(JSON.stringify(sheets))}`,
  ].join(" ");
}

test("parseDraftPlotPdfKeywords parses imperial/metric sheets and rejects unrelated keywords", () => {
  assert.equal(parseDraftPlotPdfKeywords(undefined), null);
  assert.equal(parseDraftPlotPdfKeywords("cad, blueprint, takeoff"), null);

  const kw = buildKeywords("inches", [
    { page: 1, name: "A-101 Plan", paper: "ARCH-D", widthIn: 36, heightIn: 24, scale: 1 / 48 },
    { page: 2, name: "D-201 Details", paper: "ARCH-B", widthIn: 18, heightIn: 12, scale: 1 / 4 },
  ]);
  const meta = parseDraftPlotPdfKeywords(kw);
  assert.ok(meta);
  assert.equal(meta.version, "v1");
  assert.equal(meta.units, "inches");
  assert.equal(meta.sheets.length, 2);
  assert.equal(meta.sheets[0]?.name, "A-101 Plan");
});

test("draftSheetToCalibration maps architectural imperial and metric scales accurately", () => {
  // 1/4" = 1'-0" -> scale = 1/48 -> 18 pt on PDF = 1 ft
  const quarterInch = draftSheetToCalibration(
    { page: 1, name: "A-101", paper: "ARCH-D", widthIn: 36, heightIn: 24, scale: 1 / 48 },
    "inches",
  );
  assert.equal(quarterInch.unit, "foot");
  assert.ok(Math.abs(quarterInch.scaleX * 18 - 1) < 1e-6);
  assert.ok(quarterInch.name?.includes(`1/4" = 1'-0"`));

  // Full size 1:1 in inches -> 72 pt = 1 in
  const fullIn = draftSheetToCalibration(
    { page: 2, name: "D-100", paper: "Letter", widthIn: 8.5, heightIn: 11, scale: 1 },
    "inches",
  );
  assert.equal(fullIn.unit, "inch");
  assert.ok(Math.abs(fullIn.scaleX * 72 - 1) < 1e-6);

  // Metric 1:50 -> mm
  const m150 = draftSheetToCalibration(
    { page: 1, name: "S-01", paper: "ISO_A1", widthIn: 33.1, heightIn: 23.4, scale: 1 / 50 },
    "millimeters",
  );
  assert.equal(m150.unit, "millimeter");
  assert.ok(Math.abs(m150.scaleX * 72 - 25.4 * 50) < 1e-4);

  // Metric 1:200 -> meters
  const m1200 = draftSheetToCalibration(
    { page: 1, name: "C-01", paper: "ISO_A1", widthIn: 33.1, heightIn: 23.4, scale: 1 / 200 },
    "millimeters",
  );
  assert.equal(m1200.unit, "meter");
  assert.ok(Math.abs(m1200.scaleX * 72 - (25.4 * 200) / 1000) < 1e-6);
});

test("readDraftPlotPdfMeta round-trips embedded PDF keywords", async () => {
  const doc = await PDFDocument.create();
  doc.addPage([2592, 1728]);
  doc.setCreator("Amalgative Draft");
  doc.setKeywords([
    "amalgative:draft-meta=v1",
    "amalgative:units=inches",
    `amalgative:sheets=${encodeURIComponent(JSON.stringify([{ page: 1, name: "A-101 Floor Plan", paper: "ARCH-D", widthIn: 36, heightIn: 24, scale: 1 / 96 }]))}`,
  ]);
  const bytes = await doc.save();
  const parsed = await readDraftPlotPdfMeta(bytes);
  assert.ok(parsed);
  assert.equal(parsed.sheets[0]?.name, "A-101 Floor Plan");
  assert.ok(Math.abs(parsed.sheets[0]!.scale - 1 / 96) < 1e-6);
});
