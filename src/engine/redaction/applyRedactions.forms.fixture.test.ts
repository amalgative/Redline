import test from "node:test";
import assert from "node:assert/strict";
import { PDFDocument, PDFDict, PDFName, PDFNull, PDFNumber, PDFRawStream, StandardFonts, decodePDFRawStream } from "pdf-lib";
import { deflateSync } from "node:zlib";
import { createCanvas } from "@napi-rs/canvas";
// ⚠⚠ pdf.js 6 rasterises through Path2D, which Node does not have — without
// this the failure is a bare ReferenceError from inside page.render().
import { pdfCanvasGlobalsInstalled } from "../testing/pdfCanvasGlobals.ts";
void pdfCanvasGlobalsInstalled;

import { applyRedactions } from "./applyRedactions.ts";
import { deepText } from "../testing/deepText.ts";
import * as pdfjsLib from "pdfjs-dist";
import { workerSrcForTest } from "../render/workerSrcForTest.ts";

pdfjsLib.GlobalWorkerOptions.workerSrc = workerSrcForTest();

/**
 * ⚠⚠ **THE SECOND INSTRUMENT, AND IT ANSWERS A DIFFERENT QUESTION.** `deepText`
 * reads BYTES: it finds a word in a stream that no reader could decode, and in a
 * form whose `/Resources` were lost so nothing can draw it. Both are corrupt
 * outputs that "the surviving word is still in the bytes" calls healthy.
 * Measured: two mutants — carrying `/Filter` onto the rewritten uncompressed
 * stream, and dropping `/Resources` from the carried keys — SURVIVED a
 * bytes-only oracle and are killed by this one.
 */
async function extract(bytes: Uint8Array): Promise<string> {
  const pdf = await pdfjsLib.getDocument({ data: Uint8Array.from(bytes) }).promise;
  const content = await (await pdf.getPage(1)).getTextContent();
  const out = (content.items as { str: string }[]).map((i) => i.str).join(" ");
  await pdf.loadingTask.destroy();
  return out;
}

/**
 * §179 — **the form XObject descent, through the SHIPPED writer.**
 *
 * `redactPage.test.ts` proves the decision; this proves the pdf-lib bridge that
 * carries it into a saved file, which is a different thing and the place the
 * feature is actually used.
 *
 * ## ⚠⚠⚠ THE ORACLE IS `deepText`, AND NOTHING ELSE WOULD DO
 *
 * The words live inside a FORM's stream. A run that rewrites the page's
 * `/Contents` and drops the form leaves a file whose visible content is clean
 * and whose bytes still carry every covered word — and **pdf.js calls that a
 * success**, because it reads the live objects and the form now draws nothing
 * there. A plain byte search cannot see it either: streams are compressed.
 * `deepText` walks every indirect object and decodes every stream, which is the
 * only instrument in this repo that can tell the two apart.
 *
 * ⚠ Generated, not a real fixture — but the reason recorded here was FALSE and
 * is corrected rather than deleted. It said *"this repo has 20 form XObjects and
 * none of them shows text, so no document here can exercise the descent at
 * all"*. **Five do**: `/BBA2` on FHES pages 63-67, each drawing `(12-31-25) Tj`,
 * and that file has been in `fixtures/` since 2026-07-27 — a month before the
 * census that missed it. The real-document control is
 * `applyRedactions.formsReal.fixture.test.ts`, and
 * `tools/fixture-scan/wanted.mjs` answers the question mechanically now.
 * ⚠ These generated cases are still worth their place: they reach shapes no
 * fixture here contains — a compressed form, a malformed `/BBox`, a colliding
 * clone name — which is a different claim from the one that used to stand here.
 */

/**
 * A page whose text lives inside a form XObject.
 *
 * ⚠ The form carries its OWN `/Resources` naming the same font, because a form's
 * fonts are looked up in its own dictionary — a form whose `/F1` does not
 * resolve makes the walker refuse, and the page would then refuse for a reason
 * that has nothing to do with the descent, passing "the word is gone" for
 * entirely the wrong reason.
 */
async function pageWithFormText(opts: { twice?: boolean } = {}) {
  const doc = await PDFDocument.create();
  const page = doc.addPage([300, 300]);
  const ctx = doc.context;
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const res = ctx.obj({ Font: ctx.obj({ F1: font.ref }) });
  const form = ctx.stream("BT /F1 12 Tf 1 0 0 1 10 10 Tm (SECRETWORD) Tj ET\n", {
    Type: PDFName.of("XObject"),
    Subtype: PDFName.of("Form"),
    BBox: ctx.obj([0, 0, 200, 60]),
    Resources: res,
  });
  const formRef = ctx.register(form);
  /* ⚠ Drawn at (40,200); the text sits at form (10,10), so the word lands near
     page (50,210). The second placement in the `twice` case is deliberately
     somewhere the mark does NOT reach. */
  const draw = opts.twice
    ? "q 1 0 0 1 40 200 cm /Fm0 Do Q q 1 0 0 1 10 10 cm /Fm0 Do Q\n"
    : "q 1 0 0 1 40 200 cm /Fm0 Do Q\n";
  page.node.set(PDFName.of("Contents"), ctx.register(ctx.stream(draw)));
  page.node.set(
    PDFName.of("Resources"),
    ctx.obj({ XObject: ctx.obj({ Fm0: formRef }), Font: ctx.obj({ F1: font.ref }) }),
  );
  return { bytes: await doc.save() };
}

test("⚠⚠⚠ a word inside a FORM is gone from the SAVED BYTES, not just from the page", async () => {
  const { bytes } = await pageWithFormText();

  const before = await deepText(bytes);
  assert.ok(before.includes("SECRETWORD"), "the generated fixture does not carry the word — it proves nothing");

  /* The form is drawn at (40,200) and its text sits at form (10,10), so the word
     is at roughly page (50,210). Mark generously around it. */
  const r = await applyRedactions(bytes, [{ page: 0, x: 40, y: 200, width: 160, height: 50 }]);
  assert.equal(r.pagesRefused, 0, `refused: ${JSON.stringify(r.pages)}`);
  assert.equal(r.pagesApplied, 1);

  const after = await deepText(r.bytes!);
  assert.ok(
    !after.includes("SECRETWORD"),
    "the word is STILL IN THE SAVED BYTES — the form stream was not written back, and pdf.js would call this clean",
  );
});

/**
 * ⚠⚠ THE CONTROL. "The word is gone" is also what a run that REFUSED the page
 * and returned the original bytes would produce if the word were never there —
 * and what a build that erased the whole form would produce too. This proves the
 * page was applied and the form still DRAWS.
 */
test("⚠⚠ …and the form is still there — the descent redacts INSIDE it, it does not delete it", async () => {
  const { bytes } = await pageWithFormText();
  const r = await applyRedactions(bytes, [{ page: 0, x: 40, y: 200, width: 160, height: 50 }]);
  assert.equal(r.pagesApplied, 1);
  const out = await PDFDocument.load(r.bytes!);
  const page = out.getPage(0);
  const res = page.node.Resources();
  const xo = res?.lookupMaybe(PDFName.of("XObject"), PDFDict);
  assert.ok(xo?.get(PDFName.of("Fm0")), "the form XObject was removed rather than redacted inside");
});

test("⚠ a mark nowhere near the form leaves the word alone", async () => {
  const { bytes } = await pageWithFormText();
  const r = await applyRedactions(bytes, [{ page: 0, x: 250, y: 10, width: 20, height: 20 }]);
  assert.equal(r.pagesRefused, 0, `refused: ${JSON.stringify(r.pages)}`);
  const after = await deepText(r.bytes!);
  assert.ok(after.includes("SECRETWORD"), "a mark that reaches nothing removed the word anyway");
});

/**
 * ⚠⚠⚠ The shared-object hazard, through the real writer: a form drawn TWICE
 * must refuse rather than redact the placement nobody marked.
 */
/**
 * ⚠⚠⚠ **THE SHARED-STREAM HAZARD, THROUGH THE REAL WRITER.** `/Fm0` is drawn
 * twice — once under the mark at (40,200), once at (10,10) which no mark
 * reaches. Redacting the shared stream would take the word out of BOTH, which is
 * content nobody marked. This refused the page until cloning landed.
 */
test("⚠⚠⚠ a form drawn twice is CLONED — the marked copy is redacted, the other is not", async () => {
  const { bytes } = await pageWithFormText({ twice: true });
  const r = await applyRedactions(bytes, [{ page: 0, x: 40, y: 200, width: 160, height: 50 }]);
  assert.equal(r.pagesRefused, 0, `refused: ${JSON.stringify(r.pages)}`);
  assert.equal(r.pagesApplied, 1);

  /*
   * ⚠⚠ THE WORD MUST STILL BE IN THE FILE, and that is the whole point: the
   * UNMARKED placement still draws it. A build that redacted the shared stream
   * would pass "the marked one is gone" and silently delete the other.
   */
  const after = await deepText(r.bytes!);
  assert.ok(after.includes("SECRETWORD"), "the UNMARKED placement lost its word — the shared stream was rewritten");

  /* And the marked placement draws a DIFFERENT form now. */
  const out = await PDFDocument.load(r.bytes!);
  const res = out.getPage(0).node.Resources();
  const xo = res?.lookupMaybe(PDFName.of("XObject"), PDFDict);
  const names = xo ? [...xo.keys()].map((k) => k.asString()) : [];
  const cloneName = names.find((n) => n.startsWith("/AmedRedacted"));
  assert.ok(cloneName, `no clone was registered (${names.join(" ")})`);
  assert.ok(names.includes("/Fm0"), "the original form was removed rather than kept for the other placement");

  /*
   * ⚠⚠ **THE CLONE MUST CARRY THE ORIGINAL'S GEOMETRY.** A clone with a
   * different `/BBox` or `/Matrix` draws in a different PLACE or at a different
   * SIZE, so the marked placement would move on the page while reporting a clean
   * redaction — and every text-based instrument would call that a success.
   * Measured: dropping the carried dict survives a bytes-only check.
   */
  const orig = out.context.lookup(xo!.get(PDFName.of("Fm0")));
  const clone = out.context.lookup(xo!.get(PDFName.of(cloneName!.slice(1))));
  assert.ok(orig instanceof PDFRawStream && clone instanceof PDFRawStream, "the original or the clone is not a stream");
  assert.equal(
    String(clone.dict.get(PDFName.of("BBox"))),
    String(orig.dict.get(PDFName.of("BBox"))),
    "the clone has a different /BBox — the marked placement will draw somewhere else",
  );
  assert.equal(
    String(clone.dict.get(PDFName.of("Subtype"))),
    "/Form",
    "the clone is not a form XObject",
  );
  assert.ok(clone.dict.get(PDFName.of("Resources")), "the clone lost its /Resources and can draw nothing");
});

/**
 * ⚠⚠⚠ **A CLONE NAME THAT COLLIDES REPOINTS SOMEBODY ELSE'S `Do`.** If the
 * producer already used `/AmedRedacted0`, overwriting it hands the redacted copy
 * to whatever else was drawing that resource — content removed from a placement
 * nobody marked, which is the exact hazard cloning exists to avoid.
 * ⚠ Measured: without a colliding name in the fixture this is unreachable, and
 * the mutation that drops the collision check survives.
 */
test("⚠⚠⚠ a clone name never collides with one the producer already used", async () => {
  const doc = await PDFDocument.create();
  const page = doc.addPage([300, 300]);
  const ctx = doc.context;
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const res = ctx.obj({ Font: ctx.obj({ F1: font.ref }) });
  const form = ctx.stream("BT /F1 12 Tf 1 0 0 1 10 10 Tm (SECRETWORD) Tj ET\n", {
    Type: PDFName.of("XObject"), Subtype: PDFName.of("Form"),
    BBox: ctx.obj([0, 0, 200, 60]), Resources: res,
  });
  /* ⚠ A DECOY already occupying the first name the cloner would choose. */
  const decoy = ctx.stream("BT /F1 12 Tf 1 0 0 1 10 10 Tm (DECOYKEEP) Tj ET\n", {
    Type: PDFName.of("XObject"), Subtype: PDFName.of("Form"),
    BBox: ctx.obj([0, 0, 200, 60]), Resources: res,
  });
  page.node.set(
    PDFName.of("Contents"),
    ctx.register(ctx.stream("q 1 0 0 1 40 200 cm /Fm0 Do Q q 1 0 0 1 10 10 cm /Fm0 Do Q\n")),
  );
  page.node.set(PDFName.of("Resources"), ctx.obj({
    XObject: ctx.obj({ Fm0: ctx.register(form), AmedRedacted0: ctx.register(decoy) }),
    Font: ctx.obj({ F1: font.ref }),
  }));
  const r = await applyRedactions(await doc.save(), [{ page: 0, x: 40, y: 200, width: 160, height: 50 }]);
  assert.equal(r.pagesRefused, 0, `refused: ${JSON.stringify(r.pages)}`);
  /*
   * ⚠⚠ **WHAT THE NAME RESOLVES TO, NOT WHETHER THE WORD IS IN THE FILE.**
   * Overwriting a dictionary ENTRY leaves the decoy's stream object in the
   * bytes, so `deepText` finds DECOYKEEP either way — measured, and that is why
   * the first version of this check survived the mutation it was written for.
   * The claim is that `/AmedRedacted0` still DRAWS the decoy.
   */
  const out = await PDFDocument.load(r.bytes!);
  const xo = out.getPage(0).node.Resources()?.lookupMaybe(PDFName.of("XObject"), PDFDict);
  const still = out.context.lookup(xo!.get(PDFName.of("AmedRedacted0")));
  assert.ok(still instanceof PDFRawStream, "the decoy resource is gone");
  const decoded = new TextDecoder().decode(decodePDFRawStream(still).decode());
  assert.match(
    decoded,
    /DECOYKEEP/,
    "/AmedRedacted0 now resolves to the CLONE — the producer's own resource was repointed at redacted content",
  );
});

/* ── the cases a plain generated fixture cannot reach ─────────────────────── */

/**
 * ⚠⚠⚠ **A FLATE-COMPRESSED FORM, AND WITHOUT ONE A MUTANT SURVIVED.** Dropping
 * `/Filter` from the carried-over keys is what makes the rewritten stream
 * readable — the new bytes are uncompressed, so a stream still declaring
 * `/FlateDecode` is garbage to every reader. Measured: with an UNCOMPRESSED
 * fixture that mutation survived, because there was no `/Filter` to carry. The
 * fixture, not the guard, was the weak part.
 *
 * ⚠ The oracle is a SURVIVING word: "the covered word is gone" passes just as
 * well when the stream has been turned into rubbish nothing can decode.
 */
async function compressedFormPage() {
  const doc = await PDFDocument.create();
  const page = doc.addPage([300, 300]);
  const ctx = doc.context;
  const font = await doc.embedFont(StandardFonts.Helvetica);
  /*
   * ⚠⚠ **THE FORM'S FONT IS `/FX`, WHICH THE PAGE DOES NOT HAVE, AND THAT IS
   * WHAT MAKES `/Resources` LOAD-BEARING.** A form with no `/Resources` legally
   * INHERITS the page's (§8.10.1), so a form naming a font the page also carries
   * survives having its own dictionary dropped — measured: that mutation
   * survived until this fixture gave the form a PRIVATE font. A form with its
   * own font is the ordinary case, not a contrivance.
   */
  const res = ctx.obj({ Font: ctx.obj({ FX: font.ref }) });
  const inner =
    "BT /FX 12 Tf 1 0 0 1 10 10 Tm (SECRETWORD) Tj ET\n" +
    "BT /FX 12 Tf 1 0 0 1 10 120 Tm (KEEPME) Tj ET\n";
  const packed = deflateSync(Buffer.from(inner, "latin1"));
  /* ⚠ NOT `ctx.flateStream`: that helper compresses for you and takes no dict,
     so the form would lose /Subtype, /BBox and /Resources and be double-packed.
     The stream is built explicitly, already deflated, and declares its filter. */
  const form = ctx.stream(new Uint8Array(packed), {
    Type: PDFName.of("XObject"),
    Subtype: PDFName.of("Form"),
    BBox: ctx.obj([0, 0, 200, 200]),
    Resources: res,
    Filter: PDFName.of("FlateDecode"),
  });
  const formRef = ctx.register(form);
  page.node.set(PDFName.of("Contents"), ctx.register(ctx.stream("q 1 0 0 1 40 40 cm /Fm0 Do Q\n")));
  page.node.set(PDFName.of("Resources"), ctx.obj({ XObject: ctx.obj({ Fm0: formRef }), Font: ctx.obj({ F1: font.ref }) }));
  return doc.save();
}

test("⚠⚠⚠ a COMPRESSED form is decoded, redacted and written back READABLE", async () => {
  const bytes = await compressedFormPage();
  assert.ok((await deepText(bytes)).includes("SECRETWORD"), "the fixture does not carry the word");

  /* The form sits at (40,40); SECRETWORD is at form (10,10) → page ~(50,50).
     KEEPME is at form (10,120) → page ~(50,160), well clear of the mark. */
  const r = await applyRedactions(bytes, [{ page: 0, x: 40, y: 40, width: 160, height: 50 }]);
  assert.equal(r.pagesRefused, 0, `refused: ${JSON.stringify(r.pages)}`);

  const after = await deepText(r.bytes!);
  assert.ok(!after.includes("SECRETWORD"), "the covered word survived in the bytes");
  /* ⚠⚠ THE HALF THAT CATCHES A CORRUPTED STREAM, and it must be READ BY A
     READER rather than found in the bytes: a stream still declaring
     /FlateDecode, or one that lost its /Resources, keeps the word in its bytes
     and can be decoded or drawn by nothing. Measured — both survive a
     deepText-only check and die here. */
  assert.ok(after.includes("KEEPME"), "the uncovered word vanished from the bytes entirely");
  const read = await extract(r.bytes!);
  assert.match(read, /KEEPME/, "no reader can get the uncovered word back — the rewritten form is unreadable");
  assert.doesNotMatch(read, /SECRETWORD/, "a reader can still see the covered word");
});

test("⚠⚠ a form with a malformed /BBox REFUSES — it cannot be located, so a mark cannot be judged", async () => {
  const doc = await PDFDocument.create();
  const page = doc.addPage([300, 300]);
  const ctx = doc.context;
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const res = ctx.obj({ Font: ctx.obj({ F1: font.ref }) });
  const form = ctx.stream("BT /F1 12 Tf 1 0 0 1 10 10 Tm (SECRETWORD) Tj ET\n", {
    Type: PDFName.of("XObject"),
    Subtype: PDFName.of("Form"),
    /* ⚠ Four entries, one of them not a number — `length < 4` does not catch it. */
    BBox: ctx.obj([0, 0, PDFNull, 60]),
    Resources: res,
  });
  page.node.set(PDFName.of("Contents"), ctx.register(ctx.stream("q 1 0 0 1 40 200 cm /Fm0 Do Q\n")));
  page.node.set(
    PDFName.of("Resources"),
    ctx.obj({ XObject: ctx.obj({ Fm0: ctx.register(form) }), Font: ctx.obj({ F1: font.ref }) }),
  );
  const r = await applyRedactions(await doc.save(), [{ page: 0, x: 40, y: 200, width: 160, height: 50 }]);
  assert.equal(r.pagesApplied, 0, "a form that cannot be located was descended into anyway");
  assert.match(r.pages.flatMap((p) => p.refusals.map((x) => x.reason)).join(" "), /could not read|does not descend/);
});

/**
 * ⛔ **NOT PINNED, AND MEASURED RATHER THAN ASSUMED.**
 *
 * Carrying `/Resources` across to the rewritten form stream is correct — a form
 * names its fonts in its own dictionary — but **no instrument here can show
 * that it matters.** Dropping it from the carried keys is a mutation that
 * SURVIVES every check in this file, and the measurement is why:
 *
 * | with the form's `/Resources` | without |
 * |---|---|
 * | `deepText` finds `KEEPME` | finds it — it reads BYTES, and the operators are still there |
 * | pdf.js `getTextContent()` returns `"KEEPME"` | returns `"KEEPME"` — extraction reports the STRING whether or not the font resolves |
 *
 * A raster comparison would very likely show it (the glyphs cannot be drawn
 * without the font), and that instrument is not built here. Recorded as an open
 * hole rather than closed with a test that would pass either way, and the
 * behaviour is KEPT because it is right, not because anything proves it.
 */
test("⚠ the /Resources carry-through is unpinned — see the note above", () => {
  /* Deliberately asserts nothing about /Resources. A test that asserted
     something it cannot distinguish would read as coverage and be none. */
  assert.ok(true);
});

/* ══ TRIMMING a partly-marked drawing markup — the owner's ruling, 2026-09-01 ═════ */

/**
 * A `/Square` markup whose appearance draws TWO separate blobs, wide apart, and
 * carries no words. A mark over one of them must take that one and leave the
 * other — which until this ruling deleted the whole markup.
 */
async function pageWithDrawingMarkup() {
  const doc = await PDFDocument.create();
  const page = doc.addPage([300, 300]);
  const ctx = doc.context;
  const ap = ctx.stream(
    "0 0 1 rg 10 10 20 20 re f\n0 0 1 rg 10 150 20 20 re f\n",
    {
      Type: PDFName.of("XObject"),
      Subtype: PDFName.of("Form"),
      BBox: ctx.obj([0, 0, 200, 200]),
      Resources: ctx.obj({}),
    },
  );
  const annot = ctx.obj({
    Type: PDFName.of("Annot"),
    Subtype: PDFName.of("Square"),
    /* ⚠ /Rect matches /BBox 1:1 so the fitting is the identity here — the
       skewed and scaled cases are `formSpace.fixture.test.ts`'s job. */
    Rect: ctx.obj([50, 50, 250, 250]),
    F: PDFNumber.of(4),
    AP: ctx.obj({ N: ctx.register(ap) }),
  });
  page.node.set(PDFName.of("Annots"), ctx.obj([ctx.register(annot)]));
  page.node.set(PDFName.of("Contents"), ctx.register(ctx.stream("")));
  page.node.set(PDFName.of("Resources"), ctx.obj({}));
  return doc.save();
}

/** Blue ink, as pdf.js draws it, in device pixels. */
async function blueInk(bytes: Uint8Array) {
  const pdf = await pdfjsLib.getDocument({ data: Uint8Array.from(bytes) }).promise;
  const page = await pdf.getPage(1);
  const vp = page.getViewport({ scale: 1 });
  const canvas = createCanvas(Math.ceil(vp.width), Math.ceil(vp.height));
  const g = canvas.getContext("2d");
  g.fillStyle = "#fff";
  g.fillRect(0, 0, canvas.width, canvas.height);
  await page.render({ canvas: g.canvas as never, canvasContext: g as never, viewport: vp, intent: "display" }).promise;
  const d = g.getImageData(0, 0, canvas.width, canvas.height).data;
  const rows = new Set<number>();
  let n = 0;
  for (let y = 0; y < canvas.height; y++) {
    for (let x = 0; x < canvas.width; x++) {
      const i = (y * canvas.width + x) * 4;
      /*
       * ⚠⚠ **BLUE, NOT "DARK" — AND THE BLACK BAR IS WHY.** Apply draws a filled
       * BLACK rectangle over every mark (the owner's ruling, 2026-08-31). A test that
       * counted "red and green are low" counted that bar as markup ink, so the
       * bar it had just added offset the blob it had just removed and the pixel
       * count came back UNCHANGED — the trim looked like it did nothing while
       * the appearance stream showed it had worked perfectly.
       */
      if (d[i] < 200 && d[i + 1] < 200 && d[i + 2] > 150) { n++; rows.add(y); }
    }
  }
  await pdf.loadingTask.destroy();
  return { pixels: n, rows: [...rows].sort((a, b) => a - b) };
}

test("⚠⚠⚠ a mark clipping ONE blob trims it and LEAVES the other — it no longer deletes the markup", async () => {
  const bytes = await pageWithDrawingMarkup();
  const before = await blueInk(bytes);
  assert.ok(before.pixels > 500, `the fixture draws nothing (${before.pixels} px)`);

  /* The appearance maps 1:1 into /Rect at (50,50), so the lower blob is around
     page (60,60)-(80,80) and the upper around (60,200)-(80,220). */
  const r = await applyRedactions(bytes, [{ page: 0, x: 55, y: 55, width: 40, height: 40 }]);
  assert.equal(r.pagesRefused, 0, `refused: ${JSON.stringify(r.pages)}`);
  assert.equal(r.annotsRemoved, 0, "the markup was DELETED rather than trimmed");
  assert.equal(r.annotsTrimmed, 1, "nothing was trimmed");

  const after = await blueInk(r.bytes!);
  /*
   * ⚠⚠ TWO assertions, and the second is what stops this passing for a build
   * that deleted the annotation outright: ink must have GONE, and ink must
   * REMAIN. Either alone is satisfied by the wrong answer.
   */
  assert.ok(after.pixels < before.pixels, "no ink was removed — the trim did nothing");
  assert.ok(after.pixels > 0, "ALL the ink went — the markup was removed, not trimmed");
});

test("⚠⚠ a mark that swallows the whole markup still REMOVES it", async () => {
  const bytes = await pageWithDrawingMarkup();
  const r = await applyRedactions(bytes, [{ page: 0, x: 40, y: 40, width: 230, height: 230 }]);
  assert.equal(r.pagesRefused, 0, `refused: ${JSON.stringify(r.pages)}`);
  assert.equal(r.annotsRemoved, 1, "a fully covered markup must go whole, as it always did");
  assert.equal(r.annotsTrimmed, 0);
  assert.equal((await blueInk(r.bytes!)).pixels, 0, "the swallowed markup still draws");
});
