import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFRawStream, PDFString, StandardFonts } from "pdf-lib";
import { convertToPdfA, convertToPdfA3b } from "./convertPdfA.ts";
import type { PdfaFontSource } from "./pdfaFonts.ts";

/** `spec.md` §58.1 — the conversion's three outcomes, and what a converted file carries. */

const font = (name: string) =>
  new Uint8Array(readFileSync(fileURLToPath(new URL(`../../../node_modules/pdfjs-dist/standard_fonts/${name}`, import.meta.url))));
const LIB = font("LiberationSans-Regular.ttf");
const LIB_B = font("LiberationSans-Bold.ttf");
const NOW = Date.UTC(2026, 8, 17, 12, 0, 0);
const OPTS = { producer: "Amalgative Redline test", nowMs: NOW };
const installed: PdfaFontSource = { exact: async (n) => ({ bytes: n.bold ? LIB_B : LIB, index: 0 }), lookalikes: () => [], face: async () => null };
const absent: PdfaFontSource = {
  exact: async () => null,
  lookalikes: () => ["Liberation Sans"],
  face: async (_f, b) => ({ bytes: b ? LIB_B : LIB, index: 0 }),
};

async function twoDictHelvetica(extra?: (d: PDFDocument) => void | Promise<void>) {
  const d = await PDFDocument.create();
  d.setTitle("Level 2 — Plan");
  const h = await d.embedFont(StandardFonts.Helvetica);
  d.addPage().drawText("One", { font: h, x: 40, y: 700, size: 12 });
  const other = await PDFDocument.create();
  other.addPage().drawText("Two", { font: await other.embedFont(StandardFonts.Helvetica), x: 40, y: 700, size: 12 });
  d.addPage((await d.copyPages(other, [0]))[0]);
  await extra?.(d);
  return d.save();
}

test("⚠⚠ a converted file carries XMP saying PDF/A-3b, an info dictionary that AGREES, an ID and an output intent", async () => {
  const out = await convertToPdfA3b(await twoDictHelvetica(), { ...OPTS, fonts: installed });
  assert.equal(out.status, "converted");
  if (out.status !== "converted") return;
  const doc = await PDFDocument.load(out.bytes, { updateMetadata: false });
  const meta = doc.context.lookup(doc.catalog.get(PDFName.of("Metadata"))) as PDFRawStream;
  assert.ok(meta instanceof PDFRawStream, "the catalog has a metadata stream");
  assert.ok(!meta.dict.has(PDFName.of("Filter")), "⚠ the XMP stream is not compressed (6.6.2.1)");
  const xmp = new TextDecoder().decode(meta.getContents());
  assert.match(xmp, /<pdfaid:part>3<\/pdfaid:part>/);
  assert.match(xmp, /<pdfaid:conformance>B<\/pdfaid:conformance>/);
  assert.match(xmp, /<rdf:li xml:lang="x-default">Level 2 — Plan<\/rdf:li>/, "the title, in both places");
  assert.match(xmp, /<xmp:ModifyDate>2026-09-17T12:00:00\+00:00<\/xmp:ModifyDate>/);
  const info = doc.context.lookup(doc.context.trailerInfo.Info, PDFDict);
  assert.equal((info.lookup(PDFName.of("ModDate")) as PDFString).asString(), "D:20260917120000+00'00'", "the same instant as the XMP");
  assert.equal((info.lookup(PDFName.of("Producer")) as PDFHexString).decodeText(), "Amalgative Redline test");
  const id = doc.context.trailerInfo.ID;
  assert.ok(id instanceof PDFArray && id.size() === 2, "a two-part file identifier");
  const intent = doc.catalog.lookup(PDFName.of("OutputIntents"), PDFArray).lookup(0, PDFDict);
  assert.equal(intent.get(PDFName.of("S"))?.toString(), "/GTS_PDFA1");
  assert.equal(out.report.outputIntent, "added");
});

test("⚠⚠ a font not installed is a QUESTION, asked ONCE per font however many dictionaries use it", async () => {
  const q = await convertToPdfA3b(await twoDictHelvetica(), { ...OPTS, fonts: absent });
  assert.equal(q.status, "question");
  if (q.status !== "question") return;
  assert.deepEqual(q.fonts.map((f) => [f.use.name, f.use.pages, f.lookalikes]), [["Helvetica", [1, 2], ["Liberation Sans"]]]);
  const yes = await convertToPdfA3b(await twoDictHelvetica(), { ...OPTS, fonts: absent, approved: { Helvetica: "Liberation Sans" } });
  assert.equal(yes.status, "converted");
  if (yes.status === "converted") assert.deepEqual(yes.report.fonts.map((f) => f.kind === "embedded" && [f.from, f.family]), [["lookalike", "Liberation Sans"], ["lookalike", "Liberation Sans"]]);
  const no = await convertToPdfA3b(await twoDictHelvetica(), { ...OPTS, fonts: absent, approved: { Helvetica: null } });
  assert.equal(no.status, "refused");
  if (no.status === "refused") assert.deepEqual(no.fonts.map((f) => [f.kind, f.use.pages]), [["declined", [1, 2]]]);
});

test("⚠ refused, never stripped: an encrypted document, and document JavaScript", async () => {
  const js = await convertToPdfA3b(
    await twoDictHelvetica((d) => {
      d.catalog.set(PDFName.of("OpenAction"), d.context.obj({ S: "JavaScript", JS: PDFString.of("app.alert(1)") }));
    }),
    { ...OPTS, fonts: installed },
  );
  assert.deepEqual(js.status === "refused" && js.document, ["javascript"]);
  const plain = await twoDictHelvetica();
  const doc = await PDFDocument.load(plain);
  doc.context.trailerInfo.Encrypt = doc.context.obj({ Filter: "Standard" });
  const enc = await convertToPdfA3b(await doc.save(), { ...OPTS, fonts: installed });
  assert.deepEqual(enc.status === "refused" && enc.document, ["encrypted"]);
});

test("⚠⚠ Redline's own markup payload is kept, related as Data, with the PDF/A-3 keys and listed in /AF", async () => {
  const bytes = await twoDictHelvetica(async (d) => {
    await d.attach(new TextEncoder().encode("{}"), "amalgative-markups.json", { mimeType: "application/json" });
    await d.attach(new TextEncoder().encode("hello"), "notes.txt", {});
  });
  const out = await convertToPdfA3b(bytes, { ...OPTS, fonts: installed });
  assert.equal(out.status, "converted");
  if (out.status !== "converted") return;
  assert.deepEqual(out.report.attachments, [
    { name: "amalgative-markups.json", relationship: "Data" },
    { name: "notes.txt", relationship: "Unspecified" },
  ]);
  const doc = await PDFDocument.load(out.bytes, { updateMetadata: false });
  const af = doc.catalog.lookup(PDFName.of("AF"), PDFArray);
  assert.equal(af.size(), 2);
  for (let i = 0; i < af.size(); i++) {
    const spec = af.lookup(i, PDFDict);
    assert.ok(spec.has(PDFName.of("UF")) && spec.has(PDFName.of("F")) && spec.has(PDFName.of("AFRelationship")));
    const stream = doc.context.lookup(spec.lookup(PDFName.of("EF"), PDFDict).get(PDFName.of("F"))) as PDFRawStream;
    assert.ok(stream.dict.has(PDFName.of("Subtype")), "a MIME type");
    assert.ok(stream.dict.lookup(PDFName.of("Params"), PDFDict).has(PDFName.of("ModDate")));
  }
});

test("PDF/A-2b emits pdfaid:part=2 and strips non-PDF/A embedded attachments", async () => {
  const bytes = await twoDictHelvetica(async (d) => {
    await d.attach(new TextEncoder().encode("{}"), "amalgative-markups.json", { mimeType: "application/json" });
    await d.attach(new TextEncoder().encode("hello"), "notes.txt", {});
  });
  const out = await convertToPdfA(bytes, { ...OPTS, standard: "PDF/A-2b", fonts: installed });
  assert.equal(out.status, "converted");
  if (out.status !== "converted") return;
  assert.equal(out.report.standard, "PDF/A-2b");
  assert.equal(out.report.attachments.length, 0);
  assert.equal(out.report.attachmentsStripped, 2);

  const doc = await PDFDocument.load(out.bytes, { updateMetadata: false });
  const meta = doc.context.lookup(doc.catalog.get(PDFName.of("Metadata"))) as PDFRawStream;
  const xmp = new TextDecoder().decode(meta.getContents());
  assert.match(xmp, /<pdfaid:part>2<\/pdfaid:part>/);
  assert.match(xmp, /<pdfaid:conformance>B<\/pdfaid:conformance>/);
  assert.equal(doc.catalog.has(PDFName.of("AF")), false);
  const names = doc.catalog.lookupMaybe(PDFName.of("Names"), PDFDict);
  assert.equal(names?.has(PDFName.of("EmbeddedFiles")) ?? false, false);
});
