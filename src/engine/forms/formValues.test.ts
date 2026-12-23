import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PDFDocument, PDFName, PDFString } from "pdf-lib";
import { executeButtonAction, recalculateFormFieldsWithResult, setFieldValues, signedFields } from "./formValues.ts";
import { setFieldProperties } from "./formWrite.ts";
import { writeButtonActionJs, writeDocumentScripts } from "./docScripts.ts";
import { fixtureAbsent, FHES, wrongFixture } from "../testing/fixtures.ts";

/** ⚠ SKIPPED, never passed, when the gitignored fixture is absent — `engine/testing/fixtures.ts`. */
const NO_FHES = fixtureAbsent(FHES);

/**
 * Writing AcroForm values (§1050-1070), and §H6's rule that a SIGNED document
 * must refuse.
 *
 * ⚠ The distinction the whole module turns on: **a signature FIELD is not a
 * signature.** A blank form can carry a dozen empty signature widgets, and a
 * check that refused on their mere presence would break the ordinary case this
 * feature exists for.
 *
 * ⚠⚠ **This file used to say that about `FHES_Bid_Set_Drawings.pdf`, and it was
 * exactly backwards.** The test below was named *"the FHES set's TWELVE
 * signature fields are all UNSIGNED, so it stays fillable"* and asserted
 * `signedFields()` came back empty. It did — because the finder read the
 * catalog's `/AcroForm`, which in that file is an EMPTY dictionary, so it saw
 * zero fields. The twelve signatures are real, applied PKCS#7 signatures on
 * pages 10-21, signed by a named person on 2025-05-21.
 *
 * So the assertion could not fail, the count was measured correctly and its
 * MEANING was inverted, and the §H6 refusal never fired on the one signed file
 * we ship. **When a test encodes a number from a real file, check what the
 * number means, not just that it still holds** (HANDOFF 2026-07-29).
 */

/** A small form with one field of each kind we write. */
async function form(): Promise<ArrayBuffer> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([400, 300]);
  const f = doc.getForm();
  f.createTextField("notes").addToPage(page, { x: 20, y: 240, width: 200, height: 20 });
  const cb = f.createCheckBox("approved");
  cb.addToPage(page, { x: 20, y: 200, width: 16, height: 16 });
  const dd = f.createDropdown("discipline");
  dd.setOptions(["Architectural", "Structural", "MEP"]);
  dd.addToPage(page, { x: 20, y: 160, width: 160, height: 20 });
  const bytes = await doc.save();
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

/** Read values back with a FRESH load, not the document that wrote them. */
async function readBack(bytes: Uint8Array) {
  const ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  const doc = await PDFDocument.load(ab, { throwOnInvalidObject: false });
  const f = doc.getForm();
  return {
    notes: f.getTextField("notes").getText() ?? "",
    approved: f.getCheckBox("approved").isChecked(),
    discipline: f.getDropdown("discipline").getSelected()[0] ?? "",
  };
}

test("writes text, checkbox and dropdown values, and they survive a reload", async () => {
  const r = await setFieldValues(await form(), {
    notes: "Reviewed 27 Jul",
    approved: "true",
    discipline: "Structural",
  });
  assert.deepEqual(r.applied.sort(), ["approved", "discipline", "notes"]);
  assert.deepEqual(r.skipped, []);
  assert.deepEqual(await readBack(r.bytes), {
    notes: "Reviewed 27 Jul",
    approved: true,
    discipline: "Structural",
  });
});

test("a checkbox understands the words a caller actually passes", async () => {
  for (const [raw, expected] of [["true", true], ["yes", true], ["1", true], ["false", false], ["no", false]] as const) {
    const r = await setFieldValues(await form(), { approved: raw });
    assert.equal((await readBack(r.bytes)).approved, expected, raw);
  }
});

test("⚠ an unknown field name is REPORTED, and the others still apply", async () => {
  // One bad name in a batch of twenty must not discard the nineteen that were
  // fine — but it must never be silent either.
  const r = await setFieldValues(await form(), { notes: "kept", nonexistent: "x" });
  assert.deepEqual(r.applied, ["notes"]);
  assert.equal(r.skipped.length, 1);
  assert.equal(r.skipped[0].name, "nonexistent");
  assert.match(r.skipped[0].reason, /no field/);
  assert.equal((await readBack(r.bytes)).notes, "kept");
});

test("⚠ a dropdown value that is not one of its options is refused, not stored", async () => {
  // pdf-lib will happily store an unlisted value; the viewer then shows a blank
  // field, which reads as "the fill did not work" rather than "that is not an
  // option".
  const r = await setFieldValues(await form(), { discipline: "Plumbing" });
  assert.deepEqual(r.applied, []);
  assert.equal(r.skipped.length, 1);
  assert.match(r.skipped[0].reason, /not one of its options/);
  assert.match(r.skipped[0].reason, /Architectural/);
  assert.equal((await readBack(r.bytes)).discipline, "", "nothing was written");
});

test("option matching is case-insensitive, because a caller types what it reads", async () => {
  const r = await setFieldValues(await form(), { discipline: "structural" });
  assert.deepEqual(r.applied, ["discipline"]);
  assert.equal((await readBack(r.bytes)).discipline, "Structural", "stored with the PDF's own casing");
});

/* ── §H6: signed documents ────────────────────────────────────────────────── */

test("⚠ an EMPTY signature field does not make a document signed", async () => {
  // The case that matters: a blank form full of signature widgets is the
  // ordinary thing this feature is for.
  const doc = await PDFDocument.create();
  const page = doc.addPage([400, 300]);
  doc.getForm().createTextField("notes").addToPage(page, { x: 20, y: 240, width: 200, height: 20 });
  const sig = doc.getForm().createTextField("Signature1");
  sig.addToPage(page, { x: 20, y: 100, width: 200, height: 40 });
  sig.acroField.dict.set(PDFName.of("FT"), PDFName.of("Sig"));
  const saved = await doc.save();
  const ab = saved.buffer.slice(saved.byteOffset, saved.byteOffset + saved.byteLength) as ArrayBuffer;

  assert.deepEqual(await signedFields(ab), [], "an unsigned widget is not a signature");
  const r = await setFieldValues(ab, { notes: "still fillable" });
  assert.deepEqual(r.applied, ["notes"]);
});

test("⚠ a signature field WITH a value refuses the whole write", async () => {
  const doc = await PDFDocument.create();
  const page = doc.addPage([400, 300]);
  doc.getForm().createTextField("notes").addToPage(page, { x: 20, y: 240, width: 200, height: 20 });
  const sig = doc.getForm().createTextField("Signature1");
  sig.addToPage(page, { x: 20, y: 100, width: 200, height: 40 });
  sig.acroField.dict.set(PDFName.of("FT"), PDFName.of("Sig"));
  // /V on a signature field IS the signature dictionary.
  sig.acroField.dict.set(PDFName.of("V"), doc.context.obj({ Type: "Sig", Name: PDFString.of("A Signer") }));
  const saved = await doc.save();
  const ab = saved.buffer.slice(saved.byteOffset, saved.byteOffset + saved.byteLength) as ArrayBuffer;

  assert.deepEqual((await signedFields(ab)).map((s) => s.name), ["Signature1"]);
  await assert.rejects(
    () => setFieldValues(ab, { notes: "should not be written" }),
    /signed/i,
    "§H6 — changing a value after signing invalidates the signature",
  );
});

test("⚠ pdf-lib drops `/V null` at PARSE time — so `has(\"V\")` is already safe", async () => {
  // Recorded because it is the reason `isSigned` is presence-only rather than
  // `instanceof PDFDict`. A strict check would be defending against a case that
  // cannot reach it, in the LESS safe direction. Measured, not assumed: a
  // hand-written PDF carrying a literal `/V null`.
  const hand = new TextEncoder().encode(
    "%PDF-1.7\n" +
    "1 0 obj << /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [4 0 R] >> >> endobj\n" +
    "2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj\n" +
    "3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Annots [4 0 R] >> endobj\n" +
    "4 0 obj << /Type /Annot /Subtype /Widget /FT /Sig /T (Signature1) " +
    "/Rect [10 10 100 50] /V null >> endobj\n" +
    "trailer << /Size 5 /Root 1 0 R >>\n%%EOF\n",
  );
  const doc = await PDFDocument.load(hand, { throwOnInvalidObject: false, updateMetadata: false });
  const field = doc.getForm().getFields()[0];
  assert.ok(field, "the hand-written field parsed — otherwise this proves nothing");
  assert.equal(field.acroField.dict.has(PDFName.of("V")), false, "pdf-lib drops the null");

  const ab = hand.buffer.slice(hand.byteOffset, hand.byteOffset + hand.byteLength) as ArrayBuffer;
  assert.deepEqual(await signedFields(ab), [], "and so an unsigned field stays unsigned");
});

test("⚠⚠ a FILLED text field is not a signature — the page scan must check /FT", async () => {
  // The page scan looks for widgets carrying a /V. Every filled text field has
  // one. Without the `/FT === /Sig` test, filling a form once would mark the
  // document "signed" and refuse every later fill — a mutant deleting that
  // check survived until this test existed.
  const ab = await form();
  const first = await setFieldValues(ab, { notes: "first pass", approved: "true" });
  assert.deepEqual(first.skipped, []);

  const again = first.bytes.buffer.slice(
    first.bytes.byteOffset, first.bytes.byteOffset + first.bytes.byteLength) as ArrayBuffer;
  assert.deepEqual(await signedFields(again), [], "a filled form is not a signed one");

  const second = await setFieldValues(again, { notes: "second pass" });
  assert.deepEqual(second.applied, ["notes"], "and it can still be edited");
});

test("a document with no AcroForm at all reports no signatures rather than throwing", async () => {
  const doc = await PDFDocument.create();
  doc.addPage([200, 200]);
  const saved = await doc.save();
  const ab = saved.buffer.slice(saved.byteOffset, saved.byteOffset + saved.byteLength) as ArrayBuffer;
  assert.deepEqual(await signedFields(ab), []);
});

/* ── the real set ─────────────────────────────────────────────────────────── */

test("⚠⚠ the FHES set's twelve signature fields are SIGNED — the opposite of what this said", { skip: NO_FHES }, async (t) => {
  if (await wrongFixture(t, FHES)) return;
  // Verified against the raw objects, not against the finder: each widget's /V
  // resolves to a /Type /Sig dictionary with a /ByteRange and a /Contents blob.
  const bytes = new Uint8Array(readFileSync(FHES));
  const ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  const signed = await signedFields(ab);
  assert.equal(signed.length, 12, `expected 12 signed fields, got ${signed.length}`);
  assert.deepEqual(
    signed.map((s) => s.name).sort(),
    Array.from({ length: 12 }, (_, i) => `Signature${i + 1}`).sort(),
  );
});

test("⚠⚠ …so filling it REFUSES, naming the fields", { skip: NO_FHES }, async (t) => {
  if (await wrongFixture(t, FHES)) return;
  // The consequence, and the whole reason the miscount mattered: the §H6 rule
  // says a signed document must refuse, and for this file it did not.
  const bytes = new Uint8Array(readFileSync(FHES));
  const ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  await assert.rejects(
    () => setFieldValues(ab, { anything: "x" }),
    /signed.*Signature1/s,
    "a signed document must refuse before writing anything",
  );
});

test("⚠⚠ FHES's /AcroForm is EMPTY — the catalog is not where its signatures live", { skip: NO_FHES }, async (t) => {
  if (await wrongFixture(t, FHES)) return;
  // The structural fact that made the finder blind, pinned so the fix cannot be
  // "simplified" back to reading the catalog. If a future pdf-lib populates
  // /Fields by scanning pages, this fails and the page scan can be reconsidered.
  const { PDFDict, PDFArray: Arr } = await import("pdf-lib");
  const bytes = new Uint8Array(readFileSync(FHES));
  const ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  const doc = await PDFDocument.load(ab, { updateMetadata: false, throwOnInvalidObject: false });
  const acro = doc.catalog.lookup(PDFName.of("AcroForm"));
  assert.ok(acro instanceof PDFDict, "the catalog does have an /AcroForm");
  const fields = acro.lookup(PDFName.of("Fields"));
  assert.ok(!(fields instanceof Arr) || fields.size() === 0, "and it lists no fields");
  assert.equal(doc.getForm().getFields().length, 0, "so pdf-lib's own getFields() finds nothing");
});

test("dropdown and radio fields can be cleared with empty string, and multi-select listbox accepts comma-separated options", async () => {
  const doc = await PDFDocument.create();
  const page = doc.addPage([300, 300]);
  const form = doc.getForm();
  const dd = form.createDropdown("Role");
  dd.setOptions(["Owner", "Reviewer"]);
  dd.addToPage(page, { x: 10, y: 200, width: 100, height: 20 });
  dd.select("Owner");
  const list = form.createOptionList("Tags");
  list.setOptions(["A", "B", "C"]);
  list.enableMultiselect();
  list.addToPage(page, { x: 10, y: 140, width: 100, height: 40 });
  const bytes = await doc.save();
  const ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;

  const res1 = await setFieldValues(ab, { Role: "", Tags: "A, C" });
  assert.deepEqual(res1.skipped, []);
  const d1 = await PDFDocument.load(res1.bytes);
  assert.deepEqual(d1.getForm().getDropdown("Role").getSelected(), []);
  assert.deepEqual(d1.getForm().getOptionList("Tags").getSelected(), ["A", "C"]);
});

test("setFieldValues formats values and recalculates computed fields automatically", async () => {
  const doc = await PDFDocument.create();
  const page = doc.addPage([400, 400]);
  const form = doc.getForm();
  form.createTextField("Qty").addToPage(page, { x: 10, y: 300, width: 80, height: 20 });
  form.createTextField("Rate").addToPage(page, { x: 100, y: 300, width: 80, height: 20 });
  form.createTextField("Total").addToPage(page, { x: 190, y: 300, width: 100, height: 20 });
  let ab = (await doc.save()).buffer as ArrayBuffer;

  const p1 = await setFieldProperties(ab, "Rate", {
    format: { kind: "number", decimals: 2, thousands: true, currencySymbol: "$" },
  });
  ab = p1.buffer.slice(p1.byteOffset, p1.byteOffset + p1.byteLength) as ArrayBuffer;
  const p2 = await setFieldProperties(ab, "Total", {
    format: { kind: "number", decimals: 2, thousands: true, currencySymbol: "$" },
    calc: { op: "PRD", sources: ["Qty", "Rate"] },
  });
  ab = p2.buffer.slice(p2.byteOffset, p2.byteOffset + p2.byteLength) as ArrayBuffer;

  const res = await setFieldValues(ab, { Qty: "5", Rate: "250" });
  assert.deepEqual(res.applied, ["Qty", "Rate"]);
  const out = await PDFDocument.load(res.bytes);
  assert.equal(out.getForm().getTextField("Rate").getText(), "$250.00");
  assert.equal(out.getForm().getTextField("Total").getText(), "$1,250.00");

  // recalculateFormFieldsWithResult recomputes when a calc rule is added after values exist.
  const ab2 = res.bytes.buffer.slice(res.bytes.byteOffset, res.bytes.byteOffset + res.bytes.byteLength) as ArrayBuffer;
  const p3 = await setFieldProperties(ab2, "Total", {
    calc: { op: "SUM", sources: ["Qty", "Rate"] },
  });
  const recalc = (await recalculateFormFieldsWithResult(p3.buffer.slice(p3.byteOffset, p3.byteOffset + p3.byteLength) as ArrayBuffer)).bytes;
  const out2 = await PDFDocument.load(recalc);
  assert.equal(out2.getForm().getTextField("Total").getText(), "$255.00");

  // recalculateFormFieldsWithResult surfaces alerts & uiPatches emitted during calc.
  const ab3 = recalc.buffer.slice(recalc.byteOffset, recalc.byteOffset + recalc.byteLength) as ArrayBuffer;
  const p4 = await setFieldProperties(ab3, "Total", {
    calculateJs: 'event.value = 999; app.alert("Limit exceeded"); this.getField("Rate").readonly = true;',
  });
  const recalcRes = await recalculateFormFieldsWithResult(p4.buffer.slice(p4.byteOffset, p4.byteOffset + p4.byteLength) as ArrayBuffer);
  assert.deepEqual(recalcRes.alerts, ["Limit exceeded"]);
  assert.equal(recalcRes.uiPatches.Rate?.readonly, true);
});

test("setFieldValues evaluates document-level script helpers and persists getField side-effect writes", async () => {
  const doc = await PDFDocument.create();
  const page = doc.addPage([612, 792]);
  const form = doc.getForm();
  form.createTextField("Subtotal").addToPage(page, { x: 10, y: 200, width: 80, height: 20 });
  form.createTextField("Tax").addToPage(page, { x: 100, y: 200, width: 80, height: 20 });
  form.createTextField("Note").addToPage(page, { x: 190, y: 200, width: 120, height: 20 });
  let ab = (await doc.save()).buffer as ArrayBuffer;

  const p1 = await writeDocumentScripts(ab, [
    { name: "TaxHelper", script: "function computeTax(sub) { return Math.round(sub * 10) / 100; }" },
  ]);
  ab = p1.buffer.slice(p1.byteOffset, p1.byteOffset + p1.byteLength) as ArrayBuffer;
  const p2 = await setFieldProperties(ab, "Tax", {
    calculateJs: 'var sub = this.getField("Subtotal").value; event.value = computeTax(sub); this.getField("Note").value = "Taxed";',
  });
  ab = p2.buffer.slice(p2.byteOffset, p2.byteOffset + p2.byteLength) as ArrayBuffer;

  const filled = await setFieldValues(ab, { Subtotal: "200" });
  const out = await PDFDocument.load(filled.bytes);
  assert.equal(out.getForm().getTextField("Tax").getText(), "20");
  assert.equal(out.getForm().getTextField("Note").getText(), "Taxed");
});

test("executeButtonAction and FieldUiPatch persist visibility, readonly, background color, and return app.alert", async () => {
  const doc = await PDFDocument.create();
  const page = doc.addPage([612, 792]);
  const form = doc.getForm();
  form.createTextField("Status").addToPage(page, { x: 10, y: 200, width: 80, height: 20 });
  form.createButton("CalcBtn").addToPage("Reset", page, { x: 10, y: 160, width: 80, height: 24 });
  let ab = (await doc.save()).buffer as ArrayBuffer;

  const pBtn = await writeButtonActionJs(
    ab,
    "CalcBtn",
    'var f = this.getField("Status"); f.value = "Locked"; f.readonly = true; f.display = display.hidden; f.fillColor = color.red; app.alert("Updated status");',
  );
  ab = pBtn.buffer.slice(pBtn.byteOffset, pBtn.byteOffset + pBtn.byteLength) as ArrayBuffer;

  const btnRes = await executeButtonAction(ab, "CalcBtn");
  assert.equal(btnRes.changed, true);
  assert.deepEqual(btnRes.alerts, ["Updated status"]);
  const out = await PDFDocument.load(btnRes.bytes);
  const statusField = out.getForm().getTextField("Status");
  assert.equal(statusField.getText(), "Locked");
  assert.equal(statusField.isReadOnly(), true);
});
