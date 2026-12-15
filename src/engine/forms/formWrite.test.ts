import { test } from "node:test";
import assert from "node:assert/strict";
import { PDFDocument, PDFArray, PDFDict, PDFHexString, PDFName, PDFNumber, PDFString } from "pdf-lib";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import { addFormField, addRadioOption, deleteFormField, moveResizeFormField, renameFormField, setFieldProperties, setFieldRequired } from "./formWrite.ts";
import { readFieldActions } from "./formCalc.ts";
import { readFormFields } from "./forms.ts";
import type { RawAnnot } from "../import/pdfAnnotImport.ts";

/**
 * Placing and removing form fields (§585-599).
 *
 * Read and write go through the same document, so every test here asserts by
 * READING the result back with `readFormFields` — the panel's own path. A field
 * that writes but doesn't read back is not a field.
 */

const LETTER = { box: { x0: 0, y0: 0, x1: 612, y1: 792 }, rotate: 0 as const };

async function blank(pages = 1, opts: { crop?: [number, number, number, number] } = {}): Promise<ArrayBuffer> {
  const doc = await PDFDocument.create();
  for (let i = 0; i < pages; i++) {
    const p = doc.addPage([612, 792]);
    if (opts.crop) p.setCropBox(opts.crop[0], opts.crop[1], opts.crop[2] - opts.crop[0], opts.crop[3] - opts.crop[1]);
  }
  const b = await doc.save();
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
}

const ab = (b: Uint8Array) => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;

/** Read the fields back the way the panel does. */
async function fieldsOf(bytes: Uint8Array, geometry = LETTER) {
  const doc = await pdfjs.getDocument({ data: bytes.slice() }).promise;
  const raw = (await (await doc.getPage(1)).getAnnotations({ intent: "display" })) as unknown as RawAnnot[];
  await doc.loadingTask.destroy();
  return readFormFields(raw, 0, geometry);
}

test("each of the seven types places and reads back as itself", async () => {
  let pdf = await blank();
  const types = ["text", "checkbox", "radio", "dropdown", "listbox", "button", "signature"] as const;
  for (const [i, type] of types.entries()) {
    const r = await addFormField(pdf, { type, page: 0, x: 50, y: 700 - i * 40, width: 120, height: 20 });
    pdf = ab(r.bytes);
  }
  const got = await fieldsOf(new Uint8Array(pdf));
  // ⚠ /Btn and /Ch each cover several types; if the /Ff bits weren't set these
  // would collapse into "button" and "listbox".
  assert.deepEqual(
    types.map((t) => got.filter((f) => f.type === t).length),
    [1, 1, 1, 1, 1, 1, 1],
  );
});

test("names are generated uniquely, so two of a kind don't collide", async () => {
  let pdf = await blank();
  const a = await addFormField(pdf, { type: "text", page: 0, x: 50, y: 700, width: 100, height: 20 });
  pdf = ab(a.bytes);
  const b = await addFormField(pdf, { type: "text", page: 0, x: 50, y: 660, width: 100, height: 20 });
  assert.equal(a.name, "Text 1");
  assert.equal(b.name, "Text 2");
  const got = await fieldsOf(b.bytes);
  assert.deepEqual(got.map((f) => f.name).sort(), ["Text 1", "Text 2"]);
});

test("an explicit name is honoured", async () => {
  const r = await addFormField(await blank(), {
    type: "text", page: 0, x: 50, y: 700, width: 100, height: 20, name: "applicant.email",
  });
  assert.equal(r.name, "applicant.email");
  assert.equal((await fieldsOf(r.bytes))[0].name, "applicant.email");
});

test("⚠ the rect goes through pageTransform, so a cropped page places it right", async () => {
  // Canonical is anchored at the CropBox origin. Skip the mapping and the field
  // lands offset by exactly that origin — the defect that already hit markup
  // export, snap-to-content and Named Destinations.
  const crop = [40, 60, 572, 732] as [number, number, number, number];
  const r = await addFormField(await blank(1, { crop }), {
    type: "text", page: 0, x: 10, y: 10, width: 100, height: 20,
  });
  const geometry = { box: { x0: crop[0], y0: crop[1], x1: crop[2], y1: crop[3] }, rotate: 0 as const };
  const got = await fieldsOf(r.bytes, geometry);
  // Read back through the SAME transform, it must return to where it was placed.
  assert.equal(Math.round(got[0].x), 10);
  assert.equal(Math.round(got[0].y), 10);
});

test("placing on page 2 puts it on page 2", async () => {
  const r = await addFormField(await blank(2), { type: "text", page: 1, x: 50, y: 700, width: 100, height: 20 });
  assert.deepEqual(await fieldsOf(r.bytes), [], "page 1 has none");
  const doc = await pdfjs.getDocument({ data: r.bytes.slice() }).promise;
  const raw = (await (await doc.getPage(2)).getAnnotations({ intent: "display" })) as unknown as RawAnnot[];
  await doc.loadingTask.destroy();
  assert.equal(readFormFields(raw, 1, LETTER).length, 1);
});

test("placing on a page that isn't there fails loudly", async () => {
  await assert.rejects(
    () => addFormField(blank().then((p) => p) as never, { type: "text", page: 9, x: 0, y: 0, width: 10, height: 10 }),
  );
});

/* ── delete ──────────────────────────────────────────────────────────────── */

test("Delete removes the field and reads back gone", async () => {
  const r = await addFormField(await blank(), { type: "text", page: 0, x: 50, y: 700, width: 100, height: 20 });
  const out = await deleteFormField(ab(r.bytes), r.name);
  assert.deepEqual(await fieldsOf(out), []);
});

test("⚠ Delete removes the WIDGET too, not just the /AcroForm entry", async () => {
  // Dropping only the /Fields entry leaves the widget annotation on the page:
  // still drawn, still clickable, and read straight back by the panel.
  const r = await addFormField(await blank(), { type: "text", page: 0, x: 50, y: 700, width: 100, height: 20 });
  const out = await deleteFormField(ab(r.bytes), r.name);
  const doc = await PDFDocument.load(out);
  const annots = doc.getPage(0).node.Annots();
  assert.equal(annots ? annots.size() : 0, 0, "no widget annotation left behind");
});

test("⚠ deleting a radio GROUP takes its /Kids widgets with it", async () => {
  // A radio group always keeps its buttons in /Kids, so missing those leaves the
  // controls on the page with no field behind them.
  const r = await addFormField(await blank(), { type: "radio", page: 0, x: 50, y: 700, width: 14, height: 14 });
  const out = await deleteFormField(ab(r.bytes), r.name);
  const doc = await PDFDocument.load(out);
  const annots = doc.getPage(0).node.Annots();
  assert.equal(annots ? annots.size() : 0, 0);
  assert.deepEqual(await fieldsOf(out), []);
});

test("deleting one field leaves the others alone", async () => {
  let pdf = await blank();
  const a = await addFormField(pdf, { type: "text", page: 0, x: 50, y: 700, width: 100, height: 20 });
  pdf = ab(a.bytes);
  const b = await addFormField(pdf, { type: "checkbox", page: 0, x: 50, y: 660, width: 14, height: 14 });
  const out = await deleteFormField(ab(b.bytes), a.name);
  const got = await fieldsOf(out);
  assert.deepEqual(got.map((f) => f.name), [b.name]);
});

/**
 * ⚠⚠⚠ **AND UNLINKING IT FROM BOTH PLACES WAS STILL NOT DELETING IT.** The two
 * tests above ask what the PANEL reads back, which is the LIVE `/Fields` and the
 * LIVE `/Annots` — so they were green while the field's dictionary sat in the
 * saved file with its `/V` intact. pdf-lib's `save()` writes every indirect
 * object in the context, referenced or not (measured 2026-09-02).
 *
 * ⚠⚠ **The value is the thing.** A form field holds a name, a signature block,
 * a national-insurance number; the user deletes it, the panel agrees, and the
 * value goes out in the file one decompression away.
 *
 * ⚠ `deepText` is the only instrument here that can see an orphan. `fieldsOf`
 * goes through pdf.js, which reads what is live — the reader that missed it.
 * The fixture is given page CONTENT because `deepText` refuses a document with
 * no streams at all, which is its own vacuity guard.
 */
test("⚠⚠⚠ Delete takes the field's VALUE out of the bytes, not just out of /Fields", async () => {
  const { deepText } = await import("../testing/deepText.ts");
  const SECRET = "SECRET-NI-NUMBER-QQ123456C";
  const KEEPER = "KEEP-THIS-OTHER-VALUE";

  let pdf = await blank();
  const a = await addFormField(pdf, { type: "text", page: 0, x: 50, y: 700, width: 100, height: 20 });
  pdf = ab(a.bytes);
  const b = await addFormField(pdf, { type: "text", page: 0, x: 50, y: 660, width: 100, height: 20 });

  // Put a value on each, and give the page something to draw so `deepText` has
  // a stream to look at.
  const doc = await PDFDocument.load(ab(b.bytes), { throwOnInvalidObject: false });
  doc.getPages()[0].node.set(
    PDFName.of("Contents"),
    doc.context.register(doc.context.flateStream("0 0 1 rg 10 10 40 40 re f")),
  );
  const annots = doc.getPages()[0].node.Annots()!;
  let placed = 0;
  for (let i = 0; i < annots.size(); i++) {
    const w = doc.context.lookup(annots.get(i));
    if (!(w instanceof PDFDict)) continue;
    /**
     * ⚠⚠ **The value lives on the FIELD, and the widget is not it.** These
     * widgets carry `/Parent` and no `/T` at all, so matching on the widget's own
     * title matched nothing and both fields got the same value — a fixture that
     * failed its own vacuity check rather than silently proving less.
     */
    const parent = doc.context.lookup(w.get(PDFName.of("Parent")));
    const field = parent instanceof PDFDict ? parent : w;
    /**
     * ⚠ `decodeText`, not `String(...)`. pdf-lib writes `/T` as a HEX string of
     * UTF-16BE, so the raw form is `<FEFF0054…>` and a substring match on it
     * finds nothing — both fields then got the same value and the fixture failed
     * its own vacuity check. Two encoding traps in one small test.
     */
    const t = field.get(PDFName.of("T"));
    const title = t instanceof PDFHexString || t instanceof PDFString ? t.decodeText() : "";
    // ⚠ `PDFString`, not `context.obj("…")` — that maps a JS string to a NAME.
    field.set(PDFName.of("V"), PDFString.of(title === a.name ? SECRET : KEEPER));
    placed++;
  }
  assert.equal(placed, 2, "both fields must carry a value or the control is missing");
  const valued = await doc.save();
  const before = await deepText(valued);
  assert.ok(before.includes(SECRET) && before.includes(KEEPER), "vacuous fixture");

  const out = await deleteFormField(ab(valued), a.name);
  const text = await deepText(out);
  assert.equal(text.includes(SECRET), false, "the deleted field's value is still in the saved bytes");
  /* ⚠⚠ THE CONTROL. A sweep that took everything would pass the line above and
     empty the form — the same shape as §179's "never delete" mutant. */
  assert.ok(text.includes(KEEPER), "the OTHER field's value was taken with it");
  assert.deepEqual((await fieldsOf(out)).map((f) => f.name), [b.name]);
});

/**
 * ⚠⚠ **THE OTHER HALF, AND IT WAS MISSING UNTIL A MUTANT SURVIVED.** With the
 * test above alone, replacing the targeted sweep with *"delete every unreachable
 * object"* passes — a garbage collector reads as a fix. Only objects THIS CALL
 * detached may go; a file that arrives carrying unreferenced ones keeps them,
 * because a reference the walk cannot see would make general collection
 * destructive. `documents/objectGraph.ts`.
 */
test("⚠⚠ Delete is not a garbage collector — what the file ARRIVED with unreferenced stays", async () => {
  const { deepText } = await import("../testing/deepText.ts");
  const r = await addFormField(await blank(), { type: "text", page: 0, x: 50, y: 700, width: 100, height: 20 });
  const doc = await PDFDocument.load(ab(r.bytes), { throwOnInvalidObject: false });
  doc.context.register(doc.context.flateStream("ARRIVED-ORPHANED-BEFORE-US"));
  const src = await doc.save();
  assert.ok((await deepText(src)).includes("ARRIVED-ORPHANED-BEFORE-US"), "vacuous fixture");

  const out = await deleteFormField(ab(src), r.name);
  assert.ok(
    (await deepText(out)).includes("ARRIVED-ORPHANED-BEFORE-US"),
    "this call did not detach it, so it must stay",
  );
  assert.deepEqual(await fieldsOf(out), []);
});

test("deleting a name that isn't there changes nothing", async () => {
  const r = await addFormField(await blank(), { type: "text", page: 0, x: 50, y: 700, width: 100, height: 20 });
  const out = await deleteFormField(ab(r.bytes), "not-a-field");
  assert.equal((await fieldsOf(out)).length, 1);
});

test("the /AcroForm survives with a valid /Fields array", async () => {
  const r = await addFormField(await blank(), { type: "signature", page: 0, x: 50, y: 700, width: 120, height: 40 });
  const doc = await PDFDocument.load(r.bytes);
  const acro = doc.context.lookup(doc.catalog.get(PDFName.of("AcroForm")));
  assert.ok(acro instanceof PDFDict, "an /AcroForm exists");
  const fields = doc.context.lookup(acro.get(PDFName.of("Fields")));
  assert.ok(fields instanceof PDFArray && fields.size() >= 1, "the signature field is listed");
});

/* ── §H6: every write refuses on a signed document ───────────────────────── */

/**
 * A document carrying a REAL signature — a `/Sig` field with a `/V`.
 *
 * ⚠ `/V` PRESENCE is what "signed" means (`formValues.ts` records why a
 * stricter test was the wrong direction on a safety refusal), so this fixture
 * is the minimum that must stop a write.
 */
async function signedDoc(): Promise<ArrayBuffer> {
  const r = await addFormField(await blank(), { type: "signature", page: 0, x: 50, y: 700, width: 120, height: 40 });
  const doc = await PDFDocument.load(r.bytes);
  const annots = doc.getPage(0).node.lookup(PDFName.of("Annots")) as PDFArray;
  const widget = annots.lookup(0) as PDFDict;
  widget.set(
    PDFName.of("V"),
    doc.context.obj({ Type: "Sig", SubFilter: "adbe.pkcs7.detached", ByteRange: [0, 100, 200, 300] }),
  );
  const out = await doc.save();
  return ab(out);
}

test("⚠⚠ ADDING a field refuses on a signed document — the guard the panel bypassed", async () => {
  // The conductor's `form.addField` always checked this; the Forms panel called
  // `addFormField` directly and did NOT, so §H6 was enforced for the assistant
  // and bypassed by the human. The guard is at the write now.
  const pdf = await signedDoc();
  await assert.rejects(
    () => addFormField(pdf, { type: "text", page: 0, x: 10, y: 10, width: 50, height: 20 }),
    /This document is signed \(Signature 1\)\. Adding a field would invalidate the signature/,
  );
});

test("⚠ DELETING a field refuses on a signed document", async () => {
  const pdf = await signedDoc();
  await assert.rejects(() => deleteFormField(pdf, "Signature 1"), /Deleting a field would invalidate/);
});

test("⚠ RENAMING a field refuses on a signed document", async () => {
  const pdf = await signedDoc();
  await assert.rejects(() => renameFormField(pdf, "Signature 1", "Owner"), /Renaming a field would invalidate/);
});

test("⚠ changing REQUIRED refuses on a signed document", async () => {
  const pdf = await signedDoc();
  await assert.rejects(() => setFieldRequired(pdf, "Signature 1", true), /would invalidate the signature/);
});

test("⚠ the refusal NAMES the signature fields — the sentence is the feature", async () => {
  const pdf = await signedDoc();
  const err = await addFormField(pdf, { type: "text", page: 0, x: 10, y: 10, width: 50, height: 20 }).then(
    () => null,
    (e: Error) => e.message,
  );
  assert.match(String(err), /Signature 1/);
  assert.match(String(err), /nothing was written\.$/);
});

test("an UNSIGNED signature field blocks nothing — an empty widget is not a signature", async () => {
  // The ordinary case: a blank form carrying signature blocks stays editable.
  const r = await addFormField(await blank(), { type: "signature", page: 0, x: 50, y: 700, width: 120, height: 40 });
  const next = await addFormField(ab(r.bytes), { type: "text", page: 0, x: 50, y: 600, width: 100, height: 20 });
  assert.equal((await fieldsOf(next.bytes)).length, 2);
});

/* ── rename ──────────────────────────────────────────────────────────────── */

test("Rename changes the name and reads back under the new one", async () => {
  const r = await addFormField(await blank(), { type: "signature", page: 0, x: 50, y: 700, width: 120, height: 40 });
  const out = await renameFormField(ab(r.bytes), r.name, "Structural Engineer");
  assert.deepEqual((await fieldsOf(out)).map((f) => f.name), ["Structural Engineer"]);
});

test("⚠⚠ renaming ONTO an existing name is refused — two fields with one name are ONE field", async () => {
  // PDF has no notion of two fields sharing a /T: a viewer fills both from one
  // value. Silently merging them is worse than refusing.
  let pdf = await blank();
  const a = await addFormField(pdf, { type: "signature", page: 0, x: 50, y: 700, width: 120, height: 40 });
  pdf = ab(a.bytes);
  const b = await addFormField(pdf, { type: "signature", page: 0, x: 50, y: 600, width: 120, height: 40 });
  await assert.rejects(() => renameFormField(ab(b.bytes), b.name, a.name), /already has a field called/);
  // and nothing changed
  assert.equal((await fieldsOf(b.bytes)).length, 2);
});

test("renaming a field that isn't there fails loudly rather than silently", async () => {
  const r = await addFormField(await blank(), { type: "text", page: 0, x: 50, y: 700, width: 100, height: 20 });
  await assert.rejects(() => renameFormField(ab(r.bytes), "ghost", "x"), /No field called/);
});

test("an empty new name is refused", async () => {
  const r = await addFormField(await blank(), { type: "text", page: 0, x: 50, y: 700, width: 100, height: 20 });
  await assert.rejects(() => renameFormField(ab(r.bytes), r.name, "   "), /cannot be empty/);
});

test("⚠ a name outside PDFDocEncoding survives — /T is written as UTF-16BE hex", async () => {
  // A literal PDFString cannot carry this, and writing one would mangle the
  // label on a signature block.
  const r = await addFormField(await blank(), { type: "signature", page: 0, x: 50, y: 700, width: 120, height: 40 });
  const out = await renameFormField(ab(r.bytes), r.name, "Bauleiter — Müller ✓");
  assert.deepEqual((await fieldsOf(out)).map((f) => f.name), ["Bauleiter — Müller ✓"]);
});

/* ── required (/Ff bit 2) ────────────────────────────────────────────────── */

test("Required sets and clears, and reads back", async () => {
  const r = await addFormField(await blank(), { type: "signature", page: 0, x: 50, y: 700, width: 120, height: 40 });
  const on = await setFieldRequired(ab(r.bytes), r.name, true);
  assert.equal((await fieldsOf(on))[0].required, true);
  const off = await setFieldRequired(ab(on), r.name, false);
  assert.equal((await fieldsOf(off))[0].required, false);
});

test("⚠⚠ Required is a BIT, not the whole /Ff — a bare write would retype the field", async () => {
  // /Ff also carries the bits that decide what a /Btn or /Ch actually IS. A
  // radio group whose /Ff was assigned `2` comes back as a check box.
  const r = await addFormField(await blank(), { type: "radio", page: 0, x: 50, y: 700, width: 14, height: 14 });
  const out = await setFieldRequired(ab(r.bytes), r.name, true);
  const got = await fieldsOf(out);
  assert.equal(got[0].type, "radio", "still a radio group after the flag write");
  assert.equal(got[0].required, true);
});

/* ── the /AcroForm is not the only place a field lives (the FHES shape) ───── */

/** Strip the catalog's `/Fields`, leaving the widgets on the page — the shape
 *  `FHES_Bid_Set_Drawings.pdf` really has, and the one that made `signedFields`
 *  read zero fields on a document with twelve. */
async function pageOnlyField(): Promise<{ pdf: ArrayBuffer; name: string }> {
  const r = await addFormField(await blank(), { type: "signature", page: 0, x: 50, y: 700, width: 120, height: 40 });
  const doc = await PDFDocument.load(r.bytes);
  const acro = doc.context.lookup(doc.catalog.get(PDFName.of("AcroForm"))) as PDFDict;
  acro.set(PDFName.of("Fields"), doc.context.obj([]));
  const out = await doc.save();
  return { pdf: ab(out), name: r.name };
}

test("⚠⚠ Delete finds a field that is NOT in /AcroForm /Fields — the FHES shape", async () => {
  const { pdf, name } = await pageOnlyField();
  assert.equal((await fieldsOf(new Uint8Array(pdf))).length, 1, "the field is really there to begin with");
  const out = await deleteFormField(pdf, name);
  assert.deepEqual(await fieldsOf(out), [], "gone from the page, not merely from a catalog it was never in");
});

test("⚠ Rename finds a page-only field too", async () => {
  const { pdf, name } = await pageOnlyField();
  const out = await renameFormField(pdf, name, "Consultant");
  assert.deepEqual((await fieldsOf(out)).map((f) => f.name), ["Consultant"]);
});

// ── §1688 per-type field properties ─────────────────────────────────────────

/**
 * Every test here asserts through `readFormFields` — the panel's own path —
 * because the failure that matters is a property that WRITES but does not read
 * back, which is invisible to an assertion on what was passed in.
 *
 * ⚠⚠ Formatting/validation/calculation scripts are deliberately untested
 * because they are deliberately unwritten: `/AA` JavaScript needs the 🔴 JS
 * interpreter, and a script this app cannot run would make a field behave one
 * way here and another in Acrobat. See `FieldProperties`.
 */

/** Place one field of a type and return the bytes plus its generated name. */
async function oneField(type: Parameters<typeof addFormField>[1]["type"]) {
  const r = await addFormField(await blank(), { type, page: 0, x: 50, y: 700, width: 200, height: 40 });
  return { pdf: ab(r.bytes), name: r.name };
}

test("§1688 — readOnly and required round-trip through the panel's reader", async () => {
  const { pdf, name } = await oneField("text");
  const out = await setFieldProperties(pdf, name, { readOnly: true, required: true });
  const [f] = await fieldsOf(out);
  assert.equal(f.readOnly, true);
  assert.equal(f.required, true);
});

test("⚠⚠ an absent key LEAVES ALONE — it must not clear what it did not mention", async () => {
  // The rule that lets a dialog send only what the user touched. Without it,
  // ticking one box wipes every other setting on the field.
  const { pdf, name } = await oneField("text");
  const once = await setFieldProperties(pdf, name, { readOnly: true, required: true });
  const twice = await setFieldProperties(ab(once), name, { required: false });
  const [f] = await fieldsOf(twice);
  assert.equal(f.required, false, "the key that WAS sent changed");
  assert.equal(f.readOnly, true, "the key that was NOT sent survived");
});

test("⚠⚠ setting a flag must not change the field's TYPE", async () => {
  // /Ff carries the bits that decide radio-vs-checkbox and dropdown-vs-listbox,
  // so a bare assignment silently converts the field. Swept across every type
  // rather than checked on one, because the bug is per-type by construction.
  for (const type of ["text", "checkbox", "radio", "button", "dropdown", "listbox", "signature"] as const) {
    const { pdf, name } = await oneField(type);
    const out = await setFieldProperties(pdf, name, { readOnly: true });
    const [f] = await fieldsOf(out);
    assert.equal(f.type, type, `${type} became ${f.type} on the way past`);
  }
});

test("choice options are writable and read back in order", async () => {
  const { pdf, name } = await oneField("dropdown");
  const out = await setFieldProperties(pdf, name, { options: ["Arch", "Struct", "MEP"] });
  const [f] = await fieldsOf(out);
  assert.deepEqual(f.options, ["Arch", "Struct", "MEP"]);
});

test("⚠ hidden is written to the WIDGET, and the reader sees it", async () => {
  // /F lives on the annotation, not the field. Writing it to the field dict
  // would leave the widget visible while the panel reported it hidden.
  const { pdf, name } = await oneField("text");
  const out = await setFieldProperties(pdf, name, { hidden: true });
  const [f] = await fieldsOf(out);
  assert.equal(f.hidden, true);
});

test("maxLength writes /MaxLen, and null removes it", async () => {
  const { pdf, name } = await oneField("text");
  const set = await setFieldProperties(pdf, name, { maxLength: 12 });
  const doc = await PDFDocument.load(set);
  const field = doc.getForm().getFields().find((x) => x.getName() === name)!;
  assert.equal(
    (field.acroField.dict.lookup(PDFName.of("MaxLen")) as PDFNumber).asNumber(), 12,
  );
  const cleared = await setFieldProperties(ab(set), name, { maxLength: null });
  const doc2 = await PDFDocument.load(cleared);
  const f2 = doc2.getForm().getFields().find((x) => x.getName() === name)!;
  assert.equal(f2.acroField.dict.lookup(PDFName.of("MaxLen")), undefined, "null REMOVES rather than sets 0");
});

test("⚠ setFieldRequired still behaves exactly as before — it now delegates", async () => {
  // It was reimplemented as a call into setFieldProperties; a behaviour change
  // here would be a silent regression in every existing caller.
  const { pdf, name } = await oneField("text");
  const on = await setFieldRequired(pdf, name, true);
  assert.equal((await fieldsOf(on))[0].required, true);
  const off = await setFieldRequired(ab(on), name, false);
  assert.equal((await fieldsOf(off))[0].required, false);
});

test("⚠ an unknown field name is refused by name, not silently ignored", async () => {
  const { pdf } = await oneField("text");
  await assert.rejects(() => setFieldProperties(pdf, "Nope", { readOnly: true }), /No field called/);
});

test("addRadioOption adds a second option to a radio group and reads both back", async () => {
  const r1 = await addFormField(await blank(), { type: "radio", page: 0, x: 50, y: 700, width: 14, height: 14, name: "Tier" });
  const r2 = await addRadioOption(ab(r1.bytes), "Tier", { page: 0, x: 90, y: 700, width: 14, height: 14 });
  assert.equal(r2.optionName, "Option 2");
  const got = await fieldsOf(r2.bytes);
  assert.equal(got.length, 2);
  assert.deepEqual(got.map((g) => g.buttonValue).sort(), ["Option 1", "Option 2"]);
});

test("moveResizeFormField updates the widget rect in canonical coordinates", async () => {
  const { pdf, name } = await oneField("text");
  const moved = await moveResizeFormField(pdf, name, { page: 0, x: 120, y: 500, width: 180, height: 28 });
  const [f] = await fieldsOf(moved);
  assert.ok(Math.abs(f.x - 120) < 0.5 && Math.abs(f.y - 500) < 0.5);
  assert.ok(Math.abs(f.width - 180) < 0.5 && Math.abs(f.height - 28) < 0.5);
});

test("explicit duplicate field name is refused cleanly", async () => {
  const r = await addFormField(await blank(), { type: "signature", page: 0, x: 50, y: 650, width: 150, height: 40, name: "SigA" });
  await assert.rejects(
    () => addFormField(ab(r.bytes), { type: "signature", page: 0, x: 250, y: 650, width: 150, height: 40, name: "SigA" }),
    /already has a field called/,
  );
});

test("hierarchical field names (Parent.Child) resolve in rename, properties, and delete", async () => {
  const doc = await PDFDocument.create();
  const page = doc.addPage([612, 792]);
  const f = doc.getForm().createTextField("Address.City");
  f.addToPage(page, { x: 50, y: 700, width: 120, height: 20 });
  const bytes = await doc.save();

  const updated = await setFieldProperties(ab(bytes), "Address.City", { required: true });
  const got = await fieldsOf(updated);
  assert.equal(got[0]?.name, "Address.City");
  assert.equal(got[0]?.required, true);

  const renamed = await renameFormField(ab(updated), "Address.City", "Address.CityName");
  assert.equal((await fieldsOf(renamed))[0]?.name, "Address.CityName");

  const deleted = await deleteFormField(ab(renamed), "Address.CityName");
  assert.equal((await fieldsOf(deleted)).length, 0);
});

test("setFieldProperties writes and clears /AA /F and /AA /C and maintains /AcroForm /CO", async () => {
  let pdf = await blank();
  pdf = ab((await addFormField(pdf, { type: "text", page: 0, x: 50, y: 700, width: 100, height: 20, name: "ItemA" })).bytes);
  pdf = ab((await addFormField(pdf, { type: "text", page: 0, x: 50, y: 660, width: 100, height: 20, name: "ItemB" })).bytes);
  pdf = ab((await addFormField(pdf, { type: "text", page: 0, x: 50, y: 620, width: 100, height: 20, name: "Total" })).bytes);

  const formatted = await setFieldProperties(pdf, "Total", {
    format: { kind: "number", decimals: 2, thousands: true, currencySymbol: "$" },
    calc: { op: "SUM", sources: ["ItemA", "ItemB"] },
  });
  const actions = await readFieldActions(ab(formatted));
  assert.deepEqual(actions.get("Total")?.format, { kind: "number", decimals: 2, thousands: true, currencySymbol: "$" });
  assert.deepEqual(actions.get("Total")?.calc, { op: "SUM", sources: ["ItemA", "ItemB"] });

  const d1 = await PDFDocument.load(formatted);
  const acro1 = d1.catalog.lookup(PDFName.of("AcroForm")) as PDFDict;
  const co1 = acro1.lookup(PDFName.of("CO")) as PDFArray;
  assert.equal(co1.size(), 1);

  const cleared = await setFieldProperties(ab(formatted), "Total", { calc: null, format: null });
  assert.equal((await readFieldActions(ab(cleared))).get("Total"), undefined);
  const d2 = await PDFDocument.load(cleared);
  const acro2 = d2.catalog.lookup(PDFName.of("AcroForm")) as PDFDict;
  assert.equal(acro2.has(PDFName.of("CO")), false);
});
