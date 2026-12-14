import { test } from "node:test";
import assert from "node:assert/strict";
import { PDFDocument } from "pdf-lib";
import { mergeConfirmMessage, mergePlan, readFormValues } from "./formMerge.ts";
import type { FormField } from "./forms.ts";

/**
 * §605 Merge Data.
 *
 * ⚠⚠ The test that earns this file is the EMPTY source value. Writing it would
 * clear a field the user had filled — turning "merge their answers in" into
 * "erase mine wherever theirs is blank" — and it is not undoable. Nothing in a
 * happy-path example shows it, because both copies are usually filled.
 */

const f = (over: Partial<FormField> = {}): FormField => ({
  id: "a", name: "Field", type: "text", page: 0,
  x: 0, y: 0, width: 10, height: 10,
  value: "", readOnly: false, required: false, hidden: false,
  ...over,
} as FormField);

/* ── ⚠⚠ what must never be written ───────────────────────────────────────── */

test("⚠⚠ an EMPTY source value is SKIPPED — it would clear a filled field", () => {
  const plan = mergePlan([{ name: "Name", value: "" }], [f({ name: "Name", value: "Ada" })]);
  assert.deepEqual(plan.values, {});
  assert.deepEqual(plan.empty, ["Name"]);
});

test("⚠ …and whitespace counts as empty", () => {
  assert.deepEqual(mergePlan([{ name: "Name", value: "   " }], [f({ name: "Name" })]).values, {});
});

/* ── ⚠⚠ overwriting IS the feature, but it is counted ────────────────────── */

test("⚠⚠ a differing value REPLACES, and is reported as an overwrite", () => {
  /**
   * Unlike §601 and §607, refusing here would skip exactly the fields the user
   * cares about — they pointed at another copy of the same form. So it writes,
   * and the count goes in the confirm.
   */
  const plan = mergePlan([{ name: "Rev", value: "B" }], [f({ name: "Rev", value: "A" })]);
  assert.equal(plan.values.Rev, "B");
  assert.deepEqual(plan.overwrites, [{ name: "Rev", from: "A", to: "B" }]);
});

test("⚠ an IDENTICAL value is written but is not an overwrite", () => {
  // Otherwise the confirm warns about replacing data with itself, and the
  // warning stops being read.
  const plan = mergePlan([{ name: "Rev", value: "A" }], [f({ name: "Rev", value: "A" })]);
  assert.deepEqual(plan.overwrites, []);
});

test("⚠ filling an EMPTY field is not an overwrite either", () => {
  const plan = mergePlan([{ name: "Rev", value: "B" }], [f({ name: "Rev", value: "" })]);
  assert.equal(plan.values.Rev, "B");
  assert.deepEqual(plan.overwrites, []);
});

/* ── matching ────────────────────────────────────────────────────────────── */

test("⚠ names this document does not have are reported, not written", () => {
  const plan = mergePlan([{ name: "Ghost", value: "x" }], [f({ name: "Real" })]);
  assert.deepEqual(plan.values, {});
  assert.deepEqual(plan.unknown, ["Ghost"]);
});

test("⚠⚠ a radio group's ANSWER is what counts as its current value", () => {
  // Its widgets share a name and only the selected one carries the answer;
  // taking the first widget would report the field as empty and mask an
  // overwrite the user should have been warned about.
  const plan = mergePlan(
    [{ name: "Approval", value: "No" }],
    [f({ id: "1", name: "Approval", value: "" }), f({ id: "2", name: "Approval", value: "Yes" })],
  );
  assert.deepEqual(plan.overwrites, [{ name: "Approval", from: "Yes", to: "No" }]);
});

/* ── reading another PDF ─────────────────────────────────────────────────── */

test("§605 values are read out of a real PDF's AcroForm", () => {
  return (async () => {
    const doc = await PDFDocument.create();
    doc.addPage([300, 300]);
    const form = doc.getForm();
    const t = form.createTextField("Sheet");
    t.setText("A-101");
    t.addToPage(doc.getPage(0), { x: 10, y: 10, width: 100, height: 20 });
    const c = form.createCheckBox("Agree");
    c.check();
    c.addToPage(doc.getPage(0), { x: 10, y: 40, width: 20, height: 20 });
    const bytes = await doc.save();

    const values = await readFormValues(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer);
    const byName = Object.fromEntries(values.map((v) => [v.name, v.value]));
    assert.equal(byName.Sheet, "A-101");
    assert.equal(byName.Agree, "true", "a checked box reads as true, not as its /AS name");
  })();
});

test("⚠ a PDF with NO form yields nothing rather than throwing", () => {
  return (async () => {
    const doc = await PDFDocument.create();
    doc.addPage([100, 100]);
    const bytes = await doc.save();
    const buf = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
    assert.deepEqual(await readFormValues(buf), []);
  })();
});

/* ── the sentence ────────────────────────────────────────────────────────── */

test("⚠⚠ the confirm leads with the OVERWRITE count — the only losable part", () => {
  const plan = mergePlan([{ name: "Rev", value: "B" }], [f({ name: "Rev", value: "A" })]);
  const msg = mergeConfirmMessage(plan);
  assert.match(msg, /REPLACED/);
  assert.match(msg, /cannot be undone/i);
});

test("⚠ …and says nothing about overwrites when there are none", () => {
  const msg = mergeConfirmMessage(mergePlan([{ name: "Rev", value: "B" }], [f({ name: "Rev" })]));
  assert.doesNotMatch(msg, /REPLACED/);
});

test("⚠ the confirm mentions unmatched and empty source fields", () => {
  const plan = mergePlan(
    [{ name: "Ghost", value: "x" }, { name: "Blank", value: "" }, { name: "Real", value: "y" }],
    [f({ name: "Real" }), f({ name: "Blank" })],
  );
  const msg = mergeConfirmMessage(plan);
  assert.match(msg, /not in this document/i);
  assert.match(msg, /empty there/i);
});

test("⚠ readFormValues returns full radio group option names, not 1-character truncation", async () => {
  const doc = await PDFDocument.create();
  const page = doc.addPage([200, 200]);
  const r = doc.getForm().createRadioGroup("Tier");
  r.addOptionToPage("Option 1", page, { x: 10, y: 10, width: 12, height: 12 });
  r.addOptionToPage("Option 2", page, { x: 40, y: 10, width: 12, height: 12 });
  r.select("Option 2");
  const bytes = await doc.save();
  const values = await readFormValues(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer);
  assert.deepEqual(values.find((v) => v.name === "Tier"), { name: "Tier", value: "Option 2" });
});
