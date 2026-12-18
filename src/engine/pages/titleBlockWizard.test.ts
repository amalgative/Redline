import { test } from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_TITLEBLOCK_FORMAT,
  defaultTitleBlockZones,
  extractTitleBlockRows,
  formatTitleBlockLabel,
  inferDisciplineFromSheet,
} from "./titleBlockWizard.ts";

test("inferDisciplineFromSheet and formatTitleBlockLabel normalize NCS sheet names", () => {
  assert.equal(inferDisciplineFromSheet("A-101"), "Architectural");
  assert.equal(inferDisciplineFromSheet("FP2.01"), "Fire Protection");
  assert.equal(inferDisciplineFromSheet("M-104"), "Mechanical");
  assert.equal(inferDisciplineFromSheet(""), "");

  assert.equal(
    formatTitleBlockLabel(
      { sheetNumber: "S-201", sheetTitle: "FOUNDATION PLAN", discipline: "Structural" },
      DEFAULT_TITLEBLOCK_FORMAT,
    ),
    "S-201 - FOUNDATION PLAN",
  );
  assert.equal(
    formatTitleBlockLabel(
      { sheetNumber: "A-101", sheetTitle: "", discipline: "Architectural" },
      "[{discipline}] {sheetNumber} - {sheetTitle}",
    ),
    "[Architectural] A-101",
  );
});

test("extractTitleBlockRows combines vector text and OCR fallback across pages", async () => {
  const zones = defaultTitleBlockZones(1200, 900);
  const rows = await extractTitleBlockRows({
    pages: [0, 1, 2],
    zones,
    format: "{sheetNumber} - {sheetTitle}",
    readVectorText: async (page, rect) => {
      if (page === 0) {
        return rect.minX >= 900 ? "A-101" : "FIRST FLOOR PLAN";
      }
      if (page === 1) {
        return ""; // Scanned sheet with no vector text
      }
      return rect.minX >= 900 ? "M-101 MECHANICAL PLAN" : "";
    },
    readOcrText: async (page, rect) => {
      if (page === 1) {
        return rect.minX >= 900 ? "S-102" : "FRAMING PLAN";
      }
      return "";
    },
  });

  assert.equal(rows.length, 3);
  assert.equal(rows[0]!.computedLabel, "A-101 - FIRST FLOOR PLAN");
  assert.equal(rows[0]!.discipline, "Architectural");
  assert.equal(rows[0]!.source, "vector");

  assert.equal(rows[1]!.computedLabel, "S-102 - FRAMING PLAN");
  assert.equal(rows[1]!.discipline, "Structural");
  assert.equal(rows[1]!.source, "ocr");

  assert.equal(rows[2]!.computedLabel, "M-101 - MECHANICAL PLAN");
  assert.equal(rows[2]!.discipline, "Mechanical");
  assert.equal(rows[2]!.source, "vector");
});
