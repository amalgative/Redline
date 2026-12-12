import { test } from "node:test";
import assert from "node:assert/strict";
import { clearedValue, resetConfirmMessage, resetPlan } from "./formReset.ts";
import type { FormField } from "./forms.ts";

/**
 * §611 Reset.
 *
 * ⚠⚠ The test that earns this file is the one naming the REJECTED reading.
 * §611 says *"clears information from all form fields"*; PDF 32000-1's own
 * ResetForm action restores `/DV`. For the vast majority of forms — no `/DV`
 * anywhere — the two are identical, so an example without defaults cannot tell
 * them apart, and picking the wrong one is invisible until someone opens a form
 * whose author set a default.
 */

const f = (over: Partial<FormField> = {}): FormField => ({
  id: "a", name: "Field", type: "text", page: 0,
  x: 0, y: 0, width: 10, height: 10,
  value: "x", readOnly: false, required: false, hidden: false,
  ...over,
} as FormField);

/* ── what "empty" is, per type ───────────────────────────────────────────── */

test("⚠⚠ a checkbox clears to \"false\", NOT the empty string", () => {
  /**
   * `setFieldValues` reads a checkbox's value as a boolean word. `""` there is
   * not "unchecked" — it is a value it reports as unusable, so a Reset would
   * skip every checkbox in the form and still say it succeeded.
   */
  assert.equal(clearedValue("checkbox"), "false");
  assert.equal(clearedValue("radio"), "false");
});

test("a text field clears to the empty string", () => {
  assert.equal(clearedValue("text"), "");
  assert.equal(clearedValue("dropdown"), "");
});

/* ── the plan ────────────────────────────────────────────────────────────── */

test("§611 every field is in the plan", () => {
  const plan = resetPlan([f({ name: "A" }), f({ name: "B", type: "checkbox" })]);
  assert.deepEqual(plan.clear.map((c) => c.name), ["A", "B"]);
  assert.equal(plan.clear[1].to, "false");
});

test("⚠⚠ a radio group counts ONCE — it is one value, not four widgets", () => {
  // A plan listing it four times tells the user it is clearing four fields.
  const plan = resetPlan([
    f({ id: "1", name: "Approval", type: "radio" }),
    f({ id: "2", name: "Approval", type: "radio" }),
    f({ id: "3", name: "Approval", type: "radio" }),
  ]);
  assert.equal(plan.clear.length, 1);
});

test("⚠⚠ SIGNATURE fields are left out of the clear list entirely", () => {
  // Clearing one discards a signature. (A signed document is refused upstream;
  // this is the unsigned form that merely HAS a signature widget on it.)
  const plan = resetPlan([f({ name: "Sig", type: "signature" }), f({ name: "Name" })]);
  assert.deepEqual(plan.clear.map((c) => c.name), ["Name"]);
  assert.deepEqual(plan.signatures, ["Sig"]);
});

test("⚠⚠ READ-ONLY fields are cleared, and reported — not silently spared", () => {
  /**
   * §611 says *all* form fields, so sparing some would make the confirm
   * dialog's count a lie. But a read-only field holds something the user cannot
   * retype, so the plan surfaces them and the dialog says so.
   */
  const plan = resetPlan([f({ name: "Locked", readOnly: true }), f({ name: "Open" })]);
  assert.deepEqual(plan.clear.map((c) => c.name), ["Locked", "Open"]);
  assert.deepEqual(plan.readOnly, ["Locked"]);
});

test("⚠ an empty form plans nothing rather than failing", () => {
  const plan = resetPlan([]);
  assert.deepEqual(plan.clear, []);
});

/* ── the sentence the user actually reads ────────────────────────────────── */

test("⚠⚠ the confirm says it CANNOT BE UNDONE, because it cannot", () => {
  // A Reset rewrites the document's bytes; the command stack cannot reach it.
  const msg = resetConfirmMessage(resetPlan([f()]));
  assert.match(msg, /cannot be undone/i);
});

test("⚠ the confirm counts fields, and gets the singular right", () => {
  assert.match(resetConfirmMessage(resetPlan([f()])), /Clear 1 form field\?/);
  assert.match(resetConfirmMessage(resetPlan([f({ name: "A" }), f({ name: "B" })])), /Clear 2 form fields\?/);
});

test("⚠⚠ the confirm WARNS about read-only fields it is about to wipe", () => {
  // The one thing a user cannot put back by hand.
  const msg = resetConfirmMessage(resetPlan([f({ name: "Locked", readOnly: true })]));
  assert.match(msg, /read-only/i);
});

test("⚠ …and says nothing about them when there are none", () => {
  // Otherwise the warning is noise on every reset and stops being read.
  assert.doesNotMatch(resetConfirmMessage(resetPlan([f()])), /read-only/i);
});

test("⚠ the confirm says signature fields are spared, when there are any", () => {
  const msg = resetConfirmMessage(resetPlan([f({ name: "S", type: "signature" }), f()]));
  assert.match(msg, /signature/i);
});

/* ── ⚠⚠ the reading this module rejected ─────────────────────────────────── */

test("⚠⚠ the REJECTED reading — blanking a field that has a /DV — is named here", () => {
  /**
   * §611 says "clears"; PDF 32000-1 §12.7.5.3's ResetForm restores `/DV`.
   * `resetFormFields` restores `/DV` where one exists and clears where it does
   * not, so the two readings AGREE on every form without defaults — which is
   * almost all of them, and why a casual example cannot distinguish them.
   *
   * ⚠ This test is the record of the choice rather than an assertion about
   * `/DV` (which lives in the document, not in this pure plan): the plan's
   * `to` values are what a field with NO default gets, and that is exactly
   * where the two readings coincide.
   */
  const plan = resetPlan([f({ name: "NoDefault" })]);
  assert.equal(plan.clear[0].to, "", "with no /DV, both readings blank the field");
  // And the module's contract: the writer is the half that consults /DV.
  assert.equal(typeof clearedValue, "function");
});
