import { test } from "node:test";
import assert from "node:assert/strict";
import type { FormField } from "./forms.ts";
import { isFormFieldFilled, nextFormNavField, validateFormFields } from "./formValidation.ts";

function field(overrides: Partial<FormField>): FormField {
  return {
    id: overrides.id ?? overrides.name ?? "f",
    name: overrides.name ?? "f",
    type: overrides.type ?? "text",
    page: overrides.page ?? 0,
    x: overrides.x ?? 10,
    y: overrides.y ?? 100,
    width: overrides.width ?? 100,
    height: overrides.height ?? 20,
    value: overrides.value ?? "",
    readOnly: overrides.readOnly ?? false,
    required: overrides.required ?? false,
    hidden: overrides.hidden ?? false,
  };
}

test("isFormFieldFilled and validateFormFields handle text, checkbox, radio groups, and signatures", () => {
  const fields: FormField[] = [
    field({ id: "t1", name: "owner", required: true, value: "Acme" }),
    field({ id: "t2", name: "permit", required: true, value: "   " }),
    field({ id: "c1", name: "agree", type: "checkbox", required: true, value: "Off" }),
    field({ id: "r1", name: "choice", type: "radio", required: true, value: "" }),
    field({ id: "r2", name: "choice", type: "radio", required: true, value: "Yes" }),
    field({ id: "s1", name: "sig", type: "signature", required: true, value: "" }),
  ];

  assert.equal(isFormFieldFilled(fields[0]!, fields), true);
  assert.equal(isFormFieldFilled(fields[1]!, fields), false);
  assert.equal(isFormFieldFilled(fields[2]!, fields), false);
  assert.equal(isFormFieldFilled(fields[3]!, fields), true); // radio group satisfied by r2

  const res = validateFormFields(fields);
  assert.equal(res.totalRequired, 4); // owner, permit, agree, choice (sig excluded)
  assert.equal(res.filledRequired, 2);
  assert.deepEqual(res.missingRequired.map((f) => f.id), ["t2", "c1"]);
  assert.equal(res.allValid, false);

  const withSig = validateFormFields(fields, { includeSignature: true });
  assert.equal(withSig.totalRequired, 5);
  assert.equal(withSig.missingRequired.length, 3);
});

test("nextFormNavField advances across pages and filters missing required fields", () => {
  const f1 = field({ id: "p0a", name: "p0a", page: 0, y: 200, required: true, value: "ok" });
  const f2 = field({ id: "p0b", name: "p0b", page: 0, y: 100, required: false });
  const f3 = field({ id: "p1a", name: "p1a", page: 1, y: 200, required: true, value: "" });
  const all = [f3, f2, f1];

  assert.equal(nextFormNavField(all, f1, false)?.id, "p0b");
  assert.equal(nextFormNavField(all, f2, false)?.id, "p1a");
  assert.equal(nextFormNavField(all, f1, true)?.id, "p1a"); // wraps
  assert.equal(nextFormNavField(all, f1, false, { requiredOnly: true })?.id, "p1a");
});
