import { test } from "node:test";
import assert from "node:assert/strict";
import { PDFDocument, PDFName, PDFString } from "pdf-lib";
import {
  addAttachment,
  deleteAttachment,
  filterAttachments,
  formatSize,
  isInternalAttachment,
  isSaveable,
  readAttachments,
  unsaveableReason,
  type PdfAttachment,
} from "./attachments.ts";

/**
 * Reading a PDF's embedded files (§1109-1121).
 *
 * ⚠ The behaviour worth pinning is that BOTH places a PDF keeps an attachment
 * are read. A reader that knows only the `/Names /EmbeddedFiles` tree misses
 * every pin Revu's File Attachment tool drops, and one that knows only the
 * annotations misses everything Acrobat's Attachments pane holds.
 */

const enc = (s: string) => new TextEncoder().encode(s);
const ab = (b: Uint8Array) => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;

/** A document-level attachment, the way Acrobat's pane stores one. */
async function withEmbeddedFile(): Promise<ArrayBuffer> {
  const doc = await PDFDocument.create();
  doc.addPage([612, 792]);
  await doc.attach(enc("hello notes"), "notes.txt", {
    mimeType: "text/plain",
    description: "Site notes",
  });
  return ab(await doc.save());
}

/** A `/FileAttachment` ANNOTATION, the way Revu's tool drops a pin. */
async function withAttachmentAnnot(): Promise<ArrayBuffer> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([612, 792]);
  const data = enc("RFI body");
  const stream = doc.context.flateStream(data, { Type: "EmbeddedFile", Subtype: "text/plain" });
  const streamRef = doc.context.register(stream);
  const spec = doc.context.obj({
    Type: "Filespec",
    F: PDFString.of("rfi-14.txt"),
    UF: PDFString.of("rfi-14.txt"),
    Desc: PDFString.of("RFI 14"),
    EF: doc.context.obj({ F: streamRef }),
  });
  const annot = doc.context.obj({
    Type: "Annot",
    Subtype: "FileAttachment",
    Rect: [100, 700, 120, 720],
    Contents: PDFString.of("See RFI 14"),
    FS: doc.context.register(spec),
  });
  page.node.set(PDFName.of("Annots"), doc.context.obj([doc.context.register(annot)]));
  return ab(await doc.save());
}

test("a document-level embedded file is found", async () => {
  const got = await readAttachments(await withEmbeddedFile());
  assert.equal(got.length, 1);
  assert.equal(got[0].name, "notes.txt");
  assert.equal(got[0].description, "Site notes");
  assert.equal(got[0].page, undefined, "a name-tree entry belongs to no page");
  assert.equal(got[0].external, false);
});

test("a /FileAttachment ANNOTATION is found too, and knows its page", async () => {
  // The case Revu produces, and the one a name-tree-only reader misses entirely.
  const got = await readAttachments(await withAttachmentAnnot());
  assert.equal(got.length, 1);
  assert.equal(got[0].name, "rfi-14.txt");
  assert.equal(got[0].page, 0);
  // The annotation's /Contents describes the pin, and beats the filespec /Desc.
  assert.equal(got[0].description, "See RFI 14");
});

test("a document with no attachments yields none, not an error", async () => {
  const doc = await PDFDocument.create();
  doc.addPage([612, 792]);
  assert.deepEqual(await readAttachments(ab(await doc.save())), []);
});

test("an EXTERNAL filespec is listed but reported as nothing to save", async () => {
  // Legal, and it must not read as an empty attachment the user can "save".
  const doc = await PDFDocument.create();
  const page = doc.addPage([612, 792]);
  const spec = doc.context.obj({ Type: "Filespec", F: PDFString.of("\\\\server\\specs\\A-101.pdf") });
  const annot = doc.context.obj({
    Type: "Annot", Subtype: "FileAttachment", Rect: [0, 0, 10, 10], FS: doc.context.register(spec),
  });
  page.node.set(PDFName.of("Annots"), doc.context.obj([doc.context.register(annot)]));
  const got = await readAttachments(ab(await doc.save()));
  assert.equal(got.length, 1);
  assert.equal(got[0].external, true);
  assert.equal(isSaveable(got[0]), false);
  assert.match(unsaveableReason(got[0]) ?? "", /outside the PDF/);
});

test("the same file listed in both places appears ONCE", async () => {
  // Acrobat writes an annotation's filespec into the name tree as well; listing
  // it twice would have a user save the same file two ways.
  const doc = await PDFDocument.create();
  const page = doc.addPage([612, 792]);
  const data = enc("same bytes");
  const stream = doc.context.flateStream(data, { Type: "EmbeddedFile", Subtype: "text/plain" });
  const streamRef = doc.context.register(stream);
  const spec = doc.context.register(
    doc.context.obj({ Type: "Filespec", F: PDFString.of("dup.txt"), UF: PDFString.of("dup.txt"), EF: doc.context.obj({ F: streamRef }) }),
  );
  const annot = doc.context.obj({ Type: "Annot", Subtype: "FileAttachment", Rect: [0, 0, 10, 10], FS: spec });
  page.node.set(PDFName.of("Annots"), doc.context.obj([doc.context.register(annot)]));
  doc.catalog.set(
    PDFName.of("Names"),
    doc.context.obj({ EmbeddedFiles: doc.context.obj({ Names: doc.context.obj([PDFString.of("dup.txt"), spec]) }) }),
  );
  const got = await readAttachments(ab(await doc.save()));
  assert.equal(got.length, 1, "deduplicated");
  assert.equal(got[0].page, 0, "the page-aware entry is the one kept");
});

test("a nested /Kids name tree is walked, not just the top node", async () => {
  const doc = await PDFDocument.create();
  doc.addPage([612, 792]);
  const mk = (name: string) => {
    const stream = doc.context.flateStream(enc(name), { Type: "EmbeddedFile", Subtype: "text/plain" });
    return doc.context.register(
      doc.context.obj({ Type: "Filespec", F: PDFString.of(name), UF: PDFString.of(name), EF: doc.context.obj({ F: doc.context.register(stream) }) }),
    );
  };
  const leaf = doc.context.register(doc.context.obj({ Names: doc.context.obj([PDFString.of("deep.txt"), mk("deep.txt")]) }));
  doc.catalog.set(
    PDFName.of("Names"),
    doc.context.obj({ EmbeddedFiles: doc.context.obj({ Kids: doc.context.obj([leaf]) }) }),
  );
  const got = await readAttachments(ab(await doc.save()));
  assert.deepEqual(got.map((a) => a.name), ["deep.txt"]);
});

test("⚠ bytes come back DECODED from a saved-and-reloaded file", async () => {
  // The case every other test here missed: a freshly built document holds its
  // streams unencoded, but a LOADED one holds `/FlateDecode`d bytes. Returning
  // those raw looks fine — non-empty, plausible size — and saves a corrupt file.
  // Measured before the fix: a 240-byte attachment came back as 23 bytes of zlib.
  const payload = enc("hello notes ".repeat(20));
  const doc = await PDFDocument.create();
  doc.addPage([612, 792]);
  await doc.attach(payload, "notes.txt", { mimeType: "text/plain" });
  const reloaded = ab(await doc.save());

  const got = await readAttachments(reloaded);
  assert.equal(got.length, 1);
  assert.equal(got[0].bytes.length, payload.length, "decoded to its true length");
  assert.deepEqual([...got[0].bytes], [...payload], "byte-for-byte");
  assert.equal(isSaveable(got[0]), true);
});

test("sizes read the way a person does", () => {
  assert.equal(formatSize(512), "512 B");
  assert.equal(formatSize(2048), "2 KB");
  assert.equal(formatSize(3 * 1024 * 1024), "3.0 MB");
});

/* ── writing (§1119, §1121) ──────────────────────────────────────────────── */

test("Add New embeds a file that reads back byte-for-byte", async () => {
  const doc = await PDFDocument.create();
  doc.addPage([612, 792]);
  const payload = enc("schedule rows\n".repeat(50));
  const out = await addAttachment(ab(await doc.save()), {
    name: "schedule.csv",
    bytes: payload,
    mime: "text/csv",
    description: "Door schedule",
  });
  const got = await readAttachments(ab(out));
  assert.equal(got.length, 1);
  assert.equal(got[0].name, "schedule.csv");
  assert.equal(got[0].description, "Door schedule");
  assert.deepEqual([...got[0].bytes], [...payload], "survives the save/load round trip decoded");
  assert.equal(isSaveable(got[0]), true);
});

test("adding does not disturb what is already attached", async () => {
  const first = await addAttachment(await withEmbeddedFile(), { name: "extra.txt", bytes: enc("extra") });
  const got = await readAttachments(ab(first));
  assert.deepEqual(got.map((a) => a.name).sort(), ["extra.txt", "notes.txt"]);
});

test("Delete removes it from the name tree", async () => {
  const two = await addAttachment(await withEmbeddedFile(), { name: "extra.txt", bytes: enc("extra") });
  const out = await deleteAttachment(ab(two), "notes.txt");
  const got = await readAttachments(ab(out));
  assert.deepEqual(got.map((a) => a.name), ["extra.txt"]);
});

test("⚠ Delete also removes the /FileAttachment ANNOTATION holding the same file", async () => {
  // Removing it from the name tree alone is not deletion: the annotation keeps
  // its own filespec, so the file stays embedded and stays listed — the user
  // deletes it, watches it come back, and is right to distrust the button.
  const out = await deleteAttachment(await withAttachmentAnnot(), "rfi-14.txt");
  assert.deepEqual(await readAttachments(ab(out)), []);
});

test("deleting the last attachment leaves no empty /EmbeddedFiles behind", async () => {
  const out = await deleteAttachment(await withEmbeddedFile(), "notes.txt");
  assert.deepEqual(await readAttachments(ab(out)), []);
  // And the document still opens.
  const doc = await PDFDocument.load(out);
  assert.equal(doc.getPageCount(), 1);
});

test("deleting a name that isn't there changes nothing", async () => {
  const before = await withEmbeddedFile();
  const out = await deleteAttachment(before, "not-here.txt");
  assert.deepEqual((await readAttachments(ab(out))).map((a) => a.name), ["notes.txt"]);
});

/**
 * ⚠⚠⚠ **DELETE LEFT THE FILE IN THE DOCUMENT, AND THE PANEL SAID IT WAS GONE.**
 * Three separate faults, all measured 2026-09-02, all invisible to the tests
 * above because they ask what the LIST says:
 *
 * 1. **Unlinking is not removing.** pdf-lib's `save()` writes every indirect
 *    object in the context, referenced or not, so the filespec and the embedded
 *    file STREAM stayed in the file with their bytes intact.
 * 2. **There is a THIRD container.** PDF 2.0's `/AF` associated-files array
 *    (§14.13) — and pdf-lib's own `attach()` writes it, so every file this app
 *    attaches to has one. It kept the filespec REACHABLE, which is why the
 *    sweep was right to refuse it.
 * 3. This module's header said there were **two** places. It named the two it
 *    knew.
 *
 * ⚠⚠ **THE ORACLE IS `deepText`, WHICH IS THE ONLY ONE THAT CAN SEE THIS.**
 * `readAttachments` reads the LIVE containers, so it reports a clean document
 * either way — that is exactly the instrument that missed it. A plain byte
 * search cannot see it either: an embedded file is Flate-compressed.
 *
 * ⚠ Each case asserts the payload is visible BEFORE. A test that cannot see the
 * secret in the fixture proves nothing about it being gone afterwards.
 *
 * ⚠⚠ **EVERY FIXTURE HERE IS GIVEN A PAGE CONTENT STREAM, AND `deepText` IS WHY.**
 * It refuses outright — *"no stream objects found — this instrument is measuring
 * nothing"* — on a document with none, and the fix works well enough that a page
 * with no content leaves exactly that. **The instrument's own vacuity guard fired
 * on my fixture**, which is the guard doing its job; a page that draws something
 * is also the realistic case.
 */
const { deepText } = await import("../testing/deepText.ts");

const SECRET = "SECRET-PAYROLL-2026";
const KEEPER = "KEEP-THIS-OTHER-FILE";

/** A one-page document whose page actually draws something — see the note above. */
async function pageWithInk(): Promise<PDFDocument> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([300, 300]);
  page.node.set(
    PDFName.of("Contents"),
    doc.context.register(doc.context.flateStream("0 0 1 rg 10 10 40 40 re f")),
  );
  return doc;
}

test("⚠⚠⚠ deleting a document-level attachment takes its BYTES, not just its entry", async () => {
  const doc = await pageWithInk();
  await doc.attach(enc(SECRET), "payroll.txt", { mimeType: "text/plain" });
  await doc.attach(enc(KEEPER), "keep.txt", { mimeType: "text/plain" });
  const src = ab(await doc.save());
  assert.ok((await deepText(new Uint8Array(src))).includes(SECRET), "vacuous fixture");

  const out = await deleteAttachment(src, "payroll.txt");
  const text = await deepText(out);
  assert.equal(text.includes(SECRET), false, "the deleted attachment's bytes are still in the file");
  /**
   * ⚠⚠ **THE CONTROL, AND IT IS HALF THE GUARD.** A fix that swept everything
   * would pass the line above and quietly take the OTHER attachment with it —
   * the same shape as §179's "never delete" mutant. The list is checked too, so
   * a sweep that leaves a dangling entry is not mistaken for a clean delete.
   */
  assert.ok(text.includes(KEEPER), "the OTHER attachment was taken as well");
  assert.deepEqual((await readAttachments(ab(out))).map((a) => a.name), ["keep.txt"]);
});

test("⚠⚠ …including out of `/AF`, the third container — pdf-lib writes it on every attach", async () => {
  const doc = await pageWithInk();
  await doc.attach(enc(SECRET), "payroll.txt", { mimeType: "text/plain" });
  const src = ab(await doc.save());

  // The fixture is only worth anything if `/AF` is really there.
  const before = await PDFDocument.load(src, { throwOnInvalidObject: false });
  const af = before.catalog.get(PDFName.of("AF"));
  assert.ok(af !== undefined, "pdf-lib no longer writes /AF — this case has lost its subject");

  const out = await deleteAttachment(src, "payroll.txt");
  const after = await PDFDocument.load(out, { throwOnInvalidObject: false });
  assert.equal(after.catalog.get(PDFName.of("AF")), undefined, "an empty /AF claims associated files it has not got");
  assert.equal((await deepText(out)).includes(SECRET), false);
});

test("⚠⚠ an attachment PINNED to a page goes with its annotation, and the page's other markups stay", async () => {
  const doc = await pageWithInk();
  const page = doc.getPages()[0];
  const ctx = doc.context;
  const spec = ctx.register(ctx.obj({
    Type: "Filespec", F: PDFString.of("pinned.txt"), UF: PDFString.of("pinned.txt"),
    EF: ctx.obj({ F: ctx.register(ctx.flateStream(SECRET)) }),
  }));
  const pin = ctx.register(ctx.obj({
    Type: "Annot", Subtype: "FileAttachment", Rect: [10, 10, 30, 30], FS: spec,
  }));
  const note = ctx.register(ctx.obj({
    Type: "Annot", Subtype: "Square", Rect: [100, 100, 200, 200], Contents: PDFString.of(KEEPER),
  }));
  page.node.set(PDFName.of("Annots"), ctx.obj([pin, note]));
  const src = ab(await doc.save());
  assert.ok((await deepText(new Uint8Array(src))).includes(SECRET), "vacuous fixture");

  const out = await deleteAttachment(src, "pinned.txt");
  const text = await deepText(out);
  assert.equal(text.includes(SECRET), false, "the pinned file's bytes are still in the document");
  assert.ok(text.includes(KEEPER), "an unrelated markup on the same page was taken with it");
  const after = await PDFDocument.load(out, { throwOnInvalidObject: false });
  assert.equal(after.getPages()[0].node.Annots()?.size(), 1);
});

test("⚠ a file this build ARRIVED with unreferenced is left alone — this is not a garbage collector", async () => {
  const doc = await pageWithInk();
  await doc.attach(enc(SECRET), "payroll.txt", { mimeType: "text/plain" });
  doc.context.register(doc.context.flateStream("ARRIVED-ORPHANED"));
  const src = ab(await doc.save());

  const out = await deleteAttachment(src, "payroll.txt");
  const text = await deepText(out);
  assert.equal(text.includes(SECRET), false);
  assert.ok(text.includes("ARRIVED-ORPHANED"), "this call did not detach it, so it must stay");
});

/**
 * ⚠⚠⚠ **`/AF` IS FOUND BY WALKING THE GRAPH, NOT BY LISTING WHERE IT CAN BE.**
 * §14.13.2 lets an associated-files array hang off the catalogue, a page, an
 * ANNOTATION, a form or image XOBJECT, or a structure element. The first version
 * of `associatedFileArrays` listed the catalogue and the pages — **the exact
 * shape that was wrong fifteen times on 2026-09-02**, a decision taken from a
 * scan covering only some of the containers. An enumeration is a claim about a
 * list somebody has to keep right.
 *
 * ⚠ These two cases are what a listing gets wrong, and they are the two a real
 * producer actually writes: a filespec attached to a markup, and one attached to
 * a piece of drawn content.
 *
 * ⚠ Cost, measured on the 86-sheet bid set (5,116 indirect objects): the walk is
 * **24.6 ms** against the listing's 0.4, inside a `deleteAttachment` that takes
 * **892 ms** end to end. Named because a graph walk is where this repo's 36.7 s
 * cost defect came from — that one diffed the whole document per image.
 */
for (const where of ["annotation", "form XObject"] as const) {
  test(`⚠⚠ an /AF on ${where === "annotation" ? "an" : "a"} ${where} is found, listed, and deleted`, async () => {
    const doc = await pageWithInk();
    const page = doc.getPages()[0];
    const ctx = doc.context;
    const spec = (nm: string, payload: string) =>
      ctx.register(ctx.obj({
        Type: "Filespec", F: PDFString.of(nm), UF: PDFString.of(nm),
        EF: ctx.obj({ F: ctx.register(ctx.flateStream(payload)) }),
      }));

    const target = spec("payroll.txt", SECRET);
    /* ⚠ THE CONTROL, on a DIFFERENT holder of the same kind: a sweep that
       cleared every /AF it met would pass the deletion check and take this. */
    const bystander = spec("keep.txt", KEEPER);

    if (where === "annotation") {
      page.node.set(PDFName.of("Annots"), ctx.obj([
        ctx.register(ctx.obj({ Type: "Annot", Subtype: "Square", Rect: [10, 10, 30, 30], AF: ctx.obj([target]) })),
        ctx.register(ctx.obj({ Type: "Annot", Subtype: "Square", Rect: [40, 40, 60, 60], AF: ctx.obj([bystander]) })),
      ]));
    } else {
      const form = (fs: ReturnType<typeof spec>) =>
        ctx.register(ctx.stream("q Q", { Type: "XObject", Subtype: "Form", BBox: [0, 0, 10, 10], AF: ctx.obj([fs]) }));
      page.node.set(PDFName.of("Resources"), ctx.obj({
        XObject: ctx.obj({ Fm0: form(target), Fm1: form(bystander) }),
      }));
    }
    const src = ab(await doc.save());
    assert.ok((await deepText(new Uint8Array(src))).includes(SECRET), "vacuous fixture");

    // ⚠ Listed at all — a filespec only reachable this way is invisible without
    // the walk, so a user cannot even see it to delete it.
    assert.deepEqual(
      (await readAttachments(src)).map((a) => a.name).sort(),
      ["keep.txt", "payroll.txt"],
    );

    const out = await deleteAttachment(src, "payroll.txt");
    const text = await deepText(out);
    assert.equal(text.includes(SECRET), false, `an /AF on ${where} kept the file in the document`);
    assert.ok(text.includes(KEEPER), "the bystander's file was taken too");
    assert.deepEqual((await readAttachments(ab(out))).map((a) => a.name), ["keep.txt"]);
  });
}

test("⛔ a CYCLIC /Kids name tree does not crash the reader — every PDF here is untrusted", async () => {
  /*
   * ## ⚠⚠⚠ THIS CRASHED UNTIL 2026-09-06
   *
   * `walkNameTree` recursed through `/Kids` with no cycle check from the day it
   * was written. A node listing ITSELF as a kid — trivially authorable, 700
   * bytes — produced `RangeError: Maximum call stack size exceeded` out of
   * `attachment.list`, on a file a user could be handed by anyone.
   *
   * ⚠ It was found by re-reading a GREEN register row, not by a failing test.
   * The row said *File attachment on a markup — Ships*. It does ship. It also
   * crashed. ▶ Nobody re-checks a green row.
   *
   * ⚠⚠ The PDF is written BYTE BY BYTE on purpose: pdf-lib will not emit a
   * self-referential tree, so no fixture built with it can reach this path.
   */
  const objs: Record<number, Buffer> = {
    1: Buffer.from("<< /Type /Catalog /Pages 2 0 R /Names 6 0 R >>", "latin1"),
    2: Buffer.from("<< /Type /Pages /Kids [3 0 R] /Count 1 >>", "latin1"),
    3: Buffer.from("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Resources << >> >>", "latin1"),
    6: Buffer.from("<< /EmbeddedFiles 7 0 R >>", "latin1"),
    7: Buffer.from("<< /Kids [8 0 R 7 0 R] >>", "latin1"), // ⚠ 7 lists itself
    8: Buffer.from("<< /Names [(a.txt) 9 0 R] >>", "latin1"),
    9: Buffer.from("<< /Type /Filespec /F (a.txt) /EF << /F 10 0 R >> >>", "latin1"),
    10: Buffer.from("<< /Type /EmbeddedFile /Length 2 >>\nstream\nhi\nendstream", "latin1"),
  };
  let out = Buffer.from("%PDF-1.7\n%\xe2\xe3\xcf\xd3\n", "latin1");
  const off: Record<number, number> = {};
  for (const n of Object.keys(objs).map(Number).sort((a, b) => a - b)) {
    off[n] = out.length;
    out = Buffer.concat([out, Buffer.from(`${n} 0 obj\n`, "latin1"), objs[n], Buffer.from("\nendobj\n", "latin1")]);
  }
  const mx = 11;
  const x = out.length;
  let xref = `xref\n0 ${mx}\n0000000000 65535 f \n`;
  for (let n = 1; n < mx; n++) {
    xref += off[n] !== undefined ? `${String(off[n]).padStart(10, "0")} 00000 n \n` : "0000000000 65535 f \n";
  }
  const bytes = Buffer.concat([out, Buffer.from(`${xref}trailer\n<< /Size ${mx} /Root 1 0 R >>\nstartxref\n${x}\n%%EOF\n`, "latin1")]);
  const ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;

  const list = await readAttachments(ab);
  // ⚠ The assertion is that it RETURNS, and returns the real attachment — a
  // reader that swallowed the cycle by returning nothing would pass a
  // "did not throw" check while silently hiding the file.
  assert.deepEqual(list.map((a) => a.name), ["a.txt"], "the cycle changed what was read");
});

test("filterAttachments hides internal payloads unless includeInternal and matches search", () => {
  const list: PdfAttachment[] = [
    { name: "amalgative-markups.json", description: "markups", bytes: enc("{}"), mime: "application/json", external: false },
    { name: "amalgative-flatten-recovery.json", description: "flatten", bytes: enc("{}"), mime: "application/json", external: false },
    { name: "A101-Schedule.csv", description: "Door hardware schedule", bytes: enc("id,size"), mime: "text/csv", external: false },
    { name: "Detail.png", description: "Flashing section", bytes: enc("png"), mime: "image/png", page: 2, external: false },
  ];
  assert.equal(isInternalAttachment("amalgative-markups.json"), true);
  assert.equal(isInternalAttachment("A101-Schedule.csv"), false);
  assert.deepEqual(filterAttachments(list).map((a) => a.name), ["A101-Schedule.csv", "Detail.png"]);
  assert.equal(filterAttachments(list, { includeInternal: true }).length, 4);
  assert.deepEqual(filterAttachments(list, { query: "hardware" }).map((a) => a.name), ["A101-Schedule.csv"]);
  assert.deepEqual(filterAttachments(list, { query: "image/png" }).map((a) => a.name), ["Detail.png"]);
});
