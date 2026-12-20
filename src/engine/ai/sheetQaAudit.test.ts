import { test } from "node:test";
import assert from "node:assert/strict";
import { runSheetQaAudit } from "./sheetQaAudit";

test("runSheetQaAudit flags duplicate labels, blank sheets, missing scale, and unreferenced callouts", () => {
  const findings = runSheetQaAudit([
    {
      docId: "d1",
      page: 0,
      sheetLabel: "A-101",
      sheetText: "FIRST FLOOR PLAN SCALE 1/4\" = 1'-0\". SEE SHEET M-201 and DETAIL 3/A-501 for chase.",
    },
    {
      docId: "d1",
      page: 1,
      sheetLabel: "A-101",
      sheetText: "SECOND FLOOR PLAN. Coordinate partition joints with structural framing.",
    },
    {
      docId: "d1",
      page: 2,
      sheetLabel: "M-201",
      sheetText: "   ",
    },
  ]);

  assert.ok(findings.some((f) => f.severity === "critical" && f.title.includes("Duplicate sheet label") && f.title.includes("A-101")));
  assert.ok(findings.some((f) => f.severity === "warning" && f.title.includes("little or no searchable text") && f.sheetLabel === "M-201"));
  assert.ok(findings.some((f) => f.severity === "warning" && f.title.includes("A-501")));
  assert.ok(!findings.some((f) => f.title.includes("Unreferenced callout target M-201")));
  assert.ok(findings.some((f) => f.severity === "info" && f.title.includes("No drawing scale")));
});

test("runSheetQaAudit reports clean pass when all sheets have text, unique labels, scale, and valid refs", () => {
  const findings = runSheetQaAudit([
    {
      docId: "d1",
      page: 0,
      sheetLabel: "A-101",
      sheetText: "FLOOR PLAN SCALE 1/4\" = 1'-0\". REFER TO A-201 for elevations.",
    },
    {
      docId: "d1",
      page: 1,
      sheetLabel: "A-201",
      sheetText: "EXTERIOR ELEVATIONS N.T.S. Match finish schedule on A-101.",
    },
  ]);
  assert.equal(findings.length, 1);
  assert.equal(findings[0]?.severity, "info");
  assert.match(findings[0]!.title, /passed/i);
});
