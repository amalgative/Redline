import type { FormField } from "./forms";

export interface FormValidationResult {
  totalRequired: number;
  filledRequired: number;
  missingRequired: FormField[];
  allValid: boolean;
}

const CHECKBOX_TRUE = /^(true|yes|on|1|checked)$/i;

/** Whether a single form field (or radio group sharing `field.name`) has a filled value. */
export function isFormFieldFilled(field: FormField, allFields: readonly FormField[]): boolean {
  if (field.type === "checkbox") {
    return CHECKBOX_TRUE.test(field.value.trim());
  }
  if (field.type === "radio") {
    return allFields.some(
      (f) => f.type === "radio" && f.name === field.name && f.value.trim() !== "" && f.value.trim().toLowerCase() !== "off",
    );
  }
  return field.value.trim().length > 0;
}

/**
 * Bulk required-field validation across all form fields in a document.
 * Deduplicates multi-widget radio groups by `name` so each required group counts once.
 */
export function validateFormFields(
  fields: readonly FormField[],
  opts?: { includeSignature?: boolean },
): FormValidationResult {
  const seenRadio = new Set<string>();
  let totalRequired = 0;
  let filledRequired = 0;
  const missingRequired: FormField[] = [];

  for (const f of fields) {
    if (!f.required || f.hidden || f.readOnly || f.type === "button") continue;
    if (f.type === "signature" && !opts?.includeSignature) continue;
    if (f.type === "radio") {
      if (seenRadio.has(f.name)) continue;
      seenRadio.add(f.name);
    }
    totalRequired++;
    if (isFormFieldFilled(f, fields)) {
      filledRequired++;
    } else {
      missingRequired.push(f);
    }
  }

  return {
    totalRequired,
    filledRequired,
    missingRequired,
    allValid: missingRequired.length === 0,
  };
}

/**
 * Cross-page fillable field navigation for the Form Field Fill Navigator and
 * Enter/Tab auto-advance. Keeps `nextFillableField` (same-page) untouched.
 */
export function nextFormNavField(
  fields: readonly FormField[],
  current: FormField | null,
  reverse = false,
  opts?: { requiredOnly?: boolean },
): FormField | null {
  const eligible = fields.filter((f) => {
    if (f.hidden || f.readOnly || f.type === "signature" || f.type === "button") return false;
    if (opts?.requiredOnly) {
      if (!f.required) return false;
      if (isFormFieldFilled(f, fields)) return false;
    }
    return true;
  });
  if (eligible.length === 0) return null;
  eligible.sort((a, b) => a.page - b.page || b.y - a.y || a.x - b.x);
  if (!current) return reverse ? eligible[eligible.length - 1]! : eligible[0]!;
  const idx = eligible.findIndex((f) => f.id === current.id);
  if (idx < 0) return reverse ? eligible[eligible.length - 1]! : eligible[0]!;
  const nextIdx = (idx + (reverse ? -1 : 1) + eligible.length) % eligible.length;
  return eligible[nextIdx]!;
}
