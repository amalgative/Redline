import { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFNumber, type PDFObject, type PDFPage, PDFRef, PDFString } from "pdf-lib";
import { canonicalToUser, type PdfBox, type Quarter } from "../export/pageTransform";
import { assertNotSigned } from "./formValues";
import { sweepOrphans, transitiveClosure } from "../documents/objectGraph";
import type { FormFieldType } from "./forms";
import {
  serializeCalcAction,
  serializeFormatAction,
  type FormFieldCalc,
  type FormFieldFormat,
} from "./formCalc";
import { pdfText } from "../pdfText";

/**
 * Placing and removing interactive form fields (§585-599, §1682).
 *
 * The read half (`forms.ts`, the Forms panel) shipped first; this is the write
 * half it listed as deliberately missing. Both go through the same document —
 * a field is added by rewriting the PDF's bytes and re-reading, exactly as
 * attachments and Flatten do, so there is ONE source of truth for what fields
 * exist: the document itself. Nothing is mirrored in a store that could drift.
 *
 * ⚠ `/Btn` and `/Ch` each cover several of the spec's seven types, and the
 * difference is in the `/Ff` flag bits — see `fieldTypeOf` in `forms.ts` for the
 * reading side of the same trap. pdf-lib's typed constructors set those bits, so
 * they are used rather than hand-built dictionaries wherever one exists.
 */

/** Where a new field goes, in CANONICAL coordinates (what the canvas hands us). */
export interface FieldPlacement {
  type: FormFieldType;
  /** 0-based page index. */
  page: number;
  x: number;
  y: number;
  width: number;
  height: number;
  /** Optional explicit name; otherwise one is generated and made unique. */
  name?: string;
}

/** Every field name already used in the document, so a new one can avoid them. */
async function existingNames(doc: PDFDocument): Promise<Set<string>> {
  const out = new Set<string>();
  try {
    for (const f of doc.getForm().getFields()) out.add(f.getName());
  } catch {
    // A malformed /AcroForm must not stop a field being added; the uniqueness
    // check simply has less to work with.
  }
  return out;
}

const BASE_NAME: Record<FormFieldType, string> = {
  text: "Text",
  checkbox: "Check Box",
  radio: "Radio Group",
  button: "Button",
  dropdown: "Dropdown",
  listbox: "List Box",
  signature: "Signature",
};

/** `Text 1`, `Text 2`, … — the first name not already taken. */
function uniqueName(taken: ReadonlySet<string>, base: string): string {
  for (let i = 1; ; i++) {
    const candidate = `${base} ${i}`;
    if (!taken.has(candidate)) return candidate;
  }
}

function canonicalRectToUser(
  page: PDFPage,
  place: { x: number; y: number; width: number; height: number },
): { x: number; y: number; width: number; height: number } {
  const view = page.getCropBox();
  const box: PdfBox = { x0: view.x, y0: view.y, x1: view.x + view.width, y1: view.y + view.height };
  const m = canonicalToUser(box, ((page.getRotation().angle % 360) + 360) % 360 as Quarter);
  const a = { x: m[0] * place.x + m[2] * place.y + m[4], y: m[1] * place.x + m[3] * place.y + m[5] };
  const b = {
    x: m[0] * (place.x + place.width) + m[2] * (place.y + place.height) + m[4],
    y: m[1] * (place.x + place.width) + m[3] * (place.y + place.height) + m[5],
  };
  return {
    x: Math.min(a.x, b.x),
    y: Math.min(a.y, b.y),
    width: Math.abs(b.x - a.x),
    height: Math.abs(b.y - a.y),
  };
}

function uniqueOptionName(taken: ReadonlySet<string>): string {
  for (let i = 1; ; i++) {
    const candidate = `Option ${i}`;
    if (!taken.has(candidate)) return candidate;
  }
}

function createFieldOnPage(
  doc: PDFDocument,
  form: ReturnType<PDFDocument["getForm"]>,
  page: ReturnType<PDFDocument["getPages"]>[number],
  place: FieldPlacement,
  name: string,
): void {
  const rect = canonicalRectToUser(page, place);
  switch (place.type) {
    case "text":
      form.createTextField(name).addToPage(page, rect);
      break;
    case "checkbox":
      form.createCheckBox(name).addToPage(page, rect);
      break;
    case "radio":
      // A radio GROUP needs at least one option to be a usable control; one is
      // created so the field isn't a group nobody can pick from. Further options
      // can be added via `addRadioOption`.
      form.createRadioGroup(name).addOptionToPage("Option 1", page, rect);
      break;
    case "dropdown":
      form.createDropdown(name).addToPage(page, rect);
      break;
    case "listbox":
      form.createOptionList(name).addToPage(page, rect);
      break;
    case "button":
      form.createButton(name).addToPage(name, page, rect);
      break;
    case "signature": {
      // ⚠ pdf-lib has no signature-field constructor, so this one is built by
      // hand: a `/Widget` annotation that is also the field (`/FT /Sig`), which
      // is the standard merged form for a single-widget field.
      const dict = doc.context.obj({
        Type: "Annot",
        Subtype: "Widget",
        FT: PDFName.of("Sig"),
        T: pdfText(name),
        F: 4, // Print
        P: page.ref,
        Rect: [rect.x, rect.y, rect.x + rect.width, rect.y + rect.height],
      });
      const ref = doc.context.register(dict);
      const annots = page.node.Annots();
      if (annots) annots.push(ref);
      else page.node.set(PDFName.of("Annots"), doc.context.obj([ref]));
      // It must also be listed in /AcroForm /Fields or conforming readers ignore
      // it — a widget alone is not a field.
      const acro = doc.context.lookup(doc.catalog.get(PDFName.of("AcroForm")));
      if (acro instanceof PDFDict) {
        const fields = doc.context.lookup(acro.get(PDFName.of("Fields")));
        if (fields instanceof PDFArray) fields.push(ref);
        else acro.set(PDFName.of("Fields"), doc.context.obj([ref]));
      } else {
        doc.catalog.set(
          PDFName.of("AcroForm"),
          doc.context.obj({ Fields: doc.context.obj([ref]) }),
        );
      }
      break;
    }
  }
}

/**
 * Add one field and return the new document bytes.
 *
 * ⚠ The rect arrives in CANONICAL space and must go through `pageTransform`,
 * like every other geometry write. A page with a non-origin CropBox or its own
 * `/Rotate` otherwise places the field offset from where the user dragged —
 * the defect that already hit markup export, snap-to-content, Named
 * Destinations and the Forms panel's own reader.
 */
export async function addFormField(
  pdf: ArrayBuffer,
  place: FieldPlacement,
): Promise<{ bytes: Uint8Array; name: string }> {
  // ⚠⚠ §H6, and it lives HERE rather than only in the conductor action.
  await assertNotSigned(pdf, "Adding a field");
  const doc = await PDFDocument.load(pdf, { updateMetadata: false, throwOnInvalidObject: false });
  const pages = doc.getPages();
  const page = pages[place.page];
  if (!page) throw new Error(`No page ${place.page + 1} in this document`);

  const explicit = place.name?.trim();
  const taken = await existingNames(doc);
  if (explicit) {
    for (const existing of allFieldNames(doc)) taken.add(existing);
    if (taken.has(explicit)) {
      throw new Error(`This document already has a field called “${explicit}”.`);
    }
  }
  const name = explicit || uniqueName(taken, BASE_NAME[place.type]);
  const form = doc.getForm();
  createFieldOnPage(doc, form, page, place, name);

  return { bytes: await doc.save(), name };
}

/** Batch-create multiple fields in one atomic PDF write (used by Auto-Detect). */
export async function addFormFields(
  pdf: ArrayBuffer,
  places: readonly FieldPlacement[],
): Promise<{ bytes: Uint8Array; names: string[] }> {
  await assertNotSigned(pdf, "Adding fields");
  const doc = await PDFDocument.load(pdf, { updateMetadata: false, throwOnInvalidObject: false });
  const pages = doc.getPages();
  const form = doc.getForm();
  const taken = await existingNames(doc);
  for (const existing of allFieldNames(doc)) taken.add(existing);

  const names: string[] = [];
  for (const place of places) {
    const page = pages[place.page];
    if (!page) throw new Error(`No page ${place.page + 1} in this document`);
    const base = place.name?.trim() || BASE_NAME[place.type];
    let name = base;
    let n = 2;
    while (taken.has(name)) name = `${base} ${n++}`;
    taken.add(name);
    createFieldOnPage(doc, form, page, place, name);
    names.push(name);
  }

  return { bytes: await doc.save(), names };
}

/** Add an option widget to an existing radio button group. */
export async function addRadioOption(
  pdf: ArrayBuffer,
  fieldName: string,
  place: { page: number; x: number; y: number; width: number; height: number; optionName?: string },
): Promise<{ bytes: Uint8Array; optionName: string }> {
  await assertNotSigned(pdf, "Adding a radio option");
  const doc = await PDFDocument.load(pdf, { updateMetadata: false, throwOnInvalidObject: false });
  const page = doc.getPages()[place.page];
  if (!page) throw new Error(`No page ${place.page + 1} in this document`);
  const rect = canonicalRectToUser(page, place);
  let group;
  try {
    group = doc.getForm().getRadioGroup(fieldName);
  } catch {
    throw new Error(`No radio button group called “${fieldName}” in this document.`);
  }
  const optionName = place.optionName?.trim() || uniqueOptionName(new Set(group.getOptions()));
  group.addOptionToPage(optionName, page, rect);
  return { bytes: await doc.save(), optionName };
}

/** Move or resize one widget of an existing form field (coordinates in canonical pt). */
export async function moveResizeFormField(
  pdf: ArrayBuffer,
  name: string,
  place: { page: number; x: number; y: number; width: number; height: number; widgetIndex?: number },
): Promise<Uint8Array> {
  return moveResizeFormFields(pdf, [{ name, ...place }]);
}

/** Atomically move or resize multiple form field widgets in a single load/save round-trip. */
export async function moveResizeFormFields(
  pdf: ArrayBuffer,
  updates: readonly { name: string; page: number; x: number; y: number; width: number; height: number; widgetIndex?: number }[],
): Promise<Uint8Array> {
  if (updates.length === 0) return new Uint8Array(pdf);
  await assertNotSigned(pdf, "Moving or resizing fields");
  const doc = await PDFDocument.load(pdf, { updateMetadata: false, throwOnInvalidObject: false });
  for (const place of updates) {
    const field = findFieldDict(doc, place.name);
    if (!field) throw new Error(`No field called “${place.name}” in this document.`);
    const page = doc.getPages()[place.page];
    if (!page) throw new Error(`No page ${place.page + 1} in this document`);
    const rect = canonicalRectToUser(page, place);
    const widgets = widgetsOf(doc, field);
    const onPage = (page.node.Annots()?.asArray() ?? [])
      .map((ref) => doc.context.lookup(ref))
      .filter((d): d is PDFDict => d instanceof PDFDict && widgets.includes(d));
    const candidates = onPage.length ? onPage : widgets;
    const idx = Math.max(0, Math.min(candidates.length - 1, place.widgetIndex ?? 0));
    const target = candidates[idx];
    if (!target) throw new Error(`No widget found for “${place.name}”.`);
    target.set(
      PDFName.of("Rect"),
      doc.context.obj([rect.x, rect.y, rect.x + rect.width, rect.y + rect.height]),
    );
  }
  return doc.save();
}

/** Reorder widget annotation refs in a page's `/Annots` array to match `orderedFieldNames`, leaving non-widget annotations untouched. */
export async function reorderPageFormTabOrder(
  pdf: ArrayBuffer,
  pageIndex: number,
  orderedFieldNames: readonly string[],
): Promise<Uint8Array> {
  await assertNotSigned(pdf, "Reordering form tab order");
  const doc = await PDFDocument.load(pdf, { updateMetadata: false, throwOnInvalidObject: false });
  const page = doc.getPages()[pageIndex];
  if (!page) return doc.save();
  const annots = page.node.Annots();
  if (!annots) return doc.save();
  const items = annots.asArray();
  const rank = new Map<string, number>();
  orderedFieldNames.forEach((n, i) => {
    if (!rank.has(n)) rank.set(n, i);
  });

  const widgetSlots: number[] = [];
  const widgetRefs: { ref: PDFObject; order: number; orig: number }[] = [];
  for (let i = 0; i < items.length; i++) {
    const ref = items[i]!;
    const d = doc.context.lookup(ref);
    if (d instanceof PDFDict && d.get(PDFName.of("Subtype"))?.toString() === "/Widget") {
      const qn = qualifiedNameOf(d) ?? "";
      widgetSlots.push(i);
      widgetRefs.push({ ref, order: rank.get(qn) ?? Number.MAX_SAFE_INTEGER, orig: i });
    }
  }
  if (widgetRefs.length > 1) {
    widgetRefs.sort((a, b) => a.order - b.order || a.orig - b.orig);
    const nextArr = [...items];
    widgetSlots.forEach((slotIdx, k) => {
      nextArr[slotIdx] = widgetRefs[k]!.ref;
    });
    page.node.set(PDFName.of("Annots"), doc.context.obj(nextArr as never));
  }
  page.node.set(PDFName.of("Tabs"), PDFName.of("A"));
  return doc.save();
}

/**
 * A field's `/T`.
 *
 * ⚠ It comes back as a **PDFHexString** (UTF-16BE) as often as a PDFString —
 * pdf-lib writes `<FEFF…>`. Checking only for PDFString means the name never
 * matches and Delete silently does nothing, which is exactly how this first
 * failed.
 */
function titleOf(d: unknown): string | undefined {
  if (!(d instanceof PDFDict)) return undefined;
  const t = d.get(PDFName.of("T"));
  return t instanceof PDFString || t instanceof PDFHexString ? t.decodeText() : undefined;
}

/**
 * The dictionary that IS the field called `name` — the one carrying `/T`.
 *
 * ⚠⚠ **Scans the PAGES as well as `/AcroForm /Fields`, for the reason
 * `signedFields` records in `formValues.ts`.** `FHES_Bid_Set_Drawings.pdf`
 * has an `/AcroForm` that is an EMPTY dictionary while twelve real field
 * widgets hang off the pages, so a reader that trusts the catalog finds
 * nothing on the one real file we ship. "No catalog form" is not "no fields",
 * and a rename that quietly matched nothing is the same silent no-op that
 * `deleteFormField`'s own docstring was written about.
 *
 * ⚠ A widget merged with its field carries `/T` itself; a widget in a `/Kids`
 * array does not, and its `/Parent` does. Both walk to the same dictionary.
 */
function qualifiedNameOf(dict: unknown): string | undefined {
  if (!(dict instanceof PDFDict)) return undefined;
  const parts: string[] = [];
  const seen = new Set<PDFDict>();
  let cur: unknown = dict;
  while (cur instanceof PDFDict && !seen.has(cur)) {
    seen.add(cur);
    const t = titleOf(cur);
    if (t) parts.push(t);
    cur = cur.lookup(PDFName.of("Parent"));
  }
  return parts.length ? parts.reverse().join(".") : undefined;
}

function walkFieldTree(doc: PDFDocument, arr: PDFArray, visit: (d: PDFDict) => boolean): PDFDict | undefined {
  for (const ref of arr.asArray()) {
    const d = doc.context.lookup(ref);
    if (!(d instanceof PDFDict)) continue;
    if (titleOf(d) && visit(d)) return d;
    const kids = doc.context.lookup(d.get(PDFName.of("Kids")));
    if (kids instanceof PDFArray) {
      const hit = walkFieldTree(doc, kids, visit);
      if (hit) return hit;
    }
  }
  return undefined;
}

function findFieldDict(doc: PDFDocument, name: string): PDFDict | undefined {
  const acro = doc.context.lookup(doc.catalog.get(PDFName.of("AcroForm")));
  const fields = acro instanceof PDFDict ? doc.context.lookup(acro.get(PDFName.of("Fields"))) : undefined;
  if (fields instanceof PDFArray) {
    const hit = walkFieldTree(doc, fields, (d) => qualifiedNameOf(d) === name);
    if (hit) return hit;
  }
  for (const page of doc.getPages()) {
    const annots = page.node.lookup(PDFName.of("Annots"));
    if (!(annots instanceof PDFArray)) continue;
    for (let i = 0; i < annots.size(); i++) {
      const w = annots.lookup(i);
      if (!(w instanceof PDFDict)) continue;
      if (qualifiedNameOf(w) === name) return titleOf(w) ? w : (w.lookup(PDFName.of("Parent")) as PDFDict);
      const parent = w.lookup(PDFName.of("Parent"));
      if (parent instanceof PDFDict && qualifiedNameOf(parent) === name) return parent;
    }
  }
  return undefined;
}

/** Every name a field in this document already uses. Same two-place scan. */
function allFieldNames(doc: PDFDocument): Set<string> {
  const out = new Set<string>();
  const acro = doc.context.lookup(doc.catalog.get(PDFName.of("AcroForm")));
  const fields = acro instanceof PDFDict ? doc.context.lookup(acro.get(PDFName.of("Fields"))) : undefined;
  if (fields instanceof PDFArray) {
    walkFieldTree(doc, fields, (d) => {
      const q = qualifiedNameOf(d);
      if (q) out.add(q);
      return false;
    });
  }
  for (const page of doc.getPages()) {
    const annots = page.node.lookup(PDFName.of("Annots"));
    if (!(annots instanceof PDFArray)) continue;
    for (let i = 0; i < annots.size(); i++) {
      const w = annots.lookup(i);
      if (!(w instanceof PDFDict)) continue;
      const t = qualifiedNameOf(w) ?? qualifiedNameOf(w.lookup(PDFName.of("Parent")));
      if (t) out.add(t);
    }
  }
  return out;
}

/**
 * Every field name in the document.
 *
 * ⚠ Exists so a caller can tell "deleted it" from "there was nothing to
 * delete" — `deleteFormField` treats a missing name as a no-op, which is right
 * for the operation and useless as a report. Reads BOTH places a field can
 * live, for the reason `findFieldDict` records.
 */
export async function formFieldNames(pdf: ArrayBuffer): Promise<string[]> {
  const doc = await PDFDocument.load(pdf, { updateMetadata: false, throwOnInvalidObject: false });
  return [...allFieldNames(doc)];
}

/**
 * Rename a field.
 *
 * ⚠⚠ **REFUSES a name that is already taken, rather than renaming around it.**
 * Two fields sharing a `/T` are ONE logical field in PDF — the rule
 * `form.addField`'s description already states — so a rename onto an existing
 * name does not produce two fields with the same label, it silently MERGES
 * them, and a viewer will then fill both from one value. The conductor refuses
 * a clashing explicit name for exactly this reason; so does this.
 *
 * ⚠ Written as a `PDFHexString` (UTF-16BE) rather than a literal, because a
 * literal `PDFString` cannot carry a name outside PDFDocEncoding — a signature
 * block labelled with an accented name would be written wrong. `titleOf` reads
 * both, and pdf-lib's own writer does the same thing.
 */
export async function renameFormField(pdf: ArrayBuffer, from: string, to: string): Promise<Uint8Array> {
  const next = to.trim();
  if (!next) throw new Error("A field name cannot be empty.");
  await assertNotSigned(pdf, "Renaming a field");
  const doc = await PDFDocument.load(pdf, { updateMetadata: false, throwOnInvalidObject: false });
  if (next === from) return doc.save();
  if (allFieldNames(doc).has(next)) {
    throw new Error(
      `This document already has a field called “${next}”. ` +
        `Two fields with one name are a single field in PDF, so nothing was renamed.`,
    );
  }
  const field = findFieldDict(doc, from);
  if (!field) throw new Error(`No field called “${from}” in this document.`);
  const parentPrefix = qualifiedNameOf(field.lookup(PDFName.of("Parent")));
  const partial = parentPrefix && next.startsWith(`${parentPrefix}.`) ? next.slice(parentPrefix.length + 1) : next;
  field.set(PDFName.of("T"), PDFHexString.fromText(partial));
  return doc.save();
}

/** `/Ff` bit 2 (value 2) — the field must be filled before the form submits. */
/**
 * `/Ff` bit positions (PDF 32000-1 tables 226-228), as `1 << (bit - 1)`.
 *
 * ⚠⚠ The same integer decides what a `/Btn` or `/Ch` **is** — radio vs check
 * box, dropdown vs list box — which is why every writer here read-modify-writes
 * the whole value and never assigns one. `fieldTypeOf` in `forms.ts` reads those
 * same bits back, so a bare assignment silently changes a field's TYPE.
 */
const FF_READ_ONLY = 1 << 0;
const FF_REQUIRED = 1 << 1;
const FF_MULTILINE = 1 << 12;
const FF_PASSWORD = 1 << 13;
const FF_MULTI_SELECT = 1 << 21;
const FF_COMB = 1 << 24;

/** Annotation `/F` flag: bit 2 = Hidden. ⚠ On the WIDGET, not the field. */
const ANNOT_HIDDEN = 1 << 1;

/**
 * The per-type field properties this editor can write (§1688).
 *
 * Includes declarative display formatting (`/AA /F`) and standard
 * calculations (`/AA /C`: SUM, AVG, PRD, MIN, MAX), plus `/AcroForm /CO`
 * calculation ordering. Arbitrary custom PDF JavaScript validation scripts
 * and border/background `/MK` appearance properties are not offered here.
 *
 * Every key is OPTIONAL and absent means "leave alone" — never "clear". A
 * properties dialog that sent its whole state would otherwise wipe a field's
 * unrelated settings on any edit.
 */
export interface FieldProperties {
  readOnly?: boolean;
  required?: boolean;
  /** Text fields. */
  multiline?: boolean;
  password?: boolean;
  comb?: boolean;
  /** Text fields — `/MaxLen`. ⚠ `null` REMOVES the limit; absent leaves it. */
  maxLength?: number | null;
  /** Choice fields — the pickable values (`/Opt`). */
  options?: readonly string[];
  multiSelect?: boolean;
  /** `/DV`, the value a Reset returns to. ⚠ `null` removes it. */
  defaultValue?: string | null;
  /** `/TU`, the accessible tooltip / screen-reader label. ⚠ `null` or `""` removes it. */
  tooltip?: string | null;
  /** Widget `/F` bit 2. ⚠ Applied to every widget the field owns. */
  hidden?: boolean;
  /** Declarative `/AA /F` display format. ⚠ `null` or `{ kind: "none" }` removes it. */
  format?: FormFieldFormat | null;
  /** Declarative `/AA /C` standard calculation. ⚠ `null` or empty sources removes it. */
  calc?: FormFieldCalc | null;
  /** Raw sandboxed `/AA /K` keystroke script. ⚠ `null` or `""` removes it. */
  keystrokeJs?: string | null;
  /** Raw sandboxed `/AA /F` format script (used when `format` is not provided). ⚠ `null` or `""` removes it. */
  formatJs?: string | null;
  /** Raw sandboxed `/AA /V` validation script. ⚠ `null` or `""` removes it. */
  validateJs?: string | null;
  /** Raw sandboxed `/AA /C` calculation script (used when `calc` is not provided). ⚠ `null` or `""` removes it. */
  calculateJs?: string | null;
}

/** Every widget annotation belonging to a field: the dict itself, or its /Kids. */
function widgetsOf(doc: PDFDocument, field: PDFDict): PDFDict[] {
  const kids = doc.context.lookup(field.get(PDFName.of("Kids")));
  if (kids instanceof PDFArray) {
    const out: PDFDict[] = [];
    for (const ref of kids.asArray()) {
      const d = doc.context.lookup(ref);
      if (d instanceof PDFDict) out.push(d);
    }
    if (out.length) return out;
  }
  // A single-widget field merges the field and its annotation into one dict.
  return [field];
}

/**
 * Set per-type properties on one field (§1688).
 *
 * ⚠⚠ **Absent means LEAVE ALONE.** See `FieldProperties`. This is the rule that
 * lets a dialog send only what the user touched.
 *
 * ⚠ `/Ff` is read-modify-written as a whole, for the type-preservation reason
 * above. `hidden` goes on every WIDGET rather than the field, because that is
 * where `/F` lives — a field with several widgets (a radio group always has
 * several) would otherwise hide only the one that happened to be the field dict.
 *
 * ⚠ Refuses on a signed document, like every other writer here: changing a
 * field's flags invalidates the signature that covered it.
 */
export async function setFieldProperties(
  pdf: ArrayBuffer,
  name: string,
  props: FieldProperties,
): Promise<Uint8Array> {
  await assertNotSigned(pdf, "Changing a field's properties");
  const doc = await PDFDocument.load(pdf, { updateMetadata: false, throwOnInvalidObject: false });
  const field = findFieldDict(doc, name);
  if (!field) throw new Error(`No field called “${name}” in this document.`);

  const hasFlagEdit =
    props.readOnly !== undefined ||
    props.required !== undefined ||
    props.multiline !== undefined ||
    props.password !== undefined ||
    props.comb !== undefined ||
    props.multiSelect !== undefined;
  if (hasFlagEdit) {
    const raw = field.lookup(PDFName.of("Ff"));
    let ff = raw instanceof PDFNumber ? raw.asNumber() : 0;
    const bit = (mask: number, on: boolean | undefined) => {
      if (on === undefined) return;
      ff = on ? ff | mask : ff & ~mask;
    };
    bit(FF_READ_ONLY, props.readOnly);
    bit(FF_REQUIRED, props.required);
    bit(FF_MULTILINE, props.multiline);
    bit(FF_PASSWORD, props.password);
    bit(FF_COMB, props.comb);
    bit(FF_MULTI_SELECT, props.multiSelect);
    field.set(PDFName.of("Ff"), PDFNumber.of(ff));
  }

  if (props.maxLength !== undefined) {
    if (props.maxLength === null) field.delete(PDFName.of("MaxLen"));
    else field.set(PDFName.of("MaxLen"), PDFNumber.of(Math.max(0, Math.floor(props.maxLength))));
  }

  if (props.tooltip !== undefined) {
    const clean = props.tooltip?.trim() ?? "";
    const targets = widgetsOf(doc, field);
    if (!clean) {
      field.delete(PDFName.of("TU"));
      for (const w of targets) w.delete(PDFName.of("TU"));
    } else {
      field.set(PDFName.of("TU"), pdfText(clean));
      for (const w of targets) w.set(PDFName.of("TU"), pdfText(clean));
    }
  }

  if (props.options !== undefined) {
    field.set(
      PDFName.of("Opt"),
      doc.context.obj(props.options.map((o) => pdfText(o)) as never),
    );
  }

  if (props.defaultValue !== undefined) {
    if (props.defaultValue === null) field.delete(PDFName.of("DV"));
    else field.set(PDFName.of("DV"), pdfText(props.defaultValue));
  }

  if (props.hidden !== undefined) {
    for (const w of widgetsOf(doc, field)) {
      const f = w.lookup(PDFName.of("F"));
      const flags = f instanceof PDFNumber ? f.asNumber() : 0;
      w.set(PDFName.of("F"), PDFNumber.of(props.hidden ? flags | ANNOT_HIDDEN : flags & ~ANNOT_HIDDEN));
    }
  }

  if (
    props.format !== undefined ||
    props.calc !== undefined ||
    props.keystrokeJs !== undefined ||
    props.formatJs !== undefined ||
    props.validateJs !== undefined ||
    props.calculateJs !== undefined
  ) {
    let aa = field.lookup(PDFName.of("AA"));
    if (!(aa instanceof PDFDict)) {
      aa = doc.context.obj({});
    }
    const aaDict = aa as PDFDict;
    if (props.keystrokeJs !== undefined) {
      const js = props.keystrokeJs?.trim() || "";
      if (js) aaDict.set(PDFName.of("K"), doc.context.obj({ S: "JavaScript", JS: pdfText(js) }));
      else aaDict.delete(PDFName.of("K"));
    }
    if (props.format !== undefined) {
      const js = props.format ? serializeFormatAction(props.format) : null;
      if (js) {
        aaDict.set(PDFName.of("F"), doc.context.obj({ S: "JavaScript", JS: pdfText(js) }));
      } else {
        aaDict.delete(PDFName.of("F"));
      }
    } else if (props.formatJs !== undefined) {
      const js = props.formatJs?.trim() || "";
      if (js) aaDict.set(PDFName.of("F"), doc.context.obj({ S: "JavaScript", JS: pdfText(js) }));
      else aaDict.delete(PDFName.of("F"));
    }
    if (props.validateJs !== undefined) {
      const js = props.validateJs?.trim() || "";
      if (js) aaDict.set(PDFName.of("V"), doc.context.obj({ S: "JavaScript", JS: pdfText(js) }));
      else aaDict.delete(PDFName.of("V"));
    }
    if (props.calc !== undefined) {
      const js = props.calc ? serializeCalcAction(props.calc) : null;
      if (js) {
        aaDict.set(PDFName.of("C"), doc.context.obj({ S: "JavaScript", JS: pdfText(js) }));
        updateCalculationOrder(doc, field, true);
      } else {
        aaDict.delete(PDFName.of("C"));
        updateCalculationOrder(doc, field, false);
      }
    } else if (props.calculateJs !== undefined) {
      const js = props.calculateJs?.trim() || "";
      if (js) {
        aaDict.set(PDFName.of("C"), doc.context.obj({ S: "JavaScript", JS: pdfText(js) }));
        updateCalculationOrder(doc, field, true);
      } else {
        aaDict.delete(PDFName.of("C"));
        updateCalculationOrder(doc, field, false);
      }
    }
    if (aaDict.entries().length === 0) field.delete(PDFName.of("AA"));
    else field.set(PDFName.of("AA"), aaDict);
  }

  return doc.save();
}

function findDictRef(doc: PDFDocument, target: PDFDict): PDFRef | undefined {
  for (const [ref, obj] of doc.context.enumerateIndirectObjects()) {
    if (obj === target) return ref;
  }
  return undefined;
}

function updateCalculationOrder(doc: PDFDocument, field: PDFDict, include: boolean): void {
  const ref = findDictRef(doc, field);
  if (!ref) return;
  const acro = doc.context.lookup(doc.catalog.get(PDFName.of("AcroForm")));
  if (!(acro instanceof PDFDict)) return;
  const existing = doc.context.lookup(acro.get(PDFName.of("CO")));
  const refs = existing instanceof PDFArray ? existing.asArray().filter((r): r is PDFRef => r instanceof PDFRef) : [];
  const filtered = refs.filter((r) => String(r) !== String(ref));
  if (include) {
    filtered.push(ref);
    acro.set(PDFName.of("CO"), doc.context.obj(filtered as never));
  } else if (filtered.length > 0) {
    acro.set(PDFName.of("CO"), doc.context.obj(filtered as never));
  } else {
    acro.delete(PDFName.of("CO"));
  }
}

function fieldFullName(dict: PDFDict): string {
  const parts: string[] = [];
  let cur: PDFDict | undefined = dict;
  for (let i = 0; cur && i < 16; i++) {
    const t = cur.lookup(PDFName.of("T"));
    if (t instanceof PDFString || t instanceof PDFHexString) parts.unshift(t.decodeText());
    const p: unknown = cur.lookup(PDFName.of("Parent"));
    cur = p instanceof PDFDict ? p : undefined;
  }
  return parts.join(".");
}

/** Reorder `/AcroForm /CO` calculation order array to match `orderedNames` (refuses signed PDFs). */
export async function setCalculationOrder(pdf: ArrayBuffer, orderedNames: readonly string[]): Promise<Uint8Array> {
  await assertNotSigned(pdf, "Reordering form calculation order");
  const doc = await PDFDocument.load(pdf, { updateMetadata: false, throwOnInvalidObject: false });
  const acro = doc.context.lookupMaybe(doc.catalog.get(PDFName.of("AcroForm")), PDFDict);
  if (!acro) return doc.save();

  const refByName = new Map<string, PDFRef>();
  for (const [ref, obj] of doc.context.enumerateIndirectObjects()) {
    if (!(obj instanceof PDFDict)) continue;
    if (!obj.has(PDFName.of("T"))) continue;
    const nm = fieldFullName(obj);
    if (nm) refByName.set(nm, ref);
  }
  const existing = acro.lookupMaybe(PDFName.of("CO"), PDFArray);
  const existingRefs = existing ? existing.asArray().filter((r): r is PDFRef => r instanceof PDFRef) : [];
  const nextRefs: PDFRef[] = [];
  const seen = new Set<string>();
  for (const name of orderedNames) {
    const ref = refByName.get(name);
    if (ref && !seen.has(String(ref))) {
      seen.add(String(ref));
      nextRefs.push(ref);
    }
  }
  for (const ref of existingRefs) {
    if (!seen.has(String(ref))) nextRefs.push(ref);
  }
  if (nextRefs.length > 0) acro.set(PDFName.of("CO"), doc.context.obj(nextRefs as never));
  else acro.delete(PDFName.of("CO"));
  return doc.save();
}

/** Set `/Tabs` on a PDF page (`/R` = Row, `/C` = Column, `/S` = Structure) to persist real PDF tab order. */
export async function setPageTabOrder(
  pdf: ArrayBuffer,
  pageIndex: number,
  mode: "R" | "C" | "S" | null,
): Promise<Uint8Array> {
  await assertNotSigned(pdf, "Changing page tab order");
  const doc = await PDFDocument.load(pdf, { updateMetadata: false, throwOnInvalidObject: false });
  const page = doc.getPages()[pageIndex];
  if (!page) return doc.save();
  if (!mode) page.node.delete(PDFName.of("Tabs"));
  else page.node.set(PDFName.of("Tabs"), PDFName.of(mode));
  return doc.save();
}

/**
 * Mark a field required, or not (`/Ff` bit 2).
 *
 * ⚠ Read-modify-write of the WHOLE `/Ff`, never an assignment. The same integer
 * carries the bits that decide what a `/Btn` or a `/Ch` actually IS — radio vs
 * check box, dropdown vs list box, as `fieldTypeOf` in `forms.ts` records — so
 * writing a bare `2` would turn a radio group into a check box on the way past.
 */
export async function setFieldRequired(pdf: ArrayBuffer, name: string, required: boolean): Promise<Uint8Array> {
  // ⚠ Delegates rather than duplicating the read-modify-write. Two writers of
  // one `/Ff` is the "two paths reasoning separately about one thing" shape
  // that has cost this branch four defects; `setFieldProperties` leaves every
  // bit it was not asked about alone, so this stays exactly equivalent.
  return setFieldProperties(pdf, name, { required });
}

/**
 * Remove a field by name, with every widget that belongs to it.
 *
 * ⚠ Removing it from `/AcroForm /Fields` alone leaves the widget ANNOTATION on
 * the page — still drawn, still clickable, and read straight back by the Forms
 * panel. The user deletes it, watches it stay, and is right to distrust the
 * button. The same shape of bug as deleting an attachment from only one of the
 * two places a PDF keeps it.
 *
 * ⚠⚠⚠ **AND UNLINKING IT FROM BOTH IS STILL NOT DELETING IT.** pdf-lib's
 * `save()` writes every indirect object in the context, referenced or not —
 * measured 2026-09-02 — so a field taken out of `/Fields` AND out of `/Annots`
 * kept its dictionary, **`/V` and all**. A field holding a name, a signature
 * block, a national-insurance number: the user deletes it, the panel agrees it
 * is gone, and the value is one decompression away in the file they send out.
 * ✅ The objects this call detaches are swept — `documents/objectGraph.ts`, the
 * same walk §179 and §289 use.
 */
export async function deleteFormField(pdf: ArrayBuffer, name: string): Promise<Uint8Array> {
  await assertNotSigned(pdf, "Deleting a field");
  const doc = await PDFDocument.load(pdf, { updateMetadata: false, throwOnInvalidObject: false });

  // Collect the refs this field owns: the field dict and any /Kids widgets.
  const doomed = new Set<string>();
  /* ⚠ The same objects as REFS, for the sweep below. A string set answers "is
     this one of them"; only a ref can be deleted, and looking one up by scanning
     every indirect object inside a loop is the O(n²) that turned a mutation run
     into a two-minute timeout in `applyRedactions`. */
  const detached: PDFRef[] = [];
  const acro = doc.context.lookup(doc.catalog.get(PDFName.of("AcroForm")));
  const collectSubtree = (dict: unknown) => {
    if (!(dict instanceof PDFDict)) return;
    const kids = doc.context.lookup(dict.get(PDFName.of("Kids")));
    if (kids instanceof PDFArray) {
      for (const kid of kids.asArray()) {
        if (kid instanceof PDFRef) {
          doomed.add(String(kid));
          detached.push(kid);
          collectSubtree(doc.context.lookup(kid));
        }
      }
    }
  };
  const pruneArray = (container: PDFDict, key: string) => {
    const arr = doc.context.lookup(container.get(PDFName.of(key)));
    if (!(arr instanceof PDFArray)) return;
    const keep: PDFRef[] = [];
    let changed = false;
    for (const ref of arr.asArray()) {
      const d = doc.context.lookup(ref);
      if (qualifiedNameOf(d) === name) {
        changed = true;
        if (ref instanceof PDFRef) {
          doomed.add(String(ref));
          detached.push(ref);
        }
        collectSubtree(d);
      } else {
        if (ref instanceof PDFRef) keep.push(ref);
        if (d instanceof PDFDict) pruneArray(d, "Kids");
      }
    }
    if (changed) container.set(PDFName.of(key), doc.context.obj(keep as never));
  };
  if (acro instanceof PDFDict) {
    pruneArray(acro, "Fields");
    const co = doc.context.lookup(acro.get(PDFName.of("CO")));
    if (co instanceof PDFArray) {
      const keepCo = co
        .asArray()
        .filter((ref): ref is PDFRef => ref instanceof PDFRef && !doomed.has(String(ref)) && qualifiedNameOf(doc.context.lookup(ref)) !== name);
      if (keepCo.length > 0) acro.set(PDFName.of("CO"), doc.context.obj(keepCo as never));
      else acro.delete(PDFName.of("CO"));
    }
  }

  /**
   * ⚠⚠ **A field need not be in `/AcroForm /Fields` at all**, and the pass
   * above finds nothing for one that is not — Delete then reports success and
   * the field stays on the sheet, the very failure this function's docstring
   * was written about, one level further out. `FHES_Bid_Set_Drawings.pdf` is
   * that document: an empty `/AcroForm`, twelve widgets on the pages. So the
   * page scan dooms by NAME as well as by ref.
   */
  const byName = (ref: unknown): boolean => {
    const d = doc.context.lookup(ref as PDFRef);
    return qualifiedNameOf(d) === name || (d instanceof PDFDict && qualifiedNameOf(d.lookup(PDFName.of("Parent"))) === name);
  };

  for (const page of doc.getPages()) {
    const annots = page.node.Annots();
    if (!annots) continue;
    const keep = annots
      .asArray()
      .filter((ref) => !(ref instanceof PDFRef && (doomed.has(String(ref)) || byName(ref))));
    if (keep.length !== annots.size()) {
      const kept = new Set(keep.map(String));
      for (const ref of annots.asArray()) {
        if (ref instanceof PDFRef && !kept.has(String(ref))) detached.push(ref);
      }
      page.node.set(PDFName.of("Annots"), doc.context.obj(keep as never));
    }
  }

  /*
   * ⚠⚠ **Only what this call detached.** The closure picks up the appearance
   * streams and the `/Kids` under each removed widget; the sweep then keeps
   * anything the finished document can still reach, so a `/DR` font or an `/AP`
   * a surviving field shares is untouched. It is not a garbage collector —
   * objects the file arrived with unreferenced stay.
   */
  sweepOrphans(doc, transitiveClosure(doc, detached));

  return doc.save();
}
