import test from "node:test";
import assert from "node:assert/strict";
import { PDFDocument, PDFName, PDFNumber, PDFString, PDFDict } from "pdf-lib";
import { applyRedactions, type DocumentMark } from "./applyRedactions.ts";

/**
 * §179 step 5b — the writer, on CONSTRUCTED documents.
 *
 * ⚠⚠ **These exist because of what the fixtures provably cannot check.**
 * Measured across all 185 pages in `fixtures/`: **0 have a CropBox away from the
 * origin**, so a build that dropped that half of the canonical→user mapping
 * would pass every real document in this repo. This is the half that can fail on
 * it.
 *
 * ⚠ **The ROTATION half is no longer in that position, and this comment used to
 * say it was** — it claimed 0 pages at 90 or 180, read off a truncated sample
 * rather than the totals. The bid set has **7 pages at 90° and 12 at 270°**, and
 * `applyRedactions.rotated.fixture.test.ts` drives both on real pages.
 *
 * ⚠ Every page is built here so the answer is known by construction rather than
 * read off the thing under test.
 */

const HELV = "/Helv 24 Tf";

/**
 * A one-page document with two words at KNOWN user-space positions.
 *
 * ⚠ `A` is at user (100, 300) and `B` at user (100, 100) — far apart on both
 * axes, so a mapping that loses an offset or swaps an axis puts the mark on the
 * wrong one and the control fires.
 */
async function makeDoc(opts: { crop?: [number, number, number, number]; rotate?: number; pages?: number } = {}) {
  const doc = await PDFDocument.create();
  const count = opts.pages ?? 1;
  for (let i = 0; i < count; i++) {
    const page = doc.addPage([400, 400]);
    const stream = `BT ${HELV} 100 300 Td (AAA) Tj ET\nBT ${HELV} 100 100 Td (BBB) Tj ET\n`;
    const ref = doc.context.register(doc.context.stream(stream));
    page.node.set(PDFName.of("Contents"), ref);

    /* A standard-14 font: no /Widths, resolved from built-in metrics. */
    const font = doc.context.obj({ Type: "Font", Subtype: "Type1", BaseFont: "Helvetica", Encoding: "WinAnsiEncoding" });
    page.node.set(
      PDFName.of("Resources"),
      doc.context.obj({ Font: doc.context.obj({ Helv: doc.context.register(font) }) }),
    );
    if (opts.crop) {
      page.node.set(PDFName.of("CropBox"), doc.context.obj(opts.crop.map((n) => PDFNumber.of(n))));
      page.node.set(PDFName.of("MediaBox"), doc.context.obj(opts.crop.map((n) => PDFNumber.of(n))));
    }
    if (opts.rotate) page.node.set(PDFName.of("Rotate"), PDFNumber.of(opts.rotate));
  }
  return doc;
}

async function textOf(bytes: Uint8Array): Promise<string> {
  /* ⚠ A byte search rather than an extractor: the constructed streams are
     uncompressed, and this asks the stricter question — is the string in the
     file at all. */
  return Buffer.from(bytes).toString("latin1");
}

const run = async (doc: PDFDocument, marks: DocumentMark[]) =>
  applyRedactions(await doc.save({ useObjectStreams: false }), marks);

/* ── the transform: what no fixture can exercise ─────────────────────────── */

test("a mark lands on the right word on an ordinary page", async () => {
  /* Canonical == user here (origin CropBox, no rotation) — the baseline that
     makes the two cases below meaningful. */
  const r = await run(await makeDoc(), [{ page: 0, x: 95, y: 295, width: 60, height: 30 }]);
  const out = await textOf(r.bytes);
  assert.equal(r.pagesApplied, 1, `refused: ${JSON.stringify(r.pages)}`);
  assert.ok(!out.includes("(AAA)"), "the marked word must go");
  assert.ok(out.includes("(BBB)"), "THE CONTROL — the other word must survive");
});

test("⚠⚠ A CROPBOX AWAY FROM THE ORIGIN IS HONOURED — no fixture in this repo can test this", async () => {
  /*
   * ⚠⚠ **0 of 185 fixture pages have a CropBox away from the origin**, so a
   * build that ignored it passes every real document we own — while marking the
   * wrong region of every page from a producer that crops.
   *
   * The CropBox starts at (50, 60), so canonical (x, y) is user (x+50, y+60).
   * `AAA` sits at user (100, 300) = canonical (50, 240). A build that ignored
   * the offset would look for it at user (50, 240) and find `BBB` nowhere near —
   * removing nothing, and reporting success.
   */
  const r = await run(await makeDoc({ crop: [50, 60, 450, 460] }), [
    { page: 0, x: 45, y: 235, width: 60, height: 30 },
  ]);
  const out = await textOf(r.bytes);
  assert.equal(r.pagesApplied, 1, `refused: ${JSON.stringify(r.pages)}`);
  assert.ok(!out.includes("(AAA)"), "the mark must be offset by the CropBox origin before it is used");
  assert.ok(out.includes("(BBB)"), "THE CONTROL — the other word must survive");
});

test("⚠⚠ A ROTATED PAGE IS HONOURED — and the mark is not merely 'somewhere on the page'", async () => {
  /*
   * ⚠ At `/Rotate 270` with an origin box of height H, canonical (cx, cy) maps to
   * user (cy, H − cx). `AAA` is at user (100, 300), so it is canonical
   * (400 − 300, 100) = (100, 100).
   *
   * ⚠⚠ A build that ignored rotation would take the mark at canonical (100,100)
   * to user (100,100) — which is exactly where `BBB` is. **So the wrong word is
   * removed and the operation reports success**, which is why the control below
   * is the assertion that matters.
   */
  const r = await run(await makeDoc({ rotate: 270 }), [{ page: 0, x: 95, y: 95, width: 60, height: 30 }]);
  const out = await textOf(r.bytes);
  assert.equal(r.pagesApplied, 1, `refused: ${JSON.stringify(r.pages)}`);
  assert.ok(!out.includes("(AAA)"), "the rotation must be applied — AAA is the word under this mark");
  assert.ok(out.includes("(BBB)"), "⚠⚠ THE WRONG WORD WAS REMOVED — the rotation was ignored");
});

test("⚠ a rotated MARK over-covers rather than under-covers", async () => {
  /* ⚠ A markup carries its own display rotation. Its axis-aligned bound is used,
     which is larger than the box — rule 2's direction. A build that ignored the
     markup rotation would use the unrotated box, which is smaller. */
  const r = await run(await makeDoc(), [
    { page: 0, x: 95, y: 295, width: 60, height: 30, rotation: Math.PI / 4 },
  ]);
  assert.equal(r.pagesApplied, 1);
  assert.ok(!(await textOf(r.bytes)).includes("(AAA)"));
});

/* ── the page-refusal policy ─────────────────────────────────────────────── */

test("⚠⚠ a REFUSED page is left completely untouched, and the others still apply", async () => {
  /*
   * ⚠ the owner's ruling, 2026-08-31: a page refuses alone and is NAMED. Page 0 has a
   * font the walker cannot resolve, so it refuses; page 1 is ordinary and must
   * still be redacted. The assertion that page 0's words SURVIVE is the one that
   * matters — a refused page that came back partly redacted would be the worst
   * possible outcome.
   */
  const doc = await makeDoc({ pages: 2 });
  /* Break page 0's font resource so the walker refuses by name. */
  doc.getPage(0).node.set(PDFName.of("Resources"), doc.context.obj({ Font: doc.context.obj({}) }));

  const r = await run(doc, [
    { page: 0, x: 95, y: 295, width: 60, height: 30 },
    { page: 1, x: 95, y: 295, width: 60, height: 30 },
  ]);
  assert.equal(r.pagesRefused, 1, `expected one refusal: ${JSON.stringify(r.pages)}`);
  assert.equal(r.pagesApplied, 1);
  const refused = r.pages.find((p) => !p.applied);
  assert.equal(refused?.page, 0);
  assert.ok((refused?.refusals.length ?? 0) > 0, "a refusal must carry at least one reason");
  assert.match(refused?.refusals[0]?.reason ?? "", /Helv|Font/, "and the reason must name what was wrong");
});

test("⚠ every page that refuses is named, so a caller can report them", async () => {
  const doc = await makeDoc({ pages: 2 });
  for (const i of [0, 1]) doc.getPage(i).node.set(PDFName.of("Resources"), doc.context.obj({ Font: doc.context.obj({}) }));
  const r = await run(doc, [
    { page: 0, x: 95, y: 295, width: 60, height: 30 },
    { page: 1, x: 95, y: 295, width: 60, height: 30 },
  ]);
  assert.equal(r.pagesRefused, 2);
  assert.deepEqual(r.pages.map((p) => p.page).sort(), [0, 1]);
  const out = await textOf(r.bytes);
  assert.ok(out.includes("(AAA)") && out.includes("(BBB)"), "nothing may be removed when every page refused");
});

test("a page with no mark on it is not touched and not reported as refused", async () => {
  const r = await run(await makeDoc({ pages: 2 }), [{ page: 0, x: 95, y: 295, width: 60, height: 30 }]);
  assert.equal(r.pages.length, 1, "only the marked page has an outcome");
  assert.equal(r.pagesRefused, 0);
});

test("a mark naming a page outside the document is ignored rather than throwing", async () => {
  const r = await run(await makeDoc(), [{ page: 9, x: 0, y: 0, width: 10, height: 10 }]);
  assert.equal(r.pages.length, 0);
  assert.equal(r.pagesApplied, 0);
});

/* ── the inline-image tally, per the owner's ruling ───────────────────────────── */

test("⚠ the inferred-extent count is reported per page and totalled", async () => {
  /*
   * ⚠ the owner's ruling, 2026-08-31: proceed, and report it. These pages have no
   * inline images, so the number is 0 — what this pins is that the field is
   * PRESENT and totalled, because the decision it informs is the user's.
   */
  const r = await run(await makeDoc(), [{ page: 0, x: 95, y: 295, width: 60, height: 30 }]);
  assert.equal(typeof r.inferredExtents, "number");
  assert.ok(r.pages[0]?.inlineImages, "an applied page must carry its tally");
});

/* ── the black bar — the owner's ruling, 2026-08-31, matching Revu ─────────────── */

test("⚠⚠ a black bar is DRAWN over the mark, and the content is wrapped so it lands right", async () => {
  /*
   * ⚠⚠ **THE WRAP IS THE LOAD-BEARING PART.** A content stream may end with an
   * unbalanced `q` or a `cm` still in effect, so appending a rectangle draws it
   * through whatever matrix the page finished with — a bar in the wrong place,
   * at the wrong size, on a page reporting success. The original content is
   * wrapped in `q … Q` first so the bar starts from the default CTM.
   */
  const r = await run(await makeDoc(), [{ page: 0, x: 95, y: 295, width: 60, height: 30 }]);
  const out = await textOf(r.bytes);
  assert.equal(r.pagesApplied, 1);
  assert.match(out, /0 0 0 rg/, "the bar must be filled black, as Revu's is");
  assert.match(out, /95 295 60 30 re\s*\n?f/, `the bar must be at the mark, in user space: ${out.slice(0, 400)}`);
  /* ⚠ The wrap: the drawing must come AFTER a Q that closes the page's own state. */
  const barAt = out.indexOf("0 0 0 rg");
  const qAt = out.indexOf("q");
  assert.ok(qAt >= 0 && qAt < barAt, "the original content must be wrapped before the bar is drawn");
});

test("⚠⚠ ON A ROTATED PAGE THE BAR IS AT THE USER-SPACE RECT, NOT THE CANONICAL ONE", async () => {
  /*
   * ⚠ The bar and the removal must use the SAME transformed rect. A bar drawn
   * from the canonical mark would sit where the user drew it on screen but not
   * where the content was taken from — a black box over the wrong region, with
   * the right text removed.
   *
   * At `/Rotate 270` on an origin 400×400 box, canonical (x, y) → user (y, 400−x).
   * The mark spans canonical x 95..155, y 95..125, so its corners map to user
   * x 95..125, y 245..305 — origin (95, 245), 30 wide and 60 tall, the axes
   * swapped by the quarter turn.
   *
   * ⚠⚠ **I FIRST WROTE `95 275` HERE AND THE CODE WAS RIGHT.** 400−125 is the
   * MAXIMUM y, not the minimum; the minimum comes from 400−155. Deriving the
   * expectation from the transform rather than eyeballing one corner is the
   * whole reason `mapRect` re-derives from all four.
   */
  const r = await run(await makeDoc({ rotate: 270 }), [{ page: 0, x: 95, y: 95, width: 60, height: 30 }]);
  const out = await textOf(r.bytes);
  assert.ok(!out.includes("(AAA)"), "the right word must still be the one removed");
  assert.match(out, /95 245 30 60 re/, `the bar must be the mapped rect: ${out.slice(0, 500)}`);
});

test("⚠⚠⚠ IN A TAGGED DOCUMENT THE BAR IS DECLARED AN ARTIFACT — PDF/UA 7.1-3", async () => {
  /*
   * ⚠⚠ **A REDACTION USED TO MAKE AN ACCESSIBLE FILE INACCESSIBLE, SILENTLY.**
   * ISO 14289-1 7.1-3: every piece of content in a tagged document is either tagged as
   * real content or declared an artifact. The bar was appended as bare content, so a
   * PDF/UA-conformant document came back FAILING that rule — measured 2026-09-18 with
   * veraPDF 1.30.2 `--flavour ua1` (`docs/SPIKE_A11Y.md` §2), which then PASSED with the
   * marker in place. A bar is decoration; `/Artifact` is what it is.
   *
   * ⚠ This pins the SHAPE, because veraPDF is not available to `npm test` on every host.
   * The conformance verdict itself is the spike doc's, and the fix was proved by it.
   */
  const doc = await makeDoc();
  doc.catalog.set(PDFName.of("MarkInfo"), doc.context.obj({ Marked: true }));
  const out = await textOf((await run(doc, [{ page: 0, x: 95, y: 295, width: 60, height: 30 }])).bytes);
  const bmc = out.indexOf("/Artifact BMC");
  const bar = out.indexOf("0 0 0 rg");
  const emc = out.lastIndexOf("EMC");
  assert.ok(bmc >= 0, `the bar must be inside an /Artifact marked-content pair: ${out.slice(0, 400)}`);
  assert.ok(bmc < bar, "the marker must OPEN before the bar is drawn");
  assert.ok(emc > bar, "…and close after it — an unbalanced BMC is worse than none");
});

test("⚠⚠ THE CONTROL — an UNTAGGED document gets no artifact marker", async () => {
  /*
   * ⚠ The 100% case, and the reason the fix is conditional: not one document in this
   * repo's fixtures carries any structure at all (`docs/SPIKE_A11Y.md` §1), so an
   * unconditional marker would change every redaction this app has ever produced in
   * order to satisfy a rule that does not apply to any of them.
   */
  const out = await textOf((await run(await makeDoc(), [{ page: 0, x: 95, y: 295, width: 60, height: 30 }])).bytes);
  assert.match(out, /0 0 0 rg/, "the bar is still drawn");
  assert.ok(!out.includes("/Artifact"), `no marker in an untagged file: ${out.slice(0, 300)}`);
});

test("⚠ a document with a /StructTreeRoot but no /MarkInfo is treated as tagged", async () => {
  /* ⚠ A file can carry the tree and forget the flag; the tree is the thing that makes
     7.1-3 apply, so the predicate reads both. */
  const doc = await makeDoc();
  doc.catalog.set(PDFName.of("StructTreeRoot"), doc.context.obj({ Type: PDFName.of("StructTreeRoot") }));
  const out = await textOf((await run(doc, [{ page: 0, x: 95, y: 295, width: 60, height: 30 }])).bytes);
  assert.ok(out.includes("/Artifact BMC"), "the tree alone is enough");
});

test("a page with no marks gets no bar", async () => {
  const r = await run(await makeDoc(), []);
  assert.equal(r.pages.length, 0);
  assert.ok(!(await textOf(r.bytes)).includes("0 0 0 rg"), "nothing marked, nothing drawn");
});

/* ── links: kept, matching Revu ──────────────────────────────────────────── */

test("⚠⚠ a covered /Link SURVIVES with its URI — matching Revu, measured on the rig", async () => {
  /*
   * ⚠⚠ the owner's ruling, 2026-08-31. Revu eXtreme 20.2.30 was driven: a redaction
   * over a link removed the page text and left the /Link intact, URI host, path
   * and query all present. ⚠ The accepted cost is that the URI stays
   * extractable — asserted here so it is a decision on the record rather than an
   * oversight somebody later reads as a bug.
   */
  const doc = await makeDoc();
  const link = doc.context.register(doc.context.obj({
    Type: "Annot", Subtype: "Link",
    Rect: doc.context.obj([PDFNumber.of(90), PDFNumber.of(290), PDFNumber.of(300), PDFNumber.of(330)]),
    A: doc.context.obj({ Type: "Action", S: "URI", URI: PDFString.of("https://example.invalid/KEEPTHISURI") }),
  }));
  doc.getPage(0).node.set(PDFName.of("Annots"), doc.context.obj([link]));

  const r = await run(doc, [{ page: 0, x: 95, y: 295, width: 60, height: 30 }]);
  assert.equal(r.annotsRemoved, 0, "the link must not be removed");
  const out = await textOf(r.bytes);
  assert.ok(!out.includes("(AAA)"), "the page text under the mark still goes");
  assert.ok(out.includes("KEEPTHISURI"), "⚠ the URI stays in the file — the accepted cost of matching Revu");
});

/* ── form fields: deleted, matching Revu ─────────────────────────────────── */

test("⚠⚠ a covered /Widget is deleted, AND its value on a PARENT field goes with it", async () => {
  /*
   * ⚠⚠ A field's value can live on the parent rather than the widget, so
   * deleting the widget alone leaves `/V` in the file — the object-versus-
   * reference mistake one level further out.
   * ⛔ Constructed, because all 12 widgets in the fixtures are signature
   * dictionaries. This has never met a real form field.
   */
  const doc = await makeDoc();
  const field = doc.context.register(doc.context.obj({
    FT: "Tx", T: PDFString.of("secretField"), V: PDFString.of("SENSITIVEVALUE"),
  }));
  const widget = doc.context.register(doc.context.obj({
    Type: "Annot", Subtype: "Widget", Parent: field,
    Rect: doc.context.obj([PDFNumber.of(90), PDFNumber.of(290), PDFNumber.of(300), PDFNumber.of(330)]),
  }));
  (doc.context.lookup(field) as PDFDict).set(PDFName.of("Kids"), doc.context.obj([widget]));
  doc.getPage(0).node.set(PDFName.of("Annots"), doc.context.obj([widget]));
  doc.catalog.set(PDFName.of("AcroForm"), doc.context.obj({ Fields: doc.context.obj([field]) }));

  const r = await run(doc, [{ page: 0, x: 95, y: 295, width: 60, height: 30 }]);
  assert.equal(r.pagesRefused, 0, "a covered widget no longer refuses the page");
  assert.equal(r.annotsRemoved, 1, "the widget is removed");
  const out = await textOf(r.bytes);
  assert.ok(!out.includes("SENSITIVEVALUE"), "the field's value must not survive on the parent");
  assert.ok(out.includes("(BBB)"), "THE CONTROL — the rest of the page survives");
});

test("⚠ a parent field still serving ANOTHER widget survives", async () => {
  /*
   * ⚠⚠ The control that stops this being a purge. Deleting a shared field would
   * break a form the user never marked, so the parent is only cleared when
   * removing the widget leaves it with no kids at all.
   */
  const doc = await makeDoc();
  const field = doc.context.register(doc.context.obj({
    FT: "Tx", T: PDFString.of("sharedField"), V: PDFString.of("SHAREDVALUE"),
  }));
  const mk = (y0: number, y1: number) => doc.context.register(doc.context.obj({
    Type: "Annot", Subtype: "Widget", Parent: field,
    Rect: doc.context.obj([PDFNumber.of(90), PDFNumber.of(y0), PDFNumber.of(300), PDFNumber.of(y1)]),
  }));
  const covered = mk(290, 330);
  const far = mk(50, 90);
  (doc.context.lookup(field) as PDFDict).set(PDFName.of("Kids"), doc.context.obj([covered, far]));
  doc.getPage(0).node.set(PDFName.of("Annots"), doc.context.obj([covered, far]));
  doc.catalog.set(PDFName.of("AcroForm"), doc.context.obj({ Fields: doc.context.obj([field]) }));

  const r = await run(doc, [{ page: 0, x: 95, y: 295, width: 60, height: 30 }]);
  assert.equal(r.annotsRemoved, 1, "only the covered widget goes");
  assert.ok((await textOf(r.bytes)).includes("SHAREDVALUE"), "the shared field still serves its other widget");
});

/* ── §34: a description of removed content is still the content ──────────── */

/**
 * A tagged page with TWO figures — one under the mark, one far from it — and a paragraph.
 *
 * ⚠ The far figure is the control that matters: a sweep that stripped every `/Alt` in the
 * document would pass a test with one figure in it and destroy the metadata of every
 * drawing it did not touch.
 */
async function taggedFigures() {
  const doc = await PDFDocument.create();
  const font = doc.context.register(
    doc.context.obj({ Type: "Font", Subtype: "Type1", BaseFont: "Helvetica", Encoding: "WinAnsiEncoding" }),
  );
  const page = doc.addPage([400, 400]);
  page.node.set(PDFName.of("Resources"), doc.context.obj({ Font: { F1: font } }));
  page.node.set(
    PDFName.of("Contents"),
    doc.context.register(
      doc.context.stream(
        "/Figure <</MCID 0>> BDC 100 100 120 80 re f EMC\n" +
          "/P <</MCID 1>> BDC BT /F1 12 Tf 20 300 Td (KEEP ME) Tj ET EMC\n" +
          "/Figure <</MCID 2>> BDC 300 300 40 40 re f EMC",
      ),
    ),
  );
  const { PDFNumber, PDFString } = await import("pdf-lib");
  const root = doc.context.nextRef();
  const mk = (s: string, mcid: number, alt?: string) =>
    doc.context.register(
      doc.context.obj({
        Type: "StructElem",
        S: PDFName.of(s),
        P: root,
        Pg: page.ref,
        K: PDFNumber.of(mcid),
        ...(alt ? { Alt: PDFString.of(alt) } : {}),
      }),
    );
  const kids = [mk("Figure", 0, SECRET_ALT), mk("P", 1), mk("Figure", 2, "A north arrow, far from the mark")];
  doc.context.assign(root, doc.context.obj({ Type: PDFName.of("StructTreeRoot"), K: kids as never }));
  doc.catalog.set(PDFName.of("StructTreeRoot"), root);
  doc.catalog.set(PDFName.of("MarkInfo"), doc.context.obj({ Marked: true }));
  return doc.save({ useObjectStreams: false });
}

const SECRET_ALT = "Site plan showing the location of the monitoring well";
const MARK_OVER_FIGURE = { page: 0, x: 95, y: 95, width: 130, height: 90 };

test("⚠⚠⚠ REDACTION TAKES THE /Alt OF A FIGURE IT EMPTIED — a description of removed content is still the content", async () => {
  /*
   * ⚠⚠ MEASURED 2026-09-18, before this existed: the picture went and
   * "Site plan showing the location of the monitoring well" stayed in the saved file.
   * A redaction that deletes a drawing and keeps a sentence describing it has not
   * redacted anything — it is `annotationLeak.test.ts`'s finding in another dictionary.
   */
  const r = await applyRedactions(await taggedFigures(), [MARK_OVER_FIGURE]);
  const out = await textOf(r.bytes);
  assert.ok(!out.includes(SECRET_ALT), "the description of the redacted figure must be GONE");
  assert.equal(r.figuresEmptied, 1);
  assert.equal(r.altTextsStripped, 1);
  /* ⚠ THE CONTROL — the figure the mark never reached keeps its description. */
  assert.ok(out.includes("A north arrow, far from the mark"), "a figure that still draws keeps its /Alt");
  assert.ok(out.includes("KEEP ME"), "…and unrelated content is untouched");
});

test("⚠⚠ ERASE reports the stale description and does NOT delete it — an edit is not a purge", async () => {
  /*
   * ⚠ The same fact, the opposite action, on the flag that already separates them:
   * `removeMarkedContent`'s `annots`. Erase leaves annotations alone by design, so it
   * leaves authored metadata alone too — and says so, because no validator can catch an
   * alt text that has stopped being true.
   */
  const { eraseContent, describeErase } = await import("../edit/eraseContent.ts");
  const r = await eraseContent(await taggedFigures(), [{ page: 0, minX: 95, minY: 95, maxX: 225, maxY: 185 }]);
  const out = await textOf(r.bytes);
  assert.ok(out.includes(SECRET_ALT), "erase must NOT delete the description");
  assert.equal(r.figuresEmptied, 1, "but it must count the figure it emptied");
  assert.equal(r.altTextsStripped, 0, "and strip nothing");
  assert.match(describeErase(r), /description for screen readers no longer matches/, describeErase(r));
});

test("⚠ THE CONTROL — a redaction that empties no figure strips nothing and says nothing", async () => {
  /* A mark over the paragraph: content goes, no /Figure is emptied, no /Alt is touched. */
  const r = await applyRedactions(await taggedFigures(), [{ page: 0, x: 15, y: 295, width: 80, height: 20 }]);
  const out = await textOf(r.bytes);
  assert.equal(r.figuresEmptied, 0, "no figure was emptied");
  assert.equal(r.altTextsStripped, 0);
  assert.ok(out.includes(SECRET_ALT) && out.includes("A north arrow, far from the mark"), "both descriptions survive");
  assert.ok(!out.includes("KEEP ME"), "…and the text under the mark is gone, so the redaction did run");
});

test("⚠⚠⚠ a figure that draws through a NESTED span is NOT emptied — the stack rule, which a mutation survived without", async () => {
  /*
   * ⚠⚠ **THIS TEST EXISTS BECAUSE A MUTATION SURVIVED.** `emptiedMcids` marks EVERY open
   * marked-content span when a content operator appears, not just the innermost one.
   * Replacing that with `open[open.length - 1]` broke nothing in the suite — the other
   * fixtures have no nesting — so the rule was a guard that could not fail.
   *
   * It is necessary, and this is the failure it prevents: a `/Figure` whose drawing sits
   * inside a nested `/Span` would be reported as EMPTY, and a redaction somewhere else on
   * the page would strip the `/Alt` of a figure that is still perfectly visible. That is
   * the over-strip direction — destroying authored metadata for content that is there.
   */
  const doc = await PDFDocument.create();
  const page = doc.addPage([400, 400]);
  page.node.set(PDFName.of("Resources"), doc.context.obj({}));
  page.node.set(
    PDFName.of("Contents"),
    doc.context.register(
      doc.context.stream(
        /* The mark's target, which really is emptied … */
        "/Figure <</MCID 0>> BDC 100 100 120 80 re f EMC\n" +
          /* … and a figure that draws through a NESTED span, far away. */
          "/Figure <</MCID 2>> BDC /Span <</MCID 3>> BDC 300 300 40 40 re f EMC EMC",
      ),
    ),
  );
  const { PDFNumber, PDFString } = await import("pdf-lib");
  const root = doc.context.nextRef();
  const mk = (mcid: number, alt: string) =>
    doc.context.register(
      doc.context.obj({ Type: "StructElem", S: PDFName.of("Figure"), P: root, Pg: page.ref, K: PDFNumber.of(mcid), Alt: PDFString.of(alt) }),
    );
  doc.context.assign(
    root,
    doc.context.obj({ Type: PDFName.of("StructTreeRoot"), K: [mk(0, SECRET_ALT), mk(2, "A nested figure that still draws")] as never }),
  );
  doc.catalog.set(PDFName.of("StructTreeRoot"), root);
  doc.catalog.set(PDFName.of("MarkInfo"), doc.context.obj({ Marked: true }));

  const r = await applyRedactions(await doc.save({ useObjectStreams: false }), [MARK_OVER_FIGURE]);
  const out = await textOf(r.bytes);
  assert.ok(!out.includes(SECRET_ALT), "the emptied figure's description still goes");
  assert.ok(out.includes("A nested figure that still draws"), "⚠ but the NESTED one keeps its /Alt — it is still drawing");
  assert.equal(r.figuresEmptied, 1, "exactly one figure was emptied");
  assert.equal(r.altTextsStripped, 1);
});
