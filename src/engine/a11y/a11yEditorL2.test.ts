import assert from "node:assert/strict";
import { test } from "node:test";
import { PDFDocument, PDFName } from "pdf-lib";
import { addFormFields } from "../forms/formWrite";
import { pdfText } from "../pdfText";
import { authorA11yMetadata, readA11yFields, readDocumentA11yMetadata } from "./authorMetadata";
import { auditMissingAltText, type StructTagNode } from "./tagTree";

test("readDocumentA11yMetadata round-trips /Lang, Title, and /DisplayDocTitle and readA11yFields falls back to /Parent /TU", async () => {
  const doc = await PDFDocument.create();
  doc.addPage([612, 792]);
  const base = await doc.save();
  const withField = (
    await addFormFields(new Uint8Array(base).buffer, [
      { type: "text", name: "ownerName", page: 0, x: 50, y: 700, width: 120, height: 24 },
    ])
  ).bytes;

  const authored = await authorA11yMetadata(new Uint8Array(withField).buffer, {
    lang: "en-US",
    title: "Structural Permit Set",
    fields: [{ name: "ownerName", label: "Owner Full Name" }],
  });

  const meta = await readDocumentA11yMetadata(new Uint8Array(authored.bytes).buffer);
  assert.equal(meta.lang, "en-US");
  assert.equal(meta.title, "Structural Permit Set");
  assert.equal(meta.displayDocTitle, true);

  // Set /TU on parent field only to verify /Parent fallback
  const loaded = await PDFDocument.load(authored.bytes);
  const f = loaded.getForm().getTextField("ownerName");
  f.acroField.dict.set(PDFName.of("TU"), pdfText("Owner Full Name"));
  const bytes2 = await loaded.save();
  const fields = await readA11yFields(new Uint8Array(bytes2).buffer);
  assert.equal(fields.length, 1);
  assert.equal(fields[0]!.label, "Owner Full Name");
  assert.equal(fields[0]!.fieldType, "Tx");
  assert.ok(Array.isArray(fields[0]!.rect));
});

test("auditMissingAltText flags Figure/Formula/Form nodes lacking /Alt", () => {
  const nodes: StructTagNode[] = [
    { path: "0", index: 0, role: "Document", depth: 0, alt: "", title: "", childCount: 3 },
    { path: "0.0", index: 1, role: "Figure", depth: 1, alt: "", title: "Logo", childCount: 0 },
    { path: "0.1", index: 2, role: "Figure", depth: 1, alt: "Floor plan diagram", title: "", childCount: 0 },
    { path: "0.2", index: 3, role: "Form", depth: 1, alt: "   ", title: "", childCount: 0 },
  ];
  const missing = auditMissingAltText(nodes);
  assert.deepEqual(missing.map((n) => n.path), ["0.0", "0.2"]);
});
