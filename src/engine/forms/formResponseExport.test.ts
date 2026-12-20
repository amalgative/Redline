import test from "node:test";
import assert from "node:assert/strict";
import { PDFDocument } from "pdf-lib";
import {
  buildFormResponsesXlsx,
  collectFormResponses,
  formatFormResponsesCsv,
  formatFormResponsesJson,
  formatFormResponsesXfdf,
  parseXfdfFormFields,
  summarizeFormResponses,
} from "./formResponseExport.ts";
import { readZip } from "../export/zipArchive.ts";

function toBuf(u8: Uint8Array): ArrayBuffer {
  const c = new Uint8Array(u8.byteLength);
  c.set(u8);
  return c.buffer;
}

async function makeFilledPdf(nameVal: string, qtyVal: string, extraVal?: string): Promise<ArrayBuffer> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([400, 400]);
  const form = doc.getForm();
  const f1 = form.createTextField("Inspector");
  f1.addToPage(page, { x: 20, y: 300, width: 140, height: 24 });
  f1.setText(nameVal);

  const f2 = form.createTextField("Count");
  f2.addToPage(page, { x: 20, y: 260, width: 80, height: 24 });
  f2.setText(qtyVal);

  if (extraVal !== undefined) {
    const f3 = form.createTextField("Note");
    f3.addToPage(page, { x: 20, y: 220, width: 160, height: 24 });
    f3.setText(extraVal);
  }
  return toBuf(await doc.save());
}

test("collectFormResponses aggregates multiple PDFs and guards CSV formula injection", async () => {
  const p1 = await makeFilledPdf("Alice", "12");
  const p2 = await makeFilledPdf("Bob", "7", "=1+1");
  const col = await collectFormResponses([
    { name: "Submittal-01.pdf", bytes: p1 },
    { name: "Submittal-02.pdf", bytes: p2 },
  ]);

  assert.deepEqual(col.fieldNames, ["Count", "Inspector", "Note"]);
  assert.equal(col.documents.length, 2);

  const csv = formatFormResponsesCsv(col);
  assert.ok(csv.includes("Document,Count,Inspector,Note"));
  assert.ok(csv.includes("Submittal-01.pdf,12,Alice,"));
  assert.ok(csv.includes("'=1+1"), "formula injection neutralized in CSV");

  const json = JSON.parse(formatFormResponsesJson(col)) as { documents: Array<{ document: string; fields: Record<string, string> }> };
  assert.equal(json.documents[1]?.fields.Note, "=1+1");

  const xfdf = formatFormResponsesXfdf(col);
  assert.ok(xfdf.includes('<field name="Submittal-01.pdf">'));
  assert.ok(xfdf.includes('<field name="Inspector"><value>Alice</value></field>'));
});

test("collectFormResponses ingests XFDF/FDF, summarizes completion, and builds .xlsx workbook", async () => {
  const xfdf = `<?xml version="1.0" encoding="UTF-8"?>
    <xfdf xmlns="http://ns.adobe.com/xfdf/">
      <fields>
        <field name="Inspector"><value>Carol</value></field>
        <field name="Address"><field name="City"><value>Portland</value></field></field>
      </fields>
    </xfdf>`;
  const parsed = parseXfdfFormFields(xfdf);
  assert.deepEqual(parsed, { Inspector: "Carol", "Address.City": "Portland" });

  const enc = new TextEncoder();
  const xfdfBuf = toBuf(enc.encode(xfdf));
  const pdfBuf = await makeFilledPdf("Alice", "12");
  const col = await collectFormResponses([
    { name: "r1.pdf", bytes: pdfBuf },
    { name: "r2.xfdf", bytes: xfdfBuf },
  ]);
  const summary = summarizeFormResponses(col);
  assert.equal(summary.documentCount, 2);
  assert.equal(summary.fieldCount, 3);
  assert.equal(summary.fields.find((f) => f.name === "Inspector")?.completionPct, 100);
  assert.equal(summary.fields.find((f) => f.name === "Count")?.completionPct, 50);

  const xlsxBytes = buildFormResponsesXlsx(col);
  const zip = await readZip(xlsxBytes);
  assert.ok(zip.has("xl/worksheets/sheet1.xml"));
  assert.ok(zip.has("xl/worksheets/sheet2.xml"));
});
