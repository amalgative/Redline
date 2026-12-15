import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_OCR_DPI,
  OCR_DPI_CHOICES,
  defaultOcrLanguage,
  effectiveDpi,
  ocrBlockedReason,
  ocrConfirmation,
  ocrPages,
  pickPreviewPage,
  scaleForDpi,
  worstEffectiveDpi,
} from "./ocrDialogModel";
import { clampRasterScale, DEFAULT_MAX_RASTER_DIM, STITCH_MAX_RASTER_DIM } from "../engine/render/PdfJsRenderer";
import { estimateOcr } from "../engine/ocr/pipeline";

/**
 * §H4d's dialog, minus the rendering.
 *
 * ⚠ The one thing these cannot see is whether the component USES any of it —
 * that is `probe-ocrdialog.mjs`'s job, and rule 81's. Two instruments, two
 * questions.
 */

const A_LETTER = { page: 0, width: 612, height: 792 };
/** ARCH-E, the bid set's sheet — the one the clamp bites on. */
const ARCH_E = { page: 1, width: 3024, height: 2160 };

test("a blank range means the WHOLE document, not the current page", () => {
  assert.deepEqual(ocrPages("", 4), [0, 1, 2, 3]);
  assert.deepEqual(ocrPages("   ", 2), [0, 1]);
  assert.deepEqual(ocrPages("", 0), []);
});

test("a range is 1-based on screen and 0-based underneath", () => {
  assert.deepEqual(ocrPages("1-3", 10), [0, 1, 2]);
  assert.deepEqual(ocrPages("2,5", 10), [1, 4]);
  // ⚠ Out of range is DROPPED rather than clamped — `parsePageRange`'s rule,
  // asserted here so this file notices if that owner ever changes.
  assert.deepEqual(ocrPages("9-20", 10), [8, 9]);
  assert.deepEqual(ocrPages("nonsense", 10), []);
});

test("scaleForDpi is the renderer's unit — device pixels per POINT", () => {
  assert.equal(scaleForDpi(72), 1);
  assert.equal(scaleForDpi(300), 300 / 72);
  assert.equal(DEFAULT_OCR_DPI, 300, "§H4c asks for 300; the dialog must open on it");
  assert.ok(OCR_DPI_CHOICES.includes(DEFAULT_OCR_DPI as 300), "the default must be one of the offered choices");
});

/**
 * ⚠⚠ **A LETTER PAGE IS THE CONTROL, AND IT IS NOT DECORATION.** Every
 * assertion below about the clamp is worthless if the clamp fires on
 * everything — a function that always returned a lower number would satisfy
 * "3024 pt comes back below 300" perfectly.
 */
test("⚠ the clamp does NOT fire on a page small enough — the control for a function that always shrinks", () => {
  assert.equal(effectiveDpi(300, 612), 300);
  assert.equal(effectiveDpi(400, 612), 400);
  // ⚠ And it does not fire on a BIG page below the break-even either, which is
  // the stronger half of the control: it depends on both inputs, not just size.
  assert.equal(effectiveDpi(100, 3024), 100, "3024 pt at 100 DPI is 4200 px — under the 6144 cap");
});

/**
 * ⚠⚠⚠ **THE DPI CONTROL IS A NO-OP ON THE SHEETS THIS FEATURE EXISTS FOR, AND
 * ONLY MEASURING SAID SO.** The cap is on PIXELS, so it fixes a ceiling in DPI
 * that depends only on the page: `72 × 6144 / 3024 = 146.3`. Every choice at or
 * above 147 therefore lands on **146** for an ARCH-E sheet — 150, 300 and 400
 * are the same run, and 600 would be too.
 *
 * ▶ This was found by a test failing, not by reading: the first draft of the
 * control above asserted `effectiveDpi(150, 3024) === 150` on arithmetic done in
 * my head. It is why {@link worstEffectiveDpi} is rendered BESIDE the control
 * rather than behind it — a chooser whose top three options are identical on a
 * bid set, with nothing on screen saying so, is `Image (PNG / JPEG / TIFF)` on a
 * canvas that cannot encode TIFF.
 *
 * ⚠ The control is still real, and that is the reason it ships: the same
 * document's letter-size specification pages take all four values, and a
 * 1224 pt sheet takes three of them.
 */
test("⚠⚠⚠ every offered DPI above the break-even is the SAME run on a 3024 pt sheet", () => {
  const onArchE = OCR_DPI_CHOICES.map((d) => effectiveDpi(d, 3024));
  assert.deepEqual(onArchE, [146, 146, 146, 146], "150/200/300/400 all clamp to one number");
  assert.equal(effectiveDpi(146, 3024), 146, "at the break-even the request is honoured");
  assert.equal(effectiveDpi(147, 3024), 146, "one DPI above it, it is not");

  // ⚠ The control, and it is what makes the assertion above a finding rather
  // than a property of `effectiveDpi`: on the OTHER pages of the same set the
  // choices are all different, so the control is not decorative.
  assert.deepEqual(
    OCR_DPI_CHOICES.map((d) => effectiveDpi(d, 612)),
    [150, 200, 300, 400],
  );
  assert.deepEqual(
    OCR_DPI_CHOICES.map((d) => effectiveDpi(d, 1224)),
    [150, 200, 300, 361],
  );
});

/**
 * ⚠⚠⚠ **THE FIGURE IN THE RECORD WAS COMPUTED FROM THE WRONG CONSTANT.**
 * `HANDOFF.md` (2026-09-09, part 33) and `spec_hard.md` §H4d-i both tell the
 * owner to expect "~98 DPI" on a 3024 pt sheet and to treat it as correct. 98
 * is what `DEFAULT_MAX_RASTER_DIM` gives. OCR rasters through `rasterizeSheets`,
 * which passes `STITCH_MAX_RASTER_DIM` — 6144 since decided-item #8 — so the
 * number the owner will actually see is **146**.
 *
 * ▶ Pinned in both directions so the day the caps change, this says which one
 * moved instead of just going red.
 */
test("⚠⚠ an ARCH-E sheet at 300 comes back at 146 — the STITCH cap, not the default", () => {
  assert.equal(effectiveDpi(300, 3024), 146);
  assert.equal(
    Math.round(clampRasterScale(300 / 72, 3024, DEFAULT_MAX_RASTER_DIM) * 72),
    98,
    "98 is the DEFAULT cap's answer — the number the record quotes, on a path OCR does not take",
  );
  assert.equal(
    Math.round(clampRasterScale(300 / 72, 3024, STITCH_MAX_RASTER_DIM) * 72),
    146,
    "and 146 is the stitch cap's — if these two ever agree, one of the caps moved",
  );
  assert.notEqual(DEFAULT_MAX_RASTER_DIM, STITCH_MAX_RASTER_DIM, "the whole finding is that these differ");
});

test("⚠⚠ the worst page is reported, not the first and not the mean", () => {
  const mixed = [A_LETTER, ARCH_E];
  const worst = worstEffectiveDpi(300, mixed);
  assert.deepEqual(worst, { dpi: 146, page: 1, clamped: true });

  // ⚠ Order must not matter: a set whose big sheet is first must give the same
  // answer, or the number depends on how the document happens to be bound.
  assert.deepEqual(worstEffectiveDpi(300, [ARCH_E, A_LETTER]), { dpi: 146, page: 1, clamped: true });

  // The mean of 300 and 146 is 223, which no page gets.
  assert.notEqual(worst?.dpi, 223);
});

test("worstEffectiveDpi says `clamped: false` when the request is honoured, and null when it cannot answer", () => {
  assert.deepEqual(worstEffectiveDpi(300, [A_LETTER]), { dpi: 300, page: 0, clamped: false });
  assert.equal(worstEffectiveDpi(300, []), null);
  assert.equal(worstEffectiveDpi(300, [{ page: 0, width: 0, height: 0 }]), null, "an unknown size is not a 0-DPI page");
});

/**
 * ⚠⚠ **THE COUNT FIRST.** The owner's call at the 2026-09-09 close: an 86-sheet
 * run that changes the file with no scope and no confirmation is the real gap.
 * A sentence that opens with the verb buries the number that decides it.
 */
test("⚠⚠ the confirmation names the page COUNT first", () => {
  const s = ocrConfirmation([0, 1, 2], 3);
  assert.match(s, /^3 pages/, `the count must lead the sentence, got: ${s}`);
  assert.match(s, /whole document/, "a full-document run must say so — 3 of 3 is not obvious from `3`");
  assert.match(s, /bytes will be rewritten/i, "this is not a report like Check Scan Skew; it must say it writes");
  assert.match(s, /skipped/i, "the refusal rule is part of what is being agreed to");
});

test("the confirmation is singular for one page, and says nothing about the whole document for a subset", () => {
  assert.match(ocrConfirmation([4], 86), /^1 page will be recognised/);
  assert.doesNotMatch(ocrConfirmation([4], 86), /whole document/);
  assert.match(ocrConfirmation([], 86), /No pages are selected/);
});

/**
 * ⚠⚠ **THE ENGINE'S OWN SENTENCE, NEVER A COMPOSED ONE.** `commands.ts` states
 * that `ocrEngine()` never throws for "unavailable" *because absence is an
 * answer a dialog has to render*, and `mod.rs` distinguishes three unavailable
 * states. Flattening them to one string throws away the only part that tells
 * somebody what to do.
 */
test("⚠⚠ an unavailable engine is refused in the ENGINE's words", () => {
  const reason = "Tesseract sidecar not found in this build.";
  assert.equal(
    ocrBlockedReason({ pageCount: 3, pages: [0], engineAvailable: false, engineReason: reason, languages: [] }),
    reason,
  );
  // ⚠ A missing reason still gets a sentence — never an empty dialog.
  assert.match(
    ocrBlockedReason({ pageCount: 3, pages: [0], engineAvailable: false, engineReason: null, languages: [] }) ?? "",
    /not available/i,
  );
});

test("⚠ an available engine with no languages is a DIFFERENT refusal from an absent one", () => {
  const noLangs = ocrBlockedReason({
    pageCount: 3,
    pages: [0],
    engineAvailable: true,
    engineReason: null,
    languages: [],
  });
  assert.match(noLangs ?? "", /no installed languages/i);
  assert.doesNotMatch(noLangs ?? "", /not available in this build/i, "the sidecar started; the fix is tessdata");
});

test("no document and an empty selection are each refused, and a good state is not", () => {
  assert.match(
    ocrBlockedReason({ pageCount: 0, pages: [], engineAvailable: true, engineReason: null, languages: ["eng"] }) ?? "",
    /Open a document/,
  );
  assert.match(
    ocrBlockedReason({ pageCount: 9, pages: [], engineAvailable: true, engineReason: null, languages: ["eng"] }) ?? "",
    /at least one page/,
  );
  // ⚠ The control: a guard that refused everything would pass every assertion above.
  assert.equal(
    ocrBlockedReason({ pageCount: 9, pages: [0], engineAvailable: true, engineReason: null, languages: ["eng"] }),
    null,
  );
});

test("the default language is English when installed, otherwise the first — and never undefined", () => {
  assert.equal(defaultOcrLanguage(["deu", "eng", "fra"]), "eng");
  assert.equal(defaultOcrLanguage(["deu", "fra"]), "deu");
  assert.equal(defaultOcrLanguage([]), "");
});


/* --- §H4d's estimate, in the sentence a person agrees to ------------------ */

/** Trimmed character counts, the shape the door measures. */
const est = (...counts: number[]) => estimateOcr(counts.map((chars, page) => ({ page, chars })));

/**
 * ⚠⚠⚠ **THE LEADING NUMBER MUST BE THE ONE ANYTHING HAPPENS TO.** What shipped
 * on 2026-09-10 led with the count SELECTED. On a bid set with a scanned
 * drawings section bound into a text specification, "50 pages will be
 * recognised" is true of NOTHING — 40 are refused and 10 run. The confirmation
 * is the thing a person agrees to; leading it with a number nothing happens to
 * is the same defect as having had no confirmation at all.
 */
test("⚠⚠⚠ the confirmation leads with the pages that will RUN, not the pages selected", () => {
  const pages = [0, 1, 2, 3, 4];
  //            run  skip  run   skip  skip
  const s = ocrConfirmation(pages, 9, est(0, 900, 3, 900, 900));
  assert.match(s, /^2 of the 5 selected pages will be recognised/, `got: ${s}`);
  assert.match(s, /other 3 already carry selectable text and will be skipped/, `got: ${s}`);
});

test("⚠ every page runnable says so, and keeps the whole-document phrase", () => {
  const s = ocrConfirmation([0, 1], 2, est(0, 3));
  assert.match(s, /^2 pages — the whole document will be recognised/, `got: ${s}`);
  assert.match(s, /None of them already carries selectable text/);
  assert.doesNotMatch(s, /of the 2 selected/, "nothing is skipped, so there is no 'x of y' to state");
});

/**
 * ⚠⚠ **A BLANK RANGE STILL SAYS "THIS DOCUMENT" WHEN PAGES ARE SKIPPED**, and
 * the first draft dropped it: "9 of the 10 selected pages" makes the reader work
 * out that 10 happens to be every page. Caught by `probe-ocrdialog.mjs`, which
 * asserts the blank-range sentence says so.
 */
test("⚠⚠ the whole-document scope survives into the 'x of y' branch", () => {
  const whole = ocrConfirmation([0, 1, 2], 3, est(0, 900, 0));
  assert.match(whole, /^2 of the 3 pages in this document will be recognised/, `got: ${whole}`);
  const subset = ocrConfirmation([0, 1, 2], 9, est(0, 900, 0));
  assert.match(subset, /^2 of the 3 selected pages will be recognised/, `got: ${subset}`);
  // ⚠ The control: the two branches must actually differ, or the phrase is
  // being appended unconditionally and proves nothing.
  assert.notEqual(whole, subset);
});

test("⚠ singular reads correctly on both sides of the sentence", () => {
  assert.match(ocrConfirmation([0, 1], 9, est(0, 900)), /^1 of the 2 selected pages/);
  assert.match(ocrConfirmation([0, 1], 9, est(0, 900)), /other 1 already carries selectable text/);
});

/**
 * ⚠⚠ **"NOTHING TO DO" IS ITS OWN SENTENCE, and it is not "0 pages will be
 * recognised".** A run that would refuse every page is not a small run; saying
 * "0 of 50" beside an enabled button is how somebody presses it and waits.
 */
test("⚠⚠ every page already text is a REFUSAL, in the confirmation and in the block", () => {
  const pages = [0, 1, 2];
  const e = est(900, 900, 900);
  const s = ocrConfirmation(pages, 3, e);
  assert.match(s, /^None of the 3 selected pages can be recognised/, `got: ${s}`);
  assert.doesNotMatch(s, /bytes will be rewritten/, "nothing is written, so it must not say it writes");

  assert.match(
    ocrBlockedReason({
      pageCount: 3,
      pages,
      engineAvailable: true,
      engineReason: null,
      languages: ["eng"],
      estimate: e,
    }) ?? "",
    /already carries selectable text/,
  );
});

/**
 * ⚠⚠⚠ **AN UNMEASURED ESTIMATE MUST NOT BLOCK, AND THE TWO LOOK IDENTICAL FROM
 * `willRun`.** An estimate over no pages has `willRun === 0`, exactly like one
 * where nothing can run. Keying the refusal off `willRun` alone would disable
 * the button on a document nobody has measured yet — a refusal with no cause a
 * person could act on.
 */
test("⚠⚠⚠ an estimate that measured NOTHING neither blocks nor claims anything", () => {
  const none = estimateOcr([]);
  assert.equal(none.willRun, 0, "the control: it looks exactly like 'nothing can run'");
  assert.equal(
    ocrBlockedReason({
      pageCount: 3,
      pages: [0, 1, 2],
      engineAvailable: true,
      engineReason: null,
      languages: ["eng"],
      estimate: none,
    }),
    null,
    "an unmeasured estimate must not disable the button",
  );
  // …and the sentence falls back to counting what was CHOSEN, without implying
  // it was checked.
  const s = ocrConfirmation([0, 1, 2], 3, none);
  assert.match(s, /^3 pages — the whole document will be recognised/);
  assert.match(s, /are skipped with a reason/, "the fallback still states the rule, in the future tense");
});

test("no estimate at all is the same fallback — the argument is optional by design", () => {
  assert.equal(ocrConfirmation([0, 1, 2], 3), ocrConfirmation([0, 1, 2], 3, null));
  assert.match(ocrConfirmation([0, 1, 2], 3), /^3 pages — the whole document/);
});

/**
 * ⚠⚠ **A PAGE WHOSE TEXT COULD NOT BE READ IS OMITTED, NEVER COUNTED AS ZERO.**
 * Zero characters means "scanned, and OCR would recognise it" — the opposite of
 * "we could not tell". The totals then describe fewer pages than were selected,
 * which is true, rather than promising a run over pages nobody measured.
 */
test("⚠⚠ an unmeasured page is absent from the totals rather than counted as recognisable", () => {
  // Pages 0 and 2 measured; page 1's text could not be read, so it is not here.
  const e = estimateOcr([
    { page: 0, chars: 0 },
    { page: 2, chars: 900 },
  ]);
  assert.equal(e.willRun, 1);
  assert.equal(e.willSkip, 1);
  assert.equal(e.pages.length, 2, "three pages selected, two measured");
  const s = ocrConfirmation([0, 1, 2], 9, e);
  assert.match(s, /^1 of the 3 selected pages/, `the SELECTED count stays 3 — got: ${s}`);
});

test("pickPreviewPage prefers first runnable scanned page and falls back cleanly", () => {
  const est = estimateOcr([
    { page: 0, chars: 400 },
    { page: 1, chars: 5 },
    { page: 2, chars: 0 },
  ]);
  assert.equal(pickPreviewPage([0, 1, 2], est), 1);
  assert.equal(pickPreviewPage([0], est), 0);
  assert.equal(pickPreviewPage([], est), null);
});
