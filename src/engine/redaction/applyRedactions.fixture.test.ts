import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PDFDocument, PDFName, PDFString } from "pdf-lib";
import * as pdfjsLib from "pdfjs-dist";
import { applyRedactions } from "./applyRedactions.ts";
import { workerSrcForTest } from "../render/workerSrcForTest.ts";
import { fixtureAbsent, fixturePath } from "../testing/fixtures.ts";
import { deepText } from "../testing/deepText.ts";

pdfjsLib.GlobalWorkerOptions.workerSrc = workerSrcForTest();

/**
 * §179 step 5b against a real document — and with the one instrument that can
 * see an ORPHANED OBJECT.
 *
 * ⚠⚠⚠ **THE READER-BASED PROOFS ARE STRUCTURALLY BLIND TO THIS.** pdf.js reads
 * the LIVE `/Contents` and the LIVE `/Annots`, so a redaction that replaces a
 * page's content stream while leaving the ORIGINAL object in the file extracts
 * perfectly clean — while every removed word sits in the file, one
 * decompression away. Measured on a constructed document:
 *
 * | write | the redacted word in the saved bytes |
 * |---|---|
 * | set `/Contents` to the new stream | **still there** |
 * | …and delete the old stream object | gone |
 *
 * ⚠ A plain byte search is not enough either, because a real producer's content
 * stream is **Flate-compressed** — the words are not literal in the file, so a
 * naive search reports clean on a document that is not. **This walks every
 * object in the output, decompresses every stream, and searches that.**
 */

const copyFor = (b: Uint8Array): Uint8Array => Uint8Array.from(b);

async function extract(bytes: Uint8Array, index: number): Promise<string> {
  const pdf = await pdfjsLib.getDocument({ data: copyFor(bytes) }).promise;
  const content = await (await pdf.getPage(index + 1)).getTextContent();
  return (content.items as { str: string }[]).map((i) => i.str).join(" ");
}


/**
 * ⚠⚠⚠ THE BLIND SPOT THIS TEST WAS WRITTEN TO PIN IS **CLOSED**, AND THIS IS ITS
 * INVERSION — WRITTEN THE SAME DAY, WHICH IS WHAT THE PIN WAS FOR.
 *
 * The morning's version asserted the OPPOSITE: that a dict-only orphan packed
 * into an `/ObjStm` was INVISIBLE to {@link deepText}, and its failure message
 * said *"the blind spot has closed … the flag is now free to change"*. That
 * message fired as designed the moment the instrument learned to walk
 * dictionaries, so the assertion is turned round here rather than deleted.
 *
 * **What was measured, and why it mattered:** `deepText` used to walk streams
 * only, reaching a dictionary solely through its raw byte scan — which works
 * only while the file is saved uncompressed. `useObjectStreams: true` packs
 * non-stream objects into a compressed `/ObjStm` and pdf-lib expands it on load,
 * so the packed dictionary was absent from the raw bytes AND from the
 * enumeration: **both halves lost it in one move.**
 *
 * ⚠ It was NARROW — real producers attach an appearance stream painting the same
 * words, and a stream is never packed — so this was defence in depth, not a live
 * defect. ⚠⚠ But it made `applyRedactions.ts`'s save flag load-bearing for a
 * reason nobody had written down, and **a guard whose reason is unrecorded is
 * one refactor from being removed as noise.**
 */
test("⚠⚠ a DICT-ONLY orphan is found whether or not the file packs its objects", async () => {
  const MARKER = "ZZORPHANONLYINADICTZZ";

  /** A page with real ink and one orphaned annotation whose text has NO stream. */
  const build = async (useObjectStreams: boolean): Promise<Uint8Array> => {
    const doc = await PDFDocument.create();
    const page = doc.addPage([300, 300]);
    /* ⚠ The ink is not decoration: with a blank page there is no stream at all
       and `deepScan`'s stream floor fires. Measured — the floor caught it. */
    page.drawRectangle({ x: 20, y: 60, width: 260, height: 200 });
    const ref = doc.context.register(
      doc.context.obj({
        Type: "Annot",
        Subtype: "FreeText",
        Rect: doc.context.obj([10, 10, 200, 40]),
        /* ⚠ No `/AP`. That absence IS the case under test — with an appearance
           stream the words are in a stream and object streams cannot hide them. */
        Contents: PDFString.of(MARKER),
      }),
    );
    page.node.set(PDFName.of("Annots"), doc.context.obj([ref]));
    /* THE LEAK: dropped from the array, the object left in the file. */
    page.node.set(PDFName.of("Annots"), doc.context.obj([]));
    return await doc.save({ useObjectStreams });
  };

  assert.ok(
    (await deepText(await build(false))).includes(MARKER),
    "uncompressed: the deep search must see a dict-only orphan — if THIS fails the instrument is " +
      "broken outright, and the packed case below would pass for the wrong reason",
  );
  assert.ok(
    (await deepText(await build(true))).includes(MARKER),
    "⚠⚠ PACKED INTO AN /ObjStm AND INVISIBLE AGAIN — the dictionary walk has regressed to " +
      "stream-only, and `applyRedactions.ts`'s `useObjectStreams: false` is silently load-bearing " +
      "once more. Re-read the comment at its save call.",
  );
});

const FIXTURE = "BB_textpad.pdf";
/* ⚠ Skipped, never failed, when the fixture is absent — CI has none. Before 2026-09-14
   these tests FAILED with ENOENT there, the exact defect `testing/fixtures.ts` exists to prevent. */
const NO_FIX = fixtureAbsent(fixturePath(FIXTURE));

test("⚠⚠ THE SHIPPED WRITER: page text and an annotation go, and NOTHING is left orphaned", { skip: NO_FIX }, async () => {
  const path = fixturePath(FIXTURE);
  const source = new Uint8Array(readFileSync(path));

  /* What is there before, so "gone" is a change from a known state. */
  const before = await extract(source, 0);
  assert.match(before, /PAGE 1/, "the fixture has changed");
  assert.match(before, /Sheet A-01/, "the fixture has changed — the control line is gone");
  const deepBefore = await deepText(source);
  assert.ok(deepBefore.includes("AAAA"), "the fixture has changed — annotation AAAA is gone");
  assert.ok(deepBefore.includes("CCCC"), "the fixture has changed — the control annotation is gone");

  /*
   * The page is unrotated with an origin CropBox, so canonical == user here.
   * pdf.js puts "PAGE 1" at baseline (73.4, 411.8), height 85.7; the annotation
   * reading AAAA is at [204,252,468,287].
   */
  const r = await applyRedactions(source, [
    { page: 0, x: 73, y: 400, width: 315, height: 100 },
    { page: 0, x: 205, y: 253, width: 262, height: 33 },
  ]);

  assert.equal(r.pagesApplied, 1, `refused: ${JSON.stringify(r.pages)}`);
  assert.equal(r.pagesRefused, 0);
  assert.ok((r.pages[0]?.counts?.glyphsRemoved ?? 0) > 0, "the text mark must have removed glyphs");
  assert.equal(r.annotsRemoved, 1, "exactly the marked annotation");
  assert.deepEqual(r.stranded, [], "nothing may be stranded when no page refused");

  /* ── instrument 1: pdf.js, the user-facing claim ───────────────────────── */
  const after = await extract(r.bytes, 0);
  assert.ok(!/PAGE 1/.test(after), `pdf.js can still extract the redacted words: ${JSON.stringify(after)}`);
  assert.match(after, /Sheet A-01/, `THE CONTROL FAILED — the neighbouring line went too: ${JSON.stringify(after)}`);

  /* ── instrument 2: every object in the file, decompressed ──────────────── */
  const deep = await deepText(r.bytes);
  assert.ok(!deep.includes("AAAA"), "the redacted annotation's words survive in the file, orphaned");
  assert.ok(deep.includes("CCCC"), "THE CONTROL FAILED — the unmarked annotation was removed too");
});

test("⚠⚠⚠ PINNED: the deep search is what makes the orphan visible — pdf.js alone cannot see one", async () => {
  /*
   * ⚠⚠ The point of this test is the INSTRUMENT, not the feature. It builds the
   * leaky write deliberately — replace `/Contents`, keep the old object — and
   * requires pdf.js to call it CLEAN while the deep search finds the words.
   *
   * That is the whole reason `applyRedactions` deletes the old stream, and if
   * this ever stops holding, the reader-based proofs elsewhere in this directory
   * became sufficient on their own and their warnings should be revisited.
   */
  const doc = await PDFDocument.create();
  const page = doc.addPage([200, 200]);
  const font = doc.context.register(doc.context.obj({ Type: "Font", Subtype: "Type1", BaseFont: "Helvetica", Encoding: "WinAnsiEncoding" }));
  page.node.set(PDFName.of("Resources"), doc.context.obj({ Font: doc.context.obj({ Helv: font }) }));
  page.node.set(PDFName.of("Contents"), doc.context.register(doc.context.stream("BT /Helv 12 Tf 20 100 Td (SECRET) Tj ET\n")));
  const original = await doc.save({ useObjectStreams: false });

  /* The leaky write: point the page at a clean stream, orphan the old one. */
  const leaky = await PDFDocument.load(original, { updateMetadata: false });
  leaky.getPage(0).node.set(PDFName.of("Contents"), leaky.context.register(leaky.context.stream("BT /Helv 12 Tf 20 100 Td () Tj ET\n")));
  const leakedBytes = await leaky.save({ useObjectStreams: false });

  const seen = await extract(leakedBytes, 0);
  assert.ok(!seen.includes("SECRET"), `pdf.js must report this as clean — that is the blindness: ${JSON.stringify(seen)}`);

  const deep = await deepText(leakedBytes);
  assert.ok(
    deep.includes("SECRET"),
    "⚠⚠ THE ORPHAN IS NOW BEING COLLECTED — this blindness has closed. If replacing /Contents " +
      "no longer leaves the old object, re-read applyRedactions.ts: its explicit deletion may be " +
      "redundant, and the warnings on the reader-based proofs can be revisited.",
  );
});

test("⚠ a refused page keeps its content, and an annotation owed to it is reported as STRANDED", { skip: NO_FIX }, async () => {
  /*
   * ⚠⚠ A cross-page reply on a page that refuses cannot be removed — the page is
   * untouched by rule — so the redaction is incomplete. Reporting it is the only
   * honest option: silence here is a user believing a conversation was purged
   * when part of it was not.
   */
  const path = fixturePath(FIXTURE);
  const source = new Uint8Array(readFileSync(path));

  /* Break page 0's fonts so its content pass refuses by name. */
  const broken = await PDFDocument.load(source, { updateMetadata: false, throwOnInvalidObject: false });
  broken.getPage(0).node.set(PDFName.of("Resources"), broken.context.obj({ Font: broken.context.obj({}) }));
  const bytes = await broken.save({ useObjectStreams: false });

  const r = await applyRedactions(bytes, [{ page: 0, x: 205, y: 253, width: 262, height: 33 }]);
  assert.equal(r.pagesRefused, 1, `expected a refusal: ${JSON.stringify(r.pages)}`);
  assert.equal(r.annotsRemoved, 0, "a refused page must lose nothing");
  assert.equal(r.stranded.length, 1, "the annotation owed removal must be reported");
  assert.equal(r.stranded[0]?.page, 0);

  const deep = await deepText(r.bytes);
  assert.ok(deep.includes("AAAA"), "the refused page keeps its annotation — untouched means untouched");
});

test("a document with no marks comes back with every page applied-count zero and nothing removed", { skip: NO_FIX }, async () => {
  const source = new Uint8Array(readFileSync(fixturePath(FIXTURE)));
  const r = await applyRedactions(source, []);
  assert.equal(r.pages.length, 0);
  assert.equal(r.annotsRemoved, 0);
  const deep = await deepText(r.bytes);
  assert.ok(deep.includes("AAAA") && deep.includes("CCCC"), "nothing may be removed when nothing was marked");
});
