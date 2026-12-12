import type { OcrPage } from "./textLayer";

/**
 * H4d - the seam: render, recognise, append.
 *
 * ## ⚠⚠ BOTH ENDS EXISTED BEFORE THIS FILE AND NOTHING JOINED THEM
 *
 * `src-tauri/src/ocr/mod.rs`'s `ocr_page` turns a raster into words;
 * `textLayer.ts`'s `appendTextLayer` turns words into a selectable layer. Each
 * is gated on its own. This is the part that has to know the order, the
 * coordinate scale and the refusals - and it is deliberately pure, with every
 * side effect injected, so all of that is testable under `node --test` with no
 * renderer, no Tauri and no Tesseract.
 *
 * ## ⚠⚠⚠ THE DPI IS MEASURED FROM THE RASTER, NEVER ASSUMED
 *
 * H4c wants >=300 DPI, and `pageSnapshotDataUrl` takes a scale in device pixels
 * per point - so 300 DPI is a scale of 300/72. **But `rasterizeSheets` caps the
 * raster at 4096 px on the long edge**, and on a 3024 pt bid-set sheet that cap
 * cuts the scale to well under half what was asked for.
 *
 * ▶ A pipeline that asked for 300 and then TOLD the text layer 300 would place
 * every word at more than twice its true distance from the origin. And it would
 * look almost right on a small page, because the cap does not fire there.
 * `dpiFromRaster` derives the number from the pixels that actually came back.
 *
 * ## ⚠⚠ THE REFUSAL IS PART OF THE FEATURE
 *
 * H4's gate: *"OCR of an already-text page must be refused with a reason, not
 * run twice."* Running it twice does not merely waste time - it puts a second,
 * differently-positioned invisible layer over one that was already correct, so
 * every search hit doubles and every selection sweep picks up glyphs from both.
 * The page gets worse.
 */

/** What H4c asks for. ⚠ A REQUEST, not a promise - see `dpiFromRaster`. */
export const OCR_TARGET_DPI = 300;

/** Device pixels per PDF point that {@link OCR_TARGET_DPI} implies. */
export const OCR_TARGET_SCALE = OCR_TARGET_DPI / 72;

/**
 * How much extractable text makes a page "already text".
 *
 * ⚠⚠ **NOT ZERO, AND THE REASON IS SCANNED SHEETS THAT ARE NOT BLANK.** A
 * scanned drawing frequently carries a handful of characters already - a
 * stamp's form field, a producer's watermark, an annotation flattened into the
 * page. Refusing on a single character would refuse the sheets this feature
 * exists for. ⚠ And it is characters rather than words: a title block that
 * extracts as `A-101` is five characters and one word.
 */
export const ALREADY_TEXT_CHARS = 40;

/**
 * Why this page must not be OCR'd, or `null` to proceed.
 *
 * ⚠ Returns the SENTENCE, not a boolean. H4's gate says "refused with a
 * reason", and a caller that has to compose the reason itself will eventually
 * compose a different one somewhere else.
 */
export function refusalFor(page: number, existingText: string): string | null {
  return refusalForCount(page, trimmedChars(existingText));
}

/**
 * The refusal, from a COUNT — the one owner of the sentence and of the
 * threshold.
 *
 * ⚠⚠ **`refusalFor` and {@link estimateOcr} both come through here, and that is
 * the point.** The estimate is a PROMISE about what the run will do; two copies
 * of this rule could disagree — a `>` against a `>=`, or a reworded sentence —
 * and the dialog would then be wrong for precisely the pages sitting on the
 * boundary, which is the hardest case to notice and the easiest to write. Rule
 * 7's shape: the second copy is where the drift goes.
 */
export function refusalForCount(page: number, chars: number): string | null {
  if (!alreadyHasText(chars)) return null;
  return (
    `Page ${page + 1} already has ${chars} characters of selectable text. ` +
    `Recognising it again would leave two text layers over one drawing, and every ` +
    `search hit would appear twice.`
  );
}

/**
 * ⚠⚠ **TRIMMED, and the trim is load-bearing rather than tidiness.** A scanned
 * page frequently extracts as nothing but whitespace — pdf.js returns the spaces
 * a producer emitted between empty text runs — and untrimmed that is easily
 * forty "characters" of nothing, which would refuse the sheets this feature
 * exists for. ⚠ Exported so {@link estimateOcr}'s caller counts the SAME thing
 * `refusalFor` will count; a count taken any other way is a different question
 * answered with the same number.
 */
export const trimmedChars = (text: string): number => text.trim().length;

/**
 * The one owner of {@link ALREADY_TEXT_CHARS}.
 *
 * ⚠ `refusalFor` and `estimateOcr` must agree EXACTLY: the estimate promises
 * what the run will do, and a threshold compared with `>` in one place and `>=`
 * in the other would make the dialog's promise wrong for precisely the pages
 * sitting on the boundary — the hardest case to notice and the easiest to write.
 */
export const alreadyHasText = (chars: number): boolean => chars >= ALREADY_TEXT_CHARS;

/** One page's answer to "would a run touch this?". */
export interface OcrEstimatePage {
  /** 0-based. */
  page: number;
  /** Trimmed characters a reader can already extract. */
  chars: number;
  /** The sentence {@link refusalFor} would give, or null. */
  refused: string | null;
}

export interface OcrEstimate {
  pages: OcrEstimatePage[];
  /** Pages a run would actually recognise. */
  willRun: number;
  /** Pages it would refuse, with a reason. */
  willSkip: number;
}

/**
 * §H4d's `ocr.estimate` — *"pages lacking text"*, without running anything.
 *
 * ## ⚠⚠ WHAT THIS IS FOR, AND IT IS NOT AN OPTIMISATION
 *
 * The dialog's confirmation counted pages CHOSEN. On a set where most sheets are
 * already text — a bid set with a scanned drawings section bound into a text
 * specification — *"50 pages will be recognised"* is true of nothing: 40 are
 * refused and 10 run. **The number a person is asked to agree to was not the
 * number of pages anything would happen to**, which is the same class of defect
 * as the missing confirmation itself.
 *
 * ⚠ Pure and count-based, so it runs under `node --test`. Extracting the text is
 * the caller's job — in the app that is `renderer.getPageText`, and in the
 * conductor action it is the same call.
 *
 * ⚠⚠ **It answers for the pages it is GIVEN.** A page whose text could not be
 * read is not silently counted as recognisable: the caller omits it, and the
 * totals then describe fewer pages than were selected — which the dialog says,
 * rather than quietly promising a run over pages nobody measured.
 */
export function estimateOcr(counts: readonly { page: number; chars: number }[]): OcrEstimate {
  const pages = counts.map(({ page, chars }) => ({ page, chars, refused: refusalForCount(page, chars) }));
  return {
    pages,
    willRun: pages.filter((p) => !p.refused).length,
    willSkip: pages.filter((p) => p.refused).length,
  };
}

/**
 * The DPI a raster actually came back at.
 *
 * ⚠⚠ `Math.round` because the caller divides by it: a raster of 1417 px across
 * a 612 pt page is 166.7 DPI, and carrying the fraction through the px-to-pt
 * conversion buys nothing a reader could see while making every number in a
 * report unreadable.
 */
export function dpiFromRaster(pxWidth: number, ptWidth: number): number {
  if (!(pxWidth > 0) || !(ptWidth > 0)) return OCR_TARGET_DPI;
  return Math.round((72 * pxWidth) / ptWidth);
}

/** What happened to one page. */
export interface PageOutcome {
  /** 0-based. */
  page: number;
  /** Words written into the layer. */
  words: number;
  /** Present when the page was NOT recognised, and says why. */
  refused?: string;
  /** The DPI the raster actually came back at, once measured. */
  dpi?: number;
}

export interface OcrRunResult {
  pages: PageOutcome[];
  wordsPlaced: number;
  /** True when the document's bytes were replaced. */
  changed: boolean;
}

/** Everything this needs from the app, injected so the run is testable. */
export interface OcrDeps {
  /** The page's size in PDF points. */
  pageSize: (page: number) => { width: number; height: number } | null;
  /** Text a reader can already extract from the page. */
  existingText: (page: number) => Promise<string>;
  /** A PNG data URL of the page, markups excluded. */
  raster: (page: number, scale: number) => Promise<string | null>;
  /** The Rust side. */
  recognise: (imageBase64: string, lang: string, dpi: number, rotation: number) => Promise<OcrPage>;
  /** The document's current bytes. */
  source: () => Uint8Array;
  /** Append the layers and hand back the new bytes. */
  append: (source: Uint8Array, pages: ReadonlyMap<number, OcrPage>) => Promise<{ bytes: Uint8Array; wordsPlaced: number }>;
  /** Replace the document's bytes. Called once, or not at all. */
  write: (bytes: Uint8Array) => Promise<void>;
  /** Progress, for a notice. */
  onProgress?: (done: number, total: number) => void;
  /**
   * §H4d's *deskew-first*: straighten the RASTER before recognising it.
   *
   * ⚠⚠ **The raster, never the page.** §H4a is a REPORT that writes nothing on
   * purpose — applying a correction to a page means replacing its content with
   * an image, which flattens a vector sheet silently. Rotating the pixels this
   * pipeline is about to hand Tesseract changes nothing in the document: the
   * text layer still lands on the ORIGINAL page, and the only thing the
   * rotation affects is recognition. §H4c's "those are two different outputs"
   * clause is satisfied by there being only one output.
   *
   * ⚠ Injected like every other side effect, because it needs a canvas to
   * decode a PNG and this module runs under `node --test`.
   *
   * ⚠ Absent (or throwing) means the raster goes through untouched. §H4b says
   * Tesseract's accuracy collapses on skewed input, so a failure here degrades
   * recognition rather than the document — and a run that stopped because a
   * straightening step failed would be worse than a crooked one.
   */
  deskew?: (dataUrl: string) => Promise<string>;
}

/** The dialog's choices. Every field optional; the defaults are §H4c's. */
export interface OcrOptions {
  /**
   * What to ask the renderer for.
   *
   * ⚠⚠ **A REQUEST, and on a big sheet it is not granted.** The raster is
   * capped on pixels, so an ARCH-E sheet is pinned near 146 DPI whatever this
   * says — see `ui/ocrDialogModel.ts`, which puts the real figure in front of
   * the user before the run. `dpiFromRaster` still measures what came back;
   * this only decides what was asked for.
   */
  targetDpi?: number;
  /** Run {@link OcrDeps.deskew} on each raster first. */
  deskew?: boolean;
}

/** ⚠ The payload after the `data:image/png;base64,` prefix, or null. */
export function base64Of(dataUrl: string): string | null {
  const comma = dataUrl.indexOf(",");
  if (comma < 0 || !/^data:image\/\w+;base64$/.test(dataUrl.slice(0, comma))) return null;
  const payload = dataUrl.slice(comma + 1);
  return payload.length > 0 ? payload : null;
}

/**
 * Recognise the named pages and append an invisible text layer to each.
 *
 * ⚠⚠ **ONE WRITE, AT THE END.** Every page is recognised first and the layers
 * are appended in a single pass, so a run that fails halfway leaves the document
 * untouched rather than half-OCR'd. A per-page write would also make each
 * page's `source()` the previous page's OUTPUT, which is correct but rebuilds
 * and re-saves the whole PDF once per sheet - on an 86-sheet set that is 86
 * full document saves.
 */
export async function runOcr(
  pages: readonly number[],
  lang: string,
  deps: OcrDeps,
  opts: OcrOptions = {},
): Promise<OcrRunResult> {
  const targetDpi = opts.targetDpi && opts.targetDpi > 0 ? opts.targetDpi : OCR_TARGET_DPI;
  const outcomes: PageOutcome[] = [];
  const recognised = new Map<number, OcrPage>();
  let done = 0;

  for (const page of pages) {
    deps.onProgress?.(done, pages.length);
    done++;

    const size = deps.pageSize(page);
    if (!size) {
      outcomes.push({ page, words: 0, refused: `Page ${page + 1} has no size — it could not be read.` });
      continue;
    }
    // ⚠ THE REFUSAL FIRST, before anything expensive. Rastering a 3024 pt sheet
    // to find out we were never going to use it is minutes on a big set.
    const refused = refusalFor(page, await deps.existingText(page));
    if (refused) {
      outcomes.push({ page, words: 0, refused });
      continue;
    }

    const url = await deps.raster(page, targetDpi / 72);
    /*
     * ⚠ The straightening runs on the DATA URL and its failure is swallowed on
     * purpose: see `OcrDeps.deskew`. ⚠⚠ And it runs BEFORE `base64Of`, so a
     * deskew that returned something that is not a PNG data URL is refused by
     * the same check as a raster that failed, rather than reaching the engine
     * as a corrupt payload.
     */
    let image = url;
    if (image && opts.deskew && deps.deskew) {
      image = await deps.deskew(image).catch(() => image);
    }
    const b64 = image ? base64Of(image) : null;
    if (!b64) {
      outcomes.push({ page, words: 0, refused: `Page ${page + 1} could not be rasterized.` });
      continue;
    }

    /*
     * ⚠⚠⚠ Recognised at a PLACEHOLDER dpi, then corrected. `ocr_page` carries
     * the value straight into the result and never gives it to the engine
     * (`docs/OCR_SIDECAR.md` — passing `--dpi` takes recognition to zero), so
     * the number cannot affect what comes back. What it MUST be right for is
     * the px-to-pt conversion, and that is knowable only once the raster's
     * actual width is in hand — the cap may have shrunk it.
     */
    const ocr = await deps.recognise(b64, lang, targetDpi, 0);
    const dpi = dpiFromRaster(ocr.imageDimensions.width, size.width);
    const corrected: OcrPage = { ...ocr, dpi };
    recognised.set(page, corrected);
    outcomes.push({
      page,
      words: corrected.lines.reduce((n, l) => n + l.words.length, 0),
      dpi,
    });
  }
  deps.onProgress?.(done, pages.length);

  if (recognised.size === 0) return { pages: outcomes, wordsPlaced: 0, changed: false };

  const { bytes, wordsPlaced } = await deps.append(deps.source(), recognised);
  /*
   * ⚠ Nothing PLACED means nothing to write. Every word may have been dropped
   * as low-confidence or unencodable, and replacing the document's bytes with a
   * re-save that changed nothing would still mark it dirty and still invalidate
   * every page cache.
   */
  if (wordsPlaced === 0) return { pages: outcomes, wordsPlaced: 0, changed: false };

  await deps.write(bytes);
  return { pages: outcomes, wordsPlaced, changed: true };
}

/**
 * One sentence a person can act on.
 *
 * ⚠⚠ **A REFUSAL IS NAMED, NOT COUNTED AWAY.** "3 of 21 pages skipped" tells
 * somebody something was skipped and nothing about whether that was correct.
 * The first refusal's own sentence is carried, because they are nearly always
 * the same reason and the reason is the useful part.
 */
export function describeOcr(result: OcrRunResult): string {
  const done = result.pages.filter((p) => !p.refused);
  const refused = result.pages.filter((p) => p.refused);

  if (done.length === 0) {
    const first = refused[0]?.refused;
    return first ?? "Nothing was recognised.";
  }

  const head =
    result.wordsPlaced > 0
      ? `Recognised ${result.wordsPlaced} word${result.wordsPlaced === 1 ? "" : "s"} ` +
        `on ${done.length} page${done.length === 1 ? "" : "s"}.`
      : // ⚠ Words were FOUND and none survived placement — a real outcome on a
        // sheet of hatching, and one that must not read as success.
        `Nothing legible was found on ${done.length} page${done.length === 1 ? "" : "s"}.`;

  if (refused.length === 0) return head;
  return `${head} ${refused.length} page${refused.length === 1 ? " was" : "s were"} skipped — ${refused[0].refused}`;
}
