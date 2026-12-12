import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PDFDocument, PDFName, PDFDict, PDFArray, PDFRef, PDFString, PDFHexString, PDFRawStream, decodePDFRawStream } from "pdf-lib";
import * as pdfjsLib from "pdfjs-dist";
import { metricsForFont } from "./fontMetrics.ts";
import { redactPage, type PageRedactionInput, type PageRedactionResult } from "./redactPage.ts";
import type { XObjectKind } from "./removeImages.ts";
import type { AnnotDescriptor } from "./removeAnnots.ts";
import type { Rect } from "./removeText.ts";
import { workerSrcForTest } from "../render/workerSrcForTest.ts";
import { fixtureAbsent, fixturePath } from "../testing/fixtures.ts";

pdfjsLib.GlobalWorkerOptions.workerSrc = workerSrcForTest();

/**
 * ⚠⚠ **THE COMPOSED PIPELINE, AGAINST A REAL DOCUMENT — AND THE FIRST TIME
 * §179's OUTPUT IS CHECKED AS AN ACTUAL PDF RATHER THAN A BYTE STREAM.**
 *
 * `redactPage.test.ts` drives constructed streams, which is right for the
 * ordering rules but proves nothing about whether the result is a FILE. Every
 * pass here re-emits slices of real producer bytes; a composition that produced
 * a structurally plausible stream no reader would accept would pass every test
 * in this directory. **So this one writes the document out and hands it back to
 * pdf.js.**
 *
 * ⚠⚠ **AND IT NEEDS TWO INSTRUMENTS, WHICH IS THE LESSON THIS STEP WAS BUILT
 * ON.** pdf.js's `getTextContent` reads the CONTENT STREAM and does not report
 * annotation text at all — so it can confirm the page text is gone and is
 * **structurally blind to the annotation half**. `pdf-lib` re-reads `/Annots`
 * for that. *Two instruments agreeing is not coverage if both are pointed the
 * same way*, and here they are deliberately pointed at different halves of the
 * file.
 *
 * ⚠⚠ **EVERY CLAIM CARRIES ITS SURVIVOR.** "The word is gone" is satisfied
 * completely by destroying the page, and "the comment is gone" by dropping
 * `/Annots` entirely. `BB_textpad.pdf` page 0 was chosen because it is the one
 * page in the fixtures that can control BOTH halves: two separate text items and
 * two `/FreeText` annotations at separate locations, so each mark leaves a
 * neighbour of its own kind behind.
 */

/** ⚠ pdf.js DETACHES the buffer it is handed — every call gets its own copy. */
const copyFor = (bytes: Uint8Array): Uint8Array => Uint8Array.from(bytes);

async function extract(bytes: Uint8Array, index: number): Promise<string> {
  const pdf = await pdfjsLib.getDocument({ data: copyFor(bytes) }).promise;
  const content = await (await pdf.getPage(index + 1)).getTextContent();
  return (content.items as { str: string }[]).map((i) => i.str).join(" ");
}

/**
 * The box **pdf.js** reports for a line, in PDF user space.
 *
 * ⚠ Taking the mark from the OTHER library is what stops this being circular: a
 * rectangle derived from our own walker's glyph boxes lands on those boxes
 * wherever they are, so a mislocated walker removes the intended characters in a
 * place nobody checked. `removeText.fixture.test.ts` records how much this can
 * see — about a line height, not a fraction of a glyph.
 */
async function markFromPdfJs(bytes: Uint8Array, index: number, needle: string): Promise<Rect> {
  const pdf = await pdfjsLib.getDocument({ data: copyFor(bytes) }).promise;
  const content = await (await pdf.getPage(index + 1)).getTextContent();
  const item = (content.items as { str: string; transform: number[]; width: number; height: number }[])
    .find((i) => i.str.includes(needle));
  assert.ok(item, `pdf.js reports no text item containing ${JSON.stringify(needle)} — the fixture has changed`);
  const x = item.transform[4]!;
  const y = item.transform[5]!;
  return { x0: x, y0: y - item.height * 0.3, x1: x + item.width, y1: y + item.height };
}

const FIXTURE = "BB_textpad.pdf";
/* ⚠ Skipped, never failed, when the fixture is absent — CI has none. Before 2026-09-14
   these tests FAILED with ENOENT there, the exact defect `testing/fixtures.ts` exists to prevent. */
const NO_FIX = fixtureAbsent(fixturePath(FIXTURE));
const PAGE = 0;

/**
 * Everything `redactPage` needs from a real page, plus the writer that applies
 * its answer back to the document.
 *
 * ⚠⚠ **This is the shape §179 step 5b will need in `src/`, and it stays in the
 * test until then** — the same place `removeText.fixture.test.ts` keeps its
 * pdf-lib work. Nothing is wired, so nothing yet needs it shipped.
 */
async function loadPage(path: string) {
  const doc = await PDFDocument.load(readFileSync(path), { updateMetadata: false, throwOnInvalidObject: false });
  const ctx = doc.context;
  const R = (o: unknown) => (o instanceof PDFRef ? ctx.lookup(o) : o);
  const page = doc.getPage(PAGE);

  const res = R(page.node.get(PDFName.of("Resources")));
  const fonts = res instanceof PDFDict ? R(res.get(PDFName.of("Font"))) : undefined;
  const xobjs = res instanceof PDFDict ? R(res.get(PDFName.of("XObject"))) : undefined;

  /* ⚠ A page's content may be an ARRAY of streams and an operation can span the
     join, so they are concatenated BEFORE tokenizing. */
  const contents = R(page.node.get(PDFName.of("Contents")));
  const list = contents instanceof PDFArray ? contents.asArray().map(R) : contents ? [contents] : [];
  const parts = list.filter((s): s is PDFRawStream => s instanceof PDFRawStream).map((s) => decodePDFRawStream(s).decode());
  const content = new Uint8Array(parts.reduce((n, p) => n + p.length + 1, 0));
  let at = 0;
  for (const p of parts) { content.set(p, at); at += p.length; content[at++] = 0x0a; }

  const annotsArray = R(page.node.get(PDFName.of("Annots")));
  const arr = annotsArray instanceof PDFArray ? annotsArray.asArray() : [];
  const indexOf = new Map<string, number>();
  arr.forEach((r, i) => { if (r instanceof PDFRef) indexOf.set(r.toString(), i); });

  const words = new Map<number, string>();
  const annots: AnnotDescriptor[] = [];
  arr.forEach((aRef, i) => {
    const a = R(aRef);
    if (!(a instanceof PDFDict)) return;
    const rectA = R(a.get(PDFName.of("Rect")));
    let rect: Rect | null = null;
    if (rectA instanceof PDFArray && rectA.size() === 4) {
      const n = rectA.asArray().map((v) => Number(String(R(v))));
      rect = { x0: Math.min(n[0]!, n[2]!), y0: Math.min(n[1]!, n[3]!), x1: Math.max(n[0]!, n[2]!), y1: Math.max(n[1]!, n[3]!) };
    }
    const c = R(a.get(PDFName.of("Contents")));
    const txt = (c instanceof PDFString || c instanceof PDFHexString) ? c.asString().trim() : "";
    if (txt) words.set(i, txt);
    const irtRaw = a.get(PDFName.of("IRT"));
    const irt = irtRaw instanceof PDFRef ? indexOf.get(irtRaw.toString()) : undefined;
    const popRaw = a.get(PDFName.of("Popup"));
    const pop = popRaw instanceof PDFRef ? indexOf.get(popRaw.toString()) : undefined;
    annots.push({
      id: i,
      subtype: String(R(a.get(PDFName.of("Subtype"))) ?? "?"),
      rect,
      carriesText: txt.length > 0 || a.get(PDFName.of("RC")) != null,
      ...(irt !== undefined ? { inReplyTo: irt } : {}),
      ...(irtRaw != null && irt === undefined ? { replyTargetUnresolved: true } : {}),
      ...(pop !== undefined ? { popup: pop } : {}),
    });
  });

  const input: PageRedactionInput = {
    content,
    rects: [],
    lookupFont: (name) => {
      const f = fonts instanceof PDFDict ? R(fonts.get(PDFName.of(name))) : undefined;
      if (!(f instanceof PDFDict)) return { ok: false as const, reason: `/${name} is not in the page's /Font resource` };
      return metricsForFont(ctx, f);
    },
    kindOf: (name): XObjectKind => {
      const x = xobjs instanceof PDFDict ? R(xobjs.get(PDFName.of(name))) : undefined;
      if (!(x instanceof PDFRawStream)) return "unknown";
      const sub = String(R(x.dict.get(PDFName.of("Subtype"))));
      return sub === "/Image" ? "image" : sub === "/Form" ? "form" : "unknown";
    },
    annots,
  };

  /**
   * Apply a successful result to the document and serialise it.
   *
   * ⚠⚠⚠ **DROPPING THE ID FROM `/Annots` DOES NOT REMOVE THE WORDS, AND THIS
   * TEST IS WHAT FOUND THAT.** An annotation is an indirect OBJECT; taking its
   * reference out of the page's array leaves the object in the file, still
   * carrying `/Contents` and `/RC`. **And deleting that object is still not
   * enough** — its appearance stream is a SEPARATE indirect object that paints
   * the same words, and it survives its owner.
   *
   * Measured on `BB_textpad.pdf`, three writes of the same decision:
   *
   * | write | the annotation's words in the saved bytes |
   * |---|---|
   * | remove from `/Annots` | **still there** |
   * | …and `ctx.delete` the annotation | **still there** |
   * | …and delete its `/AP` streams too | gone |
   *
   * ⚠ So the caller must delete an object SUBTREE, not an entry. Recorded on
   * `removeCoveredAnnots` as a contract obligation, because a caller that does
   * exactly what `removedIds` literally says produces a file containing every
   * word and reports success — the precise failure this feature exists to
   * prevent.
   */
  async function save(result: Extract<PageRedactionResult, { ok: true }>): Promise<Uint8Array> {
    page.node.set(PDFName.of("Contents"), ctx.register(ctx.stream(result.content)));
    if (annotsArray instanceof PDFArray) {
      const doomed: PDFRef[] = [];
      for (const id of result.annotsRemoved) {
        const aRef = annotsArray.get(id);
        if (aRef instanceof PDFRef) doomed.push(aRef);
        const a = R(aRef);
        if (!(a instanceof PDFDict)) continue;
        const ap = R(a.get(PDFName.of("AP")));
        if (ap instanceof PDFDict) {
          for (const k of ap.keys()) {
            const v = ap.get(k);
            if (v instanceof PDFRef) doomed.push(v);
          }
        }
      }
      /* ⚠ DESCENDING, or every removal shifts the indices of the ones after it
         and the wrong annotations are dropped — silently, since any index in
         range removes *something*. */
      for (const id of [...result.annotsRemoved].sort((a, b) => b - a)) annotsArray.remove(id);
      for (const ref of doomed) ctx.delete(ref);
    }
    /* ⚠ UNCOMPRESSED on purpose: the byte-level check below looks for the words
       in the output, and an object stream would hide them and pass vacuously. */
    return doc.save({ useObjectStreams: false });
  }

  return { doc, input, words, save };
}

const okOf = (r: PageRedactionResult) => {
  assert.equal(r.ok, true, `refused: ${JSON.stringify((r as { refusals?: unknown }).refusals)}`);
  return r as Extract<PageRedactionResult, { ok: true }>;
};

/* ── the proof ───────────────────────────────────────────────────────────── */

test("⚠⚠ THE COMPOSED PROOF: page text and an annotation both go, and their neighbours both stay", { skip: NO_FIX }, async () => {
  const path = fixturePath(FIXTURE);
  const original = new Uint8Array(readFileSync(path));

  /* Establish what is there BEFORE, so "absent afterwards" is a change from a
     known state rather than a claim about an unknown one. */
  const before = await extract(original, PAGE);
  assert.match(before, /PAGE 1/, "the fixture has changed — page 0 no longer says PAGE 1");
  assert.match(before, /Sheet A-01/, "the fixture has changed — the control line is gone");

  const page = await loadPage(path);
  assert.equal(page.words.get(0), "AAAA", "the fixture has changed — annotation 0 no longer reads AAAA");
  assert.equal(page.words.get(1), "CCCC", "the fixture has changed — annotation 1 no longer reads CCCC");

  /* Mark 1: over the page text, located by pdf.js rather than by our walker. */
  const textMark = await markFromPdfJs(original, PAGE, "PAGE 1");
  /* Mark 2: over annotation 0 only. Annotation 1 is at y 599..634 and must not
     be touched by it — asserted rather than assumed. */
  const annot0 = page.input.annots[0]?.rect as Rect;
  const annot1 = page.input.annots[1]?.rect as Rect;
  const annotMark: Rect = { x0: annot0.x0 + 1, y0: annot0.y0 + 1, x1: annot0.x1 - 1, y1: annot0.y1 - 1 };
  const overlaps = (a: Rect, b: Rect) => !(a.x0 > b.x1 || b.x0 > a.x1 || a.y0 > b.y1 || b.y0 > a.y1);
  assert.equal(overlaps(annotMark, annot1), false, "⚠ the annotation mark must not reach annotation 1, or its survival proves nothing");
  assert.equal(overlaps(textMark, annot0), false, "⚠ the text mark must not reach annotation 0, or the two halves are not separable");

  const result = okOf(redactPage({ ...page.input, rects: [textMark, annotMark] }));
  assert.ok(result.counts.glyphsRemoved > 0, "the text mark must have removed glyphs");
  assert.deepEqual([...result.annotsRemoved], [0], "the annotation mark must remove exactly annotation 0");

  const saved = await page.save(result);

  /* ── instrument 1: pdf.js, for the CONTENT half ────────────────────────── */
  const after = await extract(saved, PAGE);
  assert.ok(!/PAGE 1/.test(after), `pdf.js can still extract the redacted words: ${JSON.stringify(after)}`);
  assert.match(after, /Sheet A-01/, `THE CONTROL FAILED — the redaction took the neighbouring line too: ${JSON.stringify(after)}`);

  /* ── instrument 2: pdf-lib, for the ANNOTATION half ────────────────────── */
  /*
   * ⚠⚠ pdf.js is STRUCTURALLY BLIND here — `getTextContent` never reports
   * annotation text, so it would say the comment was gone whether it was or not.
   * That blindness is the entire reason step 5c exists.
   */
  const reread = await PDFDocument.load(saved, { updateMetadata: false, throwOnInvalidObject: false });
  const ctx = reread.context;
  const R = (o: unknown) => (o instanceof PDFRef ? ctx.lookup(o) : o);
  const an = R(reread.getPage(PAGE).node.get(PDFName.of("Annots")));
  const remaining: string[] = [];
  if (an instanceof PDFArray) {
    for (const aRef of an.asArray()) {
      const a = R(aRef);
      if (!(a instanceof PDFDict)) continue;
      const c = R(a.get(PDFName.of("Contents")));
      if (c instanceof PDFString || c instanceof PDFHexString) remaining.push(c.asString().trim());
    }
  }
  assert.ok(!remaining.includes("AAAA"), `the redacted annotation's words are still in the file: ${JSON.stringify(remaining)}`);
  assert.ok(remaining.includes("CCCC"), `THE CONTROL FAILED — an unmarked annotation was removed too: ${JSON.stringify(remaining)}`);
});

test("⚠⚠ the redacted bytes do not appear ANYWHERE in the saved file", { skip: NO_FIX }, async () => {
  /*
   * ⚠ `getTextContent` answers "can a reader extract this", which is the
   * user-facing claim. This is the cruder and stricter one: the word is not in
   * the file at all, in any object, compressed or not. It is a different
   * question and it can fail while the extraction test passes — a stale copy of
   * the content stream left behind by the writer would do exactly that.
   *
   * ⚠ Deliberately checked on an UNCOMPRESSED save so the bytes are visible;
   * a Flate stream would hide them and the check would pass vacuously.
   */
  const path = fixturePath(FIXTURE);
  const original = new Uint8Array(readFileSync(path));
  const page = await loadPage(path);
  const annot0 = page.input.annots[0]?.rect as Rect;
  const textMark = await markFromPdfJs(original, PAGE, "PAGE 1");
  const result = okOf(redactPage({
    ...page.input,
    rects: [textMark, { x0: annot0.x0 + 1, y0: annot0.y0 + 1, x1: annot0.x1 - 1, y1: annot0.y1 - 1 }],
  }));
  const saved = await page.save(result);
  const haystack = Buffer.from(saved).toString("latin1");
  assert.ok(!haystack.includes("AAAA"), "the annotation's own words are still somewhere in the saved bytes");
  /* ⚠ The control: the surviving annotation's words MUST still be findable, or
     this assertion would pass on a file that lost everything. */
  assert.ok(haystack.includes("CCCC"), "the surviving annotation's words must still be in the file");
});

test("⚠⚠⚠ PINNED HAZARD: removing the annotation from /Annots leaves EVERY WORD in the file", { skip: NO_FIX }, async () => {
  /*
   * ⚠⚠ **THE MOST DANGEROUS THING FOUND IN THIS STEP, AND ONLY THE BYTE-LEVEL
   * CHECK COULD SEE IT.** `removedIds` reads as "drop these from `/Annots`", and
   * a caller that does exactly that produces a file still containing the
   * comment's `/Contents`, its `/RC` and an appearance stream painting the same
   * words — while reporting success.
   *
   * ⚠ Every other instrument agrees the redaction worked: pdf.js's
   * `getTextContent` never reported annotation text in the first place, and
   * re-reading `/Annots` shows the comment gone, because it IS gone from the
   * array. **The object it pointed at is what stays.**
   *
   * This drives the naive write deliberately and requires it to STILL LEAK, so
   * the stronger write in `save()` above cannot be "simplified" back without a
   * red test saying why it exists.
   */
  const path = fixturePath(FIXTURE);
  const doc = await PDFDocument.load(readFileSync(path), { updateMetadata: false, throwOnInvalidObject: false });
  const ctx = doc.context;
  const an = ctx.lookup(doc.getPage(PAGE).node.get(PDFName.of("Annots")));
  assert.ok(an instanceof PDFArray, "the fixture has changed");

  /* The naive write: take it out of the array and nothing else. */
  an.remove(0);
  const naive = Buffer.from(await doc.save({ useObjectStreams: false })).toString("latin1");

  assert.ok(
    naive.includes("AAAA"),
    "⚠⚠ THE OBJECT IS NOW BEING COLLECTED — this hazard has closed. If dropping an " +
      "annotation from /Annots now removes its words, re-read save() above: the explicit " +
      "subtree deletion may no longer be needed, and docs/REDACTION_APPLY.md records it as required.",
  );

  /* ⚠ The control: this must be measuring the ANNOTATION's copy, not some other
     occurrence of the same letters elsewhere in the file. */
  const untouched = Buffer.from(readFileSync(path)).toString("latin1");
  assert.ok(untouched.includes("AAAA"), "the words must be in the original too, or this compares nothing");
});

test("⚠⚠ removing TWO annotations takes both — the case that makes the DESCENDING order load-bearing", { skip: NO_FIX }, async () => {
  /*
   * ⚠⚠ **WRITTEN BECAUSE A MUTATION SURVIVED.** Flipping `save()`'s removal to
   * ASCENDING order changed nothing while every other case here removed exactly
   * ONE annotation, so the ordering could not matter and the guard looked exactly
   * like a guard that works. *A mutation that misses the path under test proves
   * nothing.*
   *
   * ⚠ Ascending is silently wrong rather than loudly: taking index 0 out shifts
   * index 1 down to 0, so the second `remove(1)` addresses a slot that no longer
   * exists and the surviving annotation keeps all its words — with the caller
   * reporting two removals.
   */
  const path = fixturePath(FIXTURE);
  const page = await loadPage(path);
  const a0 = page.input.annots[0]?.rect as Rect;
  const a1 = page.input.annots[1]?.rect as Rect;
  assert.ok(a0 && a1, "the fixture has changed — page 0 no longer carries two annotations");

  const result = okOf(redactPage({ ...page.input, rects: [a0, a1] }));
  assert.deepEqual([...result.annotsRemoved], [0, 1], "both annotations are under a mark");

  const saved = await page.save(result);
  const haystack = Buffer.from(saved).toString("latin1");
  assert.ok(!haystack.includes("AAAA"), "the first annotation's words are still in the file");
  assert.ok(!haystack.includes("CCCC"), "the second annotation's words are still in the file — an ordering bug drops the wrong slot");

  const reread = await PDFDocument.load(saved, { updateMetadata: false, throwOnInvalidObject: false });
  const an = reread.context.lookup(reread.getPage(PAGE).node.get(PDFName.of("Annots")));
  const left = an instanceof PDFArray ? an.size() : 0;
  assert.equal(left, 0, `every annotation was marked, so /Annots must be empty — ${left} left`);
});

test("⚠ the composed output is a document a real reader ACCEPTS", { skip: NO_FIX }, async () => {
  /*
   * ⚠⚠ Structural fidelity is not the same claim. Every pass re-emits slices of
   * real producer bytes, and a stream that tokenizes cleanly can still be a file
   * pdf.js refuses to open — which no test in this directory would have caught,
   * because none of them ever built a document.
   */
  const path = fixturePath(FIXTURE);
  const original = new Uint8Array(readFileSync(path));
  const page = await loadPage(path);
  const textMark = await markFromPdfJs(original, PAGE, "PAGE 1");
  const saved = await page.save(okOf(redactPage({ ...page.input, rects: [textMark] })));

  const pdf = await pdfjsLib.getDocument({ data: copyFor(saved) }).promise;
  assert.ok(pdf.numPages >= 1, "the saved document must open");
  const rendered = await pdf.getPage(PAGE + 1);
  assert.ok(rendered.view.length === 4, "and its page must have a usable media box");
  /* ⚠ Ask for the operator list, not just the text: that is what a RENDERER
     walks, and it fails on a malformed stream that text extraction skips past. */
  const ops = await rendered.getOperatorList();
  assert.ok(ops.fnArray.length > 0, "the page must still have drawing operations");
});

test("a page with no mark on it survives the whole pipeline BYTE-IDENTICAL", { skip: NO_FIX }, async () => {
  /* ⚠ Rule 3, end to end on a real producer's bytes — the strongest form of it,
     because a real stream contains constructs no constructed test emits. */
  const path = fixturePath(FIXTURE);
  const page = await loadPage(path);
  const result = okOf(redactPage({ ...page.input, rects: [{ x0: -100, y0: -100, x1: -50, y1: -50 }] }));
  assert.deepEqual([...result.content], [...page.input.content], "an untouched page must come back unchanged, to the byte");
  assert.deepEqual([...result.annotsRemoved], []);
});
