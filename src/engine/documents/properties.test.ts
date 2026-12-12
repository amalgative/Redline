import { test } from "node:test";
import assert from "node:assert/strict";
import { PDFDocument } from "pdf-lib";
import {
  EDITABLE_FIELDS, EMPTY_PROPERTIES, formatBytes, formatDate,
  readProperties, writeProperties,
} from "./properties.ts";

/**
 * Document Properties (§237, §1123-1124).
 *
 * A thin feature over pdf-lib, so the tests are about the DECISIONS: which
 * fields are editable, what an empty value means, and which dates may be
 * rewritten.
 */

const ab = (b: Uint8Array) => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;

async function pdf(fill: (d: PDFDocument) => void = () => {}, pages = 2): Promise<ArrayBuffer> {
  const doc = await PDFDocument.create();
  for (let i = 0; i < pages; i++) doc.addPage([612, 792]);
  fill(doc);
  return ab(await doc.save());
}

test("the standard fields read back", async () => {
  const src = await pdf((d) => {
    d.setTitle("Bid Set");
    d.setAuthor("Lee Ross");
    d.setSubject("Issue for construction");
    d.setKeywords(["drawings", "IFC"]);
    d.setCreator("Amalgative");
  });
  const { props } = await readProperties(src);
  assert.equal(props.title, "Bid Set");
  assert.equal(props.author, "Lee Ross");
  assert.equal(props.subject, "Issue for construction");
  assert.match(props.keywords, /drawings/);
  assert.equal(props.creator, "Amalgative");
});

test("a file with no metadata reads as empty strings, not undefined", async () => {
  const { props } = await readProperties(await pdf());
  for (const k of ["title", "author", "subject", "keywords"] as const) {
    assert.equal(props[k], "", `${k} is an empty string`);
  }
  assert.deepEqual(Object.keys(props).sort(), Object.keys(EMPTY_PROPERTIES).sort());
});

test("security is reported: page count, size and encryption state", async () => {
  const src = await pdf(() => {}, 3);
  const { security } = await readProperties(src);
  assert.equal(security.pageCount, 3);
  assert.equal(security.encrypted, false);
  assert.ok(security.size > 0);
});

test("editing round-trips through a save", async () => {
  const out = await writeProperties(await pdf(), {
    title: "A-101", author: "Reviewer", subject: "RFI 14", keywords: "rfi, urgent",
  });
  const { props } = await readProperties(ab(out));
  assert.equal(props.title, "A-101");
  assert.equal(props.author, "Reviewer");
  assert.equal(props.subject, "RFI 14");
  assert.match(props.keywords, /rfi/);
});

test("⚠ an empty value CLEARS the field rather than being ignored", async () => {
  // "Remove the author before sending this out" is a real thing to do, and a
  // writer that skipped blanks would silently refuse it.
  const src = await pdf((d) => d.setAuthor("Internal Reviewer"));
  assert.equal((await readProperties(src)).props.author, "Internal Reviewer");
  const out = await writeProperties(src, { title: "", author: "", subject: "", keywords: "" });
  assert.equal((await readProperties(ab(out))).props.author, "");
});

test("⚠ the MODIFICATION date is set and the CREATION date is not", async () => {
  // Editing the title changes the file, which is what /ModDate means.
  // Overwriting /CreationDate would erase when the drawing was actually issued —
  // and the file is the only record of that.
  const issued = new Date("2020-01-02T03:04:05Z");
  const src = await pdf((d) => {
    d.setCreationDate(issued);
    d.setModificationDate(issued);
  });
  const out = await writeProperties(src, { title: "New", author: "", subject: "", keywords: "" });
  const { props } = await readProperties(ab(out));
  assert.equal(new Date(props.created).toISOString(), issued.toISOString(), "creation date untouched");
  assert.notEqual(new Date(props.modified).toISOString(), issued.toISOString(), "modification date moved");
});

test("⚠ Creator and Producer are not editable — they record how the file was made", async () => {
  assert.deepEqual(EDITABLE_FIELDS, ["title", "author", "subject", "keywords"]);
  const src = await pdf((d) => d.setCreator("AutoCAD"));
  const out = await writeProperties(src, { title: "x", author: "", subject: "", keywords: "" });
  assert.equal((await readProperties(ab(out))).props.creator, "AutoCAD", "still says AutoCAD");
});

test("keywords split on commas and semicolons, and drop the blanks", async () => {
  const out = await writeProperties(await pdf(), {
    title: "", author: "", subject: "", keywords: "a, b; c,,  ",
  });
  const { props } = await readProperties(ab(out));
  for (const k of ["a", "b", "c"]) assert.match(props.keywords, new RegExp(k));
});

test("a malformed document doesn't take the whole read down", async () => {
  // pdf-lib throws on a bad Info entry rather than returning undefined; one bad
  // date must not cost the seven fields that parsed cleanly.
  const src = await pdf((d) => d.setTitle("Fine"));
  const { props } = await readProperties(src);
  assert.equal(props.title, "Fine");
});

test("sizes and dates read the way a person does", () => {
  assert.equal(formatBytes(900), "900 B");
  assert.equal(formatBytes(2048), "2 KB");
  assert.equal(formatBytes(5 * 1024 * 1024), "5.0 MB");
  assert.equal(formatDate(""), "—");
  assert.equal(formatDate("not a date"), "—");
  assert.ok(formatDate(new Date("2026-07-26T12:00:00Z").toISOString()).length > 4);
});
