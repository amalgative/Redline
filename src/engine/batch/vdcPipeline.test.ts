import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { PDFDocument } from "pdf-lib";
import { vdcHeadless } from "./vdcPipeline";
const { auditPdfForVdc, exportHeadlessSov, slipSheetHeadless } = vdcHeadless;

async function makePdf(pages: number): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  for (let i = 0; i < pages; i++) doc.addPage([612, 792]);
  return new Uint8Array(await doc.save());
}

describe("Headless VDC Pipeline (Track 6)", () => {
  it("runs auditPdfForVdc, exportHeadlessSov, and slipSheetHeadless without a browser", async () => {
    const base = await makePdf(2);
    const add = await makePdf(1);

    const qa = await auditPdfForVdc(base, "DemoSet.pdf");
    assert.equal(qa.pageCount, 2);
    assert.equal(qa.criticalCount, 0);
    assert.match(qa.markdown, /VDC Headless Audit — DemoSet\.pdf/);

    const sov = await exportHeadlessSov(base, "DemoSet.pdf", { regionalFactor: 1.05 });
    assert.equal(sov.schedule.regionalFactor, 1.05);
    assert.match(sov.sovCsv, /DemoSet\.pdf/);
    assert.match(sov.scopeMarkdown, /Scope Clarifications/);

    const slip = await slipSheetHeadless({
      documentName: "DemoSet.pdf",
      baseBytes: base,
      addendumName: "Add-01.pdf",
      addendumBytes: add,
    });
    assert.equal(slip.replacedCount, 1);
    assert.ok(slip.cloudsAdded >= 1);
  });
});
