import { PDFDocument, StandardFonts, pushGraphicsState, popGraphicsState, setTextRenderingMode, setCharacterSqueeze, setFontAndSize, setTextMatrix, showText, beginText, endText, TextRenderingMode } from "pdf-lib";

/**
 * H4c - the invisible text layer, which is the half that decides whether OCR
 * is good or merely present.
 *
 * ## ⚠⚠⚠ WHY `Tz` IS THE WHOLE FEATURE
 *
 * H4c, verbatim: *"A word's invisible glyph run will not match the scanned
 * word's width using a standard font. Set the font size from the box height,
 * measure the string, then emit `Tz` = `100 x boxWidth / measuredWidth`.
 * **Without this, selection highlights drift across the line and every marquee
 * selection grabs the wrong words** - the difference between OCR that works and
 * OCR that is technically present."*
 *
 * ⚠ Measured here on a real title-block line: without `Tz`, Helvetica's natural
 * widths put the last word tens of points from where the ink is.
 * `textLayer.test.ts` runs both and asserts the gap.
 *
 * ## ⚠⚠ WHAT H4c ASKED TO VERIFY BEFORE BUILDING, AND THE ANSWER
 *
 * *"pdf-lib exposes `page.pushOperators`; if it lacks a `Tr` helper, append the
 * operator via a raw content stream. **Verify before building on it.**"*
 *
 * ⚠ Verified, pdf-lib **1.17.1**: `setTextRenderingMode` emits `3 Tr`,
 * `TextRenderingMode.Invisible === 3`, and - the one that mattered more -
 * **`setCharacterSqueeze` is `Tz`**, under a name that does not contain the
 * word horizontal. No raw content stream is needed for either.
 *
 * ## ⚠⚠ THREE THINGS THE MATH HAS TO GET RIGHT
 *
 * 1. **Image pixels are y-DOWN from the top; PDF user space is y-UP.** A layer
 *    that forgets this is upside down, and on a symmetric title block it looks
 *    almost right.
 * 2. **Each word is positioned ABSOLUTELY with `Tm`, never relatively with
 *    `Td`.** A relative run accumulates every rounding error along the line, so
 *    the drift is invisible at the left margin and worst at the right - which is
 *    where a sheet number lives.
 * 3. **`Tz` is a text-state parameter and PERSISTS.** It is emitted per word
 *    because every word has its own; leaving one set would squeeze the next.
 */

/** A rectangle in IMAGE PIXELS, y-down from the top-left. */
export interface OcrRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** One recognised word. `bounds` is in image pixels. */
export interface OcrWord {
  text: string;
  /** 0..100, as Tesseract reports it. */
  confidence: number;
  bounds: OcrRect;
}

export interface OcrLine {
  words: OcrWord[];
  bounds: OcrRect;
}

/** One page's recognition result - `spec_hard.md` H4b's shape. */
export interface OcrPage {
  lines: OcrLine[];
  language: string;
  imageDimensions: { width: number; height: number };
  /** Render DPI - the px-to-pt divisor. 300 default. */
  dpi: number;
  pageRotation: 0 | 90 | 180 | 270;
}

/**
 * Below this confidence a word is not written into the layer.
 *
 * ⚠⚠ **A THRESHOLD, AND IT IS NOT ABOUT TIDINESS.** Tesseract emits a row for
 * every blob it considered, including `-1` for the structural rows and
 * single-digit scores for hatching it mistook for a character. **A search hit on
 * a word that is not on the sheet is worse than no hit**: it sends somebody to a
 * sheet to look for something that was never printed there. Low, because H4b
 * says Tesseract is weakest exactly where AEC needs it and an honest low score
 * on a real dimension string is common.
 */
export const MIN_CONFIDENCE = 30;

/** One word, placed in PDF user space (points, y-up). */
export interface Placement {
  text: string;
  /** Left edge, points from the page's left. */
  x: number;
  /** BASELINE, points from the page's bottom. */
  y: number;
  /** Font size in points, taken from the box height. */
  size: number;
  /** Horizontal scaling percent for `Tz`. 100 = no squeeze. */
  tz: number;
}

export interface PlacementResult {
  placements: Placement[];
  /** Words dropped, by reason - reported, never silent. */
  dropped: { lowConfidence: number; empty: number; unmeasurable: number };
}

/**
 * Where the descender sits below the baseline, as a fraction of the box height.
 *
 * ⚠ Tesseract's box spans the INK it found, so a word with no descender
 * (`PLAN`) has a box that is all above the baseline while one with a descender
 * (`piping`) does not. Splitting the difference at Helvetica's own descent
 * ratio keeps a whole line's baselines consistent, which is what a selection
 * sweep follows. It is a constant on purpose: deriving it per word from
 * whether the string happens to contain a `g` makes the baseline JITTER along a
 * line, and a jittering baseline is visibly worse than a uniformly slightly
 * wrong one.
 */
const DESCENT_FRACTION = 0.21;

/**
 * Place every word of a page in PDF user space.
 *
 * ⚠ `measure` is injected - the width of a string at a size in a particular
 * font - so this is testable under `node --test` with no font embedded, and so
 * the caller decides which font the layer will actually use. A placement
 * computed against one font and drawn in another is exactly the drift `Tz`
 * exists to remove.
 */
export function placeWords(
  page: OcrPage,
  pageSize: { width: number; height: number },
  measure: (text: string, size: number) => number,
): PlacementResult {
  const dropped = { lowConfidence: 0, empty: 0, unmeasurable: 0 };
  const placements: Placement[] = [];
  const toPt = 72 / (page.dpi || 300);

  for (const line of page.lines) {
    for (const w of line.words) {
      const text = w.text.trim();
      if (!text) {
        dropped.empty++;
        continue;
      }
      if (w.confidence < MIN_CONFIDENCE) {
        dropped.lowConfidence++;
        continue;
      }
      const boxW = w.bounds.width * toPt;
      const boxH = w.bounds.height * toPt;
      if (!(boxW > 0) || !(boxH > 0)) {
        dropped.unmeasurable++;
        continue;
      }
      /* ⚠ The size comes from the BOX HEIGHT, per H4c. It is not the font size
         the scanner used - nothing can recover that - and it does not need to
         be: the layer is invisible and only its EXTENT is ever seen. */
      const size = boxH;
      const natural = measure(text, size);
      if (!(natural > 0)) {
        /* ⚠ A width of zero means the font cannot encode this string. Counted,
           not silently placed at an infinite Tz - see `encodable`. */
        dropped.unmeasurable++;
        continue;
      }
      placements.push({
        text,
        x: w.bounds.left * toPt,
        /* ⚠ y-DOWN to y-UP, and the baseline sits above the box's bottom. */
        y: pageSize.height - (w.bounds.top + w.bounds.height) * toPt + boxH * DESCENT_FRACTION,
        size,
        /* ⚠⚠ THE LINE THE FEATURE TURNS ON. */
        tz: (100 * boxW) / natural,
      });
    }
  }
  return { placements, dropped };
}

/**
 * True when the standard font can encode every character.
 *
 * ⚠⚠ **Tesseract emits Unicode and Helvetica is WinAnsi.** A word carrying a
 * character outside it cannot be written at all - `pdf-lib` throws rather than
 * substituting, which is the right behaviour and a terrible one to meet in the
 * middle of a 21-sheet run. Checked per word and COUNTED, on H8's rule:
 * *"a replacement needing a missing glyph must refuse and name the glyph"*.
 */
export function encodable(text: string): boolean {
  return !/[^ -ÿ]/.test(text);
}

export interface TextLayerResult {
  bytes: Uint8Array;
  wordsPlaced: number;
  dropped: { lowConfidence: number; empty: number; unmeasurable: number; unencodable: number };
}

/**
 * Append an invisible, selectable text layer to the named pages.
 *
 * ⚠ **One font, embedded once per document**, per H4c - not once per page. On
 * an 86-sheet set that is 85 redundant font objects.
 *
 * ⚠⚠ **The whole run is wrapped in `q ... Q`** - a scanned page's stream may end
 * with an unbalanced `q` or a `cm` still in effect, and appending text to the
 * end would place it through WHATEVER MATRIX the page finished with. Same trap
 * `redaction/applyRedactions.ts` documents for its black bar.
 *
 * ⚠⚠⚠ **BUT THIS WRAP IS REDUNDANT TODAY, AND SAYING OTHERWISE WOULD BE A
 * GUARD THAT CANNOT FAIL.** Measured 2026-09-09: `pdf-lib`'s `pushOperators`
 * already brackets the page's existing content itself. The saved page holds
 * four streams -
 *
 *     q  ||  <the original content>  ||  Q  ||  q BT 3 Tr ... ET Q
 *
 * - so the CTM is restored before this run begins whether or not the operators
 * below add anything. Removing the pair here and re-running the trailing-`cm`
 * test still PASSES, which is how this was found.
 *
 * It is kept for two reasons and neither is superstition: the outer wrap
 * is a convenience of the writer rather than a documented guarantee, and a
 * module that emits a text run should not be correct only because of what
 * something else happens to emit around it. `textLayer.test.ts` therefore
 * asserts the pair is EMITTED (bytes) separately from asserting a trailing
 * `cm` cannot move the layer (behaviour) - the second cannot attribute the
 * result to either wrap, and on its own it would report health it never
 * measured.
 */
export async function appendTextLayer(
  source: Uint8Array,
  pages: ReadonlyMap<number, OcrPage>,
): Promise<TextLayerResult> {
  const doc = await PDFDocument.load(source, { updateMetadata: false, throwOnInvalidObject: false });
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const total = { lowConfidence: 0, empty: 0, unmeasurable: 0, unencodable: 0 };
  let wordsPlaced = 0;

  for (const [index, ocr] of pages) {
    if (index < 0 || index >= doc.getPageCount()) continue;
    const page = doc.getPage(index);
    const { width, height } = page.getSize();
    /* ⚠ An unencodable word is counted HERE, before `measure` collapses it into
       the same zero width a degenerate box produces. Two different problems
       with two different fixes should not arrive as one number. */
    for (const line of ocr.lines) {
      for (const w of line.words) {
        const t = w.text.trim();
        if (t && w.confidence >= MIN_CONFIDENCE && !encodable(t)) total.unencodable++;
      }
    }
    const { placements, dropped } = placeWords(ocr, { width, height }, (t, s) =>
      encodable(t) ? font.widthOfTextAtSize(t, s) : 0,
    );
    total.lowConfidence += dropped.lowConfidence;
    total.empty += dropped.empty;
    total.unmeasurable += dropped.unmeasurable;

    if (!placements.length) continue;
    const fontKey = page.node.newFontDictionaryKey(font.name);
    page.node.setFontDictionary(fontKey, font.ref);

    const ops = [pushGraphicsState(), beginText(), setTextRenderingMode(TextRenderingMode.Invisible)];
    for (const p of placements) {
      ops.push(
        setFontAndSize(fontKey, p.size),
        /* ⚠⚠ `Tz` per word - it is text state and persists, so one left set
           squeezes every word after it. */
        setCharacterSqueeze(p.tz),
        /* ⚠⚠ ABSOLUTE placement. A relative `Td` run accumulates error along the
           line, which is invisible at the left margin and worst at the right -
           where the sheet number is. */
        setTextMatrix(1, 0, 0, 1, p.x, p.y),
        /*
         * ⚠⚠⚠ FONT-ENCODED, and `PDFHexString.fromText` IS THE WRONG CALL.
         * It writes UTF-16BE with a byte-order mark, which in a simple font
         * with `/WinAnsiEncoding` is not text at all - it is the codes FE, FF,
         * 00, 53, 00, 48... Measured: pdf.js read `SHEET` back as
         * `"thorn-ydieresis S H E E T"`, every character separated by the high
         * byte, and every width therefore wrong.
         *
         * ⚠⚠ The operators looked perfect. Only an extractor could see it,
         * which is why the oracle in the test is pdf.js and not a byte search
         * for `3 Tr`.
         */
        showText(font.encodeText(p.text)),
      );
      wordsPlaced++;
    }
    ops.push(endText(), popGraphicsState());
    page.pushOperators(...ops);
  }

  return { bytes: await doc.save({ useObjectStreams: false }), wordsPlaced, dropped: total };
}
