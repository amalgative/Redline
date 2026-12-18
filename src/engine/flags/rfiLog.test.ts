import { test } from "node:test";
import assert from "node:assert/strict";
import { PDFDocument } from "pdf-lib";
import { buildRfiCloseoutPackagePdf, buildRfiLogPdf, exportRfiLogCsv, upsertRfiLogEntry, type RfiLogEntry } from "./rfiLog.ts";

test("upsertRfiLogEntry, exportRfiLogCsv, and buildRfiLogPdf maintain RFI register cleanly", async () => {
  let list: RfiLogEntry[] = [];
  list = upsertRfiLogEntry(
    list,
    {
      id: "rfi-01",
      rfiNumber: "RFI-01",
      punchId: "p-1",
      punchNumber: "P-01",
      title: "Conflict at Grid B-4",
      sheetLabel: "M-201",
      trade: "Mechanical",
      assignee: "Jordan",
      dueDate: "2026-12-28",
      status: "sent",
    },
    1000,
  );
  assert.equal(list.length, 1);

  // Re-upserting preserves createdAt & status
  list = upsertRfiLogEntry(
    list,
    {
      id: "rfi-01",
      rfiNumber: "RFI-01",
      punchId: "p-1",
      punchNumber: "P-01",
      title: "Conflict at Grid B-4, Updated",
      sheetLabel: "M-201",
      trade: "Mechanical",
      assignee: "Jordan",
      dueDate: "2026-12-28",
      status: "draft",
    },
    2000,
  );
  assert.equal(list.length, 1);
  assert.equal(list[0]!.createdAt, 1000);
  assert.equal(list[0]!.status, "sent");

  const csv = exportRfiLogCsv(list);
  assert.match(csv, /^RFI #,Punch #,Title,Sheet,Status,Trade,Assignee,Due Date,Updated/m);
  assert.match(csv, /"Conflict at Grid B-4, Updated"/);

  const pdfBytes = await buildRfiLogPdf({ title: "Project RFI Log", projectName: "Wing B", entries: list });
  const loaded = await PDFDocument.load(pdfBytes);
  assert.equal(loaded.getPageCount(), 1);

  // Merge RFI closeout packet with an appended PDF exhibit and bad exhibit handling
  const exhibitDoc = await PDFDocument.create();
  exhibitDoc.addPage([612, 792]);
  const exhibitBytes = await exhibitDoc.save();
  list[0] = { ...list[0]!, status: "answered", responseNotes: "Shift duct 12 in. north." };

  const pkg = await buildRfiCloseoutPackagePdf({
    title: "Closeout Packet",
    projectName: "Wing B",
    entries: list,
    attachmentsByRfiId: {
      "rfi-01": [
        { name: "response-sketch.pdf", bytes: exhibitBytes, mime: "application/pdf" },
        { name: "notes.txt", bytes: new Uint8Array([65, 66]), mime: "text/plain" },
      ],
    },
  });
  // 1 cover register + 1 RFI divider page + 1 exhibit PDF page = 3 pages
  assert.equal(pkg.totalPages, 3);
  assert.equal(pkg.mergedAttachments, 1);
  assert.equal(pkg.failedAttachments.length, 1);
});
