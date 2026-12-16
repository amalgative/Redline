import { readFormValues } from "./formMerge";

export type FormResponseExportFormat = "csv" | "json" | "xfdf";

export interface CollectedDocForm {
  documentName: string;
  values: Record<string, string>;
}

export interface FormResponseCollection {
  fieldNames: string[];
  documents: CollectedDocForm[];
  skipped: { name: string; reason: string }[];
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

/** Extract and aggregate AcroForm responses across multiple filled PDFs cleanly. */
export async function collectFormResponses(
  docs: readonly { name: string; bytes: ArrayBuffer }[],
): Promise<FormResponseCollection> {
  const documents: CollectedDocForm[] = [];
  const skipped: { name: string; reason: string }[] = [];
  const fieldSet = new Set<string>();

  for (const doc of docs) {
    try {
      const entries = await readFormValues(doc.bytes.slice(0));
      const vals: Record<string, string> = {};
      for (const entry of entries) {
        fieldSet.add(entry.name);
        vals[entry.name] = entry.value;
      }
      documents.push({ documentName: doc.name, values: vals });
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
