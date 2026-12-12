import { test } from "node:test";
import assert from "node:assert/strict";
import {
  FORM_EXPORT_FORMATS,
  formCsv,
  formDataRows,
  formExportText,
  formXml,
} from "./formExport.ts";
import type { FormField } from "./forms.ts";

/**
 * §603 Export Data — CSV and XML.
 *
 * ⚠⚠ The tests that earn this file are the ones about text a user TYPED: a
 * value with a comma, a quote, a newline, or a leading `=`. Every one of those
 * produces a file that opens without complaint and says something different
 * from what the form holds, which is the failure mode a report format has.
 */

const f = (over: Partial<FormField> = {}): FormField => ({
  id: "a", name: "Field", type: "text", page: 0,
  x: 0, y: 0, width: 10, height: 10,
  value: "", readOnly: false, required: false, hidden: false,
  ...over,
} as FormField);

/* ── widgets collapse to fields ──────────────────────────────────────────── */

test("⚠⚠ a radio group's widgets are ONE row, not four", () => {
  // They share one `/T` and hold one answer. Per-widget export repeats the
  // value and reads as four separate questions.
  const rows = formDataRows([
    f({ id: "1", name: "Approval", type: "radio", value: "" }),
    f({ id: "2", name: "Approval", type: "radio", value: "Yes" }),
    f({ id: "3", name: "Approval", type: "radio", value: "" }),
  ]);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].name, "Approval");
});

test("⚠⚠ the widget carrying the VALUE wins over its empty siblings", () => {
  // The unchecked buttons carry ""; taking the first widget blindly would
  // export an empty answer for a question that was answered.
  const rows = formDataRows([
    f({ id: "1", name: "Approval", value: "" }),
    f({ id: "2", name: "Approval", value: "Yes" }),
  ]);
  assert.equal(rows[0].value, "Yes");
});

test("⚠ the page reported is where the group STARTS", () => {
  const rows = formDataRows([
    f({ id: "1", name: "Sig", page: 2 }),
    f({ id: "2", name: "Sig", page: 5 }),
  ]);
  assert.equal(rows[0].page, 3, "1-based, and the first widget's page");
});

test("⚠ rows are ordered by page then name, so two exports are identical", () => {
  // pdf.js hands back annotation order, which is not the document's; an export
  // that reshuffled between runs is undiffable.
  const rows = formDataRows([
    f({ id: "1", name: "Zeta", page: 1 }),
    f({ id: "2", name: "Alpha", page: 1 }),
    f({ id: "3", name: "Mid", page: 0 }),
  ]);
  assert.deepEqual(rows.map((r) => r.name), ["Mid", "Alpha", "Zeta"]);
});

test("⚠ pages are 1-BASED — nothing re-imports this and a reader counts from 1", () => {
  assert.equal(formDataRows([f({ page: 0 })])[0].page, 1);
});

/* ── ⚠⚠ CSV: text a user typed ───────────────────────────────────────────── */

test("§603 the CSV carries a header and one row per field", () => {
  const csv = formCsv([f({ name: "Name", value: "Ada" })]);
  assert.equal(csv.split("\r\n")[0], "Name,Type,Page,Value");
  assert.equal(csv.split("\r\n")[1], "Name,text,1,Ada");
});

test("⚠⚠ a value containing a COMMA is quoted, or it becomes two columns", () => {
  const csv = formCsv([f({ name: "Addr", value: "12 High St, Leeds" })]);
  assert.ok(csv.includes('"12 High St, Leeds"'), csv);
  // And the row still has exactly 4 fields when parsed naively-but-correctly.
  assert.equal(csv.split("\r\n")[1].split(/,(?=(?:[^"]*"[^"]*")*[^"]*$)/).length, 4);
});

test("⚠⚠ an internal QUOTE is doubled, not backslash-escaped", () => {
  // Backslash escaping is the C habit and it is wrong for CSV: a spreadsheet
  // reads the field as ending at the quote and the row splits.
  const csv = formCsv([f({ value: 'He said "no"' })]);
  assert.ok(csv.includes('"He said ""no"""'), csv);
  assert.ok(!csv.includes("\\"), "a backslash escaped it instead");
});

test("⚠⚠ a NEWLINE inside a value is quoted, keeping the row intact", () => {
  // A multi-line comment field is ordinary; unquoted it silently becomes two
  // rows and every column after it shifts.
  const csv = formCsv([f({ name: "Notes", value: "line one\nline two" })]);
  assert.ok(csv.includes('"line one\nline two"'), csv);
  assert.equal(csv.split("\r\n").length, 2, "still a header and ONE row");
});

test("⚠ CRLF line endings, per RFC 4180", () => {
  const csv = formCsv([f(), f({ name: "B" })]);
  assert.ok(csv.includes("\r\n"));
});

/* ── ⚠⚠ CSV formula injection ────────────────────────────────────────────── */

test("⚠⚠ a value starting = + - @ is NEUTRALISED before a spreadsheet runs it", () => {
  /**
   * Form fields are attacker-supplied text. `=cmd|'/c calc'!A1` in a cell is
   * executable the moment someone opens the export.
   *
   * ⚠ This CHANGES the value, which is only acceptable because §601 imports
   * FDF — nothing re-reads this file. In a round-trip format it would be a
   * corruption bug.
   */
  for (const bad of ["=1+1", "+1", "-1", "@SUM(A1)", "=cmd|'/c calc'!A1"]) {
    const csv = formCsv([f({ value: bad })]);
    const cell = csv.split("\r\n")[1];
    assert.ok(cell.includes(`'${bad}`) || cell.includes(`"'${bad}`), `${bad} was not neutralised: ${cell}`);
  }
});

test("⚠ an ordinary value is NOT prefixed — the guard is not blanket", () => {
  // Otherwise every cell would gain an apostrophe and the "neutralised" test
  // above would pass on a function that mangles everything.
  const csv = formCsv([f({ value: "Ada Lovelace" })]);
  assert.ok(csv.includes(",Ada Lovelace"), csv);
  assert.ok(!csv.includes("'Ada"), csv);
});

test("⚠ a formula-leading FIELD NAME is neutralised too", () => {
  // The name column is just as attacker-supplied as the value.
  const csv = formCsv([f({ name: "=EVIL()" })]);
  assert.ok(csv.includes("'=EVIL()"), csv);
});

/* ── XML ─────────────────────────────────────────────────────────────────── */

test("§603 the XML lists each field with its name, type and page", () => {
  const xml = formXml([f({ name: "Name", type: "text", value: "Ada", page: 0 })]);
  assert.ok(xml.includes('<field name="Name" type="text" page="1">Ada</field>'), xml);
  assert.ok(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>'));
});

test("⚠⚠ & is escaped FIRST, or every other entity gains a second ampersand", () => {
  const xml = formXml([f({ value: "Tom & <Jerry>" })]);
  assert.ok(xml.includes("Tom &amp; &lt;Jerry&gt;"), xml);
  assert.ok(!xml.includes("&amp;lt;"), `double-escaped: ${xml}`);
});

test("⚠ quotes and apostrophes in a NAME are escaped, since it is an attribute", () => {
  const xml = formXml([f({ name: `He said "no" it's fine` })]);
  assert.ok(xml.includes("&quot;no&quot;"), xml);
  assert.ok(xml.includes("&apos;"), xml);
});

test("⚠⚠ the VALUE is element text, so a newline survives", () => {
  // An attribute holding a raw newline is legal and is normalised to a space by
  // conforming parsers — the reviewer's line breaks would vanish.
  const xml = formXml([f({ value: "line one\nline two" })]);
  assert.ok(xml.includes("line one\nline two"), xml);
});

/* ── the dispatcher ──────────────────────────────────────────────────────── */

test("⚠ both formats §603 names are offered, and CSV is NOT one of the importers", () => {
  assert.deepEqual([...FORM_EXPORT_FORMATS], ["csv", "xml"]);
  assert.equal(formExportText([f()], "csv"), formCsv([f()]));
  assert.equal(formExportText([f()], "xml"), formXml([f()]));
});

test("⚠ an empty form exports a header and nothing else, not an error", () => {
  // A blank form is an ordinary document, and an exporter that threw on one
  // would fail on exactly the file a user is about to fill in.
  assert.equal(formCsv([]), "Name,Type,Page,Value");
  assert.ok(formXml([]).includes("<fields>"));
});
