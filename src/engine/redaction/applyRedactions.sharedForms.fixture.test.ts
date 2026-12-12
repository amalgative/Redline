import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFRawStream, PDFRef, StandardFonts, decodePDFRawStream } from "pdf-lib";

import { applyRedactions } from "./applyRedactions.ts";
import { deepText } from "../testing/deepText.ts";
import { MULTIPAGE } from "../testing/fixtures.ts";

/**
 * §179 — **a form XObject shared by more than one PLACEMENT, where the
 * placements are not all on the page being redacted.**
 *
 * ## ⚠⚠⚠ WHY THIS FILE EXISTS: THE INVOCATION COUNT IS PER STREAM, AND A FORM
 * OBJECT IS NOT
 *
 * `removeImages` decides "is this form shared" by counting `Do` operators in the
 * ONE content stream it is rewriting. That is the right question asked of the
 * wrong object. A form drawn once on page 0 and once on page 1 counts as **one**
 * from either page, so it was rewritten IN PLACE — and every other page lost the
 * same content, with the run reporting it had never touched them.
 *
 * `HANDOFF.md` named this on 2026-09-01 (*"Named and unfixed: CROSS-PAGE shared
 * form XObjects"*) and it was still live. Measured before the fix, on the
 * committed fixture below:
 *
 * | | object `6 0 R` |
 * |---|---|
 * | before | 4,000 stroke operators |
 * | after a mark on **page 0 only** | **2,529** |
 * | pages reporting a refusal | **0** |
 *
 * All sixteen pages draw that object, so a mark on one sheet took 1,471 strokes
 * off fifteen sheets nobody marked — rule 2's over-redaction, silent, and
 * invisible to every reader-based check because the file it produces is
 * perfectly well-formed.
 *
 * ## ⚠⚠ AND FIXING IT ALONE WOULD HAVE OPENED HAZARD 1 A THIRD TIME
 *
 * Cloning every marked placement leaves the ORIGINAL drawn by nobody and still
 * carrying every covered word. pdf.js calls that clean — it renders what is
 * drawn — and so does a byte search, because the stream is compressed. The
 * second half of this file is that case, and its oracle is `deepText`.
 *
 * ⚠ The two halves pull in OPPOSITE directions and that is why both are here: a
 * build that never clones passes the leak test and fails the sharing test; a
 * build that always clones and never sweeps passes the sharing test and fails
 * the leak test. Neither test alone can tell a correct build from one of those.
 */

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

/** The decoded content of a form object, by reference string. */
function streamOf(doc: PDFDocument, id: string): Uint8Array | null {
  const ref = doc.context.enumerateIndirectObjects().find(([r]) => String(r) === id)?.[0];
  if (!ref) return null;
  const x = doc.context.lookup(ref);
  return x instanceof PDFRawStream ? decodePDFRawStream(x).decode() : null;
}

/** `[name, refString]` for every form XObject a page's resources name. */
function pageForms(doc: PDFDocument, pageIndex: number): [string, string][] {
  const ctx = doc.context;
  const res = doc.getPage(pageIndex).node.Resources();
  const xo = res?.lookupMaybe(PDFName.of("XObject"), PDFDict);
  if (!xo) return [];
  const out: [string, string][] = [];
  for (const [k, v] of xo.entries()) {
    if (!(v instanceof PDFRef)) continue;
    const x = ctx.lookup(v);
    if (x instanceof PDFRawStream && String(x.dict.get(PDFName.of("Subtype"))) === "/Form") {
      out.push([k.asString(), String(v)]);
    }
  }
  return out;
}

/**
 * The names a page's own content actually draws.
 *
 * ⚠ `/Contents` may be a single stream OR an ARRAY of them, and in this very
 * fixture it is both: page 0's was replaced by the redaction with one stream
 * while page 1 keeps the producer's array. Reading only the first shape reports
 * an untouched page as drawing NOTHING — which reads as the fix having blanked
 * it.
 */
function drawnBy(doc: PDFDocument, pageIndex: number): string[] {
  const ctx = doc.context;
  const raw = doc.getPage(pageIndex).node.Contents();
  const list = raw instanceof PDFArray ? raw.asArray().map((v) => (v instanceof PDFRef ? ctx.lookup(v) : v)) : [raw];
  let text = "";
  for (const el of list) {
    if (!(el instanceof PDFRawStream)) continue;
    text += new TextDecoder("latin1").decode(decodePDFRawStream(el).decode()) + "\n";
  }
  return [...text.matchAll(/\/([^\s/[\]<>()]+)\s+Do\b/g)].map((m) => m[1]);
}

const strokes = (b: Uint8Array): number =>
  (new TextDecoder("latin1").decode(b).match(/(^|[\s])S(?=[\s]|$)/g) ?? []).length;

/**
 * ⚠⚠⚠ **THE REAL-DOCUMENT HALF, AND IT NEEDS NO FIXTURE THAT IS NOT COMMITTED.**
 * `fixtures/multipage.pdf` ships with the source, so this runs in every clone —
 * unlike every other real-document control in this suite.
 *
 * ⚠ Its object `6 0 R` is a full-sheet vector background (`/BBox [0 0 612 792]`,
 * 4,000 strokes) referenced by all sixteen pages **under sixteen DIFFERENT
 * resource names**. That last detail is what makes it the right fixture: a build
 * that deduplicated by resource NAME rather than by object REFERENCE would see
 * sixteen distinct forms and pass.
 */
test("⚠⚠⚠ a mark on ONE page does not rewrite a form the other FIFTEEN pages draw", async () => {
  const bytes = new Uint8Array(readFileSync(MULTIPAGE));
  const before = await PDFDocument.load(bytes, { updateMetadata: false, throwOnInvalidObject: false });

  /* ⚠ The fixture's own shape is asserted, not assumed: this test means nothing
     if the background stops being one shared object. */
  assert.equal(before.getPageCount(), 16, "the fixture has changed — multipage.pdf is not 16 pages");
  const shared = pageForms(before, 0);
  assert.equal(shared.length, 1, `page 0 names ${shared.length} form XObjects, expected 1`);
  const id = shared[0][1];
  const names = new Set<string>([shared[0][0]]);
  for (let p = 1; p < 16; p++) {
    const forms = pageForms(before, p);
    assert.equal(forms.length, 1, `page ${p} names ${forms.length} form XObjects, expected 1`);
    assert.equal(forms[0][1], id, `page ${p} draws ${forms[0][1]}, not the shared ${id}`);
    names.add(forms[0][0]);
  }
  assert.equal(names.size, 16, "the sixteen placements no longer use sixteen DIFFERENT resource names");
  const originalBytes = streamOf(before, id);
  assert.ok(originalBytes, `${id} is not a stream`);
  const originalStrokes = strokes(originalBytes);
  assert.ok(originalStrokes > 1000, `the shared background has only ${originalStrokes} strokes — too few to measure a loss`);

  const r = await applyRedactions(bytes, [{ page: 0, x: 0, y: 0, width: 612, height: 300 }]);
  assert.equal(r.pagesRefused, 0, `refused: ${JSON.stringify(r.pages)}`);
  assert.equal(r.pagesApplied, 1);

  const after = await PDFDocument.load(r.bytes, { updateMetadata: false, throwOnInvalidObject: false });

  /*
   * ⚠⚠ **THE ASSERTION THAT WOULD HAVE FAILED BEFORE THE FIX.** Byte identity,
   * not "still present": the object was still present before too, with 1,471 of
   * its strokes gone.
   */
  const afterBytes = streamOf(after, id);
  assert.ok(afterBytes, `${id} disappeared`);
  assert.equal(
    strokes(afterBytes),
    originalStrokes,
    `the SHARED background lost ${originalStrokes - strokes(afterBytes)} strokes — fifteen unmarked pages were redacted`,
  );
  assert.equal(
    digest(afterBytes),
    digest(originalBytes),
    `${id} was rewritten in place`,
  );

  /* ⚠ Page 1 must still be pointed at the untouched original. */
  assert.ok(
    pageForms(after, 1).some(([, ref]) => ref === id),
    "page 1 no longer draws the shared original",
  );
  assert.ok(drawnBy(after, 1).length > 0, "page 1 draws no form at all any more");

  /*
   * ⚠⚠⚠ **AND THE CONTROL, WITHOUT WHICH ALL OF THE ABOVE IS VACUOUS.** A build
   * that descended into no form and removed nothing would satisfy every
   * assertion so far. The marked page must draw a PRIVATE copy, and that copy
   * must have LOST strokes — the redaction has to have actually happened
   * somewhere.
   */
  const cloneName = drawnBy(after, 0).find((n) => n.startsWith("AmedRedacted"));
  assert.ok(cloneName, `page 0 draws ${drawnBy(after, 0).join(" ")} — no private redacted copy`);
  const cloneRef = pageForms(after, 0).find(([n]) => n === `/${cloneName}`)?.[1];
  assert.ok(cloneRef && cloneRef !== id, `the clone resolves to ${cloneRef}, the shared original`);
  const cloneBytes = streamOf(after, cloneRef);
  assert.ok(cloneBytes, "the clone is not a stream");
  assert.ok(
    strokes(cloneBytes) < originalStrokes,
    `the clone kept all ${originalStrokes} strokes — nothing was redacted, so this test proved nothing`,
  );
});

/**
 * A page drawing the same form at two places, each with its own `/Resources`.
 *
 * ⚠ The two placements are far enough apart that a single mark reaches exactly
 * one of them — which is what lets the control below differ from the subject by
 * one mark and nothing else.
 */
async function twoPlacements(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([300, 300]);
  const ctx = doc.context;
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const form = ctx.stream("BT /F1 12 Tf 1 0 0 1 10 10 Tm (SECRETWORD) Tj ET\n", {
    Type: PDFName.of("XObject"),
    Subtype: PDFName.of("Form"),
    BBox: ctx.obj([0, 0, 200, 60]),
    Resources: ctx.obj({ Font: ctx.obj({ F1: font.ref }) }),
  });
  const formRef = ctx.register(form);
  page.node.set(
    PDFName.of("Contents"),
    ctx.register(ctx.stream("q 1 0 0 1 40 200 cm /Fm0 Do Q q 1 0 0 1 40 100 cm /Fm0 Do Q\n")),
  );
  page.node.set(
    PDFName.of("Resources"),
    ctx.obj({ XObject: ctx.obj({ Fm0: formRef }), Font: ctx.obj({ F1: font.ref }) }),
  );
  return doc.save();
}

/**
 * ⚠⚠⚠ **HAZARD 1's THIRD FORM, AND IT ARRIVES ONLY ONCE CLONING WORKS.**
 *
 * When EVERY placement of a shared form lies under a mark, every one of them is
 * repointed at a private redacted copy — and the original is left in the file,
 * still named by the resource dictionary, drawn by nobody, complete. Measured
 * before the sweep existed: `pagesRefused: 0`, and `deepText` found `SECRETWORD`
 * in the saved bytes.
 *
 * ⚠⚠ **pdf.js CANNOT SEE THIS AND NEITHER CAN A BYTE SEARCH.** pdf.js renders
 * what is drawn, and nothing draws the original; the stream is compressed, so a
 * plain search over the file finds nothing either. `deepText` — which walks every
 * indirect object and decodes every stream — is the only instrument in this repo
 * that can tell a swept file from an unswept one.
 */
test("⚠⚠⚠ when EVERY placement is cloned, the original is not left behind carrying the word", async () => {
  const r = await applyRedactions(await twoPlacements(), [
    { page: 0, x: 40, y: 200, width: 160, height: 50 },
    { page: 0, x: 40, y: 100, width: 160, height: 50 },
  ]);
  assert.equal(r.pagesRefused, 0, `refused: ${JSON.stringify(r.pages)}`);

  const text = await deepText(r.bytes);
  assert.ok(
    !text.includes("SECRETWORD"),
    "the word survives in an object nothing draws — the cloned-out original was left whole",
  );

  /*
   * ⚠⚠ **EMPTIED, NOT DELETED, AND THE DIFFERENCE IS A DANGLING REFERENCE.** The
   * resource entry naming it is still there — on this page, and in the general
   * case on pages this run never touched — so removing the object would leave
   * `/Fm0` pointing at nothing.
   */
  const out = await PDFDocument.load(r.bytes, { updateMetadata: false, throwOnInvalidObject: false });
  const kept = pageForms(out, 0).find(([n]) => n === "/Fm0");
  assert.ok(kept, "the original's resource entry was removed, leaving whatever else named it dangling");
  const emptied = streamOf(out, kept[1]);
  assert.equal(emptied?.length, 0, `the original still holds ${emptied?.length} bytes`);

  /* ⚠ And both placements still draw something — the page was not blanked. */
  const drawn = drawnBy(out, 0);
  assert.equal(drawn.length, 2, `page 0 draws ${drawn.length} forms, expected 2`);
  assert.ok(drawn.every((n) => n.startsWith("AmedRedacted")), `page 0 still draws ${drawn.join(" ")}`);
});

/**
 * ⚠⚠⚠ **THE CONTROL FOR THE SWEEP, AND IT IS THE ONE THAT KEEPS IT HONEST.**
 * One mark instead of two — everything else identical. The second placement is
 * NOT under a mark, so the original is still drawn and must survive INTACT.
 *
 * ⚠ A sweep that emptied every original it had ever cloned would pass the test
 * above and delete content nobody marked here. That is the same over-redaction
 * this whole file is about, arriving through the fix rather than the defect.
 */
test("⚠⚠ …but an original something still draws is NOT emptied — the word survives for the unmarked placement", async () => {
  const r = await applyRedactions(await twoPlacements(), [{ page: 0, x: 40, y: 200, width: 160, height: 50 }]);
  assert.equal(r.pagesRefused, 0, `refused: ${JSON.stringify(r.pages)}`);

  const text = await deepText(r.bytes);
  assert.ok(text.includes("SECRETWORD"), "the UNMARKED placement lost its word — the sweep emptied a form still in use");

  const out = await PDFDocument.load(r.bytes, { updateMetadata: false, throwOnInvalidObject: false });
  const drawn = drawnBy(out, 0);
  assert.deepEqual(
    drawn.map((n) => (n.startsWith("AmedRedacted") ? "clone" : "original")),
    ["clone", "original"],
    `page 0 draws ${drawn.join(" ")} — expected the marked placement cloned and the other left alone`,
  );
});

/**
 * Two pages that draw the same form, with `/Resources` on the `/Pages` NODE and
 * on neither leaf.
 *
 * ⚠⚠⚠ **THIS FIXTURE EXISTS BECAUSE A MUTANT SURVIVED FOR THE WRONG REASON.**
 * Reading the page's `/Resources` with a direct `get` instead of pdf-lib's
 * inheriting accessor left all three tests above GREEN — not because the guard
 * is sound, but because **no page in any of this repo's fifteen PDFs inherits
 * its resources**, so the mutation never reached the path. A survival that means
 * nothing looks exactly like a guard that cannot fail, so the fixture that
 * separates them is built here rather than reasoned about.
 *
 * ⚠ Inheritance is not an exotic shape: a `/Pages` node holding one resource
 * dictionary for every kid is a normal way to produce a document, and it is a
 * way to share a form across pages that a direct read cannot see at all — the
 * fatal direction, since an unseen share is rewritten in place.
 */
async function inheritedResources(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const ctx = doc.context;
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const form = ctx.stream("BT /F1 12 Tf 1 0 0 1 10 10 Tm (SECRETWORD) Tj ET\n", {
    Type: PDFName.of("XObject"),
    Subtype: PDFName.of("Form"),
    BBox: ctx.obj([0, 0, 200, 60]),
    Resources: ctx.obj({ Font: ctx.obj({ F1: font.ref }) }),
  });
  const formRef = ctx.register(form);
  const shared = ctx.obj({ XObject: ctx.obj({ Fm0: formRef }), Font: ctx.obj({ F1: font.ref }) });

  for (const _ of [0, 1]) {
    const page = doc.addPage([300, 300]);
    page.node.set(PDFName.of("Contents"), ctx.register(ctx.stream("q 1 0 0 1 40 200 cm /Fm0 Do Q\n")));
    /* ⚠ The leaf must NOT carry its own — that is the whole point of the fixture. */
    page.node.delete(PDFName.of("Resources"));
  }
  /* The `/Pages` node carries the one dictionary both leaves inherit. */
  const tree = ctx.lookup(doc.catalog.get(PDFName.of("Pages")));
  assert.ok(tree instanceof PDFDict, "pdf-lib no longer exposes a /Pages dictionary");
  tree.set(PDFName.of("Resources"), shared);
  return doc.save();
}

test("⚠⚠⚠ a form shared through an INHERITED /Resources is seen — a direct read misses it, in the fatal direction", async () => {
  const bytes = await inheritedResources();

  /* ⚠ The fixture's own shape, asserted: if pdf-lib starts writing /Resources
     onto the leaves this test silently stops testing inheritance. */
  const src = await PDFDocument.load(bytes, { updateMetadata: false, throwOnInvalidObject: false });
  for (const p of [0, 1]) {
    assert.equal(src.getPage(p).node.get(PDFName.of("Resources")), undefined, `page ${p} carries its own /Resources`);
    assert.ok(src.getPage(p).node.Resources(), `page ${p} inherits nothing`);
  }
  const id = pageForms(src, 0)[0]?.[1];
  assert.ok(id, "page 0 inherits no form XObject");
  assert.equal(pageForms(src, 1)[0]?.[1], id, "the two pages do not share one object");
  const originalBytes = streamOf(src, id);
  assert.ok(originalBytes && originalBytes.length > 0, "the shared form is empty before the run");

  const r = await applyRedactions(bytes, [{ page: 0, x: 40, y: 200, width: 160, height: 50 }]);
  assert.equal(r.pagesRefused, 0, `refused: ${JSON.stringify(r.pages)}`);

  const out = await PDFDocument.load(r.bytes, { updateMetadata: false, throwOnInvalidObject: false });

  /* ⚠⚠ Page 1 was never marked, so its word must still be readable — and the
     shared object must be byte-identical, not merely still present. */
  assert.equal(
    digest(streamOf(out, id)),
    digest(originalBytes),
    "the inherited shared form was rewritten in place — page 1 lost content nobody marked",
  );
  assert.ok((await deepText(r.bytes)).includes("SECRETWORD"), "page 1's word is gone from the file");

  /* ⚠ And the control: page 0 must have got a private redacted copy, or the
     assertions above pass on a build that descended into nothing. */
  const clone = drawnBy(out, 0).find((n) => n.startsWith("AmedRedacted"));
  assert.ok(clone, `page 0 draws ${drawnBy(out, 0).join(" ")} — no private redacted copy`);
});

/**
 * A page drawing `/Outer` TWICE, where `/Outer` draws `/Inner` once and `/Inner`
 * carries the word.
 *
 * ⚠⚠⚠ **`/Inner` IS NAMED BY EXACTLY ONE RESOURCE DICTIONARY AND DRAWN TWICE**,
 * and that is the whole point. Counting references finds one; counting `Do`s
 * inside `/Outer` finds one. Its true multiplicity is its PARENT'S, and nothing
 * that looks only at `/Inner` can discover that. So a form reached through
 * another form is treated as shared outright — deliberately conservative,
 * because the two errors are not symmetric: an unnecessary private copy costs
 * bytes, and a missed share costs content nobody marked.
 *
 * ⚠ This fixture exists because two mutants SURVIVED for want of it — dropping
 * the reached-through-a-form rule, and stopping `invokedFormRefs` from
 * descending into a nested form. Neither survival meant the guard was sound;
 * both meant no test here had a nested form at all.
 */
async function nestedShared(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const ctx = doc.context;
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const inner = ctx.register(ctx.stream("BT /F1 12 Tf 1 0 0 1 10 10 Tm (SECRETWORD) Tj ET\n", {
    Type: PDFName.of("XObject"),
    Subtype: PDFName.of("Form"),
    BBox: ctx.obj([0, 0, 200, 60]),
    Resources: ctx.obj({ Font: ctx.obj({ F1: font.ref }) }),
  }));
  const outer = ctx.register(ctx.stream("q /Inner Do Q\n", {
    Type: PDFName.of("XObject"),
    Subtype: PDFName.of("Form"),
    BBox: ctx.obj([0, 0, 200, 60]),
    Resources: ctx.obj({ XObject: ctx.obj({ Inner: inner }), Font: ctx.obj({ F1: font.ref }) }),
  }));
  const page = doc.addPage([300, 300]);
  page.node.set(
    PDFName.of("Contents"),
    ctx.register(ctx.stream("q 1 0 0 1 40 200 cm /Outer Do Q q 1 0 0 1 40 100 cm /Outer Do Q\n")),
  );
  page.node.set(PDFName.of("Resources"), ctx.obj({ XObject: ctx.obj({ Outer: outer }), Font: ctx.obj({ F1: font.ref }) }));
  return doc.save();
}

test("⚠⚠⚠ a form drawn once inside a form drawn TWICE is shared — its own count says one", async () => {
  const bytes = await nestedShared();
  const src = await PDFDocument.load(bytes, { updateMetadata: false, throwOnInvalidObject: false });

  /* ⚠ The fixture's shape, asserted: one page-level form, drawn twice. */
  assert.equal(pageForms(src, 0).length, 1, "page 0 names more than one form");
  assert.deepEqual(drawnBy(src, 0), ["Outer", "Outer"], "the outer form is not drawn twice");
  const outerId = pageForms(src, 0)[0][1];
  const outerDict = src.context.lookup(
    src.context.enumerateIndirectObjects().find(([r]) => String(r) === outerId)![0],
  ) as PDFRawStream;
  const innerRef = (outerDict.dict.get(PDFName.of("Resources")) as PDFDict)
    .lookupMaybe(PDFName.of("XObject"), PDFDict)!.get(PDFName.of("Inner")) as PDFRef;
  const innerId = String(innerRef);
  const innerBefore = streamOf(src, innerId);
  assert.ok(innerBefore && innerBefore.length > 0, "the inner form is empty before the run");

  /* One mark, over the FIRST placement only. */
  const r = await applyRedactions(bytes, [{ page: 0, x: 40, y: 200, width: 160, height: 50 }]);
  assert.equal(r.pagesRefused, 0, `refused: ${JSON.stringify(r.pages)}`);

  /*
   * ⚠⚠ **THE ORACLE IS THE UNMARKED PLACEMENT'S WORD.** It is drawn through the
   * ORIGINAL `/Outer`, which names the ORIGINAL `/Inner`. Rewriting `/Inner` in
   * place takes the word off a placement nobody marked; emptying it in the
   * orphan sweep does the same thing by the other route.
   */
  assert.ok(
    (await deepText(r.bytes)).includes("SECRETWORD"),
    "the unmarked placement lost its word — a nested shared form was rewritten or swept",
  );

  const out = await PDFDocument.load(r.bytes, { updateMetadata: false, throwOnInvalidObject: false });
  assert.equal(
    digest(streamOf(out, innerId)),
    digest(innerBefore),
    "the nested shared form is not byte-identical — it was rewritten in place or emptied",
  );

  /* ⚠ The control: the marked placement must actually have been redacted, or
     every assertion above is satisfied by a build that did nothing. */
  const clone = drawnBy(out, 0).find((n) => n.startsWith("AmedRedacted"));
  assert.ok(clone, `page 0 draws ${drawnBy(out, 0).join(" ")} — nothing was cloned, so nothing was redacted`);
});

/**
 * ⚠⚠⚠ **A CLONE IS REGISTERED DURING THE DESCENT, AND THE PAGE CAN STILL REFUSE
 * AFTERWARDS.** The refusal may be discovered at the next form on the same page,
 * or — as here — document-wide, when an annotation on ANOTHER page has no usable
 * `/Rect`. The page's content is then never rewritten, so it goes on drawing the
 * original and the clone is drawn by nothing.
 *
 * Measured before the ledger existed: a run reporting `applied: 0, refused: 1`
 * handed back a file whose page 0 resources had gained `/AmedRedacted0` —
 * against this module's own rule that **a refused page is left completely
 * untouched**.
 *
 * ⚠ Nothing leaked: a clone holds the REDACTED bytes, so no covered content was
 * added. What was wrong is the promise, and this feature asks a user to trust it.
 *
 * ⚠⚠ **THE ORACLE IS THE PAGE'S OBJECTS, NOT THE FILE'S BYTES.** pdf-lib
 * re-serialises the whole document on every save, so the file differs whatever
 * happens and "the bytes are identical" would fail on a correct build.
 */
test("⚠⚠⚠ a page that REFUSES after a clone was registered is left untouched", async () => {
  const doc = await PDFDocument.create();
  const ctx = doc.context;
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const form = ctx.register(ctx.stream("BT /F1 12 Tf 1 0 0 1 10 10 Tm (SECRETWORD) Tj ET\n", {
    Type: PDFName.of("XObject"),
    Subtype: PDFName.of("Form"),
    BBox: ctx.obj([0, 0, 200, 60]),
    Resources: ctx.obj({ Font: ctx.obj({ F1: font.ref }) }),
  }));
  for (const _ of [0, 1]) {
    const page = doc.addPage([300, 300]);
    page.node.set(PDFName.of("Contents"), ctx.register(ctx.stream("q 1 0 0 1 40 200 cm /Fm0 Do Q\n")));
    page.node.set(PDFName.of("Resources"), ctx.obj({ XObject: ctx.obj({ Fm0: form }), Font: ctx.obj({ F1: font.ref }) }));
  }
  /* ⚠ On page 1, so the refusal is discovered AFTER page 0 has cloned. */
  doc.getPage(1).node.set(
    PDFName.of("Annots"),
    ctx.obj([ctx.register(ctx.obj({ Type: PDFName.of("Annot"), Subtype: PDFName.of("Square"), Rect: ctx.obj(["x"]) }))]),
  );
  const bytes = await doc.save();

  const r = await applyRedactions(bytes, [{ page: 0, x: 40, y: 200, width: 160, height: 50 }]);
  assert.equal(r.pagesApplied, 0, "the document-wide annotation refusal did not fire — this test proves nothing");
  assert.ok(
    r.pages.some((p) => p.refusals.some((x) => /no usable \/Rect/.test(x.reason))),
    `expected the /Rect refusal, got ${JSON.stringify(r.pages)}`,
  );

  const before = await PDFDocument.load(bytes, { updateMetadata: false, throwOnInvalidObject: false });
  const after = await PDFDocument.load(r.bytes, { updateMetadata: false, throwOnInvalidObject: false });
  assert.deepEqual(
    pageForms(after, 0).map(([n]) => n),
    pageForms(before, 0).map(([n]) => n),
    "the refused page's resources gained a clone nothing draws",
  );
  assert.deepEqual(drawnBy(after, 0), drawnBy(before, 0), "the refused page's content changed");
  assert.equal(
    digest(streamOf(after, pageForms(after, 0)[0][1])),
    digest(streamOf(before, pageForms(before, 0)[0][1])),
    "the refused page's form was rewritten",
  );
  assert.ok((await deepText(r.bytes)).includes("SECRETWORD"), "a refused page lost its content");
});

/**
 * ⚠⚠⚠ **A REGRESSION THE SWEEP FOR THIS DEFECT'S SHAPE FOUND IN ITS OWN FIX,
 * WITHIN THE HOUR.**
 *
 * The clone rollback and the orphan sweep both ask *"does anything still draw
 * this"*, and the walk that answered it read page content and form content —
 * **not annotation appearance streams**. An appearance is a content stream with
 * its own `/Resources` and it draws; leaving it out UNDER-reports what is in
 * use, which is the fatal direction for both sweeps.
 *
 * Measured: an annotation whose appearance draws one form TWICE was trimmed, its
 * marked placement repointed at a clone — and the clone was then rolled back as
 * *drawn by nothing*. The appearance was left drawing `/AmedRedacted0` with no
 * such resource: **a dangling name, and the trimmed drawing gone.** Not a leak
 * this time — destruction, plus a malformed file.
 *
 * ⚠ `BB_image.pdf` is the standing reminder that this is not an exotic shape:
 * its only image lives in a `/Stamp` annotation's appearance, and a page-content
 * scan reports the file has no images at all.
 */
test("⚠⚠⚠ a clone inside an ANNOTATION APPEARANCE is not rolled back as undrawn", async () => {
  const doc = await PDFDocument.create();
  const ctx = doc.context;
  const page = doc.addPage([300, 300]);
  page.node.set(PDFName.of("Contents"), ctx.register(ctx.stream("\n")));
  page.node.set(PDFName.of("Resources"), ctx.obj({}));

  /* ⚠ Drawn TWICE by the appearance, so the descent must clone rather than
     rewrite — that is what puts an entry in the rollback ledger at all. */
  const form = ctx.register(ctx.stream("0 0 m 20 0 l S\n", {
    Type: PDFName.of("XObject"), Subtype: PDFName.of("Form"), BBox: ctx.obj([0, 0, 20, 5]),
  }));
  const ap = ctx.register(ctx.stream("q 1 0 0 1 0 0 cm /Fm0 Do Q q 1 0 0 1 0 40 cm /Fm0 Do Q\n", {
    Type: PDFName.of("XObject"), Subtype: PDFName.of("Form"),
    BBox: ctx.obj([0, 0, 100, 50]),
    Resources: ctx.obj({ XObject: ctx.obj({ Fm0: form }) }),
  }));
  /* ⚠ `/Polygon` — a text-free drawing subtype, so the owner's eighth ruling TRIMS it
     rather than removing it whole. A subtype that is removed never descends. */
  page.node.set(PDFName.of("Annots"), ctx.obj([ctx.register(ctx.obj({
    Type: PDFName.of("Annot"), Subtype: PDFName.of("Polygon"),
    Rect: ctx.obj([50, 50, 150, 100]), AP: ctx.obj({ N: ap }),
  }))]));
  const bytes = await doc.save();

  /* A mark clipping only the LOWER placement. */
  const r = await applyRedactions(bytes, [{ page: 0, x: 45, y: 45, width: 110, height: 15 }]);
  assert.equal(r.pagesRefused, 0, `refused: ${JSON.stringify(r.pages)}`);
  assert.equal(r.annotsTrimmed, 1, "the annotation was not trimmed — this test proves nothing");

  const out = await PDFDocument.load(r.bytes, { updateMetadata: false, throwOnInvalidObject: false });
  const R = (v: unknown) => (v instanceof PDFRef ? out.context.lookup(v) : v);
  const arr = R(out.getPage(0).node.get(PDFName.of("Annots")));
  assert.ok(arr instanceof PDFArray, "the annotation is gone");
  const a = R(arr.get(0));
  assert.ok(a instanceof PDFDict, "the annotation is not a dictionary");
  const apOut = R(a.get(PDFName.of("AP")));
  const normal = R((apOut as PDFDict).get(PDFName.of("N")));
  assert.ok(normal instanceof PDFRawStream, "the appearance stream is gone");

  const text = new TextDecoder("latin1").decode(decodePDFRawStream(normal).decode());
  const res = R(normal.dict.get(PDFName.of("Resources")));
  const xo = res instanceof PDFDict ? R(res.get(PDFName.of("XObject"))) : undefined;
  const drawn = [...text.matchAll(/\/([^\s/[\]<>()]+)\s+Do\b/g)].map((m) => m[1]);
  assert.ok(drawn.some((n) => n.startsWith("AmedRedacted")), `the appearance draws ${drawn.join(" ")} — nothing was cloned`);

  /*
   * ⚠⚠ **EVERY NAME THE APPEARANCE DRAWS MUST RESOLVE.** That is the assertion
   * the regression failed: `/AmedRedacted0` was drawn and its resource entry had
   * been deleted underneath it.
   */
  for (const name of drawn) {
    const target = xo instanceof PDFDict ? xo.get(PDFName.of(name)) : undefined;
    assert.ok(target, `the appearance draws /${name} and no resource of that name exists — a dangling reference`);
    assert.ok(
      out.context.lookup(target) instanceof PDFRawStream,
      `/${name} resolves to nothing — the object was deleted while the appearance still draws it`,
    );
  }
});
