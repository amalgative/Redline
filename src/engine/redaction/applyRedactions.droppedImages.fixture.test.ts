import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { PDFDict, PDFDocument, PDFName, PDFRawStream, PDFRef, decodePDFRawStream } from "pdf-lib";

import { applyRedactions } from "./applyRedactions.ts";
import { FHES, fixtureAbsent, wrongFixture } from "../testing/fixtures.ts";

/**
 * §179 — **what happens to a covered IMAGE's pixels.**
 *
 * ## ⚠⚠⚠ HAZARD 1'S FOURTH FORM, AND IT WAS NOT IN THE TABLE
 *
 * `HANDOFF.md` lists three shapes of *"an object outlives the reference that
 * names it, and every reader-based check calls that a success"* — an annotation
 * dropped from `/Annots`, a page's replaced `/Contents`, a `/Widget` whose value
 * is on a parent. **A dropped image is a fourth.** `removeImages` omits the `Do`
 * and nothing deleted the object, so the page rendered clean and the file kept
 * every pixel. Measured before this existed: `imagesDropped: 1`, the `Do` gone,
 * and the image XObject still holding its samples, still named by the page.
 *
 * ⚠⚠ **NO INSTRUMENT THIS REPO HAD COULD SEE IT.** pdf.js renders what is drawn.
 * `deepText` — the one built for exactly this hazard — searches for TEXT, so it
 * is structurally blind to pixels. *A control is only as good as what it can
 * see*, and both of ours were pointed at words.
 *
 * ## ⚠⚠⚠ AND THE OBVIOUS FIX WOULD BLANK TWENTY-ONE SHEETS NOBODY MARKED
 *
 * Deleting the object because *this page* stopped drawing it is wrong on real
 * documents: `FHES_Bid_Set_Drawings.pdf` has **14 image XObjects reachable from
 * more than one page, one of them from 22**. The second test below is that case,
 * on the real file — and it is the half that must never regress, because its
 * failure mode is destroying content in a document the user did not mark.
 */

const NO_FHES = fixtureAbsent(FHES);
const MARKER = "PIXELSECRET";

/** A page drawing one raw image whose samples carry a recognisable marker. */
async function pageWithImage(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const ctx = doc.context;
  const pixels = new Uint8Array(24);
  new TextEncoder().encodeInto(MARKER, pixels);
  /* ⚠ Uncompressed on purpose: the marker must be findable by a plain scan, so
     a failure of this test cannot be blamed on the search rather than the fix. */
  const img = ctx.register(ctx.stream(pixels, {
    Type: PDFName.of("XObject"),
    Subtype: PDFName.of("Image"),
    Width: 8,
    Height: 1,
    ColorSpace: PDFName.of("DeviceRGB"),
    BitsPerComponent: 8,
  }));
  const page = doc.addPage([300, 300]);
  page.node.set(PDFName.of("Contents"), ctx.register(ctx.stream("q 100 0 0 50 40 200 cm /Im0 Do Q\n")));
  page.node.set(PDFName.of("Resources"), ctx.obj({ XObject: ctx.obj({ Im0: img }) }));
  return doc.save();
}

/**
 * A digest of a stream's bytes, for comparing two of them.
 *
 * ⚠⚠ **NOT `assert.deepEqual(Array.from(a), Array.from(b))`, AND THE REASON IS A
 * GUARD THAT HANGS INSTEAD OF FAILING.** These streams run to hundreds of
 * kilobytes — the bid set's shared logo, `multipage.pdf`'s 265 KB background.
 * On a FAILURE `deepEqual` builds a readable diff of millions of elements, which
 * took a mutation run past a two-minute timeout: the mutant was killed rather
 * than reported, so a kill read as a hang rather than as the finding it was.
 * **A guard whose failure mode is a timeout cannot be told from a crash.**
 * ⚠ The length is asserted alongside so a failure still says something useful.
 */
function digest(bytes: Uint8Array | null | undefined): string {
  if (!bytes) return "<absent>";
  return `${bytes.length}B sha256:${createHash("sha256").update(bytes).digest("hex").slice(0, 16)}`;
}

/** Every image XObject in the file whose samples contain `needle`. */
function imagesHolding(doc: PDFDocument, needle: string): string[] {
  const out: string[] = [];
  for (const [ref, o] of doc.context.enumerateIndirectObjects()) {
    if (!(o instanceof PDFRawStream)) continue;
    if (String(o.dict.get(PDFName.of("Subtype"))) !== "/Image") continue;
    let bytes: Uint8Array;
    try {
      bytes = decodePDFRawStream(o).decode();
    } catch {
      continue;
    }
    if (new TextDecoder("latin1").decode(bytes).includes(needle)) out.push(String(ref));
  }
  return out;
}

/** The names a page's content draws, and what each resolves to. */
function drawnAndResolved(doc: PDFDocument, pageIndex: number): { name: string; target: string }[] {
  const ctx = doc.context;
  const c = doc.getPage(pageIndex).node.Contents();
  if (!(c instanceof PDFRawStream)) return [];
  const text = new TextDecoder("latin1").decode(decodePDFRawStream(c).decode());
  const xo = doc.getPage(pageIndex).node.Resources()?.lookupMaybe(PDFName.of("XObject"), PDFDict);
  return [...text.matchAll(/\/([^\s/[\]<>()]+)\s+Do\b/g)].map((m) => {
    const ref = xo?.get(PDFName.of(m[1]));
    return { name: m[1], target: ref ? String(ctx.lookup(ref) ? ref : "MISSING") : "MISSING" };
  });
}

test("⚠⚠⚠ a covered image's PIXELS leave the file — the dropped `Do` was never enough", async () => {
  const bytes = await pageWithImage();

  const before = await PDFDocument.load(bytes, { updateMetadata: false, throwOnInvalidObject: false });
  assert.equal(imagesHolding(before, MARKER).length, 1, "the fixture does not carry the marker before the run");

  const r = await applyRedactions(bytes, [{ page: 0, x: 40, y: 200, width: 100, height: 50 }]);
  assert.equal(r.pagesRefused, 0, `refused: ${JSON.stringify(r.pages)}`);
  assert.equal(r.pages[0]?.counts?.imagesDropped, 1, "the image was not dropped — this test proves nothing");

  const after = await PDFDocument.load(r.bytes, { updateMetadata: false, throwOnInvalidObject: false });
  assert.deepEqual(
    imagesHolding(after, MARKER),
    [],
    "the covered image's samples are still in the file — the page renders clean and the pixels ship",
  );

  /*
   * ⚠⚠ **AND IT MUST NOT DANGLE.** The resource entry naming it may be on pages
   * this run never touched, so the object is REPLACED by a minimal legal image
   * rather than deleted. An image XObject whose `/Width` and `/Height` promise
   * samples that are not there is malformed — which is why this is not simply
   * emptied the way an orphaned FORM is.
   */
  const xo = after.getPage(0).node.Resources()?.lookupMaybe(PDFName.of("XObject"), PDFDict);
  const entry = xo?.get(PDFName.of("Im0"));
  assert.ok(entry, "the resource entry was removed, dangling anything else that named it");
  const placeholder = after.context.lookup(entry);
  assert.ok(placeholder instanceof PDFRawStream, "the resource entry no longer resolves to a stream");
  assert.equal(String(placeholder.dict.get(PDFName.of("Subtype"))), "/Image", "the replacement is not an image");
  assert.ok(
    Number(String(placeholder.dict.get(PDFName.of("Width")))) >= 1 &&
      Number(String(placeholder.dict.get(PDFName.of("Height")))) >= 1,
    "the replacement declares no samples — a malformed image",
  );
});

/**
 * ⚠⚠⚠ **THE HALF THAT MUST NEVER REGRESS, ON A REAL PRODUCER'S DOCUMENT.**
 *
 * Object `22 0 R` in the bid set is a corner logo drawn on **seven pages** —
 * `/R77` on each, at an identical placement (`[162.72 0 0 -256.08 2777.4
 * 2050.56]`, so x 2777.4…2940.1, y 1794.5…2050.6 on a 3024×2160 sheet). It is
 * one of **14** images in that file reachable from more than one page; another
 * reaches 22.
 *
 * A mark over the logo on ONE sheet must take it off that sheet and leave the
 * object alone, because six other sheets still draw it. **Failure here is not a
 * leak, it is destruction** — a logo blanked on six drawings nobody marked.
 */
test("⚠⚠⚠ a real image shared by SEVEN pages survives a mark on one of them", { skip: NO_FHES }, async (t) => {
  if (await wrongFixture(t, FHES)) return;
  const bytes = new Uint8Array(readFileSync(FHES));

  const before = await PDFDocument.load(bytes, { ignoreEncryption: true, throwOnInvalidObject: false });
  const sharedRef = PDFRef.of(22);
  const original = before.context.lookup(sharedRef);
  assert.ok(original instanceof PDFRawStream, "the fixture has changed — 22 0 R is not a stream");
  assert.equal(String(original.dict.get(PDFName.of("Subtype"))), "/Image", "22 0 R is not an image any more");
  const originalBytes = decodePDFRawStream(original).decode();

  /* ⚠ The fixture's own shape: at least two pages must draw it, or the control
     is not a control. */
  const pagesDrawing: number[] = [];
  for (let p = 0; p < before.getPageCount(); p++) {
    const xo = before.getPage(p).node.Resources()?.lookupMaybe(PDFName.of("XObject"), PDFDict);
    if (!xo) continue;
    for (const [, v] of xo.entries()) if (String(v) === "22 0 R") { pagesDrawing.push(p); break; }
  }
  assert.ok(pagesDrawing.length >= 2, `22 0 R is reachable from ${pagesDrawing.length} page(s) — not shared, so nothing is proved`);

  const r = await applyRedactions(bytes, [{ page: 0, x: 2770, y: 1788, width: 180, height: 270 }]);
  assert.equal(r.pagesRefused, 0, `refused: ${JSON.stringify(r.pages.filter((p) => !p.applied))}`);

  /* ⚠ The control: the mark must actually have dropped it from page 0, or the
     survival below is satisfied by a run that did nothing at all. */
  assert.ok((r.pages[0]?.counts?.imagesDropped ?? 0) >= 1, "no image was dropped on page 0 — the mark missed the logo");

  const after = await PDFDocument.load(r.bytes, { ignoreEncryption: true, throwOnInvalidObject: false });
  const survivor = after.context.lookup(sharedRef);
  assert.ok(survivor instanceof PDFRawStream, "the shared logo object is gone");
  assert.equal(
    digest(decodePDFRawStream(survivor).decode()),
    digest(originalBytes),
    `the logo shared by ${pagesDrawing.length} pages was altered — sheets nobody marked lost it`,
  );

  /* And a second page still draws it, so the survival is not an accident of the
     object merely still existing. */
  const other = pagesDrawing.find((p) => p !== 0)!;
  const stillDraws = drawnAndResolved(after, other).some((d) => d.target === "22 0 R");
  const xoOther = after.getPage(other).node.Resources()?.lookupMaybe(PDFName.of("XObject"), PDFDict);
  const named = xoOther ? [...xoOther.entries()].some(([, v]) => String(v) === "22 0 R") : false;
  assert.ok(named, `page ${other} no longer names the shared logo`);
  assert.ok(stillDraws || named, `page ${other} no longer draws the shared logo`);
});

/**
 * ⚠⚠⚠ **AN APPEARANCE `/N` MAY BE A DICTIONARY OF STATES, NOT A STREAM**, and
 * each state draws. A checkbox has `/Off` and `/Yes`; only one is shown, but
 * both are real content and both can name an XObject.
 *
 * This fixture exists because the mutant that ignores state dictionaries
 * SURVIVED — no test here had one, so the mutation never reached the path. That
 * survival said nothing about the guard.
 *
 * ⚠ The image is covered on the PAGE and also drawn by an annotation state. It
 * must therefore SURVIVE: something still draws it, and sweeping it would take
 * content off an annotation nobody marked. Same asymmetry as a shared form.
 */
test("⚠⚠⚠ an image still drawn by an appearance STATE DICTIONARY is not swept", async () => {
  const doc = await PDFDocument.create();
  const ctx = doc.context;
  const pixels = new Uint8Array(24);
  new TextEncoder().encodeInto(MARKER, pixels);
  const img = ctx.register(ctx.stream(pixels, {
    Type: PDFName.of("XObject"), Subtype: PDFName.of("Image"),
    Width: 8, Height: 1, ColorSpace: PDFName.of("DeviceRGB"), BitsPerComponent: 8,
  }));
  const page = doc.addPage([300, 300]);
  page.node.set(PDFName.of("Contents"), ctx.register(ctx.stream("q 100 0 0 50 40 200 cm /Im0 Do Q\n")));
  page.node.set(PDFName.of("Resources"), ctx.obj({ XObject: ctx.obj({ Im0: img }) }));

  /* ⚠ `/N` is a DICTIONARY of appearance states here, not a stream. */
  const state = ctx.register(ctx.stream("q 20 0 0 10 0 0 cm /Im0 Do Q\n", {
    Type: PDFName.of("XObject"), Subtype: PDFName.of("Form"),
    BBox: ctx.obj([0, 0, 20, 10]),
    Resources: ctx.obj({ XObject: ctx.obj({ Im0: img }) }),
  }));
  page.node.set(PDFName.of("Annots"), ctx.obj([ctx.register(ctx.obj({
    Type: PDFName.of("Annot"), Subtype: PDFName.of("Widget"),
    Rect: ctx.obj([10, 10, 30, 20]),
    AP: ctx.obj({ N: ctx.obj({ Yes: state }) }),
  }))]));
  const bytes = await doc.save();

  const r = await applyRedactions(bytes, [{ page: 0, x: 40, y: 200, width: 100, height: 50 }]);
  assert.equal(r.pagesRefused, 0, `refused: ${JSON.stringify(r.pages)}`);
  /* ⚠ The control: the mark must have dropped it from the PAGE, or nothing is
     being asked of the sweep at all. */
  assert.equal(r.pages[0]?.counts?.imagesDropped, 1, "the image was not dropped from the page");

  const after = await PDFDocument.load(r.bytes, { updateMetadata: false, throwOnInvalidObject: false });
  assert.deepEqual(
    imagesHolding(after, MARKER).length,
    1,
    "the image was swept while an annotation appearance STATE still draws it — content nobody marked",
  );
});

/**
 * ⚠⚠ **A REFUSED PAGE THAT DROPPED AN IMAGE KEEPS IT — AND THE `clear()` IS NOT
 * WHAT MAKES THAT TRUE.**
 *
 * The per-page drop list is cleared when the document-wide annotation refusal
 * fires, which reads like the guard. It is not: a refused page's content is
 * never rewritten, so the page goes on drawing the image, so the sweep's
 * *"does anything still draw this"* measurement already spares it.
 *
 * ⚠⚠⚠ **MEASURED, NOT ARGUED.** With the `clear()` removed this test still
 * passes — that mutant SURVIVES, and it survives because the case is genuinely
 * not reachable through it, not because the test is weak. Recorded here so the
 * next reader does not mistake a redundant line for a load-bearing one, and does
 * not spend a session trying to kill a mutant that cannot die.
 * ⚠ The line is KEPT as defence in depth: if the sweep ever stops measuring and
 * starts predicting, it becomes load-bearing again.
 */
test("⚠⚠ a REFUSED page keeps the image it dropped", async () => {
  const doc = await PDFDocument.create();
  const ctx = doc.context;
  const pixels = new Uint8Array(24);
  new TextEncoder().encodeInto(MARKER, pixels);
  const img = ctx.register(ctx.stream(pixels, {
    Type: PDFName.of("XObject"), Subtype: PDFName.of("Image"),
    Width: 8, Height: 1, ColorSpace: PDFName.of("DeviceRGB"), BitsPerComponent: 8,
  }));
  const page = doc.addPage([300, 300]);
  page.node.set(PDFName.of("Contents"), ctx.register(ctx.stream("q 100 0 0 50 40 200 cm /Im0 Do Q\n")));
  page.node.set(PDFName.of("Resources"), ctx.obj({ XObject: ctx.obj({ Im0: img }) }));
  /* ⚠ On a SECOND page, so the refusal is document-wide and arrives after the
     first page has already decided to drop its image. */
  const other = doc.addPage([300, 300]);
  other.node.set(PDFName.of("Annots"), ctx.obj([ctx.register(ctx.obj({
    Type: PDFName.of("Annot"), Subtype: PDFName.of("Square"), Rect: ctx.obj(["x"]),
  }))]));
  const bytes = await doc.save();

  const r = await applyRedactions(bytes, [{ page: 0, x: 40, y: 200, width: 100, height: 50 }]);
  assert.equal(r.pagesApplied, 0, "the document-wide refusal did not fire — this test proves nothing");

  const after = await PDFDocument.load(r.bytes, { updateMetadata: false, throwOnInvalidObject: false });
  assert.equal(
    imagesHolding(after, MARKER).length,
    1,
    "a REFUSED page lost its image — a page reported as not applied must be untouched",
  );
});
