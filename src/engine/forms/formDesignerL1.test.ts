import assert from "node:assert/strict";
import { test } from "node:test";
import { PDFArray, PDFDict, PDFDocument, PDFName } from "pdf-lib";
import { executeAcroScript, runAcroFormat } from "./acroJs";
import { addFormFields, moveResizeFormFields, reorderPageFormTabOrder, setFieldProperties } from "./formWrite";
import { readPdfText } from "../pdfText";

async function makeFormPdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.addPage([612, 792]);
  const base = await doc.save();
  const ab = new Uint8Array(base).buffer;
  return (
    await addFormFields(ab, [
      { type: "text", name: "fieldA", page: 0, x: 50, y: 700, width: 100, height: 24 },
      { type: "text", name: "fieldB", page: 0, x: 200, y: 650, width: 120, height: 24 },
      { type: "text", name: "fieldC", page: 0, x: 350, y: 600, width: 140, height: 24 },
    ])
  ).bytes;
}

test("moveResizeFormFields atomically updates multiple widgets and setFieldProperties writes /TU tooltip", async () => {
  const initial = await makeFormPdf();
  const moved = await moveResizeFormFields(new Uint8Array(initial).buffer, [
    { name: "fieldA", page: 0, x: 72, y: 700, width: 110, height: 24 },
    { name: "fieldB", page: 0, x: 72, y: 650, width: 110, height: 24 },
  ]);
  const withTooltip = await setFieldProperties(new Uint8Array(moved).buffer, "fieldA", {
    tooltip: "Project Number",
  });
  const doc = await PDFDocument.load(withTooltip);
  const fA = doc.getForm().getTextField("fieldA");
  assert.equal(readPdfText(fA.acroField.dict.get(PDFName.of("TU"))), "Project Number");
  const wA = fA.acroField.getWidgets()[0]!.getRectangle();
  assert.equal(Math.round(wA.x), 72);
  assert.equal(Math.round(wA.width), 110);
});

test("reorderPageFormTabOrder reorders /Annots widgets and sets /Tabs /A", async () => {
  const initial = await makeFormPdf();
  const reordered = await reorderPageFormTabOrder(new Uint8Array(initial).buffer, 0, [
    "fieldC",
    "fieldA",
    "fieldB",
  ]);
  const doc = await PDFDocument.load(reordered);
  const page = doc.getPages()[0]!;
  assert.equal(page.node.get(PDFName.of("Tabs"))?.toString(), "/A");
  const annots = doc.context.lookup(page.node.get(PDFName.of("Annots"))) as PDFArray;
  const names: string[] = [];
  for (let i = 0; i < annots.size(); i++) {
    let cur = doc.context.lookup(annots.get(i));
    let t: string | null = null;
    while (cur instanceof PDFDict && !t) {
      t = readPdfText(cur.get(PDFName.of("T")));
      cur = cur.lookup(PDFName.of("Parent"));
    }
    if (t) names.push(t);
  }
  assert.deepEqual(names, ["fieldC", "fieldA", "fieldB"]);
});

test("AcroJS v2 supports regex literals, replaceAll, Array.isArray, Object.values/entries, FieldProxy metadata, and AFNumber_Format black reset", () => {
  const res = executeAcroScript(
    'var f = this.getField("amount"); event.value = f.userName + ":" + "a-b-c".replaceAll("-", "_") + ":" + (/^INV-\\d+$/i.test("inv-42") ? "ok" : "no") + ":" + Array.isArray(Object.values({a:1})) + ":" + Object.entries({x:2})[0][0];',
    { value: "", targetName: "amount" },
    { amount: "10" },
    { fieldMeta: { amount: { userName: "Total Due", type: "text", page: 1, rect: [10, 20, 100, 40] } } },
  );
  assert.equal(res.ok, true);
  assert.equal(res.event.value, "Total Due:a_b_c:ok:true:x");

  const neg = runAcroFormat("AFNumber_Format(2, 0, 1, 0, '$', true);", { value: "-5", targetName: "amount" }, {});
  assert.equal(neg.uiPatches?.amount?.textColor, "#cc0000");

  const pos = runAcroFormat("AFNumber_Format(2, 0, 1, 0, '$', true);", { value: "5", targetName: "amount" }, {});
  assert.equal(pos.uiPatches?.amount?.textColor, "#000000");
});
