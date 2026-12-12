import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PDFDocument, PDFName, PDFDict, PDFArray, PDFRef, PDFString, PDFHexString, PDFRawStream, decodePDFRawStream } from "pdf-lib";
import { tokenize, operations } from "./contentTokens.ts";
import { metricsForFont } from "./fontMetrics.ts";
import { walk, type ShowOp } from "./textWalker.ts";
import { removeCoveredText } from "./removeText.ts";
import { fixtureAbsent, fixturePath } from "../testing/fixtures.ts";

/**
 * ⚠⚠⚠ **A GAP, PINNED AS AN ABSENCE — AND IT IS NOW HALF CLOSED. READ WHICH
 * HALF BEFORE CHANGING ANYTHING HERE.**
 *
 * ⚠⚠ **2026-08-31: `removeAnnots.ts` is BUILT** — a covered annotation is
 * removed whole, `/IRT` reply threads are followed, popups go with their
 * parents, and a covered `/Widget` refuses. It is proved by unit tests and
 * against `BB_dashes.pdf`. **What has NOT changed is anything in this file's
 * three assertions, and that is deliberate rather than an oversight:**
 *
 * - `removeCoveredText` still rewrites page content ONLY, and its arity is
 *   still 4. Annotations are a SEPARATE PASS over `/Annots`, not an argument to
 *   the content-stream redactor — a document's annotations are not in its
 *   content stream, so folding them in would be the wrong shape.
 * ⚠⚠⚠ **CORRECTED 2026-08-31, LATER THE SAME DAY: THE PREMISE BELOW WAS TRUE FOR
 * A FEW HOURS AND IS NOW FALSE, AND THESE TESTS COULD NOT TELL YOU.** It read:
 * *"Nothing calls either module. §179 step 5b — the wiring — is still not done…
 * what inverts them is the WIRING."*
 *
 * **§179 IS WIRED.** `RedactionPanel.tsx` calls `applyRedactions`, which runs the
 * annotation pass; `applyRedactions.fixture.test.ts` asserts `annotsRemoved === 1`
 * and that the removed annotation's words are gone from the saved BYTES. **The
 * product does not leak.**
 *
 * ⚠⚠ **AND THESE THREE STAYED GREEN THROUGH IT, BECAUSE THEIR STATED TRIGGER
 * CANNOT FIRE.** They call `removeCoveredText` DIRECTLY. Nothing here reaches the
 * wired path, so no amount of wiring can invert them — the event their failure
 * messages told the next reader to watch for **happened invisibly**. A pin whose
 * trigger it cannot observe is a pin that will mislead exactly once, at the
 * moment it matters.
 *
 * ✅ **WHAT THEY ACTUALLY MEASURE, AND IT IS WORTH KEEPING:** that
 * `removeCoveredText` ALONE does not touch annotations — which is the reason
 * annotations are a SEPARATE PASS rather than an argument to the content-stream
 * redactor. That is a structural fact about a module, permanently true, and it is
 * why the shipped design has the shape it has. **Do NOT "invert" them; the
 * product-level claim they used to stand in for now lives in
 * `applyRedactions.fixture.test.ts`, which drives the real path.**
 *
 * ⚠ Found by Lamb Mail 24's rule, arriving from an unrelated repo: *"if you have
 * a test asserting an absence, check that the absence is what you think it is."*
 * Theirs asserted a scheme must not appear in a CSP and had been dead since it
 * was written.
 *
 * ---
 *
 * The gap as originally recorded, which is what the assertions measure:
 *
 * `docs/REDACTION_APPLY.md` listed removal, the proof, images, vector paths and
 * then wiring. **Annotations appeared nowhere in that list**, and a document's
 * text does not all live in the content stream: an annotation carries its words
 * in `/Contents`, often again as rich text in `/RC`, and paints them from its
 * own appearance stream — none of which `removeCoveredText` touches, because it
 * is handed one page's content bytes and rewrites those.
 *
 * ⚠⚠ **So a mark over a FreeText comment purges the paper underneath and leaves
 * the comment sitting on top of it, fully extractable.** That is the exact
 * failure this feature exists to prevent, and it would be invisible to every
 * test in `removeText.fixture.test.ts`, because pdf.js's `getTextContent` reads
 * the CONTENT STREAM and does not report annotation text either. **Two
 * instruments agreeing that the text is gone, about the wrong half of the file.**
 *
 * **Measured across the 11 annotated fixtures, 2026-08-30:**
 *
 * | | count |
 * |---|---|
 * | annotations | 919 |
 * | carrying text in `/Contents` | 158 |
 * | carrying rich text in `/RC` | 151 |
 * | whose appearance stream SHOWS text | 143 |
 * | whose appearance stream draws an image | 1 |
 *
 * ⚠ **This test pins the CURRENT behaviour, deliberately.** Following the
 * precedent set by the reply `/AP` (rule 17): measure a gap and pin it before
 * fixing it, so that closing it is a change from a known state rather than a
 * claim about an unknown one. **The day the annotation pass is WIRED, every
 * assertion below inverts** — and each failure message says so, so the person
 * who lands it is told what to do rather than left to guess whether a red test
 * is a regression.
 *
 * ⚠⚠ **That sentence used to say "the day annotation redaction lands", and by
 * 2026-08-31 that had become the wrong event.** The module landed and these
 * stayed green, correctly — what they measure is whether anything APPLIES it.
 * A pin naming the wrong trigger is a pin the next reader will either invert too
 * early or distrust; rule 52, the correction goes where the claim lives.
 *
 * ⚠⚠ **AND THAT SELF-ANNOUNCEMENT IS THE ONLY THING THAT WILL FIND THIS FILE.**
 * `sourceHygiene`'s claim sweep skips test files by construction —
 * `if (!/\.(ts|tsx)$/.test(f) || /\.test\.tsx?$/.test(f)) continue;` — so the
 * §179 retirement sweep cannot see the claims here and registering this file in
 * an `UNBUILT` entry would change nothing. Measured rather than assumed: an
 * explicit "not built" sentence was added to this file and the guard stayed
 * green. **A pin in a test file has to carry its own alarm.**
 */

/** An annotation with words in it, and the box those words sit in. */
interface TextAnnot {
  page: number;
  contents: string;
  rect: { x0: number; y0: number; x1: number; y1: number };
}

function loadDoc(path: string) {
  const doc = PDFDocument.load(readFileSync(path), { updateMetadata: false, throwOnInvalidObject: false });
  return doc;
}

async function firstTextAnnot(path: string): Promise<{ doc: PDFDocument; annot: TextAnnot }> {
  const doc = await loadDoc(path);
  const ctx = doc.context;
  const resolve = (o: unknown) => (o instanceof PDFRef ? ctx.lookup(o) : o);
  for (let pi = 0; pi < doc.getPageCount(); pi++) {
    const an = resolve(doc.getPage(pi).node.get(PDFName.of("Annots")));
    if (!(an instanceof PDFArray)) continue;
    for (const aRef of an.asArray()) {
      const a = resolve(aRef);
      if (!(a instanceof PDFDict)) continue;
      const c = resolve(a.get(PDFName.of("Contents")));
      if (!(c instanceof PDFString || c instanceof PDFHexString)) continue;
      const contents = c.asString().trim();
      if (contents.length < 3) continue;
      const r = resolve(a.get(PDFName.of("Rect")));
      if (!(r instanceof PDFArray) || r.size() !== 4) continue;
      const n = r.asArray().map((v) => Number(String(resolve(v))));
      return {
        doc,
        annot: {
          page: pi,
          contents,
          rect: { x0: Math.min(n[0]!, n[2]!), y0: Math.min(n[1]!, n[3]!), x1: Math.max(n[0]!, n[2]!), y1: Math.max(n[1]!, n[3]!) },
        },
      };
    }
  }
  throw new Error(`no annotation carrying text found in ${path} — the fixture has changed`);
}

/** Run the page's content through the redactor with one mark on it. */
function redactPage(doc: PDFDocument, index: number, rect: TextAnnot["rect"]) {
  const ctx = doc.context;
  const resolve = (o: unknown) => (o instanceof PDFRef ? ctx.lookup(o) : o);
  const page = doc.getPage(index);
  const res = resolve(page.node.get(PDFName.of("Resources")));
  const fonts = res instanceof PDFDict ? resolve(res.get(PDFName.of("Font"))) : undefined;

  const contents = resolve(page.node.get(PDFName.of("Contents")));
  const list = contents instanceof PDFArray ? contents.asArray().map(resolve) : contents ? [contents] : [];
  const parts = list.filter((s): s is PDFRawStream => s instanceof PDFRawStream).map((s) => decodePDFRawStream(s).decode());
  const source = new Uint8Array(parts.reduce((n, p) => n + p.length + 1, 0));
  let at = 0;
  for (const p of parts) { source.set(p, at); at += p.length; source[at++] = 0x0a; }

  const ops = operations(tokenize(source));
  const w = walk(ops, (name) => {
    const f = fonts instanceof PDFDict ? resolve(fonts.get(PDFName.of(name))) : undefined;
    if (!(f instanceof PDFDict)) return { ok: false as const, reason: `/${name} is not in the page's /Font resource` };
    return metricsForFont(ctx, f);
  });
  if (!w.ok) return { walked: false as const, reason: w.reason };
  return { walked: true as const, result: removeCoveredText(source, ops, (w as { shows: ShowOp[] }).shows, [rect]) };
}

const ANNOTATED = "BB_image.pdf";
/* ⚠ Skipped, never failed, when the fixture is absent — CI has none. Before 2026-09-14
   these tests FAILED with ENOENT there, the exact defect `testing/fixtures.ts` exists to prevent. */
const NO_FIX = fixtureAbsent(fixturePath(ANNOTATED));

test("⚠⚠⚠ PINNED LEAK: a redaction over an annotation leaves the annotation's text in the file", { skip: NO_FIX }, async () => {
  const path = fixturePath(ANNOTATED);
  const { doc, annot } = await firstTextAnnot(path);

  const before = annot.contents;
  assert.ok(before.length >= 3, "control: the annotation must actually carry words, or this pins nothing");

  const r = redactPage(doc, annot.page, annot.rect);
  /* ⚠ A refusal is a legitimate outcome and does not weaken the pin — the
     annotation is untouched either way. Say which happened rather than skip. */
  if (!r.walked) {
    assert.ok(r.reason.length > 0, "a refusal must carry a reason");
  } else {
    assert.equal(r.result.ok, true, `removal refused: ${(r.result as { reason?: string }).reason}`);
  }

  /* Re-read the annotation from the document the redactor was handed. */
  const ctx = doc.context;
  const resolve = (o: unknown) => (o instanceof PDFRef ? ctx.lookup(o) : o);
  const an = resolve(doc.getPage(annot.page).node.get(PDFName.of("Annots")));
  assert.ok(an instanceof PDFArray);
  const stillThere = an.asArray().some((aRef) => {
    const a = resolve(aRef);
    if (!(a instanceof PDFDict)) return false;
    const c = resolve(a.get(PDFName.of("Contents")));
    return (c instanceof PDFString || c instanceof PDFHexString) && c.asString().trim() === before;
  });

  assert.equal(
    stillThere,
    true,
    "⚠⚠ DO NOT INVERT THIS — READ THE HEADER FIRST. This measures ONE MODULE: that " +
      "removeCoveredText, handed a page's content bytes, does not touch /Contents. That is " +
      "permanently true and is WHY annotations are a separate pass. It is NOT a claim about " +
      "the product, which removes them (applyRedactions.fixture.test.ts). If this ever fails, " +
      "removeCoveredText has started rewriting annotations, and the separation of passes has " +
      "collapsed — that is a design change to argue about, not a green light.",
  );
});

test("⚠⚠ PINNED LEAK: the annotation's own appearance stream still SHOWS the text", { skip: NO_FIX }, async () => {
  /*
   * ⚠ The `/Contents` string is what a library reads. This is the other half:
   * the annotation PAINTS its words from its own appearance stream, so the text
   * is on screen as well as in the data, and neither is reached.
   */
  const path = fixturePath(ANNOTATED);
  const doc = await loadDoc(path);
  const ctx = doc.context;
  const resolve = (o: unknown) => (o instanceof PDFRef ? ctx.lookup(o) : o);

  let showing = 0;
  for (let pi = 0; pi < doc.getPageCount(); pi++) {
    const an = resolve(doc.getPage(pi).node.get(PDFName.of("Annots")));
    if (!(an instanceof PDFArray)) continue;
    for (const aRef of an.asArray()) {
      const a = resolve(aRef);
      if (!(a instanceof PDFDict)) continue;
      const ap = resolve(a.get(PDFName.of("AP")));
      if (!(ap instanceof PDFDict)) continue;
      for (const k of ap.keys()) {
        const n = resolve(ap.get(k));
        if (!(n instanceof PDFRawStream)) continue;
        try {
          for (const op of operations(tokenize(decodePDFRawStream(n).decode()))) {
            if (op.op === "Tj" || op.op === "TJ" || op.op === "'" || op.op === '"') { showing++; break; }
          }
        } catch { /* an unreadable appearance is not what this measures */ }
      }
    }
  }

  assert.ok(
    showing > 0,
    "⚠⚠ DO NOT INVERT THIS — THE FIXTURE CHANGED. " +
      `It measures that ${ANNOTATED}'s annotations paint text from their own appearance ` +
      "streams, which a content-stream redaction never reaches — the reason the annotation pass " +
      "removes a covered annotation WHOLE rather than blanking it. The shipped path does call " +
      "it; this file deliberately does not.",
  );
  /* ⚠ A FLOOR, not an exact count: an exact number would fail on any fixture
     edit and teach the next reader to adjust it rather than read it. 32 were
     measured on 2026-08-30; the floor is set well below that deliberately. */
  assert.ok(showing >= 10, `expected many text-showing appearance streams, found ${showing} — measured 32 on 2026-08-30`);
});

test("⚠ the redactor is not TOLD about annotations at all — it is handed one page's content bytes", () => {
  /*
   * ⚠⚠ This is the structural half of the pin, and it is the one that will not
   * rot: the two above depend on a fixture, this depends on the signature.
   * `removeCoveredText` takes (source, ops, shows, rects). There is no argument
   * through which an annotation could be reached, so no amount of care at the
   * call site closes this gap — it needs a second pass over `/Annots`.
   */
  assert.equal(
    removeCoveredText.length,
    4,
    "⚠⚠ removeCoveredText's signature changed. Annotations are a SEPARATE pass — " +
      "removeAnnots.ts — precisely because they are not in the content stream, so this arity " +
      "should not move to close 5c. If it moved for another reason, re-read this file: the " +
      "structural half of the pin has to keep resting on something that cannot rot.",
  );
});
