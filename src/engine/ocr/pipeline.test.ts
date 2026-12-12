import test from "node:test";
import assert from "node:assert/strict";
import {
  ALREADY_TEXT_CHARS, alreadyHasText, base64Of, describeOcr, dpiFromRaster, estimateOcr,
  OCR_TARGET_DPI, OCR_TARGET_SCALE, refusalFor, refusalForCount, runOcr, trimmedChars,
  type OcrDeps,
} from "./pipeline.ts";
import type { OcrPage } from "./textLayer.ts";

/**
 * H4d's seam. Every side effect is injected, so these run with no renderer,
 * no Tauri and no Tesseract.
 *
 * ## ⚠⚠ WHAT THESE ARE ABOUT, AND IT IS NOT RECOGNITION
 *
 * `ocr_page` is gated in Rust and `appendTextLayer` against pdf.js. What only
 * this can answer is the ORDER and the ARITHMETIC between them: that a page
 * with text is refused before anything expensive runs, that the DPI handed to
 * the text layer is the raster's real one rather than the one that was asked
 * for, and that a failed run leaves the document alone.
 */

const page = (over: Partial<OcrPage> = {}): OcrPage => ({
  lines: [{
    words: [{ text: "A101", confidence: 90, bounds: { left: 100, top: 50, width: 40, height: 12 } }],
    bounds: { left: 100, top: 50, width: 40, height: 12 },
  }],
  language: "eng",
  imageDimensions: { width: 2550, height: 3300 },
  dpi: OCR_TARGET_DPI,
  pageRotation: 0,
  ...over,
});

/** A deps object whose every call is recorded. */
function deps(over: Partial<OcrDeps> = {}) {
  const calls = { raster: [] as number[], recognise: 0, write: 0, append: 0 };
  const base: OcrDeps = {
    pageSize: () => ({ width: 612, height: 792 }),
    existingText: async () => "",
    raster: async (p) => {
      calls.raster.push(p);
      return "data:image/png;base64,AAAA";
    },
    recognise: async () => {
      calls.recognise++;
      return page();
    },
    source: () => new Uint8Array([1, 2, 3]),
    append: async (_s, pages) => {
      calls.append++;
      return { bytes: new Uint8Array([9]), wordsPlaced: pages.size };
    },
    write: async () => {
      calls.write++;
    },
    ...over,
  };
  return { d: base, calls };
}

/* --- H4's refusal rule --------------------------------------------------- */

/**
 * ⚠⚠⚠ **H4's GATE, VERBATIM: "OCR of an already-text page must be refused with
 * a reason, not run twice."** Running it twice puts a second, differently
 * positioned invisible layer over one that was already correct: every search hit
 * doubles and every selection sweep picks up glyphs from both. **The page gets
 * worse**, which is why this is a refusal and not an optimisation.
 */
test("⚠⚠⚠ a page that already has text is REFUSED, with a reason", () => {
  const r = refusalFor(5, "x".repeat(ALREADY_TEXT_CHARS));
  assert.ok(r, "it must refuse");
  assert.match(r, /Page 6/, "one-based, as printed on the sheet");
  assert.match(r, /two text layers|twice/, `the reason must say WHY: ${r}`);
});

/**
 * ⚠⚠ **NOT ZERO, AND SCANNED SHEETS ARE THE REASON.** A scanned drawing often
 * carries a few characters already — a form field, a producer's watermark, a
 * flattened annotation. Refusing on one character would refuse the sheets this
 * feature exists for.
 */
test("⚠⚠ a scan with a handful of stray characters is NOT refused", () => {
  assert.equal(refusalFor(0, "Scanned by Acme"), null);
  assert.equal(refusalFor(0, ""), null);
  assert.equal(refusalFor(0, "x".repeat(ALREADY_TEXT_CHARS - 1)), null, "just under the line");
  assert.ok(refusalFor(0, "x".repeat(ALREADY_TEXT_CHARS)), "and at it");
});

test("⚠ the refusal happens BEFORE the page is rasterized", async () => {
  const { d, calls } = deps({ existingText: async () => "x".repeat(200) });
  const r = await runOcr([0], "eng", d);
  assert.deepEqual(calls.raster, [], "rastering a 3024pt sheet we will not use is minutes on a big set");
  assert.equal(calls.recognise, 0);
  assert.equal(r.changed, false);
  assert.match(r.pages[0].refused ?? "", /already has/);
});

/* --- ⚠⚠⚠ the DPI, which is the arithmetic that decides placement --------- */

/**
 * ⚠⚠⚠ **THE RASTER CAP IS WHY THIS IS MEASURED AND NOT ASSUMED.**
 * `rasterizeSheets` caps at 4096 px on the long edge, so a request for 300 DPI
 * on a big sheet comes back at far less. A pipeline that told the text layer
 * what it ASKED for would place every word at more than twice its true distance
 * from the origin — and it would look almost right on a small page, because the
 * cap does not fire there.
 */
test("⚠⚠⚠ the DPI handed on is the raster's REAL one, not the one requested", async () => {
  // 4096 px across a 3024 pt sheet is 97.5 DPI, not the 300 that was asked for.
  const capped = page({ imageDimensions: { width: 4096, height: 4096 } });
  let handed: OcrPage | null = null;
  const { d } = deps({
    pageSize: () => ({ width: 3024, height: 2160 }),
    recognise: async () => capped,
    append: async (_s, pages) => {
      handed = pages.get(0) ?? null;
      return { bytes: new Uint8Array([9]), wordsPlaced: 1 };
    },
  });
  await runOcr([0], "eng", d);
  assert.ok(handed, "the layer must be handed a page");
  assert.equal((handed as OcrPage).dpi, 98, "72 * 4096 / 3024, rounded");
  assert.notEqual((handed as OcrPage).dpi, OCR_TARGET_DPI, "THE CONTROL — it must not be the requested value");
});

test("dpiFromRaster is the plain ratio, and degenerate input falls back", () => {
  assert.equal(dpiFromRaster(2550, 612), 300);
  assert.equal(dpiFromRaster(1224, 612), 144);
  assert.equal(dpiFromRaster(0, 612), OCR_TARGET_DPI, "a zero-width raster must not divide by nothing");
  assert.equal(dpiFromRaster(2550, 0), OCR_TARGET_DPI);
});

test("⚠ the raster is asked for at H4c's target scale", async () => {
  let asked = 0;
  const { d } = deps({
    raster: async (_p, s) => {
      asked = s;
      return "data:image/png;base64,AAAA";
    },
  });
  await runOcr([0], "eng", d);
  assert.equal(asked, OCR_TARGET_SCALE);
  assert.ok(Math.abs(asked - 300 / 72) < 1e-9, "300 DPI in device pixels per point");
});

/* --- H4d's dialog options ------------------------------------------------ */

/**
 * ⚠ The DPI the dialog chose reaches the RENDERER, in the renderer's unit.
 * ⚠⚠ It reaches the engine call too, and that is not the same claim: `ocr_page`
 * carries `dpi` into its result and never gives it to Tesseract, so passing the
 * requested figure there and correcting it from the raster afterwards is the
 * documented shape — the assertion pins the correction rather than the request.
 */
test("⚠ a chosen DPI reaches the raster call as a SCALE, and the placeholder as a DPI", async () => {
  let scale = 0;
  let placeholder = 0;
  const { d } = deps({
    raster: async (_p, s) => {
      scale = s;
      return "data:image/png;base64,AAAA";
    },
    recognise: async (_b, _l, dpi) => {
      placeholder = dpi;
      return page({ imageDimensions: { width: 1275, height: 1650 } });
    },
  });
  const r = await runOcr([0], "eng", d, { targetDpi: 150 });
  assert.ok(Math.abs(scale - 150 / 72) < 1e-9, `asked for ${scale}, wanted 150/72`);
  assert.equal(placeholder, 150);
  // ⚠ And the REPORTED dpi is still measured from the pixels, not echoed back:
  // 1275 px across 612 pt is exactly 150, so this is only half a control…
  assert.equal(r.pages[0].dpi, 150);
});

/**
 * ⚠⚠ …and this is the other half. A raster that comes back SMALLER than the
 * request must report the smaller number, or every word is placed at the wrong
 * distance from the origin. Asked 300, got a 612 pt page back at 1275 px = 150.
 */
test("⚠⚠ a chosen DPI does NOT override the measurement — the raster still decides", async () => {
  const { d } = deps({
    recognise: async () => page({ imageDimensions: { width: 1275, height: 1650 } }),
  });
  const r = await runOcr([0], "eng", d, { targetDpi: 300 });
  assert.equal(r.pages[0].dpi, 150, "the request was 300 and the pixels say 150");
});

test("a zero or negative DPI falls back to H4c's target rather than asking for nothing", async () => {
  let scale = 0;
  const { d } = deps({
    raster: async (_p, s) => {
      scale = s;
      return "data:image/png;base64,AAAA";
    },
  });
  await runOcr([0], "eng", d, { targetDpi: 0 });
  assert.equal(scale, OCR_TARGET_SCALE);
});

/**
 * ⚠⚠ **DESKEW IS OFF UNLESS BOTH THE OPTION AND THE DEPENDENCY ARE THERE.** Two
 * separate ways to have no straightening — the user did not ask, or the host
 * cannot decode a PNG — and neither may fail the run.
 */
test("⚠ deskew runs on the raster only when asked, and its output is what gets recognised", async () => {
  const seen: string[] = [];
  const make = (over = {}) =>
    deps({
      recognise: async (b64) => {
        seen.push(b64);
        return page();
      },
      deskew: async (url) => `${url}BBBB`,
      ...over,
    });

  await runOcr([0], "eng", make().d);
  assert.equal(seen.pop(), "AAAA", "not asked for: the raster goes through untouched");

  await runOcr([0], "eng", make().d, { deskew: true });
  assert.equal(seen.pop(), "AAAABBBB", "asked for: the STRAIGHTENED image is what is recognised");

  const { d: noDep } = deps({
    recognise: async (b64) => {
      seen.push(b64);
      return page();
    },
  });
  await runOcr([0], "eng", noDep, { deskew: true });
  assert.equal(seen.pop(), "AAAA", "asked for with no host support: untouched, not refused");
});

/**
 * ⚠⚠⚠ **A FAILED STRAIGHTENING DEGRADES RECOGNITION; IT MUST NOT STOP THE RUN.**
 * A crooked page recognised badly is a worse result. A run that threw on page 4
 * of 86 because a canvas would not decode is no result at all — and the document
 * is untouched either way, so there is nothing to protect by failing.
 */
test("⚠⚠ a deskew that throws leaves the page recognised, not skipped", async () => {
  const { d, calls } = deps({ deskew: async () => { throw new Error("no canvas"); } });
  const r = await runOcr([0], "eng", d, { deskew: true });
  assert.equal(calls.recognise, 1, "the page was still recognised");
  assert.equal(r.pages[0].refused, undefined);
});

/**
 * ⚠⚠ A deskew that hands back something that is not a PNG data URL is caught by
 * the SAME check as a raster that failed, rather than reaching the engine as a
 * corrupt payload. This is why the straightening happens before `base64Of`.
 */
test("⚠ a deskew that returns rubbish is refused as an un-rasterizable page", async () => {
  const { d, calls } = deps({ deskew: async () => "not-a-data-url" });
  const r = await runOcr([0], "eng", d, { deskew: true });
  assert.equal(calls.recognise, 0, "nothing reached the engine");
  assert.match(r.pages[0].refused ?? "", /could not be rasterized/);
});

/* --- one write, at the end ----------------------------------------------- */

/**
 * ⚠⚠ **A RUN THAT FAILS HALFWAY MUST LEAVE THE DOCUMENT UNTOUCHED.** A per-page
 * write would also make each page's source the previous page's OUTPUT — correct,
 * and 86 full document saves on a bid set.
 */
test("⚠⚠ three pages produce ONE write", async () => {
  const { d, calls } = deps();
  const r = await runOcr([0, 1, 2], "eng", d);
  assert.equal(calls.recognise, 3);
  assert.equal(calls.append, 1, "one append");
  assert.equal(calls.write, 1, "and one write");
  assert.equal(r.changed, true);
});

test("⚠ every page refused means NO write at all", async () => {
  const { d, calls } = deps({ existingText: async () => "x".repeat(200) });
  const r = await runOcr([0, 1], "eng", d);
  assert.equal(calls.append, 0);
  assert.equal(calls.write, 0);
  assert.equal(r.changed, false);
});

/**
 * ⚠⚠ **WORDS FOUND AND NONE PLACED IS NOT A WRITE.** Every word may be dropped
 * as low-confidence or unencodable; replacing the bytes with a re-save that
 * changed nothing still marks the document dirty and still drops every page
 * cache.
 */
test("⚠⚠ recognising words but placing none does not touch the document", async () => {
  const { d, calls } = deps({ append: async () => ({ bytes: new Uint8Array([9]), wordsPlaced: 0 }) });
  const r = await runOcr([0], "eng", d);
  assert.equal(calls.write, 0);
  assert.equal(r.changed, false);
  assert.equal(r.wordsPlaced, 0);
});

test("a page that will not rasterize is reported, and the others still run", async () => {
  const { d, calls } = deps({ raster: async (p) => (p === 1 ? null : "data:image/png;base64,AAAA") });
  const r = await runOcr([0, 1, 2], "eng", d);
  assert.match(r.pages[1].refused ?? "", /could not be rasterized/);
  assert.equal(calls.recognise, 2, "the other two still ran");
  assert.equal(calls.write, 1);
});

/* --- the data URL -------------------------------------------------------- */

test("⚠ base64Of takes the payload and refuses anything that is not a PNG data URL", () => {
  assert.equal(base64Of("data:image/png;base64,QUJD"), "QUJD");
  assert.equal(base64Of("data:image/jpeg;base64,QUJD"), "QUJD", "jpeg is a data URL too");
  assert.equal(base64Of("QUJD"), null, "a bare payload is not a data URL");
  assert.equal(base64Of("data:image/png;base64,"), null, "an empty payload is not an image");
  assert.equal(base64Of("data:text/html,<b>"), null, "and neither is markup");
});

/* --- the sentence -------------------------------------------------------- */

const result = (over: Partial<Parameters<typeof describeOcr>[0]>) =>
  describeOcr({ pages: [], wordsPlaced: 0, changed: false, ...over });

test("the report counts what was placed and what was skipped", () => {
  const s = result({ pages: [{ page: 0, words: 5 }, { page: 1, words: 0, refused: "Page 2 already has 90 characters of selectable text." }], wordsPlaced: 5 });
  assert.match(s, /Recognised 5 words on 1 page\./);
  assert.match(s, /1 page was skipped/);
  // ⚠⚠ THE REASON travels, not just the count.
  assert.match(s, /already has 90 characters/, s);
});

/**
 * ⚠⚠ Every page refused and nothing recognised reports the REASON, not
 * "recognised 0 words" — which reads as a broken feature rather than a correct
 * refusal.
 */
test("⚠⚠ a run where everything was refused reports the reason, not a zero", () => {
  const s = result({ pages: [{ page: 0, words: 0, refused: "Page 1 already has 90 characters of selectable text." }] });
  assert.match(s, /already has 90 characters/);
  assert.doesNotMatch(s, /Recognised 0/);
});

test("⚠ words found and none placed does not read as success", () => {
  const s = result({ pages: [{ page: 0, words: 12 }], wordsPlaced: 0 });
  assert.match(s, /Nothing legible/);
  assert.doesNotMatch(s, /Recognised/);
});

test("⚠ singular and plural both read correctly", () => {
  assert.match(result({ pages: [{ page: 0, words: 1 }], wordsPlaced: 1 }), /1 word on 1 page\./);
  assert.match(result({ pages: [{ page: 0, words: 2 }, { page: 1, words: 2 }], wordsPlaced: 4 }), /4 words on 2 pages\./);
});


/* --- H4d's ocr.estimate --------------------------------------------------- */

/**
 * ⚠⚠ **THE ESTIMATE IS A PROMISE ABOUT WHAT THE RUN WILL DO**, so the two must
 * come through ONE rule. `refusalFor` (text in) and `estimateOcr` (counts in)
 * both delegate to `refusalForCount`; two copies could disagree by a `>` against
 * a `>=` and the dialog would be wrong for precisely the pages on the boundary.
 */
test("⚠⚠ the estimate and the RUN agree at the boundary, character for character", () => {
  const under = ALREADY_TEXT_CHARS - 1;
  const at = ALREADY_TEXT_CHARS;

  assert.equal(refusalFor(0, "x".repeat(under)), null);
  assert.equal(estimateOcr([{ page: 0, chars: under }]).willRun, 1);

  assert.ok(refusalFor(0, "x".repeat(at)));
  assert.equal(estimateOcr([{ page: 0, chars: at }]).willSkip, 1);

  // ⚠ And the SENTENCE is the same one, not merely a same-shaped one: a reworded
  // second copy is what makes a promise and a refusal read as two rules.
  assert.equal(refusalFor(3, "x".repeat(at)), refusalForCount(3, at));
  assert.equal(estimateOcr([{ page: 3, chars: at }]).pages[0].refused, refusalFor(3, "x".repeat(at)));
});

/**
 * ⚠⚠ **TRIMMED, and the trim is load-bearing.** A scanned page routinely
 * extracts as nothing but whitespace, and untrimmed that is easily forty
 * "characters" of nothing — which would refuse the sheets this feature is for.
 */
test("⚠ whitespace is not text — the count the estimate uses is the count the run uses", () => {
  const blank = " \n\t".repeat(40);
  assert.ok(blank.length > ALREADY_TEXT_CHARS, "the control: untrimmed this WOULD cross the threshold");
  assert.equal(trimmedChars(blank), 0);
  assert.equal(refusalFor(0, blank), null, "a whitespace-only page is still a page to recognise");
  assert.equal(estimateOcr([{ page: 0, chars: trimmedChars(blank) }]).willRun, 1);
});

test("estimateOcr splits a mixed set and names every refusal", () => {
  const est = estimateOcr([
    { page: 0, chars: 0 },
    { page: 1, chars: 5000 },
    { page: 2, chars: 3 },
    { page: 3, chars: ALREADY_TEXT_CHARS },
  ]);
  assert.equal(est.willRun, 2, "pages 1 and 3 are scanned");
  assert.equal(est.willSkip, 2);
  assert.equal(est.pages[0].refused, null);
  assert.match(est.pages[1].refused ?? "", /Page 2 already has 5000 characters/);
  assert.match(est.pages[3].refused ?? "", /Page 4 already has 40 characters/);
});

/**
 * ⚠⚠ **AN EMPTY ESTIMATE IS "NOT MEASURED", NOT "NOTHING TO DO".** The dialog
 * refuses a run when `willRun === 0`, and an estimate over no pages has
 * `willRun === 0` too. Conflating them blocks the button on a document nobody
 * has measured yet — a refusal with no cause a person can act on.
 */
test("⚠⚠ an estimate over NO pages is distinguishable from one where nothing can run", () => {
  const nothingMeasured = estimateOcr([]);
  const nothingToDo = estimateOcr([{ page: 0, chars: 900 }]);
  assert.equal(nothingMeasured.willRun, 0);
  assert.equal(nothingToDo.willRun, 0);
  // ⚠ The tell, and it is the only one: `pages` is empty in the first and not in
  // the second. Every caller must key off THAT rather than off `willRun`.
  assert.equal(nothingMeasured.pages.length, 0);
  assert.equal(nothingToDo.pages.length, 1);
});

test("alreadyHasText is the one owner of the threshold", () => {
  assert.equal(alreadyHasText(ALREADY_TEXT_CHARS - 1), false);
  assert.equal(alreadyHasText(ALREADY_TEXT_CHARS), true);
  assert.equal(ALREADY_TEXT_CHARS, 40, "§H4d-i: 40, not zero — a scan often carries a few characters already");
});
