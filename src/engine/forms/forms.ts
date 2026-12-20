import { applyMatrix, isIdentity, userToCanonical, type PdfBox, type Quarter } from "../export/pageTransform";
import type { RawAnnot } from "../import/pdfAnnotImport";
import type { FormFieldCalc, FormFieldFormat } from "./formCalc";

/**
 * The PDF's interactive form fields, for the Forms panel (§1673-1706).
 *
 * **Phase 1 is READ-ONLY** — "The Forms panel provides a list of form fields on
 * the active PDF" — plus the tab-order sorts, which are pure functions over that
 * list. Placing and editing fields (§585-599) writes to the document and is its
 * own effort; see the panel for what is listed disabled and why.
 *
 * Pure over the annotations the renderer already fetches (`getPageAnnotations`),
 * exactly like `markupsFromAnnots`, so it is testable without a renderer.
 */

/** The seven field types the spec's toolbar names (§587-599). */
export type FormFieldType =
  | "text"
  | "checkbox"
  | "radio"
  | "button"
  | "dropdown"
  | "listbox"
  | "signature";

export interface FormField {
  /** pdf.js's annotation id (the PDF object ref). Stable for a loaded document,
   *  which is all the panel needs — it is NOT written anywhere. */
  id: string;
  /** The fully-qualified field name (`/T`). Fields SHARE this when they are one
   *  logical field with several widgets — a radio group is the common case. */
  name: string;
  type: FormFieldType;
  /** 0-based page index. */
  page: number;
  /** Canonical rect (Y-up, anchored at the CropBox — see `pageTransform`). */
  x: number;
  y: number;
  width: number;
  height: number;
  /** The field's current value, flattened to text for display. */
  value: string;
  readOnly: boolean;
  required: boolean;
  /** Hidden by the annotation's own flags — listed, but marked, since an invisible
   *  field a user can't find is exactly what they open this panel to discover. */
  hidden: boolean;
  /** Choice fields only: the display values a user can pick. */
  options?: string[];
  maxLength?: number;
  multiline?: boolean;
  password?: boolean;
  comb?: boolean;
  multiSelect?: boolean;
  defaultValue?: string;
  /** Accessible tooltip / screen-reader label (`/TU`). */
  tooltip?: string;
  /** Radio button widget's export state name (`buttonValue` in pdf.js). */
  buttonValue?: string;
  /** 0-based widget index among widgets sharing `name` on this page. */
  widgetIndex?: number;
  /** Declarative `/AA /F` display format (number, currency, percent, date). */
  format?: FormFieldFormat;
  /** Declarative `/AA /C` standard calculation (SUM, AVG, PRD, MIN, MAX). */
  calc?: FormFieldCalc;
  /** Raw `/AA /K` keystroke script. */
  keystrokeJs?: string;
  /** Raw `/AA /F` format script. */
  formatJs?: string;
  /** Raw `/AA /V` validation script. */
  validateJs?: string;
  /** Raw `/AA /C` calculation script. */
  calculateJs?: string;
  /** Live background/text UI overrides or parsed widget appearance colors. */
  fillColor?: string;
  textColor?: string;
  /** Push button `/AA /U` (or `/A`) JavaScript source. */
  buttonJs?: string;
}

/**
 * Which of the seven types this widget is.
 *
 * `/FT` alone is not enough: `/Btn` covers push buttons, check boxes AND radio
 * buttons, and `/Ch` covers both a dropdown and a list box — the difference is
 * in the `/Ff` flag bits, which pdf.js has already resolved into the booleans
 * below. Reading `/FT` and stopping would collapse five types into two.
 */
function fieldTypeOf(a: RawAnnot): FormFieldType | null {
  switch ((a.fieldType ?? "").trim()) {
    case "Tx":
      return "text";
    case "Btn":
      // Order matters: a check box and a radio button are both `/Btn`, and what
      // is left over is a push button.
      if (a.checkBox) return "checkbox";
      if (a.radioButton) return "radio";
      return "button";
    case "Ch":
      return a.combo ? "dropdown" : "listbox";
    case "Sig":
      return "signature";
    default:
      return null;
  }
}

/** A field's value as one display string — a multi-select list box holds several. */
function valueOf(v: string | string[] | null | undefined): string {
  if (Array.isArray(v)) return v.filter((s) => typeof s === "string").join(", ");
  return typeof v === "string" ? v : "";
}

/**
 * Every form field on one page, in the order the PDF lists them.
 *
 * ⚠ That order is the document's own `/Annots` order, which is the PDF's default
 * tab order — so it is meaningful and must not be sorted away here. The panel's
 * Order Tabs by Row / Column (§1701) applies {@link orderByRow} /
 * {@link orderByColumn} on top of it.
 */
export function readFormFields(
  annots: readonly RawAnnot[],
  page: number,
  geometry: { box: PdfBox; rotate: Quarter },
): FormField[] {
  const m = userToCanonical(geometry.box, geometry.rotate);
  const out: FormField[] = [];
  const perNameCount = new Map<string, number>();
  for (const a of annots) {
    if (a.subtype !== "Widget") continue;
    const type = fieldTypeOf(a);
    // A widget whose /FT we don't recognise is skipped rather than guessed at —
    // listing it under the wrong type would be worse than not listing it.
    if (!type) continue;
    const r = a.rect;
    if (!r || r.length < 4) continue;

    // Rects are in PDF USER space; the panel compares them with markups and
    // reveals them through `canonToScreen`, both of which are canonical.
    const p0 = isIdentity(m) ? { x: r[0], y: r[1] } : applyMatrix(m, r[0], r[1]);
    const p1 = isIdentity(m) ? { x: r[2], y: r[3] } : applyMatrix(m, r[2], r[3]);

    const options = a.options
      ?.map((o) => o?.displayValue ?? o?.exportValue ?? "")
      .filter((s): s is string => !!s);

    const fieldName = typeof a.fieldName === "string" ? a.fieldName : "";
    const widgetIndex = perNameCount.get(fieldName) ?? 0;
    perNameCount.set(fieldName, widgetIndex + 1);
    const defaultValue = valueOf(a.defaultFieldValue);
    const password = typeof a.fieldFlags === "number" && (a.fieldFlags & (1 << 13)) !== 0;

    out.push({
      id: typeof a.id === "string" ? a.id : `${page}:${out.length}`,
      // An unnamed widget still exists and still tabs; showing it blank is
      // honest, and the panel labels it.
      name: fieldName,
      type,
      page,
      x: Math.min(p0.x, p1.x),
      y: Math.min(p0.y, p1.y),
      width: Math.abs(p1.x - p0.x),
      height: Math.abs(p1.y - p0.y),
      value: valueOf(a.fieldValue),
      readOnly: !!a.readOnly,
      required: !!a.required,
      hidden: !!a.hidden,
      widgetIndex,
      ...(typeof a.maxLen === "number" && a.maxLen > 0 ? { maxLength: a.maxLen } : {}),
      ...(a.multiLine ? { multiline: true } : {}),
      ...(password ? { password: true } : {}),
      ...(a.comb ? { comb: true } : {}),
      ...(a.multiSelect ? { multiSelect: true } : {}),
      ...(defaultValue ? { defaultValue } : {}),
      ...(typeof (a as { alternativeText?: unknown }).alternativeText === "string" &&
      (a as { alternativeText: string }).alternativeText.trim()
        ? { tooltip: (a as { alternativeText: string }).alternativeText.trim() }
        : {}),
      ...(typeof a.buttonValue === "string" && a.buttonValue ? { buttonValue: a.buttonValue } : {}),
      ...(options && options.length ? { options } : {}),
    });
  }
  return out;
}

/**
 * How far apart two fields' vertical centres may sit and still count as the same
 * ROW, as a fraction of the taller one's height.
 *
 * Form fields on a line are rarely pixel-aligned — a check box is shorter than
 * the text box beside it — so an exact comparison puts each on its own row and
 * the sort degenerates into "top to bottom", which is what the user already had.
 */
const ROW_TOLERANCE = 0.6;

/**
 * Tab order by ROW: top to bottom, then left to right within a row (§1701).
 *
 * ⚠ Canonical space is Y-UP, so "top" is the GREATER y. Sorting ascending here
 * would silently produce bottom-to-top tab order, which reads as almost-right
 * and is the kind of thing nobody notices until they tab through a real form.
 */
export function orderByRow(fields: readonly FormField[]): FormField[] {
  const centreY = (f: FormField) => f.y + f.height / 2;
  const sorted = [...fields].sort((a, b) => centreY(b) - centreY(a) || a.x - b.x);
  // Group into rows, then sort each row left-to-right. Done as a second pass
  // because the tolerance is pairwise and not a total order — comparing it
  // directly inside sort() would be inconsistent and the result unstable.
  const rows: FormField[][] = [];
  for (const f of sorted) {
    const row = rows[rows.length - 1];
    const near =
      row &&
      Math.abs(centreY(row[0]) - centreY(f)) <=
        ROW_TOLERANCE * Math.max(row[0].height, f.height, 1);
    if (near) row.push(f);
    else rows.push([f]);
  }
  return rows.flatMap((r) => r.sort((a, b) => a.x - b.x));
}

/** Tab order by COLUMN: left to right, then top to bottom within a column (§1702). */
export function orderByColumn(fields: readonly FormField[]): FormField[] {
  const centreX = (f: FormField) => f.x + f.width / 2;
  const sorted = [...fields].sort((a, b) => centreX(a) - centreX(b) || b.y - a.y);
  const cols: FormField[][] = [];
  for (const f of sorted) {
    const col = cols[cols.length - 1];
    const near =
      col &&
      Math.abs(centreX(col[0]) - centreX(f)) <=
        ROW_TOLERANCE * Math.max(col[0].width, f.width, 1);
    if (near) col.push(f);
    else cols.push([f]);
  }
  // Y-up again: descending y is top-to-bottom.
  return cols.flatMap((c) => c.sort((a, b) => b.y - a.y));
}

/**
 * Fields sharing a `/T` are ONE logical field with several widgets — a radio
 * group, or the same text field repeated on every page of a contract. The panel
 * counts those as one entry, since that is what a user filling the form sees.
 */
export function distinctFieldNames(fields: readonly FormField[]): number {
  return new Set(fields.map((f) => f.name)).size;
}
