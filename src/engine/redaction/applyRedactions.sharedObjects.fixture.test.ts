import test from "node:test";
import assert from "node:assert/strict";
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFRawStream, PDFRef, StandardFonts, decodePDFRawStream } from "pdf-lib";

import { applyRedactions } from "./applyRedactions.ts";
import { deepText } from "../testing/deepText.ts";

/**
 * §179 — **the two delete sites that asked nobody before destroying an object.**
 *
 * ## ⚠⚠⚠ WHY THIS FILE EXISTS
 *
 * A page's old `/Contents` and a removed annotation's `/AP` were both deleted
 * because ONE referrer was going away. Measured, before the fix:
 *
 * | shared object | what a mark on ONE of them did |
 * |---|---|
 * | one `/Contents` stream on two pages | **page 1 lost its content entirely** — blank, and `pagesRefused: 0` |
 * | one `/AP` stream on two annotations | the SURVIVING markup's `/AP /N` **dangled** — it draws nothing |
 *
 * ⚠⚠ **NEITHER SHAPE EXISTS IN ANY FIXTURE THIS REPO HAS.** A census over all
 * fifteen PDFs found **0** shared `/AP` streams and **0** shared `/Contents`
 * streams. Both paths were safe only because the state was unreachable — rule
 * 30, *a fixture that makes a state unreachable looks exactly like a feature
 * that works*. Sharing one appearance between identical stamps is an ordinary
 * thing for a producer to do.
 *
 * ## ⚠⚠ AND THE CONTROL IS HALF THE FILE
 *
 * The fix must not become "never delete": the whole point of deleting is that
 * an annotation's words and a page's old bytes leave the file. A build that
 * simply stopped deleting would pass every sharing test here and reopen the
 * leak §179 exists to close. So each sharing test is paired with the
 * NOT-shared case, which must still be destroyed.
 */

const SECRET = "SECRETCOMMENT";
const PAGEWORD = "PAGEWORD";

/** Two pages whose `/Contents` is the SAME indirect object. */
async function twoPagesOneContents(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const ctx = doc.context;
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const shared = ctx.register(ctx.stream(
    `q 1 0 0 rg 40 200 160 50 re f Q\nBT /F1 12 Tf 1 0 0 1 50 100 Tm (${PAGEWORD}) Tj ET\n`,
  ));
  for (const _ of [0, 1]) {
    const p = doc.addPage([300, 300]);
    p.node.set(PDFName.of("Contents"), shared);
    p.node.set(PDFName.of("Resources"), ctx.obj({ Font: ctx.obj({ F1: font.ref }) }));
  }
  return doc.save();
}

/** The decoded content of a page, or a marker when it has none. */
function contentOf(doc: PDFDocument, pageIndex: number): string {
  const raw = doc.getPage(pageIndex).node.get(PDFName.of("Contents"));
  const c = raw instanceof PDFRef ? doc.context.lookup(raw) : raw;
  if (!(c instanceof PDFRawStream)) return "<MISSING>";
  return new TextDecoder("latin1").decode(decodePDFRawStream(c).decode());
}

test("⚠⚠⚠ two pages sharing ONE /Contents object — redacting page 0 does not blank page 1", async () => {
  const bytes = await twoPagesOneContents();

  /* ⚠ The fixture's own shape, asserted: both pages must name the SAME object,
     or this test is about two ordinary pages and proves nothing. */
  const before = await PDFDocument.load(bytes, { updateMetadata: false, throwOnInvalidObject: false });
  const r0 = before.getPage(0).node.get(PDFName.of("Contents"));
  const r1 = before.getPage(1).node.get(PDFName.of("Contents"));
  assert.ok(r0 instanceof PDFRef && r1 instanceof PDFRef, "the fixture's /Contents are not indirect");
  assert.equal(String(r0), String(r1), "the two pages do not share one /Contents object");
  const originalContent = contentOf(before, 1);

  const r = await applyRedactions(bytes, [{ page: 0, x: 40, y: 200, width: 160, height: 50 }]);
  assert.equal(r.pagesRefused, 0, `refused: ${JSON.stringify(r.pages)}`);
  assert.equal(r.pagesApplied, 1);

  const after = await PDFDocument.load(r.bytes, { updateMetadata: false, throwOnInvalidObject: false });
  assert.notEqual(contentOf(after, 1), "<MISSING>", "page 1 has NO CONTENT — the shared stream was deleted underneath it");
  assert.equal(contentOf(after, 1), originalContent, "page 1's content changed, and nothing marked page 1");

  /* ⚠ The control: page 0 must actually have been redacted, or "page 1 is
     unchanged" is satisfied by a run that did nothing at all. */
  assert.notEqual(contentOf(after, 0), originalContent, "page 0 was not redacted — this test proves nothing");
});

test("⚠⚠ …and a page's old /Contents that NOTHING else uses is still destroyed", async () => {
  const doc = await PDFDocument.create();
  const ctx = doc.context;
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([300, 300]);
  page.node.set(PDFName.of("Contents"), ctx.register(ctx.stream(
    `BT /F1 12 Tf 1 0 0 1 50 210 Tm (${PAGEWORD}) Tj ET\n`,
  )));
  page.node.set(PDFName.of("Resources"), ctx.obj({ Font: ctx.obj({ F1: font.ref }) }));
  const bytes = await doc.save();

  const r = await applyRedactions(bytes, [{ page: 0, x: 40, y: 200, width: 160, height: 50 }]);
  assert.equal(r.pagesRefused, 0, `refused: ${JSON.stringify(r.pages)}`);
  /*
   * ⚠⚠ **THIS IS THE HALF THAT KEEPS THE FIX FROM BECOMING "NEVER DELETE".** The
   * old stream carries the covered word; leaving it is hazard 1, which is what
   * the deletion was for in the first place.
   */
  assert.ok(
    !(await deepText(r.bytes)).includes(PAGEWORD),
    "the page's OLD content stream survives with the covered word — the deletion stopped happening",
  );
});

/** Two annotations far apart, sharing ONE `/AP /N` appearance object. */
async function twoAnnotsOneAppearance(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const ctx = doc.context;
  const page = doc.addPage([300, 300]);
  page.node.set(PDFName.of("Contents"), ctx.register(ctx.stream("\n")));
  page.node.set(PDFName.of("Resources"), ctx.obj({}));
  const ap = ctx.register(ctx.stream("0 0 1 rg 0 0 40 20 re f\n", {
    Type: PDFName.of("XObject"), Subtype: PDFName.of("Form"), BBox: ctx.obj([0, 0, 40, 20]),
  }));
  const mk = (x: number, y: number) => ctx.register(ctx.obj({
    Type: PDFName.of("Annot"), Subtype: PDFName.of("Square"),
    Rect: ctx.obj([x, y, x + 40, y + 20]),
    Contents: ctx.obj(SECRET),
    AP: ctx.obj({ N: ap }),
  }));
  page.node.set(PDFName.of("Annots"), ctx.obj([mk(40, 200), mk(40, 40)]));
  return doc.save();
}

test("⚠⚠⚠ two annotations sharing ONE /AP — removing one leaves the other's appearance intact", async () => {
  const bytes = await twoAnnotsOneAppearance();

  const before = await PDFDocument.load(bytes, { updateMetadata: false, throwOnInvalidObject: false });
  const arrBefore = before.context.lookup(before.getPage(0).node.get(PDFName.of("Annots")));
  assert.ok(arrBefore instanceof PDFArray && arrBefore.size() === 2, "the fixture does not have two annotations");
  const apRefs = arrBefore.asArray().map((aRef) => {
    const a = before.context.lookup(aRef);
    const ap = a instanceof PDFDict ? before.context.lookup(a.get(PDFName.of("AP"))) : undefined;
    return ap instanceof PDFDict ? String(ap.get(PDFName.of("N"))) : "?";
  });
  assert.equal(apRefs[0], apRefs[1], "the two annotations do not share one appearance object");

  /* A mark that SWALLOWS the first annotation — removal, not a trim. */
  const r = await applyRedactions(bytes, [{ page: 0, x: 30, y: 190, width: 70, height: 45 }]);
  assert.equal(r.pagesRefused, 0, `refused: ${JSON.stringify(r.pages)}`);
  assert.equal(r.annotsRemoved, 1, `expected exactly one removal, got ${r.annotsRemoved} removed / ${r.annotsTrimmed} trimmed`);

  const after = await PDFDocument.load(r.bytes, { updateMetadata: false, throwOnInvalidObject: false });
  const arr = after.context.lookup(after.getPage(0).node.get(PDFName.of("Annots")));
  assert.ok(arr instanceof PDFArray, "the /Annots array is gone");
  assert.equal(arr.size(), 1, `expected one surviving annotation, found ${arr.size()}`);

  const survivor = after.context.lookup(arr.get(0));
  assert.ok(survivor instanceof PDFDict, "the survivor is not a dictionary");
  const ap = after.context.lookup(survivor.get(PDFName.of("AP")));
  assert.ok(ap instanceof PDFDict, "the survivor lost its /AP");
  const n = ap.get(PDFName.of("N"));
  assert.ok(n, "the survivor's /AP has no /N");
  assert.ok(
    after.context.lookup(n) instanceof PDFRawStream,
    "the SURVIVING markup's appearance was deleted with the removed one — it draws nothing, and the reference dangles",
  );
});

test("⚠⚠ …and an /AP that NOTHING else uses still goes, with the annotation's words", async () => {
  const doc = await PDFDocument.create();
  const ctx = doc.context;
  const page = doc.addPage([300, 300]);
  page.node.set(PDFName.of("Contents"), ctx.register(ctx.stream("\n")));
  page.node.set(PDFName.of("Resources"), ctx.obj({}));
  /* ⚠ The appearance PAINTS the words too, which is what a real producer does —
     so deleting the annotation dictionary alone would not be enough. */
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const ap = ctx.register(ctx.stream(`BT /F1 9 Tf 1 0 0 1 2 6 Tm (${SECRET}) Tj ET\n`, {
    Type: PDFName.of("XObject"), Subtype: PDFName.of("Form"), BBox: ctx.obj([0, 0, 120, 20]),
    Resources: ctx.obj({ Font: ctx.obj({ F1: font.ref }) }),
  }));
  page.node.set(PDFName.of("Annots"), ctx.obj([ctx.register(ctx.obj({
    Type: PDFName.of("Annot"), Subtype: PDFName.of("Square"),
    Rect: ctx.obj([40, 200, 160, 220]),
    Contents: ctx.obj(SECRET),
    AP: ctx.obj({ N: ap }),
  }))]));
  const bytes = await doc.save();

  const r = await applyRedactions(bytes, [{ page: 0, x: 30, y: 190, width: 150, height: 45 }]);
  assert.equal(r.pagesRefused, 0, `refused: ${JSON.stringify(r.pages)}`);
  assert.equal(r.annotsRemoved, 1, "the annotation was not removed — this test proves nothing");
  assert.ok(
    !(await deepText(r.bytes)).includes(SECRET),
    "the removed annotation's appearance survives with its words — the deletion stopped happening",
  );
});

/**
 * ⚠⚠⚠ **A WIDGET CAN BE ITS OWN FIELD, AND `/AcroForm /Fields` NAMES IT
 * DIRECTLY.** Removing it from `/Annots` alone leaves the AcroForm holding it.
 *
 * The old code deleted the object anyway and left `/Fields` pointing at nothing
 * — a dangling reference no test could see, because the tests asked whether the
 * VALUE was gone and it was. Deferring the delete until nothing refers to the
 * object is what surfaced it: `/Fields` still referred to it, so it survived
 * with its value, and `formFixture.test.ts` went red.
 */
test("⚠⚠⚠ a removed widget that is its OWN field leaves no dangling /Fields entry", async () => {
  const doc = await PDFDocument.create();
  const ctx = doc.context;
  const page = doc.addPage([300, 300]);
  page.node.set(PDFName.of("Contents"), ctx.register(ctx.stream("\n")));
  page.node.set(PDFName.of("Resources"), ctx.obj({}));
  const widget = ctx.register(ctx.obj({
    Type: PDFName.of("Annot"), Subtype: PDFName.of("Widget"),
    Rect: ctx.obj([40, 200, 160, 220]),
    FT: PDFName.of("Tx"), T: ctx.obj("name"), V: ctx.obj("ADA LOVELACE"),
  }));
  page.node.set(PDFName.of("Annots"), ctx.obj([widget]));
  doc.catalog.set(PDFName.of("AcroForm"), ctx.obj({ Fields: ctx.obj([widget]) }));
  const bytes = await doc.save();

  const r = await applyRedactions(bytes, [{ page: 0, x: 30, y: 190, width: 150, height: 45 }]);
  assert.equal(r.pagesRefused, 0, `refused: ${JSON.stringify(r.pages)}`);

  const after = await PDFDocument.load(r.bytes, { updateMetadata: false, throwOnInvalidObject: false });
  const acro = after.context.lookup(after.catalog.get(PDFName.of("AcroForm")));
  const fields = acro instanceof PDFDict ? after.context.lookup(acro.get(PDFName.of("Fields"))) : undefined;
  if (fields instanceof PDFArray) {
    for (const f of fields.asArray()) {
      assert.ok(
        after.context.lookup(f) !== undefined,
        `/AcroForm /Fields still names ${String(f)}, which no longer exists — a dangling reference`,
      );
    }
  }
  /* ⚠ And the value must be gone, which is the reason the widget is removed. */
  assert.ok(
    !(await deepText(r.bytes)).includes("ADA LOVELACE"),
    "the covered field's value survives",
  );
});

/**
 * ⚠⚠⚠ **HAZARD 1 WAS STILL LIVE FOR ANY COMMENT WITH A `/Popup`, AND A
 * REFERENCE COUNT IS WHY.** An annotation and its popup name each other —
 * `/Popup` one way, `/Parent` the other. With both taken out of `/Annots` each
 * kept the other's count at 1, so **neither object was ever deleted** and the
 * comment's `/Contents` stayed in the file, word for word. Measured 2026-09-02
 * through `applyRedactions`:
 *
 * | the covered comment | its words after the run |
 * |---|---|
 * | no `/Popup` | gone |
 * | **with a `/Popup`** | **still extractable** |
 *
 * ✅ The sweep decides by REACHABILITY now — `documents/objectGraph.ts`. A cycle
 * with no way in from the catalogue is unreachable however many times its
 * members name each other.
 *
 * ⚠⚠ **The pair is the guard.** The no-popup half is what a "never delete" fix
 * fails; the popup half is what the count failed. ⚠ This is the shape a real
 * commenting tool writes — **all 8 popups in this repo's fixtures carry a
 * `/Parent` back to their annotation.**
 *
 * ⚠ `deepText` reads the CONTENT STREAM and cannot see an annotation's
 * `/Contents`, so this walks the saved objects and decodes.
 */
function annotTextSurvives(doc: PDFDocument, needle: string): boolean {
  for (const [, obj] of doc.context.enumerateIndirectObjects()) {
    if (obj instanceof PDFRawStream) {
      try {
        if (Buffer.from(decodePDFRawStream(obj).decode()).toString("latin1").includes(needle)) return true;
      } catch { /* undecodable */ }
      continue;
    }
    try { if (obj.toString().includes(needle)) return true; } catch { /* unprintable */ }
  }
  return false;
}

for (const withPopup of [false, true]) {
  test(`⚠⚠⚠ a covered comment ${withPopup ? "WITH" : "without"} a /Popup leaves no words behind`, async () => {
    const doc = await PDFDocument.create();
    const ctx = doc.context;
    const page = doc.addPage([300, 300]);
    const noteRef = ctx.register(ctx.obj({
      Type: "Annot", Subtype: "Square", Rect: [50, 50, 150, 150], Contents: SECRET,
    }));
    const list: PDFRef[] = [noteRef];
    if (withPopup) {
      const popupRef = ctx.register(ctx.obj({
        Type: "Annot", Subtype: "Popup", Rect: [60, 60, 140, 140], Parent: noteRef,
      }));
      (ctx.lookup(noteRef) as PDFDict).set(PDFName.of("Popup"), popupRef);
      list.push(popupRef);
    }
    page.node.set(PDFName.of("Annots"), ctx.obj(list));
    const bytes = await doc.save();

    const before = await PDFDocument.load(bytes, { updateMetadata: false, throwOnInvalidObject: false });
    assert.ok(annotTextSurvives(before, SECRET), "vacuous fixture — the oracle cannot see the comment");

    const r = await applyRedactions(bytes, [{ page: 0, x: 40, y: 40, width: 130, height: 130 }]);
    assert.equal(r.pagesRefused, 0, `refused: ${JSON.stringify(r.pages)}`);
    assert.equal(r.annotsRemoved, withPopup ? 2 : 1);

    const after = await PDFDocument.load(r.bytes, { updateMetadata: false, throwOnInvalidObject: false });
    assert.equal(
      annotTextSurvives(after, SECRET),
      false,
      "the covered comment's words are still in the saved file",
    );
  });
}
