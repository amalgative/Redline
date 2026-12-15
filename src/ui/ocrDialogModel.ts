import { parsePageRange } from "../engine/export/pageOps";
import { OCR_TARGET_DPI, type OcrEstimate } from "../engine/ocr/pipeline";
import { clampRasterScale, STITCH_MAX_RASTER_DIM } from "../engine/render/PdfJsRenderer";

/**
 * §H4d — everything `OcrDialog.tsx` DECIDES, with no React in it.
 *
 * ## ⚠⚠ WHY A MODEL FILE AND NOT JUST A COMPONENT
 *
 * The dialog's whole job is arithmetic a person is about to trust: which pages
 * a range names, how many that is, and what resolution those pages will really
 * be recognised at. `tsc` cannot check a sentence and the unit suite does not
 * render, so anything computed inside JSX is checkable only by a probe — and a
 * probe reads what is on screen, not whether the number on it is right. Every
 * claim the dialog makes is derived here and tested under `node --test`.
 *
 * ## ⚠⚠⚠ THE RESOLUTION FIGURE IS THE POINT OF THIS FILE
 *
 * §H4c asks for ≥300 DPI. **A big sheet does not get it, and the app has never
 * said so.** `rasterizeSheets` clamps a page raster's long side, so on a
 * 3024 pt ARCH-E sheet a request for 300 comes back at **146** — less than
 * half — and `pipeline.ts` measures that from the pixels rather than believing
 * the request. That is correct, and it is also invisible: the user picks 300,
 * gets 146, and the only place the truth appears is a debug field of an
 * `OcrPage`. {@link worstEffectiveDpi} puts it in front of them BEFORE the run.
 *
 * ⚠⚠ **AND THE CAP IS 6144, NOT 4096 — the figure in the record was computed
 * from the wrong constant.** `HANDOFF.md` and `spec_hard.md` both say a 3024 pt
 * sheet "comes back at ~98 DPI". 98 is what {@link
 * import("../engine/render/PdfJsRenderer").DEFAULT_MAX_RASTER_DIM} gives, but
 * OCR rasters through `rasterizeSheets`, which passes `STITCH_MAX_RASTER_DIM`
 * (raised to 6144 by decided-item #8). The real number is 146. ▶ **The whole
 * arithmetic is imported rather than re-derived** — `clampRasterScale` is the
 * one owner, and a second copy here is exactly how 98 outlived the change that
 * made it wrong.
 */

/**
 * What the DPI control offers.
 *
 * ⚠⚠⚠ **MEASURED, AND IT IS NOT WHAT IT LOOKS LIKE: ON A BID-SET SHEET ALL FOUR
 * OF THESE ARE THE SAME RUN.** The cap is on PIXELS, so it fixes a ceiling in
 * DPI that depends only on the page — `72 × 6144 / 3024 = 146.3` — and every
 * request at or above 147 lands on **146** for an ARCH-E sheet. 150, 300, 400
 * and 600 alike.
 *
 * ⚠ The control still ships, because the ceiling is per-PAGE and a real set is
 * mixed: the same document's letter-size specification pages take all four
 * values and a 1224 pt sheet takes three. What would make it the F11 defect —
 * `Image (PNG / JPEG / TIFF)` on a canvas that cannot encode TIFF — is offering
 * the choice while saying nothing, so {@link worstEffectiveDpi} is rendered
 * BESIDE it and the number moves (or visibly does not) as the choice changes.
 *
 * ▶ Found by a unit test failing on arithmetic I had done in my head. Nothing
 * about the control's appearance would ever have shown it.
 */
export const OCR_DPI_CHOICES = [150, 200, 300, 400] as const;

/** Device pixels per PDF point that `dpi` implies. The renderer's unit. */
export const scaleForDpi = (dpi: number): number => dpi / 72;

/**
 * The pages a range names, 0-based.
 *
 * ⚠ **Blank means the WHOLE DOCUMENT, not the current page.** `ExtractPages`
 * defaults to the current page because extracting is a per-sheet operation a
 * user aims. OCR is not: a scanned SET is what needs recognising, and defaulting
 * to "the sheet you happen to be looking at" would make the common case a thing
 * you have to know to ask for.
 */
export function ocrPages(range: string, pageCount: number): number[] {
  const text = range.trim();
  if (!text) return Array.from({ length: Math.max(0, pageCount) }, (_, i) => i);
  return parsePageRange(text, pageCount);
}

/**
 * The DPI a page of `longSidePt` will ACTUALLY be recognised at.
 *
 * ⚠ Rounded, because `pipeline.ts`'s `dpiFromRaster` rounds the measured value
 * and a prediction that disagreed with the report by a fraction would read as
 * two different numbers for one thing.
 */
export function effectiveDpi(requestedDpi: number, longSidePt: number): number {
  if (!(longSidePt > 0)) return requestedDpi;
  return Math.round(clampRasterScale(scaleForDpi(requestedDpi), longSidePt, STITCH_MAX_RASTER_DIM) * 72);
}

/** A page whose size is known, for {@link worstEffectiveDpi}. */
export interface SheetSize {
  /** 0-based. */
  page: number;
  width: number;
  height: number;
}

/**
 * The worst resolution any selected page will come back at, and which page.
 *
 * ⚠⚠ **The WORST, not the average and not the first.** A bid set is mixed —
 * letter-size specification pages bound in with ARCH-E sheets — so a mean would
 * report a number no page actually gets, and the first page of a set is
 * routinely the cover. The useful question before a long run is "how bad does
 * this get", and the answer has to name the sheet or it cannot be checked.
 *
 * Returns null when nothing is selected or no size is known — the caller says
 * so rather than printing a confident default.
 */
export function worstEffectiveDpi(
  requestedDpi: number,
  sheets: readonly SheetSize[],
): { dpi: number; page: number; clamped: boolean } | null {
  let worst: { dpi: number; page: number; clamped: boolean } | null = null;
  for (const s of sheets) {
    const long = Math.max(s.width, s.height);
    if (!(long > 0)) continue;
    const dpi = effectiveDpi(requestedDpi, long);
    if (!worst || dpi < worst.dpi) worst = { dpi, page: s.page, clamped: dpi < requestedDpi };
  }
  return worst;
}

/**
 * The sentence the user is asked to agree to.
 *
 * ⚠⚠ **THE COUNT COMES FIRST, and that is the owner's call rather than a
 * style.** What shipped on 2026-09-09 was a menu item that recognised the whole
 * document with no scope and no confirmation — on an 86-sheet bid set that is a
 * long run which CHANGES THE FILE, started by one click, with nothing on screen
 * saying how big it was. A sentence that opens "Recognise text on…" buries the
 * only number that decides whether to press the button.
 *
 * ⚠ It says the document is changed, in those words. `runOcr` replaces the
 * document's bytes; that is not a report like Check Scan Skew two rows above it,
 * and the two menu items are one row apart.
 */
export function ocrConfirmation(
  pages: readonly number[],
  pageCount: number,
  /**
   * §H4d's `ocr.estimate`, over the SELECTED pages. Omit it and the sentence
   * falls back to counting what was chosen — which is what shipped on
   * 2026-09-10 and is the thing this argument exists to correct.
   */
  estimate?: OcrEstimate | null,
): string {
  if (pages.length === 0) return "No pages are selected.";
  const n = pages.length;
  const noun = n === 1 ? "page" : "pages";
  const scope = n === pageCount && pageCount > 0 ? " — the whole document" : "";

  /*
   * ⚠ No estimate yet (still measuring, or a page whose text could not be read):
   * say what was CHOSEN and do not imply it was checked.
   */
  if (!estimate || estimate.pages.length === 0) {
    return (
      `${n} ${noun}${scope} will be recognised, and the document's bytes will be rewritten. ` +
      `Pages that already carry selectable text are skipped with a reason.`
    );
  }

  /*
   * ⚠⚠ **NOTHING TO DO IS ITS OWN SENTENCE, not "0 pages will be recognised".**
   * A run that would refuse every page is not a small run; it is not a run, and
   * `ocrBlockedReason` refuses it. Saying "0 of 50" beside an enabled button is
   * how somebody presses it and waits.
   */
  if (estimate.willRun === 0) {
    return (
      `None of the ${n} selected ${noun} can be recognised — every one already carries ` +
      `selectable text, so recognising them again would leave two text layers over one drawing.`
    );
  }

  const runNoun = estimate.willRun === 1 ? "page" : "pages";
  if (estimate.willSkip === 0) {
    return (
      `${estimate.willRun} ${runNoun}${scope} will be recognised, and the document's bytes will be ` +
      `rewritten. None of them already carries selectable text.`
    );
  }
  /*
   * ⚠⚠⚠ **"x of y", and the leading number is the one anything HAPPENS to.**
   * The count that led this sentence used to be the count SELECTED. On a bid set
   * with a scanned drawings section bound into a text specification, "50 pages
   * will be recognised" is true of nothing: 40 are refused and 10 run. The
   * number a person agrees to must be the number of pages that change.
   */
  /*
   * ⚠ The scope survives into this branch too. A blank range means the whole
   * document, and "9 of the 10 selected pages" quietly drops that — the reader
   * has to know that 10 is every page. The first draft did exactly that and the
   * probe caught it, because it asserts the blank-range sentence SAYS so.
   */
  const of = scope ? `of the ${n} ${noun} in this document` : `of the ${n} selected ${noun}`;
  return (
    `${estimate.willRun} ${of} will be recognised, and the document's bytes ` +
    `will be rewritten. The other ${estimate.willSkip} already ` +
    `${estimate.willSkip === 1 ? "carries" : "carry"} selectable text and will be skipped.`
  );
}

/** Why the run cannot start, or null. Rendered verbatim — never summarised. */
export function ocrBlockedReason(opts: {
  pageCount: number;
  pages: readonly number[];
  /** `OcrEngineReport.available`. */
  engineAvailable: boolean;
  /** `OcrEngineReport.reason` — the engine's OWN sentence. */
  engineReason: string | null;
  /** `OcrEngineReport.languages`. */
  languages: readonly string[];
  /** §H4d's estimate over the selected pages, when it has been measured. */
  estimate?: OcrEstimate | null;
}): string | null {
  if (opts.pageCount <= 0) return "Open a document before recognising its text.";
  /*
   * ⚠⚠ The ENGINE'S sentence, never one composed here. `src-tauri/src/ocr/mod.rs`
   * distinguishes "no sidecar in this build" from "the sidecar will not start"
   * from "the browser preview has no Tauri", and `commands.ts` promises the
   * report never throws precisely so a dialog can render the difference. A
   * generic "OCR is unavailable" throws all three away.
   */
  if (!opts.engineAvailable) return opts.engineReason ?? "OCR is not available in this build.";
  /*
   * ⚠ An available engine with no languages installed is a real state and it is
   * NOT the same refusal: the sidecar started, so the fix is tessdata rather
   * than the build.
   */
  if (opts.languages.length === 0) {
    return "The OCR engine reports no installed languages, so there is nothing to recognise with.";
  }
  if (opts.pages.length === 0) return "Enter a page range that names at least one page.";
  /*
   * ⚠⚠ **A run with nothing to run is refused, and this is §H4d's `ocr.estimate`
   * earning its place.** Every selected page already carrying text is a real and
   * common state — a scanned section named by a range that overshoots into the
   * specification — and without this the button is enabled, the run starts,
   * every page is refused one at a time, and the document is not touched. That
   * looks exactly like a broken feature.
   * ⚠ Only when the estimate has actually measured something: `willRun === 0`
   * over an EMPTY estimate means "not measured yet", not "nothing to do".
   */
  if (opts.estimate && opts.estimate.pages.length > 0 && opts.estimate.willRun === 0) {
    return (
      `Every one of these ${opts.pages.length} pages already carries selectable text. ` +
      `Choose a range that includes a scanned page.`
    );
  }
  return null;
}

/**
 * The language the dialog opens on.
 *
 * ⚠ English if it is there, otherwise the first installed one — the same choice
 * `App.tsx` made silently before this dialog existed, moved here so it is
 * visible and can be overridden.
 */
export function defaultOcrLanguage(languages: readonly string[]): string {
  return languages.includes("eng") ? "eng" : (languages[0] ?? "");
}

/** The DPI the dialog opens on — what §H4c asks for. */
export const DEFAULT_OCR_DPI: number = OCR_TARGET_DPI;

export interface OcrPreviewResult {
  page: number;
  effectiveDpi: number;
  words: number;
  sampleText: string;
  skippedReason?: string;
}

/**
 * Pick the representative page to preview: the first selected page not refused
 * as already carrying selectable text, falling back to the first selected page
 * so the preview can show the refusal honestly.
 */
export function pickPreviewPage(pages: readonly number[], estimate?: OcrEstimate | null): number | null {
  if (pages.length === 0) return null;
  if (estimate && estimate.pages.length > 0) {
    const byPage = new Map(estimate.pages.map((p) => [p.page, p]));
    const firstRunnable = pages.find((p) => {
      const entry = byPage.get(p);
      return !entry || entry.refused === null;
    });
    if (firstRunnable !== undefined) return firstRunnable;
  }
  return pages[0] ?? null;
}
