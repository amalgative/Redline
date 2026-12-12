import test from "node:test";
import assert from "node:assert/strict";
import { PDFDocument, PDFName, PDFString } from "pdf-lib";
import { applyRedactions } from "../redaction/applyRedactions.ts";
import { describeErase, eraseContent, isErasable, MIN_ERASE_PT, type EraseRegion } from "./eraseContent.ts";

/**
 * Erase Content — `Feature_list.md:340`, *"Removes text, vectors, and images."*
 *
 * ## ⚠⚠⚠ EVERY TEST HERE RUNS **BOTH** OPERATIONS ON THE SAME DOCUMENT
 *
 * That is the whole design of this file, and it is not tidiness. Erase and
 * redact share one implementation, so a test that only ran the erase could not
 * tell "the option was honoured" from "the option did nothing and this document
 * had no bar and no annotation anyway". Running the redaction beside it makes
 * the redaction the CONTROL: it must show the thing the erase must not.
 *
 * ▶ Verified by mutation on 2026-09-09: forcing `bars: true` in `eraseContent`
 * fails "no black bar"; forcing `annots: true` fails "the comment survives".
 * Neither mutation is visible to any other test in this repo.
 */

const HELV = "/Helv 24 Tf";

/**
 * One page: two words far apart, a hairline box, and a comment on top of the
 * first word.
 *
 * ⚠ `AAA` at user (100, 300) is the target; `BBB` at (100, 100) is the control
 * that must survive every case, so a build that erased the whole page would
 * fail rather than pass.
 */
async function makeDoc(): Promise<PDFDocument> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([400, 400]);
  const stream =
    `BT ${HELV} 100 300 Td (AAA) Tj ET\n` +
    `BT ${HELV} 100 100 Td (BBB) Tj ET\n` +
    /* A stroked line spanning the sheet THROUGH the region — `removePaths`
       clips it, which is the behaviour a title-block border depends on.
       ⚠ y = 310 is INSIDE the erased band (295–325). A first draft put it at
       290, just below, and the test failed while measuring nothing: a mutation
       that misses the path under test looks exactly like a guard that cannot
       fire. Both ends are far outside the band, so a clip leaves two pieces. */
    `1 w 20 310 m 380 310 l S\n`;
  page.node.set(PDFName.of("Contents"), doc.context.register(doc.context.stream(stream)));
  const font = doc.context.obj({ Type: "Font", Subtype: "Type1", BaseFont: "Helvetica", Encoding: "WinAnsiEncoding" });
  page.node.set(
    PDFName.of("Resources"),
    doc.context.obj({ Font: doc.context.obj({ Helv: doc.context.register(font) }) }),
  );

  /* ⚠ A comment sitting ON the target word, so both operations must decide
     about it — one takes it, the other must not. */
  const annot = doc.context.obj({
    Type: "Annot",
    Subtype: "Text",
    Rect: [100, 300, 130, 330],
    Contents: PDFString.of("CONFIDENTIALNOTE"),
  });
  page.node.set(PDFName.of("Annots"), doc.context.obj([doc.context.register(annot)]));
  return doc;
}

/** ⚠ latin1, not an extractor: this asks whether the bytes are in the FILE. */
const textOf = (bytes: Uint8Array) => Buffer.from(bytes).toString("latin1");

/** The same region, expressed for each entry point. Canonical == user here. */
const REGION: EraseRegion = { page: 0, minX: 95, minY: 295, maxX: 155, maxY: 325 };
const MARK = { page: 0, x: 95, y: 295, width: 60, height: 30 };

const bothOn = async (doc: PDFDocument) => {
  const src = await doc.save({ useObjectStreams: false });
  return {
    erased: await eraseContent(src.slice(), [REGION]),
    redacted: await applyRedactions(src.slice(), [MARK]),
  };
};

test("erase removes the content under the region — it is the real machinery", async () => {
  const { erased } = await bothOn(await makeDoc());
  const out = textOf(erased.bytes);
  assert.equal(erased.pagesApplied, 1, `refused: ${JSON.stringify(erased.pages)}`);
  assert.ok(!out.includes("(AAA)"), "the word under the region must go");
  assert.ok(out.includes("(BBB)"), "THE CONTROL — the word outside it must survive");
});

/**
 * ⚠⚠⚠ **NO BLACK BAR, AND THE REDACTION BESIDE IT PROVES THE TEST CAN FAIL.**
 * A bar says "something was taken here" — the owner's ruling of 2026-08-31, and it
 * is right for a redaction. An erase is not a censoring act; a bar would tell a
 * recipient a redaction had happened when none did.
 */
test("⚠⚠ erase leaves paper where redaction leaves a black bar", async () => {
  const { erased, redacted } = await bothOn(await makeDoc());
  const bar = /0 0 0 rg/;
  assert.match(textOf(redacted.bytes), bar, "THE CONTROL — a redaction must paint one, or this test measures nothing");
  assert.doesNotMatch(textOf(erased.bytes), bar, "an erase must not");
});

/**
 * ⚠⚠⚠ **AN ERASE MUST NOT TAKE SOMEBODY'S MARKUP.** `Feature_list.md:340`
 * scopes it to text, vectors and images. The comment here sits exactly on the
 * erased word, so a build that shared redaction's annotation pass would destroy
 * it — and would report success, because the words it was asked about did go.
 */
test("⚠⚠⚠ erase keeps the comment redaction takes", async () => {
  const { erased, redacted } = await bothOn(await makeDoc());
  assert.ok(
    !textOf(redacted.bytes).includes("CONFIDENTIALNOTE"),
    "THE CONTROL — a redaction must take the covered comment, or this test measures nothing",
  );
  assert.ok(textOf(erased.bytes).includes("CONFIDENTIALNOTE"), "an erase must leave it alone");
  assert.equal(erased.annotsRemoved, 0);
  assert.equal(erased.annotsTrimmed, 0);
  assert.deepEqual(erased.stranded, []);
});

/**
 * ⚠ A stroked line crossing the region is CLIPPED, not dropped — inherited from
 * `removePaths.ts`, and the reason a mark on a sheet border does not delete the
 * border. Asserted through the COUNTS, because the surviving halves are
 * re-emitted with new coordinates and a byte search cannot recognise them.
 */
test("⚠ a line crossing the region is clipped, not dropped", async () => {
  const { erased } = await bothOn(await makeDoc());
  const c = erased.pages[0]?.counts;
  assert.ok(c, `no counts: ${JSON.stringify(erased.pages)}`);
  assert.ok(c.segmentsClipped >= 1, `the border must be clipped: ${JSON.stringify(c)}`);
  assert.equal(c.subpathsDropped, 0, "and not dropped whole");
});

/** ⚠ In canonical points, so the threshold is the same physical size at every
 *  zoom. A drag of a few screen pixels at 400% is a mis-click. */
test("⚠ a drag too small to be a region is not a region", () => {
  const tiny = { page: 0, minX: 10, minY: 10, maxX: 10 + MIN_ERASE_PT - 0.01, maxY: 40 };
  assert.equal(isErasable(tiny), false, "one axis below the floor is enough");
  assert.equal(isErasable({ page: 0, minX: 10, minY: 10, maxX: 40, maxY: 40 }), true);
});

test("⚠ a mis-click erases nothing rather than refusing", async () => {
  const src = await (await makeDoc()).save({ useObjectStreams: false });
  const r = await eraseContent(src, [{ page: 0, minX: 95, minY: 295, maxX: 95.5, maxY: 295.5 }]);
  assert.ok(textOf(r.bytes).includes("(AAA)"), "nothing may be taken");
  assert.equal(r.pagesRefused, 0, "and it is not an error — it is a click");
});

/* ── the sentence ─────────────────────────────────────────────────────────── */

const report = (over: Partial<Parameters<typeof describeErase>[0]>) =>
  describeErase({
    bytes: new Uint8Array(),
    pages: [],
    pagesApplied: 1,
    pagesRefused: 0,
    annotsRemoved: 0,
    annotsTrimmed: 0,
    stranded: [],
    ...over,
  } as Parameters<typeof describeErase>[0]);

const page = (counts: Record<string, number>) => ({
  page: 0,
  applied: true,
  refusals: [],
  counts: {
    opsRewritten: 0, glyphsRemoved: 0, segmentsClipped: 0, subpathsDropped: 0, imagesDropped: 0,
    annotsRemoved: 0, annotTextRemoved: 0, repliesFollowed: 0, popupsFollowed: 0, ...counts,
  },
});

/**
 * ⚠⚠ **OVER-COVERING IS SAFE AND IT IS NOT FREE.** A curve or a fill meeting
 * the region goes WHOLE, so a drag over one corner of a hatch can take the
 * hatch. If the sentence does not say so, the only way to find out is to look.
 */
test("⚠⚠ the report names what was taken WHOLE, separately from what was clipped", () => {
  const s = report({ pages: [page({ glyphsRemoved: 3, segmentsClipped: 2, subpathsDropped: 5 })] as never });
  assert.match(s, /3 characters/);
  assert.match(s, /2 lines clipped/);
  assert.match(s, /5 shapes removed whole/, s);
});

test("⚠ blank paper is an answer, not a failure", () => {
  assert.match(report({ pages: [page({})] as never }), /Nothing was under that region/);
  assert.doesNotMatch(report({ pages: [page({})] as never }), /Erased 0/);
});

/** ⚠ A refused page is byte-identical, so part of what was dragged over is
 *  still there — reported even when something else did come out. */
test("⚠ a refusal is reported beside the erase, never instead of it", () => {
  const s = report({ pages: [page({ glyphsRemoved: 1 })] as never, pagesRefused: 1 });
  assert.match(s, /1 character/);
  assert.match(s, /1 page refused/, s);
});

test("⚠ singular and plural both read correctly", () => {
  const s = report({ pages: [page({ glyphsRemoved: 1, imagesDropped: 1 })] as never });
  assert.match(s, /1 character\b/);
  assert.match(s, /1 image\b/, s);
});
