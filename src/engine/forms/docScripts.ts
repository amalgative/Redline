import { PDFArray, PDFCheckBox, PDFDict, PDFDocument, PDFDropdown, PDFHexString, PDFName, PDFRadioGroup, PDFRef, PDFStream, PDFString, PDFTextField, decodePDFRawStream } from "pdf-lib";
import { nameTreePairs } from "../documents/nameTree";
import { pdfText } from "../pdfText";
import { executeAcroScript } from "./acroJs";
import { assertNotSigned, setFieldValues } from "./formValues";

export interface DocumentScript {
  name: string;
  script: string;
}

function textOf(doc: PDFDocument, raw: unknown): string {
  const v = raw instanceof PDFRef ? doc.context.lookup(raw) : raw;
  if (v instanceof PDFString || v instanceof PDFHexString) return v.decodeText();
  if (v instanceof PDFStream) {
    try {
      const bytes = "decode" in v ? (v as unknown as { decode(): Uint8Array }).decode() : decodePDFRawStream(v as never).decode();
      return new TextDecoder().decode(bytes);
    } catch {
      return "";
    }
  }
  return "";
}

function fieldNameOfDict(doc: PDFDocument, dict: PDFDict): string {
  const own = dict.lookup(PDFName.of("T"));
  if (own instanceof PDFString || own instanceof PDFHexString) return own.decodeText();
  const parent = dict.lookup(PDFName.of("Parent"));
  if (parent instanceof PDFDict) return fieldNameOfDict(doc, parent);
  return "";
}

/** Read document-level named scripts from `/Catalog /Names /JavaScript` of an already-loaded PDFDocument. */
export function readDocumentScriptsFromDoc(doc: PDFDocument): DocumentScript[] {
  const names = doc.context.lookupMaybe(doc.catalog.get(PDFName.of("Names")), PDFDict);
  if (!names) return [];
  const jsRoot = doc.context.lookupMaybe(names.get(PDFName.of("JavaScript")), PDFDict);
  if (!jsRoot) return [];
  const pairs = nameTreePairs(doc, jsRoot);
  const out: DocumentScript[] = [];
  for (const [name, rawVal] of pairs) {
    const action = doc.context.lookupMaybe(rawVal, PDFDict);
    if (!action) continue;
    const script = textOf(doc, action.get(PDFName.of("JS")));
    if (name && script) out.push({ name, script });
  }
  return out;
}

/** Read document-level named scripts (`/Names /JavaScript`) from raw PDF bytes. */
export async function readDocumentScripts(pdf: ArrayBuffer): Promise<DocumentScript[]> {
  const doc = await PDFDocument.load(pdf, { updateMetadata: false, throwOnInvalidObject: false });
  return readDocumentScriptsFromDoc(doc);
}

/** Write document-level named scripts into `/Catalog /Names /JavaScript` (refuses signed PDFs). */
export async function writeDocumentScripts(
  pdf: ArrayBuffer,
  scripts: readonly DocumentScript[],
): Promise<Uint8Array> {
  await assertNotSigned(pdf, "Editing document JavaScript");
  const doc = await PDFDocument.load(pdf, { updateMetadata: false, throwOnInvalidObject: false });
  const clean = scripts
    .map((s) => ({ name: s.name.trim(), script: s.script.trim() }))
    .filter((s) => s.name.length > 0 && s.script.length > 0);

  let names = doc.context.lookupMaybe(doc.catalog.get(PDFName.of("Names")), PDFDict);
  if (clean.length === 0) {
    if (names) {
      names.delete(PDFName.of("JavaScript"));
      if (names.entries().length === 0) doc.catalog.delete(PDFName.of("Names"));
    }
    return doc.save();
  }

  if (!names) {
    names = doc.context.obj({}) as PDFDict;
    doc.catalog.set(PDFName.of("Names"), names);
  }
  const flat: unknown[] = [];
  for (const s of [...clean].sort((a, b) => a.name.localeCompare(b.name))) {
    const actionRef = doc.context.register(
      doc.context.obj({
        S: PDFName.of("JavaScript"),
        JS: pdfText(s.script),
      }),
    );
    flat.push(pdfText(s.name), actionRef);
  }
  names.set(PDFName.of("JavaScript"), doc.context.obj({ Names: doc.context.obj(flat as never) }));
  return doc.save();
}

/** Read Mouse Up (`/AA /U` or `/A`) JavaScript strings keyed by button field name from an already-loaded doc. */
export function readButtonActionJsFromDoc(doc: PDFDocument): Record<string, string> {
  const out: Record<string, string> = {};
  for (const page of doc.getPages()) {
    const annots = page.node.lookup(PDFName.of("Annots"));
    if (!(annots instanceof PDFArray)) continue;
    for (let i = 0; i < annots.size(); i++) {
      const w = annots.lookup(i);
      if (!(w instanceof PDFDict)) continue;
      const ft = w.lookup(PDFName.of("FT")) ??
        (w.lookup(PDFName.of("Parent")) instanceof PDFDict
          ? (w.lookup(PDFName.of("Parent")) as PDFDict).lookup(PDFName.of("FT"))
          : undefined);
      if (String(ft) !== "/Btn") continue;
      const name = fieldNameOfDict(doc, w);
      if (!name) continue;
      const aa = doc.context.lookupMaybe(w.get(PDFName.of("AA")), PDFDict);
      const u = aa ? doc.context.lookupMaybe(aa.get(PDFName.of("U")), PDFDict) : undefined;
      const a = doc.context.lookupMaybe(w.get(PDFName.of("A")), PDFDict);
      const target = (u && String(u.get(PDFName.of("S"))) === "/JavaScript")
        ? u
        : (a && String(a.get(PDFName.of("S"))) === "/JavaScript")
          ? a
          : undefined;
      if (target) {
        const js = textOf(doc, target.get(PDFName.of("JS")));
        if (js) out[name] = js;
      }
    }
  }
  return out;
}

/** Read Mouse Up (`/AA /U` or `/A`) JavaScript strings keyed by button field name. */
export async function readButtonActionJs(pdf: ArrayBuffer): Promise<Record<string, string>> {
  const doc = await PDFDocument.load(pdf, { updateMetadata: false, throwOnInvalidObject: false });
  return readButtonActionJsFromDoc(doc);
}

/** Write or clear Mouse Up (`/AA /U` + `/A`) JavaScript for a push button field (refuses signed PDFs). */
export async function writeButtonActionJs(
  pdf: ArrayBuffer,
  fieldName: string,
  script: string,
): Promise<Uint8Array> {
  await assertNotSigned(pdf, "Editing button JavaScript");
  const doc = await PDFDocument.load(pdf, { updateMetadata: false, throwOnInvalidObject: false });
  const trimmed = script.trim();

  for (const page of doc.getPages()) {
    const annots = page.node.lookup(PDFName.of("Annots"));
    if (!(annots instanceof PDFArray)) continue;
    for (let i = 0; i < annots.size(); i++) {
      const w = annots.lookup(i);
      if (!(w instanceof PDFDict)) continue;
      if (fieldNameOfDict(doc, w) !== fieldName) continue;
      let aa = doc.context.lookupMaybe(w.get(PDFName.of("AA")), PDFDict);
      if (!trimmed) {
        if (aa) {
          aa.delete(PDFName.of("U"));
          if (aa.entries().length === 0) w.delete(PDFName.of("AA"));
        }
        w.delete(PDFName.of("A"));
      } else {
        if (!aa) {
          aa = doc.context.obj({}) as PDFDict;
          w.set(PDFName.of("AA"), aa);
        }
        const jsDict = doc.context.register(
          doc.context.obj({ S: PDFName.of("JavaScript"), JS: pdfText(trimmed) }),
        );
        aa.set(PDFName.of("U"), jsDict);
      }
    }
  }
  return doc.save();
}

export type DocTriggerKind = "OpenAction" | "WillSave" | "WillPrint" | "DidSave" | "DidPrint";

const TRIGGER_KEY: Record<Exclude<DocTriggerKind, "OpenAction">, string> = {
  WillSave: "WS",
  WillPrint: "WP",
  DidSave: "DS",
  DidPrint: "DP",
};

/** Read a catalog document lifecycle JavaScript action (`OpenAction`, `WS`, `WP`, `DS`, `DP`). */
export async function readDocTriggerJs(pdf: ArrayBuffer, kind: DocTriggerKind): Promise<string> {
  const doc = await PDFDocument.load(pdf, { updateMetadata: false, throwOnInvalidObject: false });
  if (kind === "OpenAction") {
    const act = doc.context.lookupMaybe(doc.catalog.get(PDFName.of("OpenAction")), PDFDict);
    return act && String(act.get(PDFName.of("S"))) === "/JavaScript" ? textOf(doc, act.get(PDFName.of("JS"))) : "";
  }
  const aa = doc.context.lookupMaybe(doc.catalog.get(PDFName.of("AA")), PDFDict);
  const act = aa ? doc.context.lookupMaybe(aa.get(PDFName.of(TRIGGER_KEY[kind])), PDFDict) : undefined;
  return act && String(act.get(PDFName.of("S"))) === "/JavaScript" ? textOf(doc, act.get(PDFName.of("JS"))) : "";
}

/** Write or clear a catalog document lifecycle JavaScript action (`OpenAction`, `WS`, `WP`, `DS`, `DP`). */
export async function writeDocTriggerJs(
  pdf: ArrayBuffer,
  kind: DocTriggerKind,
  script: string,
): Promise<Uint8Array> {
  await assertNotSigned(pdf, "Editing document trigger JavaScript");
  const doc = await PDFDocument.load(pdf, { updateMetadata: false, throwOnInvalidObject: false });
  const trimmed = script.trim();

  if (kind === "OpenAction") {
    if (!trimmed) {
      const existing = doc.context.lookupMaybe(doc.catalog.get(PDFName.of("OpenAction")), PDFDict);
      if (existing && String(existing.get(PDFName.of("S"))) === "/JavaScript") {
        doc.catalog.delete(PDFName.of("OpenAction"));
      }
    } else {
      const actionRef = doc.context.register(
        doc.context.obj({ S: PDFName.of("JavaScript"), JS: pdfText(trimmed) }),
      );
      doc.catalog.set(PDFName.of("OpenAction"), actionRef);
    }
    return doc.save();
  }

  let aa = doc.context.lookupMaybe(doc.catalog.get(PDFName.of("AA")), PDFDict);
  const key = PDFName.of(TRIGGER_KEY[kind]);
  if (!trimmed) {
    if (aa) {
      aa.delete(key);
      if (aa.entries().length === 0) doc.catalog.delete(PDFName.of("AA"));
    }
    return doc.save();
  }
  if (!aa) {
    aa = doc.context.obj({}) as PDFDict;
    doc.catalog.set(PDFName.of("AA"), aa);
  }
  const actionRef = doc.context.register(
    doc.context.obj({ S: PDFName.of("JavaScript"), JS: pdfText(trimmed) }),
  );
  aa.set(key, actionRef);
  return doc.save();
}

/**
 * Execute a document lifecycle JavaScript trigger (`OpenAction`, `WillSave`, `WillPrint`,
 * `DidSave`, `DidPrint`) in the bounded AcroJS sandbox and persist any changed field values.
 */
export async function runDocTriggerJs(
  pdf: ArrayBuffer,
  kind: DocTriggerKind,
): Promise<{
  bytes: ArrayBuffer;
  ran: boolean;
  applied: string[];
  warnings: string[];
  alerts: string[];
  focusField?: string;
  error?: string;
}> {
  const script = await readDocTriggerJs(pdf, kind);
  if (!script.trim()) {
    return { bytes: pdf, ran: false, applied: [], warnings: [], alerts: [] };
  }
  const doc = await PDFDocument.load(pdf, { updateMetadata: false, throwOnInvalidObject: false });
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
    { value: "", rc: true, change: "", willCommit: true, targetName: "" },
    fieldsMap,
    { docScripts, numPages: doc.getPageCount() },
  );
  if (!res.ok) {
    return {
      bytes: pdf,
      ran: true,
      applied: [],
      warnings: res.warnings,
      alerts: res.alerts ?? [],
      error: res.error ?? "Trigger script failed",
    };
  }
  const changed: Record<string, string> = {};
  for (const [k, v] of Object.entries(fieldsMap)) {
    if (before[k] !== v) changed[k] = v;
  }
  let focusField: string | undefined;
  if (res.uiPatches) {
    for (const [k, p] of Object.entries(res.uiPatches)) {
      if (p.focus) focusField = k;
    }
  }
  if (Object.keys(changed).length === 0) {
    return {
      bytes: pdf,
      ran: true,
      applied: [],
      warnings: res.warnings,
      alerts: res.alerts ?? [],
      ...(focusField ? { focusField } : {}),
    };
  }
  try {
    const appliedRes = await setFieldValues(pdf, changed);
    const outBuf = appliedRes.bytes.buffer.slice(
      appliedRes.bytes.byteOffset,
      appliedRes.bytes.byteOffset + appliedRes.bytes.byteLength,
    ) as ArrayBuffer;
    return {
      bytes: outBuf,
      ran: true,
      applied: appliedRes.applied,
      warnings: res.warnings,
      alerts: [...(res.alerts ?? []), ...(appliedRes.alerts ?? [])],
      ...(focusField ?? appliedRes.focusField ? { focusField: focusField ?? appliedRes.focusField } : {}),
    };
  } catch (e) {
    return {
      bytes: pdf,
      ran: true,
      applied: [],
      warnings: res.warnings,
      alerts: res.alerts ?? [],
      error: e instanceof Error ? e.message : String(e),
    };
  }
}
