import test from "node:test";
import assert from "node:assert/strict";
import { PDFDocument } from "pdf-lib";
import { buildCoordinationReportPdf } from "./coordinationReport.ts";

test("buildCoordinationReportPdf creates a PDF with linked 2D/3D issues", async () => {
  const res = await buildCoordinationReportPdf({
    title: "Coordination Issue Report",
    modelName: "Building-A.ambd",
    issues: [
      {
        id: "i1",
        title: "Duct vs Beam clash",
        status: "Open",
        author: "Alice",
        page: 1,
        elementId: "IFC-1024",
        pinId: "pin-1",
        viewpointId: "vp-2",
        comments: "Lower duct elevation by 150 mm.",
      },
    ],
    generatedAt: "2026-12-19",
  });
  assert.equal(res.pageCount, 1);
  const loaded = await PDFDocument.load(res.bytes);
  assert.equal(loaded.getPageCount(), 1);
});
