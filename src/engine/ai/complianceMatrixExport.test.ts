import test from "node:test";
import assert from "node:assert/strict";
import { buildComplianceMatrixPdf, exportComplianceMatrixXlsx } from "./complianceMatrixExport";
import type { SpecFinding, SpecMatrixSheetSummary } from "./specCrossCheck";

test("complianceMatrixExport generates .xlsx and .pdf compliance reports", async () => {
  const summaries: SpecMatrixSheetSummary[] = [
    { sheetLabel: "A-101", criticalCount: 0, warningCount: 1, infoCount: 2, status: "warn" },
    { sheetLabel: "M-201", criticalCount: 1, warningCount: 0, infoCount: 1, status: "fail" },
  ];
  const findings: SpecFinding[] = [
    {
      id: "f1",
      severity: "critical",
      specSection: "23 33 00",
      title: "Missing damper rating",
      requirement: "1.5 hr fire damper required",
      drawingEvidence: "M-201 wall penetration",
      trade: "Mechanical",
      suggestedAction: "Add 1.5 hr damper callout",
      source: "local",
    },
    {
      id: "f2",
      severity: "warning",
      specSection: "09 21 16",
      title: "Verify insulation thickness",
      requirement: "3.5 in batt",
      drawingEvidence: "A-101 partition schedule",
      trade: "Architectural",
      suggestedAction: "Confirm acoustic batt note",
      source: "local",
    },
  ];

  const xlsx = exportComplianceMatrixXlsx({ title: "Matrix", summaries, findings });
  assert.ok(xlsx.byteLength > 500);
  assert.equal(xlsx[0], 0x50);
  assert.equal(xlsx[1], 0x4b);

  const pdf = await buildComplianceMatrixPdf({ title: "Spec Matrix", specName: "Div 23.pdf", summaries, findings });
  assert.ok(pdf.byteLength > 500);
});
