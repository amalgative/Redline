import {
  PDFArray,
  PDFCheckBox,
  PDFDict,
  PDFName,
  PDFNumber,
  PDFDocument,
  PDFDropdown,
  PDFHexString,
  PDFOptionList,
  PDFRadioGroup,
  PDFSignature,
  PDFString,
  PDFTextField,
} from "pdf-lib";
import { pdfAscii, pdfText } from "../pdfText";
import {
  evaluateCalculations,
  formatFieldValue,
  orderCalculatedFields,
  parseNumericValue,
  readCalcOrder,
  readDocFieldActions,
} from "./formCalc";
import {
  executeAcroScript,
  runAcroCalculate,
  runAcroFormat,
  runAcroKeystroke,
  runAcroValidate,
  type FieldUiPatch,
} from "./acroJs";
import { readButtonActionJsFromDoc, readDocumentScriptsFromDoc } from "./docScripts";

/**
 * Writing values into an AcroForm (Feature_list.md §1050-1070).
 *
 * ⚠ **`formWrite.ts` implements `addFormField` and `deleteFormField` and nothing
 * else** — there was no value writer anywhere in the tree, which is why
 * `form.setValue` sat unregistered while §H1.8 described its engine as "built,
 * tested and shipped". This is that engine.
 */

/** A signature field that has actually been signed. */
export interface SignedField {
  name: string;
}

/**
 * Has this signature field actually been signed?
 *
 * ⚠ **A signature FIELD is not a signature.** A blank form can carry a dozen
 * empty signature widgets, and refusing to fill those would break the ordinary
 * case the feature exists for. What matters is a signature field with a VALUE.
 *
 * ⚠⚠ **Presence of `/V`, deliberately — NOT `instanceof PDFDict`.** The strict
 * version is the tempting one and it is wrong twice over:
 *
 * 1. **It is the unsafe direction.** A false positive here refuses a fill on an
 *    unsigned document — irritating, and recoverable. A false negative writes
 *    into a signed one and destroys the signature. On a safety refusal, err
 *    towards refusing; a malformed signature value must still stop the write.
 * 2. **The case it guards against cannot occur.** `/V null` would be the reason
 *    to demand a dictionary — but pdf-lib drops null entries at PARSE time, so
 *    `has("V")` is already false for them. Measured on a hand-written PDF
 *    carrying a literal `/V null`: `has("V") === false`. A stricter test would
 *    have been unfalsifiable code defending against nothing.
 *
 * ⚠ This is what makes the `/FT === /Sig` test in the page scan load-bearing
 * rather than decorative: every FILLED text field has a `/V` too.
 */
function isSigned(dict: PDFDict): boolean {
  return dict.has(PDFName.of("V"));
}

/**
 * A widget's own field name, or the one it inherits from its parent field.
 *
 * ⚠ `/T` is a text string, and a PDF text string is EITHER a literal string or a
 * UTF-16BE hex string — two different pdf-lib classes. Checking `PDFString`
 * alone reported "(unnamed)" for every field pdf-lib itself writes, because it
 * writes `<FEFF0053…>`. Both expose `decodeText()`, so that is the test.
 */
function fieldNameOf(dict: PDFDict): string {
  const own = dict.lookup(PDFName.of("T"));
  if (own instanceof PDFString || own instanceof PDFHexString) return own.decodeText();
  const parent = dict.lookup(PDFName.of("Parent"));
  if (parent instanceof PDFDict) return fieldNameOf(parent);
  return "(unnamed)";
}

/**
 * Is this document signed?
 *
 * ⚠⚠ **The `/AcroForm` catalog entry is NOT where a signature necessarily
 * lives, and trusting it made this guard fail on the one real signed file we
 * ship.** `FHES_Bid_Set_Drawings.pdf` has an `/AcroForm` that is an EMPTY
 * dictionary — no `/Fields` array at all — while twelve `/FT /Sig` widgets sit
 * on pages 10-21, each with a genuine PKCS#7 `/V` (`/ByteRange`, `/Contents`,
 * `/Name (Lewis, Matt (Portland))`, signed 2025-05-21). pdf-lib's
 * `form.getFields()` reads the catalog, so it returned **zero fields**, so this
 * function returned `[]`, so `setFieldValues` did not refuse — the §H6 rule its
 * own docstring states never fired on a signed document.
 *
 * ⚠⚠ **And a real-file test pinned the misreading.** It was named *"the FHES
 * set's TWELVE signature fields are all UNSIGNED, so it stays fillable"* and
 * asserted `signedFields(...)` was empty. The 12 was measured correctly; what it
 * MEANT was inverted, and the assertion could not fail because the finder was
 * blind rather than because the file was unsigned. Its own comment promised "if
 * this ever fails, the rule above is being tested on the wrong assumption".
 *
 * So: the catalog's fields AND every widget on every page, unioned by name. A
 * viewer that shows a signature is reading the page; so does this.
 */
export async function signedFields(pdf: ArrayBuffer): Promise<SignedField[]> {
  const doc = await PDFDocument.load(pdf, { updateMetadata: false, throwOnInvalidObject: false });
  const names = new Map<string, SignedField>();

  try {
    for (const f of doc.getForm().getFields()) {
      if (!(f instanceof PDFSignature)) continue;
      if (!isSigned(f.acroField.dict)) continue;
      names.set(f.getName(), { name: f.getName() });
    }
  } catch {
    // No AcroForm at all — the page scan below is then the only source, and it
    // is the one that matters. Returning early here was the original bug's
    // sibling: "no catalog form" is not "no signatures".
  }

  for (const page of doc.getPages()) {
    const annots = page.node.lookup(PDFName.of("Annots"));
    if (!(annots instanceof PDFArray)) continue;
    for (let i = 0; i < annots.size(); i++) {
      const w = annots.lookup(i);
      if (!(w instanceof PDFDict)) continue;
      // ⚠ SHIPS UNTESTED, deliberately. A mutant deleting this line kills
      // nothing, because `/FT` is a form-field key and no other annotation
      // subtype carries one — so the `/Sig` test below already excludes
      // everything this would. Kept as a statement of what the scan is looking
      // at, not as a load-bearing guard; the honest label beats a test that
      // pretends an unreachable line is covered (HANDOFF, `buildAppearance`).
      if (String(w.lookup(PDFName.of("Subtype"))) !== "/Widget") continue;
      // `/FT` may be inherited from the parent field dictionary.
      const ft = w.lookup(PDFName.of("FT")) ??
        (w.lookup(PDFName.of("Parent")) instanceof PDFDict
          ? (w.lookup(PDFName.of("Parent")) as PDFDict).lookup(PDFName.of("FT"))
          : undefined);
      if (String(ft) !== "/Sig") continue;
      const holder = w.has(PDFName.of("V")) ? w : (w.lookup(PDFName.of("Parent")) as PDFDict | undefined);
      if (!holder || !isSigned(holder)) continue;
      const name = fieldNameOf(w);
      if (!names.has(name)) names.set(name, { name });
    }
  }

  return [...names.values()];
}

/**
 * The one sentence every signed-document refusal says (§H6).
 *
 * ⚠⚠ **ONE builder, because four write paths and a TOOLTIP have to agree.**
 * `permissionsUi.test.ts` already pins this repo's house rule — a disabled
 * control states the engine's own refusal — and the Signatures panel greys
 * Place/Rename/Delete using exactly this string. Two hand-written copies drift,
 * and a tooltip that promises one refusal while the engine throws another is
 * how a user learns to distrust the button.
 *
 * ⚠ `what` names the operation, so the sentence stays specific: "Adding a
 * field" and "Renaming a field" are different things to be told you cannot do.
 */
export function signedRefusal(signed: readonly SignedField[], what: string): string {
  return (
    `This document is signed (${signed.map((s) => s.name).join(", ")}). ` +
    `${what} would invalidate the signature, so nothing was written.`
  );
}

/**
 * Throw `signedRefusal` if this document carries a signature.
 *
 * ⚠ Loads the PDF a second time on every write path, and that is the right
 * trade: the alternative is each caller remembering to check, which is exactly
 * what the Forms panel did NOT do — it called `addFormField` and
 * `deleteFormField` straight through, so the §H6 rule the conductor enforces
 * was bypassed by the only UI that could reach it.
 */
export async function assertNotSigned(pdf: ArrayBuffer, what: string): Promise<void> {
  const signed = await signedFields(pdf);
  if (signed.length) throw new Error(signedRefusal(signed, what));
}

export interface SetValuesResult {
  bytes: Uint8Array;
  /** Field names actually written. */
  applied: string[];
  /**
   * Names that were asked for and NOT written, each with a reason.
   *
   * ⚠ Returned rather than thrown so one unknown name in a batch of twenty
   * does not discard the nineteen that were fine — but never silently: a form
   * fill that quietly skipped a field looks exactly like one that worked.
   */
  skipped: { name: string; reason: string }[];
  alerts?: string[];
  uiPatches?: Record<string, FieldUiPatch>;
  focusField?: string;
}

/**
 * Write values into named fields, returning new bytes.
 *
 * ⚠ **Refuses outright on a SIGNED document.** Changing a field value after
 * signing invalidates the signature, and doing it silently would leave a file
 * that looks signed and is not — the §H6 rule, applied here because this is the
 * first action that can reach it.
 *
 * ⚠ Values are given as strings, and each field type interprets its own:
 * a checkbox takes "true"/"false", a radio group or dropdown takes one of its
 * option values. An option that does not exist is REPORTED, not coerced —
 * pdf-lib would happily store a value the viewer cannot display.
 */
export async function setFieldValues(
  pdf: ArrayBuffer,
  values: Record<string, string>,
): Promise<SetValuesResult> {
  await assertNotSigned(pdf, "Changing a field value");

  const doc = await PDFDocument.load(pdf, { updateMetadata: false, throwOnInvalidObject: false });
  const form = doc.getForm();
  const specs = readDocFieldActions(doc);
  const docScripts = readDocumentScriptsFromDoc(doc).map((d) => d.script);
  const acroOpts = { docScripts, numPages: doc.getPageCount() };
  const currentFieldsMap: Record<string, string> = {};
  for (const f of form.getFields()) {
    if (f instanceof PDFTextField) currentFieldsMap[f.getName()] = f.getText() ?? "";
    else if (f instanceof PDFCheckBox) currentFieldsMap[f.getName()] = f.isChecked() ? "Yes" : "Off";
    else if (f instanceof PDFRadioGroup || f instanceof PDFDropdown) {
      const sel = f.getSelected();
      currentFieldsMap[f.getName()] = Array.isArray(sel) ? (sel[0] ?? "") : (sel ?? "");
    }
  }

  const applied: string[] = [];
  const skipped: { name: string; reason: string }[] = [];
  const alerts: string[] = [];
  const scriptPatches: Record<string, FieldUiPatch> = {};
  const collectPatches = (patches?: Readonly<Record<string, FieldUiPatch>>) => {
    if (!patches) return;
    for (const [k, p] of Object.entries(patches)) {
      scriptPatches[k] = { ...scriptPatches[k], ...p };
    }
  };

  for (const [name, raw] of Object.entries(values)) {
    let field;
    try {
      field = form.getField(name);
    } catch {
      skipped.push({ name, reason: "no field with that name" });
      continue;
    }
    const spec = specs.get(name);
    let valueToSet = raw;
    if (spec && (field instanceof PDFTextField || field instanceof PDFDropdown || field instanceof PDFOptionList || field instanceof PDFCheckBox || field instanceof PDFRadioGroup)) {
      if (spec.keystrokeJs) {
        const k = runAcroKeystroke(
          spec.keystrokeJs,
          { value: valueToSet, change: valueToSet, willCommit: true, targetName: name },
          currentFieldsMap,
          acroOpts,
        );
        if (k.alerts?.length) alerts.push(...k.alerts);
        collectPatches(k.uiPatches);
        if (!k.ok || !k.event.rc) {
          skipped.push({ name, reason: k.error ?? k.warnings[0] ?? "rejected by keystroke script" });
          continue;
        }
        valueToSet = String(k.event.value ?? valueToSet);
      }
      if (spec.validateJs) {
        const v = runAcroValidate(
          spec.validateJs,
          { value: valueToSet, targetName: name },
          currentFieldsMap,
          acroOpts,
        );
        if (v.alerts?.length) alerts.push(...v.alerts);
        collectPatches(v.uiPatches);
        if (!v.ok || !v.event.rc) {
          skipped.push({ name, reason: v.error ?? v.warnings[0] ?? "rejected by validation script" });
          continue;
        }
        valueToSet = String(v.event.value ?? valueToSet);
      }
      currentFieldsMap[name] = valueToSet;
    }
    try {
      if (field instanceof PDFTextField) {
        field.setText(valueToSet);
      } else if (field instanceof PDFCheckBox) {
        const on = /^(true|yes|on|1|checked)$/i.test(valueToSet.trim());
        if (on) field.check();
        else field.uncheck();
      } else if (field instanceof PDFRadioGroup || field instanceof PDFDropdown) {
        if (valueToSet.trim() === "") {
          field.clear();
        } else {
          const options = field.getOptions();
          const match = options.find((o) => o.toLowerCase() === valueToSet.trim().toLowerCase());
          if (!match) {
            // ⚠ pdf-lib will store an unlisted value; a viewer then shows a
            // blank field, which reads as "the fill did not work".
            skipped.push({ name, reason: `not one of its options: ${options.join(", ")}` });
            continue;
          }
          field.select(match);
        }
      } else if (field instanceof PDFOptionList) {
        if (valueToSet.trim() === "") {
          field.clear();
        } else {
          const options = field.getOptions();
          if (field.isMultiselect() && valueToSet.includes(",")) {
            const parts = valueToSet.split(",").map((s) => s.trim()).filter(Boolean);
            const matched: string[] = [];
            let bad = false;
            for (const part of parts) {
              const m = options.find((o) => o.toLowerCase() === part.toLowerCase());
              if (!m) {
                skipped.push({ name, reason: `not one of its options: ${options.join(", ")}` });
                bad = true;
                break;
              }
              matched.push(m);
            }
            if (bad) continue;
            field.select(matched);
          } else {
            const match = options.find((o) => o.toLowerCase() === valueToSet.trim().toLowerCase());
            if (!match) {
              skipped.push({ name, reason: `not one of its options: ${options.join(", ")}` });
              continue;
            }
            field.select(match);
          }
        }
      } else if (field instanceof PDFSignature) {
        skipped.push({ name, reason: "signature fields cannot be filled as text" });
        continue;
      } else {
        skipped.push({ name, reason: `unsupported field type (${field.constructor.name})` });
        continue;
      }
      applied.push(name);
    } catch (e) {
      skipped.push({ name, reason: e instanceof Error ? e.message : String(e) });
    }
  }

  const post = applyFormattingAndCalculations(doc, new Set(applied), scriptPatches);
  if (post.alerts.length) alerts.push(...post.alerts);
  let focusField: string | undefined;
  for (const [k, p] of Object.entries(post.uiPatches)) {
    if (p.focus) focusField = k;
  }

  return {
    bytes: await doc.save(),
    applied,
    skipped,
    ...(alerts.length > 0 ? { alerts } : {}),
    ...(Object.keys(post.uiPatches).length > 0 ? { uiPatches: post.uiPatches } : {}),
    ...(focusField ? { focusField } : {}),
  };
}

function parseHexRgb01(css: string | null | undefined): [number, number, number] | null {
  if (!css) return null;
  const m = /^#([0-9a-f]{6})$/i.exec(css.trim());
  if (!m) return null;
  const n = Number.parseInt(m[1]!, 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

function applyUiPatchToField(doc: PDFDocument, field: ReturnType<ReturnType<PDFDocument["getForm"]>["getField"]>, patch: FieldUiPatch): void {
  if (patch.readonly === true) field.enableReadOnly();
  else if (patch.readonly === false) field.disableReadOnly();
  if (patch.required === true) field.enableRequired();
  else if (patch.required === false) field.disableRequired();

  const acroField = field.acroField;
  const widgets = acroField.getWidgets();
  const targets = widgets.length > 0 ? widgets.map((w) => w.dict) : [acroField.dict];

  for (const dict of targets) {
    if (patch.hidden !== undefined || patch.display !== undefined) {
      const fVal = dict.lookupMaybe(PDFName.of("F"), PDFNumber)?.asNumber() ?? 4;
      let nextF = fVal;
      if (patch.display !== undefined) {
        // 0=visible, 1=hidden, 2=noPrint, 3=noView
        nextF &= ~(0x02 | 0x04 | 0x20);
        if (patch.display === 0) nextF |= 0x04;
        else if (patch.display === 1) nextF |= 0x02;
        else if (patch.display === 2) nextF |= 0x00;
        else if (patch.display === 3) nextF |= 0x04 | 0x20;
      } else if (patch.hidden !== undefined) {
        if (patch.hidden) {
          nextF = (nextF | 0x02) & ~0x04;
        } else {
          nextF = (nextF & ~(0x02 | 0x20)) | 0x04;
        }
      }
      dict.set(PDFName.of("F"), PDFNumber.of(nextF));
    }

    if (patch.fillColor !== undefined) {
      let mk = doc.context.lookupMaybe(dict.get(PDFName.of("MK")), PDFDict);
      if (patch.fillColor === "transparent" || patch.fillColor === null) {
        if (mk) mk.delete(PDFName.of("BG"));
      } else {
        const rgb = parseHexRgb01(patch.fillColor);
        if (rgb) {
          if (!mk) {
            mk = doc.context.obj({}) as PDFDict;
            dict.set(PDFName.of("MK"), mk);
          }
          mk.set(PDFName.of("BG"), doc.context.obj(rgb));
        }
      }
    }

    if (patch.strokeColor !== undefined) {
      let mk = doc.context.lookupMaybe(dict.get(PDFName.of("MK")), PDFDict);
      if (patch.strokeColor === "transparent" || patch.strokeColor === null) {
        if (mk) mk.delete(PDFName.of("BC"));
      } else {
        const rgb = parseHexRgb01(patch.strokeColor);
        if (rgb) {
          if (!mk) {
            mk = doc.context.obj({}) as PDFDict;
            dict.set(PDFName.of("MK"), mk);
          }
          mk.set(PDFName.of("BC"), doc.context.obj(rgb));
        }
      }
    }

    if (patch.textColor) {
      const rgb = parseHexRgb01(patch.textColor);
      if (rgb) {
        const daObj = dict.lookup(PDFName.of("DA")) ?? acroField.dict.lookup(PDFName.of("DA"));
        const curDa =
          (daObj instanceof PDFString || daObj instanceof PDFHexString ? daObj.decodeText() : undefined) ??
          "/Helv 0 Tf 0 g";
        const nextColorOp = `${rgb[0].toFixed(3)} ${rgb[1].toFixed(3)} ${rgb[2].toFixed(3)} rg`;
        const updatedDa = /(?:\d*\.?\d+\s+){1,4}(?:g|rg|k)\b/.test(curDa)
          ? curDa.replace(/(?:\d*\.?\d+\s+){1,4}(?:g|rg|k)\b/, nextColorOp)
          : `${curDa.trim()} ${nextColorOp}`;
        acroField.dict.set(PDFName.of("DA"), pdfAscii(updatedDa));
      }
    }
  }

  if (patch.items !== undefined && (field instanceof PDFDropdown || field instanceof PDFOptionList)) {
    const optArr = PDFArray.withContext(doc.context);
    for (const item of patch.items) {
      optArr.push(pdfText(item));
    }
    acroField.dict.set(PDFName.of("Opt"), optArr);
  }
}

function evalDeclarativeCalc(name: string, next: Readonly<Record<string, string>>, specs: ReadonlyMap<string, ReturnType<typeof readDocFieldActions> extends Map<string, infer V> ? V : never>): string {
  const spec = specs.get(name)!;
  const calc = spec.calc!;
  const nums: number[] = [];
  for (const src of calc.sources) {
    if (src === name) continue;
    const parsed = parseNumericValue(next[src] ?? "");
    if (parsed !== null) nums.push(parsed);
  }
  if (nums.length === 0) return "";
  let val = 0;
  switch (calc.op) {
    case "SUM":
      val = nums.reduce((a, b) => a + b, 0);
      break;
    case "AVG":
      val = nums.reduce((a, b) => a + b, 0) / nums.length;
      break;
    case "PRD":
      val = nums.reduce((a, b) => a * b, 1);
      break;
    case "MIN":
      val = Math.min(...nums);
      break;
    case "MAX":
      val = Math.max(...nums);
      break;
  }
  const fixed = Number(val.toFixed(6));
  const raw = Object.is(fixed, -0) ? "0" : String(fixed);
  return spec.format ? formatFieldValue(raw, spec.format) : raw;
}

function applyFormattingAndCalculations(
  doc: PDFDocument,
  editedNames: ReadonlySet<string>,
  initialPatches?: Readonly<Record<string, FieldUiPatch>>,
): { alerts: string[]; uiPatches: Record<string, FieldUiPatch> } {
  const specs = readDocFieldActions(doc);
  const alerts: string[] = [];
  const uiPatches: Record<string, FieldUiPatch> = {};
  const mergePatches = (p?: Readonly<Record<string, FieldUiPatch>>) => {
    if (!p) return;
    for (const [k, patch] of Object.entries(p)) {
      uiPatches[k] = { ...uiPatches[k], ...patch };
    }
  };
  mergePatches(initialPatches);

  const form = doc.getForm();
  const docScripts = readDocumentScriptsFromDoc(doc).map((d) => d.script);
  const acroOpts = { docScripts, numPages: doc.getPageCount(), initialUiPatches: uiPatches };
  const current: Record<string, string> = {};

  for (const field of form.getFields()) {
    if (field instanceof PDFTextField) current[field.getName()] = field.getText() ?? "";
    else if (field instanceof PDFCheckBox) current[field.getName()] = field.isChecked() ? "Yes" : "Off";
    else if (field instanceof PDFRadioGroup || field instanceof PDFDropdown) {
      const sel = field.getSelected();
      current[field.getName()] = Array.isArray(sel) ? (sel[0] ?? "") : (sel ?? "");
    }
  }

  let next: Record<string, string> = { ...current };
  if (specs.size > 0) {
    const coOrder = readCalcOrder(doc);
    const orderedNames = orderCalculatedFields(specs, coOrder);

    for (let pass = 0; pass < 6 && orderedNames.length > 0; pass++) {
      let anyChanged = false;
      for (const name of orderedNames) {
        const spec = specs.get(name);
        if (!spec) continue;
        if (spec.calc && spec.calc.sources.length > 0) {
          const out = evalDeclarativeCalc(name, next, specs);
          if (next[name] !== out) {
            next[name] = out;
            anyChanged = true;
          }
        } else if (spec.calculateJs) {
          const before = { ...next };
          const res = runAcroCalculate(
            spec.calculateJs,
            { value: next[name] ?? "", targetName: name },
            next,
            { ...acroOpts, initialUiPatches: uiPatches },
          );
          if (res.alerts?.length) alerts.push(...res.alerts);
          mergePatches(res.uiPatches);
          if (res.ok) {
            const val = String(res.event.value ?? "");
            if (val !== (next[name] ?? "")) {
              next[name] = val;
              anyChanged = true;
            }
            for (const k of Object.keys(next)) {
              if (next[k] !== before[k]) anyChanged = true;
            }
            if (res.recalculateRequested) anyChanged = true;
          }
        }
      }
      if (!anyChanged) break;
    }
    // Honor explicit PDF /CO order when present; only run unordered declarative helper when /CO is absent
    if (coOrder.length === 0 && orderedNames.length > 0 && orderedNames.every((n) => specs.get(n)?.calc)) {
      next = evaluateCalculations(next, specs);
    }
  }

  for (const field of form.getFields()) {
    const name = field.getName();
    if (field instanceof PDFCheckBox) {
      const desired = next[name];
      if (desired !== undefined) {
        const on = /^(true|yes|on|1|checked)$/i.test(desired.trim());
        if (on !== field.isChecked()) {
          if (on) field.check();
          else field.uncheck();
        }
      }
    } else if (field instanceof PDFDropdown) {
      const desired = next[name];
      if (desired !== undefined && desired !== "") {
        const match = field.getOptions().find((o) => o.toLowerCase() === desired.trim().toLowerCase());
        if (match) field.select(match);
      }
    } else if (field instanceof PDFTextField) {
      const spec = specs.get(name);
      let val = next[name] ?? field.getText() ?? "";
      const calculatedChanged = val !== (field.getText() ?? "");
      if (spec && (editedNames.has(name) || editedNames.size === 0 || calculatedChanged)) {
        if (spec.format) {
          val = formatFieldValue(val, spec.format);
        } else if (spec.formatJs) {
          const fr = runAcroFormat(
            spec.formatJs,
            { value: val, targetName: name },
            next,
            { ...acroOpts, initialUiPatches: uiPatches },
          );
          if (fr.alerts?.length) alerts.push(...fr.alerts);
          mergePatches(fr.uiPatches);
          if (fr.ok) val = String(fr.event.value ?? val);
        }
      }
      if (val !== (field.getText() ?? "")) {
        field.setText(val);
      }
    }

    const patch = uiPatches[name];
    if (patch) {
      applyUiPatchToField(doc, field, patch);
    }
  }

  return { alerts: [...new Set(alerts)], uiPatches };
}

/**
 * Re-apply declarative formats and recompute calculated text fields across
 * the document, returning updated PDF bytes plus any AcroJS `alerts` and `uiPatches`.
 */
export async function recalculateFormFieldsWithResult(pdf: ArrayBuffer): Promise<{
  bytes: Uint8Array;
  alerts: string[];
  uiPatches: Record<string, FieldUiPatch>;
}> {
  await assertNotSigned(pdf, "Recalculating form fields");
  const doc = await PDFDocument.load(pdf, { updateMetadata: false, throwOnInvalidObject: false });
  const { alerts, uiPatches } = applyFormattingAndCalculations(doc, new Set());
  return { bytes: await doc.save(), alerts, uiPatches };
}

/**
 * Execute a push-button's `/AA /U` (or `/A`) AcroJS action against live form fields,
 * persist modified field values & UI patches, run dependent calculations, and return alerts.
 */
export async function executeButtonAction(
  pdf: ArrayBuffer,
  fieldName: string,
): Promise<{
  bytes: Uint8Array;
  changed: boolean;
  alerts: string[];
  uiPatches?: Record<string, FieldUiPatch>;
  focusField?: string;
  error?: string;
}> {
  const doc = await PDFDocument.load(pdf, { updateMetadata: false, throwOnInvalidObject: false });
  const buttonJsMap = readButtonActionJsFromDoc(doc);
  const script = buttonJsMap[fieldName];
  if (!script) {
    return { bytes: new Uint8Array(pdf), changed: false, alerts: [] };
  }

  const form = doc.getForm();
  const fieldsMap: Record<string, string> = {};
  for (const f of form.getFields()) {
    if (f instanceof PDFTextField) fieldsMap[f.getName()] = f.getText() ?? "";
    else if (f instanceof PDFCheckBox) fieldsMap[f.getName()] = f.isChecked() ? "Yes" : "Off";
    else if (f instanceof PDFRadioGroup || f instanceof PDFDropdown) {
      const sel = f.getSelected();
      fieldsMap[f.getName()] = Array.isArray(sel) ? (sel[0] ?? "") : (sel ?? "");
    }
  }
  const before = { ...fieldsMap };
  const docScripts = readDocumentScriptsFromDoc(doc).map((d) => d.script);
  const res = executeAcroScript(
    script,
    { value: "", rc: true, change: "", willCommit: true, targetName: fieldName },
    fieldsMap,
    { docScripts, numPages: doc.getPageCount() },
  );

  const alerts = [...(res.alerts ?? [])];
  if (!res.ok) {
    return { bytes: new Uint8Array(pdf), changed: false, alerts, error: res.error ?? "Button script failed" };
  }

  const edited = new Set<string>();
  for (const f of form.getFields()) {
    const name = f.getName();
    if (!(name in fieldsMap) || fieldsMap[name] === before[name]) continue;
    const raw = fieldsMap[name]!;
    edited.add(name);
    if (f instanceof PDFTextField) f.setText(raw);
    else if (f instanceof PDFCheckBox) {
      if (/^(true|yes|on|1|checked)$/i.test(raw.trim())) f.check();
      else f.uncheck();
    } else if (f instanceof PDFRadioGroup || f instanceof PDFDropdown) {
      if (!raw.trim()) f.clear();
      else {
        const match = f.getOptions().find((o) => o.toLowerCase() === raw.trim().toLowerCase());
        if (match) f.select(match);
      }
    }
  }

  const hasPatches = Boolean(res.uiPatches && Object.keys(res.uiPatches).length > 0);
  if (edited.size === 0 && !hasPatches) {
    return { bytes: new Uint8Array(pdf), changed: false, alerts };
  }

  await assertNotSigned(pdf, `Running button action on '${fieldName}'`);
  const post = applyFormattingAndCalculations(doc, edited, res.uiPatches);
  if (post.alerts.length) alerts.push(...post.alerts);
  let focusField: string | undefined;
  for (const [k, p] of Object.entries(post.uiPatches)) {
    if (p.focus) focusField = k;
  }
  return {
    bytes: await doc.save(),
    changed: true,
    alerts: [...new Set(alerts)],
    ...(Object.keys(post.uiPatches).length > 0 ? { uiPatches: post.uiPatches } : {}),
    ...(focusField ? { focusField } : {}),
  };
}
