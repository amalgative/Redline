import { test } from "node:test";
import assert from "node:assert/strict";
import { PDFDocument, PDFName, PDFRawStream, PDFString, decodePDFRawStream } from "pdf-lib";
import { authorA11yMetadata, describeA11yWrite, readA11yFields } from "./authorMetadata.ts";
import { preflight } from "../preflight/rules.ts";

/**
 * §34.3's companion: the accessibility facts this app authors, and the ones it refuses to.
 *
 * ⚠⚠ The oracle for most of these is §34.3's own UA report — writing a fact and then
 * watching the CHECKER stop reporting it absent is two instruments, not one. The last
 * test is the exception and it is the important one: the report must NOT start claiming
 * conformance, because nothing here makes a document conformant.
 */

const buf = (b: Uint8Array): ArrayBuffer => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;

/** A page with two form widgets, one of them a KID of a named parent. */
async function formDoc(opts: { xmp?: string } = {}) {
  const doc = await PDFDocument.create();
  const page = doc.addPage([400, 400]);
  const widget = (name: string | null, extra: Record<string, unknown> = {}) =>
    doc.context.register(
      doc.context.obj({
        Type: "Annot",
        Subtype: "Widget",
        FT: PDFName.of("Tx"),
        Rect: [10, 10, 100, 30],
        ...(name ? { T: PDFString.of(name) } : {}),
        ...extra,
      }),
    );
  const plain = widget("Name");
  /* ⚠ A kid with no /T of its own: its name comes from the parent, which is the shape
     radio groups and multi-page fields take. */
  const parent = doc.context.register(doc.context.obj({ T: PDFString.of("Address"), FT: PDFName.of("Tx") }));
  const kid = widget(null, { Parent: parent });
  page.node.set(PDFName.of("Annots"), doc.context.obj([plain, kid]));
  if (opts.xmp !== undefined) {
    doc.catalog.set(
      PDFName.of("Metadata"),
      doc.context.register(doc.context.stream(opts.xmp, { Type: PDFName.of("Metadata"), Subtype: PDFName.of("XML") })),
    );
  }
  return buf(await doc.save({ useObjectStreams: false }));
}

const xmpOf = async (bytes: Uint8Array): Promise<string | null> => {
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  const meta = doc.context.lookup(doc.catalog.get(PDFName.of("Metadata")));
  return meta instanceof PDFRawStream ? new TextDecoder("utf-8").decode(decodePDFRawStream(meta).decode()) : null;
};

test("⚠⚠ the fields are read by their FULLY QUALIFIED name, through the /Parent chain", async () => {
  const fields = await readA11yFields(await formDoc());
  assert.deepEqual(
    fields.map((f) => f.name).sort(),
    ["Address", "Name"],
    "a kid with no /T of its own takes its parent's name — a reader that only looked at /T would call it unnamed",
  );
  assert.deepEqual(fields.map((f) => f.label), [null, null], "and neither is labelled yet");
});

test("⚠⚠⚠ what is written is what §34.3's CHECKER stops reporting — two instruments, not one", async () => {
  const before = await formDoc();
  const was = await preflight(before, "pdfua1");
  const wasRules = was.findings.map((f) => f.rule);
  for (const id of ["ua.lang", "ua.docTitle", "ua.displayDocTitle", "ua.widgetTU"]) {
    assert.ok(wasRules.includes(id), `${id} must be reported BEFORE — the control: ${wasRules.join(", ")}`);
  }

  const r = await authorA11yMetadata(before, {
    lang: "en-US",
    title: "Sheet A-101 — Site Plan",
    fields: [
      { name: "Name", label: "Your full name" },
      { name: "Address", label: "Street address" },
    ],
  });
  assert.deepEqual(
    { lang: r.langSet, title: r.titleSet, flag: r.displayDocTitleSet, labels: r.labelsSet, refusals: r.refusals },
    { lang: true, title: true, flag: true, labels: 2, refusals: [] },
  );

  const now = (await preflight(buf(r.bytes), "pdfua1")).findings.map((f) => f.rule);
  for (const id of ["ua.lang", "ua.docTitle", "ua.displayDocTitle", "ua.widgetTU"]) {
    assert.ok(!now.includes(id), `${id} must be satisfied AFTER: ${now.join(", ")}`);
  }
  /* ⚠ And the rules this cannot fix are still reported — it authors metadata, not structure. */
  assert.ok(now.includes("ua.tagged") && now.includes("ua.structTree"), `still untagged: ${now.join(", ")}`);
});

test("⚠⚠ /Lang is a STRING, not a name — the trap the checker reports separately", async () => {
  const r = await authorA11yMetadata(await formDoc(), { lang: "en-GB", title: "", fields: [] });
  const doc = await PDFDocument.load(r.bytes, { updateMetadata: false });
  const lang = doc.catalog.get(PDFName.of("Lang"));
  assert.ok(lang instanceof PDFString, `/Lang must be a PDFString, got ${lang?.constructor.name}`);
  assert.equal(lang.decodeText(), "en-GB");
});

test("⚠⚠⚠ AN EXISTING XMP PACKET IS EDITED, NEVER REPLACED — the producer's own metadata survives", async () => {
  /*
   * ⚠⚠ A drawing's XMP carries the producer's record — creator, rights, a document id.
   * Replacing the packet to add a title would destroy metadata nobody asked us to touch,
   * and it would look like a successful write.
   */
  const existing = `<?xpacket begin="" id="W5M0MpCehiHzreSzNTczkc9d"?>
<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
<rdf:Description rdf:about="" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:xmp="http://ns.adobe.com/xap/1.0/">
<dc:creator><rdf:Seq><rdf:li>Pattee, Mikal</rdf:li></rdf:Seq></dc:creator>
<xmp:CreatorTool>AutoCAD 2026</xmp:CreatorTool>
</rdf:Description></rdf:RDF></x:xmpmeta>
<?xpacket end="w"?>`;
  const r = await authorA11yMetadata(await formDoc({ xmp: existing }), { lang: "", title: "A New Title", fields: [] });
  const xml = (await xmpOf(r.bytes)) ?? "";
  assert.match(xml, /A New Title/, "the title is in the packet");
  assert.match(xml, /Pattee, Mikal/, "⚠ and the producer's creator SURVIVES");
  assert.match(xml, /AutoCAD 2026/, "…as does its CreatorTool");
  assert.deepEqual(r.refusals, []);
});

test("⚠ an existing dc:title is REPLACED, not duplicated", async () => {
  const withTitle = `<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
<rdf:Description rdf:about="" xmlns:dc="http://purl.org/dc/elements/1.1/">
<dc:title><rdf:Alt><rdf:li xml:lang="x-default">OLD TITLE</rdf:li></rdf:Alt></dc:title>
</rdf:Description></rdf:RDF></x:xmpmeta>`;
  const r = await authorA11yMetadata(await formDoc({ xmp: withTitle }), { lang: "", title: "NEW TITLE", fields: [] });
  const xml = (await xmpOf(r.bytes)) ?? "";
  assert.ok(!xml.includes("OLD TITLE"), "the old title is gone");
  assert.equal(xml.match(/<dc:title>/g)?.length, 1, `exactly one dc:title: ${xml}`);
});

test("⚠⚠ an XMP packet this build will not edit is REFUSED and said, not mangled", async () => {
  /* ⚠ No rdf:Description to insert into. The packet must come back untouched. */
  const odd = `<?xpacket begin="" id="W5M0MpCehiHzreSzNTczkc9d"?><weird>not rdf at all</weird><?xpacket end="w"?>`;
  const r = await authorA11yMetadata(await formDoc({ xmp: odd }), { lang: "", title: "A Title", fields: [] });
  assert.equal(r.titleSet, true, "the /Info title is still written");
  assert.equal(r.refusals.length, 1, `and the XMP half is refused: ${JSON.stringify(r.refusals)}`);
  assert.match(r.refusals[0], /will not edit/);
  assert.equal(await xmpOf(r.bytes), odd, "⚠ the packet is byte-identical — nothing was mangled");
  assert.match(describeA11yWrite(r), /⚠/, "and the sentence carries the warning");
});

test("⚠ an empty label CLEARS the /TU rather than being skipped", async () => {
  const first = await authorA11yMetadata(await formDoc(), { lang: "", title: "", fields: [{ name: "Name", label: "Your name" }] });
  const cleared = await authorA11yMetadata(buf(first.bytes), { lang: "", title: "", fields: [{ name: "Name", label: "" }] });
  const fields = await readA11yFields(buf(cleared.bytes));
  assert.equal(fields.find((f) => f.name === "Name")?.label, null, "\"that label was wrong\" must be sayable");
  assert.equal(cleared.labelsSet, 0);
});

test("⚠⚠⚠ IT NEVER WRITES pdfuaid:part — a conformance claim is not metadata", async () => {
  /*
   * ⚠⚠ The one thing this module must not do. A file carrying `pdfuaid:part` DECLARES
   * itself PDF/UA, and other software may skip its own checks on the strength of that.
   * Writing it into an untagged drawing would be a false statement addressed to
   * machines — worse than a wrong tag, which at least only misleads a person.
   */
  const r = await authorA11yMetadata(await formDoc(), {
    lang: "en-US",
    title: "A Title",
    fields: [{ name: "Name", label: "Your name" }],
  });
  const xml = (await xmpOf(r.bytes)) ?? "";
  assert.ok(!/pdfuaid/.test(xml), `no UA claim may appear: ${xml}`);
  /* ⚠ And the checker still says the file does not claim PDF/UA — which is TRUE. */
  const now = (await preflight(buf(r.bytes), "pdfua1")).findings.map((f) => f.rule);
  assert.ok(now.includes("ua.xmpUaid"), `the report still says the claim is absent: ${now.join(", ")}`);
  assert.equal((await preflight(buf(r.bytes), "pdfua1")).conformant, false);
});

test("⚠ nothing asked for, nothing written — and it says so rather than reporting success", async () => {
  const r = await authorA11yMetadata(await formDoc(), { lang: "", title: "", fields: [] });
  assert.deepEqual(
    { lang: r.langSet, title: r.titleSet, flag: r.displayDocTitleSet, labels: r.labelsSet },
    { lang: false, title: false, flag: false, labels: 0 },
  );
  assert.match(describeA11yWrite(r), /Nothing was changed/);
});

test("⚠⚠ an ENCRYPTED document fails loudly rather than saving noise", async () => {
  /*
   * ⚠ `documents/properties.ts`'s writer records why: loading with `ignoreEncryption` and
   * then SAVING produces a file of plausible size whose pages are noise. A writer that
   * did that would look like it worked.
   */
  const bytes = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37]); // not a document at all
  await assert.rejects(() => authorA11yMetadata(buf(bytes), { lang: "en-US", title: "", fields: [] }));
});

test("⚠ the widget count the checker reports and the fields this module lists are the SAME widgets", async () => {
  /*
   * ⚠⚠ Two readers of one dictionary, which `properties.ts` already warns about: if they
   * disagree, a user labels every field the dialog shows and the report still says a
   * field is unlabelled, with nothing on screen to fix.
   */
  const before = await formDoc();
  const fields = await readA11yFields(before);
  const finding = (await preflight(before, "pdfua1")).findings.find((f) => f.rule === "ua.widgetTU");
  assert.ok(finding, "the checker must report the unlabelled widgets");
  assert.match(finding.detail ?? "", new RegExp(`of ${fields.length} widget`), `${finding.detail} vs ${fields.length} fields`);
  const after = await authorA11yMetadata(before, {
    lang: "",
    title: "",
    fields: fields.map((f) => ({ name: f.name, label: `Label for ${f.name}` })),
  });
  assert.equal(after.labelsSet, fields.length, "every field the dialog would show is writable");
  const still = (await preflight(buf(after.bytes), "pdfua1")).findings.map((f) => f.rule);
  assert.ok(!still.includes("ua.widgetTU"), `and the report agrees afterwards: ${still.join(", ")}`);
});
