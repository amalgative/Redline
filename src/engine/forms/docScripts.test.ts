import test from "node:test";
import assert from "node:assert/strict";
import { PDFDocument } from "pdf-lib";
import {
  readButtonActionJs,
  readDocumentScripts,
  writeButtonActionJs,
  writeDocumentScripts,
} from "./docScripts.ts";

function ab(u8: Uint8Array): ArrayBuffer {
  return u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength) as ArrayBuffer;
}

test("writeDocumentScripts and readDocumentScripts round-trip /Names /JavaScript cleanly", async () => {
  const doc = await PDFDocument.create();
  doc.addPage([612, 792]);
  const raw = ab(await doc.save());
  assert.deepEqual(await readDocumentScripts(raw), []);

  const updated = await writeDocumentScripts(raw, [
    { name: "Helpers", script: "function addTax(v) { return v * 1.08; }" },
    { name: "Banner", script: 'app.alert("Loaded");' },
  ]);
  const back = await readDocumentScripts(ab(updated));
  assert.equal(back.length, 2);
  assert.equal(back.find((s) => s.name === "Helpers")?.script, "function addTax(v) { return v * 1.08; }");

  const cleared = await writeDocumentScripts(ab(updated), []);
  assert.deepEqual(await readDocumentScripts(ab(cleared)), []);
});

test("writeButtonActionJs and readButtonActionJs round-trip button Mouse Up JS", async () => {
  const doc = await PDFDocument.create();
  const page = doc.addPage([612, 792]);
  doc.getForm().createButton("ResetBtn").addToPage("Reset", page, { x: 20, y: 20, width: 80, height: 24 });
  const raw = ab(await doc.save());

  const written = await writeButtonActionJs(raw, "ResetBtn", "this.resetForm();");
  const map = await readButtonActionJs(ab(written));
  assert.equal(map.ResetBtn, "this.resetForm();");

  const cleared = await writeButtonActionJs(ab(written), "ResetBtn", "");
  assert.deepEqual(await readButtonActionJs(ab(cleared)), {});
});
