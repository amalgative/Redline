import { test } from "node:test";
import assert from "node:assert/strict";
import { PDFArray, PDFDict, PDFDocument, PDFName } from "pdf-lib";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import { exportAnnotatedPdf } from "./exportPdf.ts";
import { setFieldValues, signedFields } from "../forms/formValues.ts";

/**
 * `/AcroForm` survives the `copyPages` rebuild.
 *
 * ⚠⚠ **Before this, ANY page operation silently destroyed every form field.**
 * Fill a form, rotate one page, save — fields gone, no message. The rebuild
 * path's own comment already listed form fields among what `copyPages` drops;
 * outlines and page labels were re-baked afterwards and these were not.
 *
 * ⚠⚠ **It looked correct from inside this app**, which is why it lasted. The
 * widgets DO survive on the page with their `/AP` and `/V`, so the fields still
 * drew, and pdf.js — which the Forms panel reads through — still reported their
 * names and values. Only the catalog entry was missing. Every check available
 * inside the app agreed with the broken file. So these tests read the CATALOG
 * through `getForm()`, which is what a foreign viewer needs, not the page
 * annotations, which never went away.
 */

/** A two-page form with a text field and a checkbox on page 1, both filled. */
async function filledForm(prefix = ""): Promise<ArrayBuffer> {
  const d = await PDFDocument.create();
  d.addPage([612, 792]);
  d.addPage([612, 792]);
  const f = d.getForm();
  f.createTextField(`${prefix}contractor.name`).addToPage(d.getPage(0), { x: 60, y: 700, width: 300, height: 24 });
  f.createCheckBox(`${prefix}approved`).addToPage(d.getPage(0), { x: 60, y: 660, width: 16, height: 16 });
  const saved = await d.save();
  const ab = saved.buffer.slice(saved.byteOffset, saved.byteOffset + saved.byteLength) as ArrayBuffer;
  const r = await setFieldValues(ab, {
    [`${prefix}contractor.name`]: "Acme Construction",
    [`${prefix}approved`]: "true",
  });
  return r.bytes.buffer.slice(r.bytes.byteOffset, r.bytes.byteOffset + r.bytes.byteLength) as ArrayBuffer;
}

const ROTATED = [
  { id: "p0", source: "self", sourceIndex: 0, rotate: 90 },
  { id: "p1", source: "self", sourceIndex: 1, rotate: 0 },
];
const REORDERED = [
  { id: "p1", source: "self", sourceIndex: 1, rotate: 0 },
  { id: "p0", source: "self", sourceIndex: 0, rotate: 0 },
];

const save = (src: ArrayBuffer, model?: unknown, sources: Record<string, Uint8Array> = {}) =>
  exportAnnotatedPdf(src, [], { pageModel: model as never, sources: sources as never, markupOutput: "annotations" });

/** What a FOREIGN viewer sees: the catalog's field index, not the page annots. */
async function catalogFields(bytes: Uint8Array) {
  const d = await PDFDocument.load(bytes, { throwOnInvalidObject: false });
  return d.getForm().getFields().map((f) => {
    let value = "";
    try {
      value = String(
        (f as { getText?: () => string }).getText?.() ??
        (f as { isChecked?: () => boolean }).isChecked?.() ?? "",
      );
    } catch { /* a type with no simple value */ }
    return `${f.getName()}=${value}`;
  }).sort();
}

test("⚠ SELF-CHECK: the trivial save was never broken — so the cases below mean something", async () => {
  // Without this, "the form survives" would pass on a code path that never lost
  // it, and the rebuild could stay broken.
  assert.deepEqual(await catalogFields(await save(await filledForm())),
    ["approved=true", "contractor.name=Acme Construction"]);
});

test("⚠⚠ a page ROTATION no longer destroys the form", async () => {
  assert.deepEqual(await catalogFields(await save(await filledForm(), ROTATED)),
    ["approved=true", "contractor.name=Acme Construction"]);
});

test("⚠⚠ a page REORDER no longer destroys the form", async () => {
  assert.deepEqual(await catalogFields(await save(await filledForm(), REORDERED)),
    ["approved=true", "contractor.name=Acme Construction"]);
});

test("⚠ the rebuild really did run — or these prove nothing", async () => {
  // `isTrivial` sends an unmodified model down the in-place path, which never
  // lost the form. A model with a rotation must NOT be trivial; if this ever
  // becomes trivial the two tests above start passing for the wrong reason.
  const out = await save(await filledForm(), ROTATED);
  const d = await pdfjs.getDocument({ data: out.slice() }).promise;
  const rot = (await d.getPage(1)).rotate;
  await d.loadingTask.destroy();
  assert.equal(rot, 90, "the model's rotation was baked, so the rebuild path ran");
});

test("⚠ a document with NO form does not gain an empty /AcroForm", async () => {
  // An /AcroForm with no /Fields is exactly the shape that made `signedFields`
  // blind on the FHES set — do not manufacture one.
  const plain = await PDFDocument.create();
  plain.addPage([612, 792]);
  plain.addPage([612, 792]);
  const b = await plain.save();
  const ab = b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
  const out = await save(ab, ROTATED);
  const d = await PDFDocument.load(out, { throwOnInvalidObject: false });
  assert.ok(!(d.catalog.lookup(PDFName.of("AcroForm")) instanceof PDFDict), "no phantom AcroForm");
});

test("⚠ a stray /Widget with no /FT is not indexed as a field", async () => {
  // A widget annotation that is not a form field would otherwise become a
  // phantom row in the Forms panel.
  const d = await PDFDocument.create();
  const page = d.addPage([612, 792]);
  d.getForm().createTextField("real").addToPage(page, { x: 10, y: 10, width: 100, height: 20 });
  const stray = d.context.obj({ Type: "Annot", Subtype: "Widget", Rect: [200, 200, 260, 220] });
  (page.node.lookup(PDFName.of("Annots")) as PDFArray).push(d.context.register(stray));
  const b = await d.save();
  const ab = b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
  const out = await save(ab, [{ id: "p0", source: "self", sourceIndex: 0, rotate: 90 }]);
  assert.deepEqual((await catalogFields(out)).map((s) => s.split("=")[0]), ["real"]);
});

test("⚠⚠ a RADIO GROUP is one field, not one per widget", async () => {
  // The case where a field owns SEVERAL widgets through /Parent. Without the
  // dedup it would be indexed once per option and the panel would show three
  // "shift" fields; without the /Parent branch it would not be indexed at all.
  // A mutant for each, and only this test kills the dedup one.
  const d = await PDFDocument.create();
  const page = d.addPage([612, 792]);
  const radio = d.getForm().createRadioGroup("shift");
  for (const [i, opt] of ["Day", "Swing", "Night"].entries()) {
    radio.addOptionToPage(opt, page, { x: 60, y: 700 - i * 30, width: 16, height: 16 });
  }
  radio.select("Swing");
  const b = await d.save();
  const ab = b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;

  const out = await save(ab, [{ id: "p0", source: "self", sourceIndex: 0, rotate: 90 }]);
  const doc = await PDFDocument.load(out, { throwOnInvalidObject: false });
  const fields = doc.getForm().getFields();
  assert.equal(fields.length, 1, `one field for three widgets, got ${fields.map((f) => f.getName()).join(",")}`);
  assert.equal(fields[0].getName(), "shift");
  assert.equal(doc.getForm().getRadioGroup("shift").getSelected(), "Swing", "and the selection survives");

  // …and the three widgets really are still on the page, or this passed by
  // losing two of them rather than by deduping.
  const pd = await pdfjs.getDocument({ data: out.slice() }).promise;
  const widgets = ((await (await pd.getPage(1)).getAnnotations({ intent: "display" })) as Record<string, unknown>[])
    .filter((a2) => a2.subtype === "Widget");
  await pd.loadingTask.destroy();
  assert.equal(widgets.length, 3, "all three option widgets survived");
});

test("⚠ the values survive, not just the field names", async () => {
  // A re-attach that lost /V would look like a working form full of blanks —
  // arguably worse than no form at all, because it looks finished.
  const out = await save(await filledForm(), REORDERED);
  const d = await PDFDocument.load(out, { throwOnInvalidObject: false });
  assert.equal(d.getForm().getTextField("contractor.name").getText(), "Acme Construction");
  assert.equal(d.getForm().getCheckBox("approved").isChecked(), true);
});

/* ── combine: the case the owner decided ─────────────────────────────────── */

test("⚠⚠ COMBINE keeps both sources' fields, duplicate names and all", async () => {
  // The owner's decision (2026-07-29): losing every field in every case was
  // worse than a duplicate name in a rare one. Measured here: both survive with
  // their own values. ⚠ PDF 32000-1 §12.7.3.2 says same-named fields ARE one
  // field, so a stricter viewer may propagate an edit between them — UNVERIFIED,
  // no Acrobat available. Recorded rather than asserted either way.
  const a = await filledForm();
  const bDoc = await PDFDocument.create();
  bDoc.addPage([612, 792]);
  bDoc.getForm().createTextField("contractor.name")
    .addToPage(bDoc.getPage(0), { x: 60, y: 700, width: 300, height: 24 });
  const bSaved = await bDoc.save();
  const bAb = bSaved.buffer.slice(bSaved.byteOffset, bSaved.byteOffset + bSaved.byteLength) as ArrayBuffer;
  const bFilled = (await setFieldValues(bAb, { "contractor.name": "Beta Builders" })).bytes;

  const out = await save(a, [
    { id: "p0", source: "self", sourceIndex: 0, rotate: 0 },
    { id: "p1", source: "other", sourceIndex: 0, rotate: 0 },
  ], { other: bFilled });

  const names = (await catalogFields(out)).map((s) => s.split("=")[0]);
  assert.equal(names.filter((n) => n === "contractor.name").length, 2, "both sources' fields are indexed");

  // …and each still carries its OWN value, read back by a second reader.
  const d = await pdfjs.getDocument({ data: out.slice() }).promise;
  const values: string[] = [];
  for (let p = 1; p <= d.numPages; p++) {
    for (const an of (await (await d.getPage(p)).getAnnotations({ intent: "display" })) as Record<string, unknown>[]) {
      if (an.subtype === "Widget" && an.fieldType === "Tx") values.push(String(an.fieldValue));
    }
  }
  await d.loadingTask.destroy();
  assert.ok(values.includes("Acme Construction") && values.includes("Beta Builders"),
    `both values must survive, got ${JSON.stringify(values)}`);
});

test("⚠ a re-attached form is still readable by signedFields — no accidental signature", async () => {
  // `signedFields` now scans pages as well as the catalog; a rebuilt /AcroForm
  // must not make an unsigned form look signed and become unfillable.
  const out = await save(await filledForm(), ROTATED);
  const ab = out.buffer.slice(out.byteOffset, out.byteOffset + out.byteLength) as ArrayBuffer;
  assert.deepEqual(await signedFields(ab), []);
});
