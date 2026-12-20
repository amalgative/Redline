import { buildTablesXlsx } from "../export/exportXlsx";
import { parseFdf } from "./fdf";
import { readFormValues } from "./formMerge";

export type FormResponseExportFormat = "csv" | "json" | "xfdf" | "xlsx";

export interface CollectedDocForm {
  documentName: string;
  values: Record<string, string>;
}

export interface FormResponseCollection {
  fieldNames: string[];
  documents: CollectedDocForm[];
  skipped: { name: string; reason: string }[];
}

export interface FormResponseFieldStat {
  name: string;
  filledCount: number;
  emptyCount: number;
  completionPct: number;
  distinctCount: number;
  topValue: string;
  topValueCount: number;
}

export interface FormResponseSummary {
  documentCount: number;
  fieldCount: number;
  totalCells: number;
  filledCells: number;
  avgCompletionPct: number;
  fields: FormResponseFieldStat[];
}

function decodeXmlEntities(s: string): string {
  return s
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, "\"")
    .replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex) => String.fromCodePoint(parseInt(hex, 16) || 32))
    .replace(/&#(\d+);/g, (_m, dec) => String.fromCodePoint(parseInt(dec, 10) || 32))
    .replace(/&amp;/g, "&");
}

/**
 * Parse `<fields>` entries from an XFDF document into flat dot-path field values.
 * Handles nested `<field name="Group"><field name="Child"><value>…</value></field></field>`.
 */
export function parseXfdfFormFields(xml: string): Record<string, string> {
  const out: Record<string, string> = {};
  const fieldsBlockMatch = /<fields\b[^>]*>([\s\S]*?)<\/fields>/i.exec(xml);
  const src = fieldsBlockMatch ? fieldsBlockMatch[1]! : xml;

  const tokenRe = /<field\b([^>]*?)>|<\/field>|<value\b[^>]*>([\s\S]*?)<\/value>/gi;
  const stack: string[] = [];
  let m: RegExpExecArray | null;
  while ((m = tokenRe.exec(src)) !== null) {
    const tok = m[0];
    if (tok.startsWith("</field")) {
      stack.pop();
    } else if (tok.startsWith("<field")) {
      const nameAttr = /\bname="([^"]*)"/i.exec(m[1] ?? "")?.[1] ?? "";
      const selfClose = /\/\s*>$/.test(tok);
      if (!selfClose) {
        stack.push(decodeXmlEntities(nameAttr));
      }
    } else if (m[2] !== undefined && stack.length > 0) {
      const key = stack.filter(Boolean).join(".");
      const val = decodeXmlEntities(m[2]).trim();
      if (key) {
        out[key] = key in out && out[key] ? `${out[key]}, ${val}` : val;
      }
    }
  }
  return out;
}

/** Extract field values from a `.pdf`, `.xfdf`, or `.fdf` response file. */
export async function ingestFormResponseFile(
  name: string,
  bytes: ArrayBuffer,
): Promise<CollectedDocForm> {
  const ext = name.split(".").pop()?.trim().toLowerCase() ?? "";
  if (ext === "xfdf" || ext === "xml") {
    const text = new TextDecoder().decode(new Uint8Array(bytes));
    return { documentName: name, values: parseXfdfFormFields(text) };
  }
  if (ext === "fdf") {
    const text = new TextDecoder().decode(new Uint8Array(bytes));
    const entries = parseFdf(text);
    const vals: Record<string, string> = {};
    for (const e of entries) vals[e.name] = e.value;
    return { documentName: name, values: vals };
  }
  const entries = await readFormValues(bytes.slice(0));
  const vals: Record<string, string> = {};
  for (const entry of entries) {
    vals[entry.name] = entry.value;
  }
  return { documentName: name, values: vals };
}

function deFormula(value: string): string {
  return /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
}

function csvCell(value: string): string {
  const v = deFormula(value);
  return /[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
}

function xmlEscape(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

/** Extract and aggregate AcroForm responses across multiple filled PDFs, XFDF, or FDF files cleanly. */
export async function collectFormResponses(
  docs: readonly { name: string; bytes: ArrayBuffer }[],
): Promise<FormResponseCollection> {
  const documents: CollectedDocForm[] = [];
  const skipped: { name: string; reason: string }[] = [];
  const fieldSet = new Set<string>();

  for (const doc of docs) {
    try {
      const collected = await ingestFormResponseFile(doc.name, doc.bytes);
      for (const k of Object.keys(collected.values)) {
        fieldSet.add(k);
      }
      documents.push(collected);
    } catch (e) {
      skipped.push({
        name: doc.name,
        reason: e instanceof Error ? e.message : String(e),
      });
    }
  }

  return {
    fieldNames: [...fieldSet].sort((a, b) => a.localeCompare(b)),
    documents,
    skipped,
  };
}

/** Compute per-field and overall response completion statistics across a collected batch. */
export function summarizeFormResponses(collection: FormResponseCollection): FormResponseSummary {
  const docCount = collection.documents.length;
  const fieldCount = collection.fieldNames.length;
  let filledCells = 0;
  const fields: FormResponseFieldStat[] = collection.fieldNames.map((name) => {
    let filledCount = 0;
    const freq = new Map<string, number>();
    for (const doc of collection.documents) {
      const v = (doc.values[name] ?? "").trim();
      if (v !== "") {
        filledCount++;
        filledCells++;
        freq.set(v, (freq.get(v) ?? 0) + 1);
      }
    }
    let topValue = "";
    let topValueCount = 0;
    for (const [val, cnt] of freq) {
      if (cnt > topValueCount) {
        topValue = val;
        topValueCount = cnt;
      }
    }
    return {
      name,
      filledCount,
      emptyCount: Math.max(0, docCount - filledCount),
      completionPct: docCount > 0 ? Math.round((filledCount / docCount) * 100) : 0,
      distinctCount: freq.size,
      topValue,
      topValueCount,
    };
  });
  const totalCells = docCount * fieldCount;
  return {
    documentCount: docCount,
    fieldCount,
    totalCells,
    filledCells,
    avgCompletionPct: totalCells > 0 ? Math.round((filledCells / totalCells) * 100) : 0,
    fields,
  };
}

/** Build a two-sheet Excel `.xlsx` response tracker workbook (Responses + Summary). */
export function buildFormResponsesXlsx(collection: FormResponseCollection): Uint8Array {
  const summary = summarizeFormResponses(collection);
  const responseHeaders = ["Document", ...collection.fieldNames];
  const responseRows = collection.documents.map((doc) => [
    doc.documentName,
    ...collection.fieldNames.map((f) => doc.values[f] ?? ""),
  ]);
  const summaryHeaders = ["Field", "Filled", "Empty", "Completion %", "Distinct", "Top Value", "Top Count"];
  const summaryRows = summary.fields.map((s) => [
    s.name,
    s.filledCount,
    s.emptyCount,
    s.completionPct,
    s.distinctCount,
    s.topValue,
    s.topValueCount,
  ]);
  return buildTablesXlsx([
    { name: "Responses", headers: responseHeaders, rows: responseRows },
    { name: "Summary", headers: summaryHeaders, rows: summaryRows },
  ]);
}

/** Combine collected responses from multiple PDFs into one CSV table (`Document, Field1, Field2, ...`). */
export function formatFormResponsesCsv(collection: FormResponseCollection): string {
  const header = ["Document", ...collection.fieldNames].map(csvCell).join(",");
  const lines = [header];
  for (const doc of collection.documents) {
    const row = [
      csvCell(doc.documentName),
      ...collection.fieldNames.map((f) => csvCell(doc.values[f] ?? "")),
    ];
    lines.push(row.join(","));
  }
  return lines.join("\r\n");
}

/** Combine collected responses from multiple PDFs into JSON. */
export function formatFormResponsesJson(collection: FormResponseCollection): string {
  return JSON.stringify(
    {
      fieldNames: collection.fieldNames,
      documents: collection.documents.map((d) => ({
        document: d.documentName,
        fields: d.values,
      })),
      ...(collection.skipped.length ? { skipped: collection.skipped } : {}),
    },
    null,
    2,
  );
}

/** Combine collected responses into XFDF `<fields>` (grouped per document if multiple PDFs). */
export function formatFormResponsesXfdf(collection: FormResponseCollection): string {
  const out = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<xfdf xmlns="http://ns.adobe.com/xfdf/" xml:space="preserve">',
    "  <fields>",
  ];
  const single = collection.documents.length === 1;
  for (const doc of collection.documents) {
    if (!single) out.push(`    <field name="${xmlEscape(doc.documentName)}">`);
    const indent = single ? "    " : "      ";
    for (const f of collection.fieldNames) {
      if (!(f in doc.values)) continue;
      out.push(`${indent}<field name="${xmlEscape(f)}"><value>${xmlEscape(doc.values[f] ?? "")}</value></field>`);
    }
    if (!single) out.push("    </field>");
  }
  out.push("  </fields>", "</xfdf>");
  return out.join("\n");
}
