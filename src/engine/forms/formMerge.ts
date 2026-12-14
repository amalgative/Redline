import { PDFDocument } from "pdf-lib";
import type { FormField } from "./forms";

/**
 * §605 **Merge Data** — *"Extracts form data from another PDF file."*
 *
 * ⚠⚠ **This OVERWRITES, and that is the feature.** §601's FDF import and §607's
 * migration both refuse to touch a field that already holds a value, because
 * there the user is adding data. Here they have pointed at another copy of the
 * *same form* and asked for its answers — refusing the fields that differ would
 * skip exactly the ones they care about. ⚠ So the count of overwrites goes in
 * the confirm, and the confirm says it cannot be undone.
 *
 * ⚠ Matched by fully-qualified NAME. Two PDFs of the same form share field
 * names; two unrelated PDFs share none, which is why the "nothing matched"
 * message is a real outcome rather than an error.
 */

export interface SourceValue {
  name: string;
  value: string;
}

/**
 * Every named value in another PDF's AcroForm.
 *
 * ⚠ Reads the DOCUMENT, not our scan model: the source is a file the user
 * picked and is never added to the registry, so `formScan` cannot see it.
 *
 * ⚠ Returns `[]` for a PDF with no form rather than throwing — "that file has
 * no form data" is a message, and a PDF without an AcroForm is ordinary.
 */
export async function readFormValues(pdf: ArrayBuffer): Promise<SourceValue[]> {
  const doc = await PDFDocument.load(pdf, { updateMetadata: false, throwOnInvalidObject: false });
  const out: SourceValue[] = [];
  let form;
  try {
    form = doc.getForm();
  } catch {
    return out;
  }
  for (const field of form.getFields()) {
    const f = field as unknown as Record<string, () => unknown>;
    let value = "";
    try {
      if (typeof f.getText === "function") value = String(f.getText() ?? "");
      else if (typeof f.isChecked === "function") value = f.isChecked() ? "true" : "false";
      else if (typeof f.getSelected === "function") {
        const sel = f.getSelected() as string | string[] | undefined;
        value = Array.isArray(sel) ? sel.join(", ") : typeof sel === "string" ? sel : "";
      }
    } catch {
      // ⚠ One unreadable field must not discard the rest — a source form is
      // somebody else's document and may hold anything.
      continue;
    }
    out.push({ name: field.getName(), value });
  }
  return out;
}

export interface MergePlan {
  /** Values that will be written. */
  values: Record<string, string>;
  /** Fields whose CURRENT value will be replaced by a different one. */
  overwrites: { name: string; from: string; to: string }[];
  /** Source fields this document does not have. */
  unknown: string[];
  /** Source fields that are empty — they contribute nothing. */
  empty: string[];
}

/**
 * What a merge would do.
 *
 * ⚠⚠ **An EMPTY source value is skipped, never written.** Writing it would
 * CLEAR a field the user had filled — turning "merge the other copy's answers
 * in" into "erase mine wherever theirs is blank", which is the opposite of the
 * request and is not undoable. §611 Reset is the command for clearing.
 */
export function mergePlan(
  source: readonly SourceValue[],
  fields: readonly FormField[],
): MergePlan {
  const current = new Map<string, string>();
  for (const f of fields) {
    // ⚠ First non-empty wins: a radio group's widgets share a name and only the
    // selected one carries the answer.
    if (!current.has(f.name) || (!current.get(f.name) && f.value)) current.set(f.name, f.value);
  }
  const plan: MergePlan = { values: {}, overwrites: [], unknown: [], empty: [] };
  for (const s of source) {
    if (!current.has(s.name)) {
      plan.unknown.push(s.name);
      continue;
    }
    if (!s.value.trim()) {
      plan.empty.push(s.name);
      continue;
    }
    const was = current.get(s.name) ?? "";
    if (was.trim() && was !== s.value) plan.overwrites.push({ name: s.name, from: was, to: s.value });
    plan.values[s.name] = s.value;
  }
  return plan;
}

/**
 * The sentence the confirm shows.
 *
 * ⚠ The OVERWRITE count leads when there is one — it is the only part of this
 * operation a user can lose something to.
 */
export function mergeConfirmMessage(plan: MergePlan): string {
  const n = Object.keys(plan.values).length;
  const parts = [`Merge ${n} value${n === 1 ? "" : "s"} from that document?`];
  if (plan.overwrites.length) {
    parts.push(
      `${plan.overwrites.length} field${plan.overwrites.length === 1 ? "" : "s"} already ` +
        `${plan.overwrites.length === 1 ? "has" : "have"} a different value and will be REPLACED.`,
    );
  }
  if (plan.unknown.length) parts.push(`${plan.unknown.length} field(s) are not in this document.`);
  if (plan.empty.length) parts.push(`${plan.empty.length} are empty there and are left alone.`);
  parts.push("This rewrites the document and cannot be undone.");
  return parts.join(" ");
}
