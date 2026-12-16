import type { FormField } from "./forms";

/**
 * §603 **Export Data** — *"Exports form data to an FDF, CSV or XML file."*
 *
 * ## ⚠⚠ There is no CSV IMPORT, and that is the spec, not an omission
 *
 * §601 Import Data reads *"an existing **FDF** file"* — CSV and XML appear only
 * on the export side. So these two formats are **reports**, not a round trip,
 * and nothing in this app will ever read them back. That single fact decides
 * two things below that would otherwise be arguable: the page number is written
 * **1-based** for a human, and spreadsheet formula injection is **neutralised**
 * even though doing so changes the bytes. Neither would be safe in a format we
 * had to re-import.
 *
 * ⚠ FDF is deferred to the slice that also builds §601's import — a format
 * written but never read is exactly the half-feature this tier keeps paying
 * for, and FDF is the one of the three that has a reader waiting for it.
 */

/** The formats §603 names that this module writes. */
export const FORM_EXPORT_FORMATS = ["csv", "xml"] as const;
export type FormExportFormat = (typeof FORM_EXPORT_FORMATS)[number];

/**
 * One row of exported data.
 *
 * ⚠⚠ **Keyed by NAME, not by widget.** `FormField` is one WIDGET; a radio group
 * is several widgets sharing one `/T`, and the group has ONE value. Exporting
 * per widget would repeat that value four times and read as four fields — the
 * data is the field's, not the box's.
 */
export interface FormDataRow {
  name: string;
  type: string;
  /** ⚠ 1-based. See the header: nothing re-imports this, and a human reading a
   *  spreadsheet counts from 1. */
  page: number;
  value: string;
}

/**
 * Collapse widgets to logical fields, in a stable order.
 *
 * ⚠ First occurrence wins for the page, so a radio group reports the page its
 * FIRST widget is on rather than its last — the reader is looking for where the
 * question starts. ⚠ Sorted by page then name so two exports of one document
 * are byte-identical; annotation order is pdf.js's, not the document's.
 */
export function formDataRows(fields: readonly FormField[]): FormDataRow[] {
  const byName = new Map<string, FormDataRow>();
  for (const f of fields) {
    const seen = byName.get(f.name);
    if (seen) {
      // ⚠ A widget with a value wins over one without: an unchecked radio button
      // carries "" while its checked sibling carries the answer.
      if (!seen.value && f.value) seen.value = f.value;
      continue;
    }
    byName.set(f.name, { name: f.name, type: f.type, page: f.page + 1, value: f.value });
  }
  return [...byName.values()].sort((a, b) => a.page - b.page || a.name.localeCompare(b.name));
}

/**
 * ⚠⚠ **Neutralise a leading `=`, `+`, `-`, `@`, TAB or CR.**
 *
 * A spreadsheet treats a cell starting with one of those as a FORMULA, so a
 * field containing `=cmd|'/c calc'!A1` becomes executable content the moment
 * someone opens the export — the classic CSV-injection path, and form fields
 * are attacker-supplied text in exactly the documents this app is for.
 *
 * ⚠ A leading apostrophe is the standard neutraliser and it CHANGES the value.
 * That is acceptable here only because §601 imports FDF, so nothing re-reads
 * this file — see the module header. In a round-trip format this would be a
 * corruption bug.
 */
function deFormula(value: string): string {
  return /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
}

/**
 * RFC 4180 quoting.
 *
 * ⚠ Quoted when the value contains a comma, a double quote, CR or LF — and the
 * internal quotes are DOUBLED, not backslash-escaped, which is the difference
 * between a spreadsheet reading one field and reading three.
 */
function csvCell(value: string): string {
  const v = deFormula(value);
  return /[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
}

/**
 * §603 — the form's data as CSV.
 *
 * ⚠ CRLF line endings, per RFC 4180. Excel accepts LF, but the spec of the
 * format says CRLF and this file is only ever read by other people's tools.
 */
export function formCsv(fields: readonly FormField[]): string {
  const rows = formDataRows(fields);
  const out = ["Name,Type,Page,Value"];
  for (const r of rows) {
    out.push([csvCell(r.name), csvCell(r.type), String(r.page), csvCell(r.value)].join(","));
  }
  return out.join("\r\n");
}

/**
 * XML escaping for text and attribute content.
 *
 * ⚠ `&` FIRST, or every entity this function writes gets its own ampersand
 * escaped a second time and `&lt;` becomes `&amp;lt;`.
 */
function xmlEscape(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

/**
 * §603 — the form's data as XML.
 *
 * ⚠ The VALUE is element text rather than an attribute: values carry newlines
 * (a multi-line text field is ordinary) and an attribute holding a raw newline
 * is legal but is normalised to a space by conforming parsers, which silently
 * loses the formatting a reviewer typed.
 */
export function formXml(fields: readonly FormField[]): string {
  const rows = formDataRows(fields);
  const out = ['<?xml version="1.0" encoding="UTF-8"?>', "<fields>"];
  for (const r of rows) {
    out.push(
      `  <field name="${xmlEscape(r.name)}" type="${xmlEscape(r.type)}" page="${r.page}">` +
        `${xmlEscape(r.value)}</field>`,
    );
  }
  out.push("</fields>");
  return out.join("\n");
}

/** Export logical form fields as standard Adobe XFDF (`<xfdf><fields>…</fields></xfdf>`). */
export function formXfdf(fields: readonly FormField[], documentName?: string): string {
  const rows = formDataRows(fields);
  const out = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<xfdf xmlns="http://ns.adobe.com/xfdf/" xml:space="preserve">',
    ...(documentName ? [`  <f href="${xmlEscape(documentName)}"/>`] : []),
    "  <fields>",
  ];
  for (const r of rows) {
    out.push(`    <field name="${xmlEscape(r.name)}"><value>${xmlEscape(r.value)}</value></field>`);
  }
  out.push("  </fields>", "</xfdf>");
  return out.join("\n");
}

/** Export logical form fields as structured JSON. */
export function formJson(fields: readonly FormField[]): string {
  const rows = formDataRows(fields);
  return JSON.stringify(
    {
      fields: Object.fromEntries(rows.map((r) => [r.name, r.value])),
      rows,
    },
    null,
    2,
  );
}

/** The bytes and filename extension for a format. */
export function formExportText(fields: readonly FormField[], format: FormExportFormat): string {
  return format === "csv" ? formCsv(fields) : formXml(fields);
}

export const FORM_EXPORT_MIME: Record<FormExportFormat, string> = {
  csv: "text/csv",
  xml: "application/xml",
};
