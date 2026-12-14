import { PDFDocument, PDFHexString, PDFName, PDFString } from "pdf-lib";
import type { FormField, FormFieldType } from "./forms";
import { assertNotSigned } from "./formValues";

/**
 * §611 **Reset** — *"Clears information from all form fields."*
 *
 * ## ⚠⚠ "Clears" and PDF's own Reset are not the same thing
 *
 * PDF 32000-1 §12.7.5.3's **ResetForm** action does not blank a field: it
 * restores `/DV`, the field's *default value*. This repo already knows that —
 * `formWrite.ts` calls `/DV` *"the value a Reset returns to"* — so the two
 * readings were both already in the tree.
 *
 * ⚠ §611's sentence is a one-line summary for users, and for the overwhelming
 * majority of forms — which carry no `/DV` at all — **the two are identical**.
 * They differ only when an author deliberately set a default, and there the
 * standard's behaviour is what every other viewer does; blanking it would
 * destroy an intent the author expressed and the user cannot retype.
 *
 * ⚠⚠ So: **restore `/DV` where it exists, clear where it does not.** Same
 * shape as §487's cover-page argument — of two readings, take the one under
 * which the feature does what it is for. `formReset.test.ts` pins the choice
 * and names the rejected one.
 */

/**
 * What a field of this type holds when it has nothing in it.
 *
 * ⚠ A checkbox is `"false"`, not `""`. `setFieldValues` reads a checkbox's
 * value as a boolean word, and an empty string there is not "unchecked" — it is
 * a value it will report as unusable, so a Reset would skip every checkbox and
 * still say it succeeded.
 */
export function clearedValue(type: FormFieldType): string {
  return type === "checkbox" || type === "radio" ? "false" : "";
}

export interface ResetPlan {
  /** Fields this will write, with the value each is being set to. */
  clear: { name: string; type: FormFieldType; to: string }[];
  /**
   * Read-only fields included in the reset.
   *
   * ⚠⚠ Counted and SURFACED rather than skipped. §611 says *all* form fields,
   * and silently sparing some would make the count in the confirm dialog a lie
   * — but a read-only field holds something the user cannot retype, so the
   * dialog names them and lets the user decide.
   */
  readOnly: string[];
  /** Signature fields. ⚠ A signed document is refused outright upstream. */
  signatures: string[];
}

/**
 * What a Reset would do, without doing it.
 *
 * ⚠ Deduplicated by NAME: a radio group is several widgets and one value, and a
 * plan that listed it four times would tell the user it is clearing four fields.
 */
export function resetPlan(fields: readonly FormField[]): ResetPlan {
  const seen = new Set<string>();
  const plan: ResetPlan = { clear: [], readOnly: [], signatures: [] };
  for (const f of fields) {
    if (seen.has(f.name)) continue;
    seen.add(f.name);
    if (f.type === "signature") {
      plan.signatures.push(f.name);
      continue;
    }
    if (f.type === "button") continue;
    if (f.readOnly) plan.readOnly.push(f.name);
    plan.clear.push({ name: f.name, type: f.type, to: clearedValue(f.type) });
  }
  return plan;
}

/**
 * The sentence a confirm dialog should show.
 *
 * ⚠ Built here rather than in the panel so the WORDING is testable — "this
 * cannot be undone" is the part a user relies on, and it is true: a Reset
 * rewrites the document's bytes and the command stack cannot reach it.
 */
export function resetConfirmMessage(plan: ResetPlan): string {
  const n = plan.clear.length;
  const parts = [`Clear ${n} form field${n === 1 ? "" : "s"}?`];
  if (plan.readOnly.length) {
    parts.push(
      `${plan.readOnly.length} of them ${plan.readOnly.length === 1 ? "is" : "are"} read-only ` +
        `and cannot be retyped by hand.`,
    );
  }
  if (plan.signatures.length) {
    parts.push(`${plan.signatures.length} signature field(s) are left alone.`);
  }
  parts.push("This rewrites the document and cannot be undone.");
  return parts.join(" ");
}

/** A field's `/DV` as text, or null when it has none. */
function defaultValueOf(dict: {
  get(k: PDFName): unknown;
}): string | null {
  const dv = dict.get(PDFName.of("DV"));
  if (dv instanceof PDFString || dv instanceof PDFHexString) return dv.decodeText();
  if (dv instanceof PDFName) return dv.asString().replace(/^\//, "");
  return null;
}

export interface ResetResult {
  bytes: Uint8Array;
  /** Fields actually written. */
  reset: string[];
  /** Fields restored to a `/DV` rather than blanked, and what to. */
  toDefault: { name: string; value: string }[];
  skipped: { name: string; reason: string }[];
}

/**
 * §611 — clear the form.
 *
 * ⚠ Refuses on a SIGNED document, through the same `assertNotSigned` every
 * other write uses: clearing a field after signing leaves a file that looks
 * signed and is not.
 *
 * ⚠ Each field is written independently and a failure is REPORTED, not thrown —
 * one exotic field type must not discard the twenty that reset fine, and a
 * Reset that silently skipped some looks exactly like one that worked.
 */
export async function resetFormFields(pdf: ArrayBuffer): Promise<ResetResult> {
  await assertNotSigned(pdf, "Resetting the form");

  const doc = await PDFDocument.load(pdf, { updateMetadata: false, throwOnInvalidObject: false });
  const form = doc.getForm();
  const reset: string[] = [];
  const toDefault: { name: string; value: string }[] = [];
  const skipped: { name: string; reason: string }[] = [];

  for (const field of form.getFields()) {
    const name = field.getName();
    try {
      // ⚠ Signature fields are not reset — clearing one would discard a
      // signature, and a signed document never reaches here anyway.
      if (field.constructor.name.includes("Signature")) continue;

      const dv = defaultValueOf(field.acroField.dict);
      if (dv !== null) {
        // ⚠ PDF's own Reset restores /DV; see the module header for why that
        // beats blanking when an author has expressed a default.
        applyText(field, dv);
        toDefault.push({ name, value: dv });
      } else {
        applyText(field, null);
      }
      reset.push(name);
    } catch (e) {
      skipped.push({ name, reason: e instanceof Error ? e.message : String(e) });
    }
  }

  return { bytes: await doc.save(), reset, toDefault, skipped };
}

/**
 * Write `value` (or clear, when null) into whatever kind of field this is.
 *
 * ⚠ pdf-lib's field classes do not share a setter, so this dispatches on the
 * methods that exist rather than on a type string the scan produced — the
 * document is the source of truth for what a field IS.
 */
function applyText(field: unknown, value: string | null): void {
  const f = field as Record<string, (v?: unknown) => void> & { getName(): string };
  if (typeof f.uncheck === "function" && typeof f.check === "function") {
    // Checkbox: cleared is UNCHECKED, and a /DV of anything but Off means on.
    if (value !== null && value.toLowerCase() !== "off" && value !== "") f.check();
    else f.uncheck();
    return;
  }
  if (typeof f.clear === "function" && typeof f.select === "function") {
    // Radio group / dropdown / option list.
    if (value !== null && value !== "" && value.toLowerCase() !== "off") {
      f.select(value);
    } else {
      f.clear();
    }
    return;
  }
  if (typeof f.setText === "function") {
    f.setText(value ?? "");
    return;
  }
  throw new Error("field type has no value setter");
}
