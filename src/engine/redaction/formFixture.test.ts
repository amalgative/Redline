import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { PDFDocument, PDFName, PDFArray, PDFDict, PDFRef } from "pdf-lib";
import { applyRedactions } from "./applyRedactions.ts";
import { fixturePath } from "../testing/fixtures.ts";
import { deepText } from "../testing/deepText.ts";
import { FIELDS, buildFormFixture } from "../../../tools/make-form-fixture.mjs";

/**
 * `fixtures/form-fields.pdf` — the committed FORM fixture, and §179's covered
 * `/Widget` path against a field that actually carries a value.
 *
 * ⚠⚠⚠ **WHAT THIS PROVES, AND WHAT IT DOES NOT.** The fixture is written by
 * pdf-lib, by us, so everything below proves **our reader agrees with our
 * writer** — self-consistency. **It is NOT form interop**, and a green run here
 * must never be reported as evidence about what Acrobat or Revu emit. `fdf.ts`
 * records the identical limit (rule 74) and `docs/FORM_FIXTURE_WANTED.md`'s ask
 * for a REAL form PDF still stands.
 *
 * ⚠ What it does change: the owner's ruling of 2026-08-31 — a covered widget is
 * DELETED, matching Revu — shipped having **never met a field carrying a value**,
 * because all 12 widgets in the real fixtures are signature dictionaries. This
 * narrows that from "untested against anything" to "untested against a foreign
 * producer".
 */

const FIXTURE = fixturePath("form-fields.pdf");
const present = existsSync(FIXTURE);
const skip = present ? false : `${FIXTURE} is not present — run node tools/make-form-fixture.mjs`;


/** ⚠ Throws rather than returning undefined: a renamed field must fail loudly
    here, not produce `undefined.x` deep inside a redaction call. */
function fieldNamed(n: string) {
  const f = FIELDS.find((x) => x.name === n);
  if (!f) throw new Error(`the fixture no longer has a field named ${n} — regenerate or update the test`);
  return f;
}

/* ── the fixture itself ──────────────────────────────────────────────────── */

test("⚠ the committed fixture is exactly what the generator produces", { skip }, async () => {
  /*
   * ⚠⚠ Byte-deterministic, the same contract `make-multipage-fixture.mjs` has.
   * A generator whose output drifts turns "is the fixture current?" into a
   * question nobody can answer, and drops a spurious diff into whatever branch
   * happens to run it.
   */
  const onDisk = new Uint8Array(readFileSync(FIXTURE));
  const fresh = new Uint8Array(await buildFormFixture());
  assert.deepEqual([...fresh], [...onDisk], "fixtures/form-fields.pdf is stale — re-run node tools/make-form-fixture.mjs");
});

test("⚠ the generator is deterministic across two runs in one process", { skip: false }, async () => {
  const a = Buffer.from(await buildFormFixture());
  const b = Buffer.from(await buildFormFixture());
  assert.ok(a.equals(b), "two runs of the generator differ — something unpinned leaked in");
});

test("the fixture really carries the fields it claims", { skip }, async () => {
  /* ⚠ Without this the redaction tests below could pass against an empty form. */
  const text = await deepText(new Uint8Array(readFileSync(FIXTURE)));
  for (const f of FIELDS) {
    assert.ok(text.includes(f.value), `the fixture should carry ${f.name} = ${f.value}`);
  }
});

/* ── §179's covered-/Widget path, against real values ────────────────────── */

test("⚠⚠ a covered field whose value is ON THE WIDGET loses that value", { skip }, async () => {
  const f = fieldNamed("applicant");
  const src = new Uint8Array(readFileSync(FIXTURE));
  const r = await applyRedactions(src, [{ page: 0, x: f.x + 2, y: f.y + 2, width: f.w - 4, height: f.h - 4 }]);
  assert.equal(r.pagesRefused, 0, `refused: ${JSON.stringify(r.pages[0]?.refusals)}`);
  assert.equal(r.annotsRemoved, 1);

  const text = await deepText(r.bytes);
  assert.ok(!text.includes(f.value), `the covered field's value survives: ${f.value}`);
  assert.ok(text.includes(fieldNamed("untouched").value), "THE CONTROL — an unmarked field must keep its value");
});

test("⚠⚠⚠ a covered field whose value is ON A PARENT loses it too — the case the writer exists for", { skip }, async () => {
  /*
   * ⚠⚠ Deleting the widget alone would leave `/V` on the parent field object,
   * and every reader-based check would call that a success: the annotation is
   * gone from `/Annots`, and no text extractor reports a field value. **Only the
   * deep search sees it.** This is the third place in §179 where an object
   * outlived the reference that named it.
   */
  const f = fieldNamed("reference");
  const src = new Uint8Array(readFileSync(FIXTURE));
  const r = await applyRedactions(src, [{ page: 0, x: f.x + 2, y: f.y + 2, width: f.w - 4, height: f.h - 4 }]);
  assert.equal(r.pagesRefused, 0, `refused: ${JSON.stringify(r.pages[0]?.refusals)}`);

  const text = await deepText(r.bytes);
  assert.ok(!text.includes(f.value), `the PARENT field's value survives the widget's deletion: ${f.value}`);
  assert.ok(text.includes(fieldNamed("untouched").value), "THE CONTROL — an unmarked field must keep its value");

  /* ⚠ And the field must be out of the AcroForm tree, not merely valueless. */
  const doc = await PDFDocument.load(r.bytes, { updateMetadata: false, throwOnInvalidObject: false });
  const ctx = doc.context;
  const R = (o: unknown) => (o instanceof PDFRef ? ctx.lookup(o) : o);
  const acro = R(doc.catalog.get(PDFName.of("AcroForm")));
  const fields = acro instanceof PDFDict ? R(acro.get(PDFName.of("Fields"))) : undefined;
  const names: string[] = [];
  if (fields instanceof PDFArray) {
    for (const ref of fields.asArray()) {
      const d = R(ref);
      if (d instanceof PDFDict) names.push(String(R(d.get(PDFName.of("T")))));
    }
  }
  assert.ok(!names.some((n) => n.includes("reference")), `the emptied field is still in AcroForm /Fields: ${JSON.stringify(names)}`);
});

test("⚠⚠ a SHARED parent still serving another widget keeps its value", { skip }, async () => {
  /*
   * ⚠⚠ THE CONTROL THAT STOPS THIS BEING A PURGE. `shared` has two widgets far
   * apart on the sheet. Redacting one must leave the value, because the other
   * still displays it — clearing it would blank a field the user never marked.
   */
  const f = fieldNamed("shared");
  const src = new Uint8Array(readFileSync(FIXTURE));
  const r = await applyRedactions(src, [{ page: 0, x: f.x + 2, y: f.y + 2, width: f.w - 4, height: f.h - 4 }]);
  assert.equal(r.pagesRefused, 0, `refused: ${JSON.stringify(r.pages[0]?.refusals)}`);
  assert.equal(r.annotsRemoved, 1, "only the covered widget goes");

  const text = await deepText(r.bytes);
  assert.ok(text.includes(f.value), `the shared field lost its value while another widget still shows it: ${f.value}`);
});

test("a mark on empty paper touches no field at all", { skip }, async () => {
  const src = new Uint8Array(readFileSync(FIXTURE));
  const r = await applyRedactions(src, [{ page: 0, x: 450, y: 700, width: 60, height: 40 }]);
  assert.equal(r.annotsRemoved, 0);
  const text = await deepText(r.bytes);
  for (const f of FIELDS) assert.ok(text.includes(f.value), `nothing was marked, so ${f.value} must remain`);
});
