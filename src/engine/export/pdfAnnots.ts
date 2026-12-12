import {
  PDFDocument,
  PDFArray,
  PDFDict,
  PDFName,
  PDFRef,
  type PDFHexString,
  type PDFString,
  StandardFontEmbedder,
  StandardFonts,
  type PDFImage,
  type PDFPage,
} from "pdf-lib";
import { arcCircle, calloutLeaderChain, markupBounds, polyChain, flagLabelSize, flagLabelOutsideReach, FLAG_LABEL_GAP, COUNT_BOUND, COUNT_MARKER_RADIUS, type Markup, type TextMarkupStyle } from "../scene/markup";
import { isModel3DWindow } from "../model3d/window";
import { translateMarkup } from "../scene/transform";
import { arrowHeadLength, dimTickHalfLength } from "../scene/arrowHead";
import { cloudRadius } from "../render/cloud";
import { effectiveDash } from "../render/dash";
import { contrastText } from "../render/smartInvert";
import { interopSubject } from "./interopSubject";
import { defaultStyle, richContent, TEXT_BEARING } from "./richText";
import { MeasureDicts, quantityNeedsScale, wantsMeasureDict } from "./measureDict";
import {
  inkOverflowPast, layoutTextBlock, NO_OVERFLOW,
  type TextInkOverflow, type TextLayoutBox,
} from "./textLayout";
import { resolveCalibration, type DocCalibration } from "../measure/calibration";
import type { Hyperlink } from "../links/links";
import { drawMarkup, dropControls, embedTextFonts, type TextFonts } from "./exportPdf";
import type { ExportFonts } from "../fonts/prepareFace";
import { applyMatrix, type Matrix } from "./pageTransform";
import { formatPdfDate } from "../pdfDate";
import { pdfAscii, pdfText, pdfUri } from "../pdfText";
import { winAnsiSafe } from "./winAnsi";
import { customHatchOf, normalizePattern, shiftPatternOrigin } from "../palettes/hatchSets";
import { normalizeStyle } from "../palettes/lineStyleSets";
import { styleReach } from "../palettes/lineStylePath";

/**
 * Markups as REAL PDF annotations.
 *
 * Until now a saved file only had markups *drawn into the page content*: pixel
 * correct in any viewer, but not annotations — Acrobat's Comments list was
 * empty and nothing was selectable, editable or repliable there. This writes the
 * annotation objects as well, so a saved PDF opens in Acrobat/Revu as real
 * markup you can interact with.
 *
 * **Every annotation carries an `/AP` appearance stream**, built by drawing the
 * markup onto a scratch page and embedding that page as a Form XObject. That is
 * rule R2 of docs/XFDF_CONFORMANCE.md and the reason `drawMarkup` is shared
 * rather than duplicated: the annotation, the flattened content and the on-screen
 * canvas all come from one draw path, so they cannot drift.
 *
 * Standard types (square/circle/line/polyline/polygon/ink/freetext/text) get
 * their real subtype, so a viewer understands them even if it ignores the AP.
 * Everything else — measurements, count, symbol, flag — is a `/Stamp`, which is
 * the standard "here is an appearance, render it" escape hatch, with our meaning
 * preserved in the saved payload.
 */

/**
 * Was this highlight made from a TEXT SELECTION rather than dragged as a box?
 *
 * ⚠ `anchorX`/`anchorY`/`maxWidth` are set only by `commitTextHighlight`, which
 * builds one highlight per merged line-rect of the current selection. They exist
 * so an endpoint edit stays locked to the text run — and they are therefore the
 * model's own record of which kind of highlight this is.
 */
function isTextAnchored(m: Markup): boolean {
  return m.type === "highlight" && m.anchorX !== undefined && m.maxWidth !== undefined;
}

/**
 * §1426-1432 — the PDF subtype for each text-markup style.
 *
 * ⚠ Kept as a map rather than a switch so the same table serves the exporter,
 * the XFDF writer and the importer's inverse. Three copies of this mapping is
 * exactly how the two export paths drifted apart four times.
 */
export const TEXT_MARKUP_SUBTYPE: Record<TextMarkupStyle, string> = {
  highlight: "Highlight",
  underline: "Underline",
  strikeout: "StrikeOut",
  squiggly: "Squiggly",
};

/**
 * The four subtypes that are DEFINED by their quads, derived from the table
 * above rather than listed again.
 *
 * ⚠⚠ ISO 32000-1 §12.5.6.10 makes `/QuadPoints` **required** for all four, not
 * just `/Highlight`: *"an array of 8 × n numbers specifying the coordinates of n
 * quadrilaterals … in default user space that comprise the region in which the
 * link should be activated"*. The writer tested `subtypeFor(m) === "Highlight"`
 * and so wrote quads for one of the four, leaving `/Underline`, `/StrikeOut` and
 * `/Squiggly` with none — measured through the real exporter, read back with
 * pdf-lib. A conforming reader has nothing to draw and may drop them.
 *
 * ⚠ This is `SWEEP, DO NOT ENUMERATE` for the third time on this feature. The
 * XFDF writer got it right for the same four markups by deriving its tag from
 * `TEXT_MARKUP_SUBTYPE` (`xfdf.ts`, `coords` is written unconditionally); the
 * PDF writer named one member and drifted. Adding a fifth text-markup style
 * must not require remembering this line.
 */
export const TEXT_QUAD_SUBTYPES: ReadonlySet<string> = new Set(Object.values(TEXT_MARKUP_SUBTYPE));

/** The inverse of `TEXT_MARKUP_SUBTYPE` — a PDF subtype back to our style. */
export const TEXT_MARKUP_STYLE: Record<string, TextMarkupStyle> = {
  Highlight: "highlight",
  Underline: "underline",
  StrikeOut: "strikeout",
  Squiggly: "squiggly",
};

/**
 * The same inverse keyed by the lower-cased XFDF ELEMENT NAME.
 *
 * ⚠⚠ Derived, not written out again — and it exists because deriving it the
 * obvious way is wrong. `"StrikeOut"` lower-cases to `strikeout`, but
 * capitalising that back gives `"Strikeout"` (lower-case O), which misses
 * `TEXT_MARKUP_STYLE` entirely: a strikeout exported and re-imported came back
 * a plain highlight, silently restyled. Caught by sweeping all four styles —
 * a test naming one would have passed on the three that happen to be single
 * words.
 */
export const TEXT_MARKUP_BY_TAG: Record<string, TextMarkupStyle> = Object.fromEntries(
  Object.entries(TEXT_MARKUP_SUBTYPE).map(([style, subtype]) => [subtype.toLowerCase(), style as TextMarkupStyle]),
);

/** Subtype for a markup, or "Stamp" when the standard has no matching type. */
function subtypeFor(m: Markup): string {
  switch (m.type) {
    case "rectangle": return "Square";
    /**
     * ⚠⚠ TWO KINDS OF HIGHLIGHT, and only one of them is a Square.
     * A highlight dragged as a box IS a region annotation. But
     * `commitTextHighlight` makes highlights FROM A TEXT SELECTION, and those
     * carry `anchorX`/`maxWidth` — the model already records which kind it is
     * holding. ISO 32000-2 §12.5.6.10 defines `/Highlight` + `/QuadPoints` for
     * exactly the text case, and it is what Acrobat and Revu write for their own
     * text-highlight tools; as a `/Square` ours drew in the right place but was
     * not a TEXT MARKUP there — not grouped with text markups, and untouched by
     * the tooling that applies to them.
     */
    /**
     * ⚠ And FOUR text markups, not one (§1426-1432). `textStyle` picks between
     * `/Highlight`, `/Underline`, `/StrikeOut` and `/Squiggly` — all text-quad
     * annotations sharing this geometry. Absent = highlight, so every markup
     * saved before the field existed still exports exactly as it did.
     *
     * ⚠⚠ The region case is unchanged and still `/Square`: an underline
     * DRAGGED as a box is not a text markup either, and `/Underline` without
     * text quads is a shape no viewer draws sensibly.
     */
    case "highlight": return isTextAnchored(m) ? TEXT_MARKUP_SUBTYPE[m.textStyle ?? "highlight"] : "Square";
    case "ellipse": return "Circle";
    /**
     * ⚠⚠ **An arc used to fall through to `/Stamp`**, the default at the bottom
     * of this switch — so every arc we saved reached Revu as a stamp with a
     * picture of an arc on it, not as an Arc. It DREW correctly (there is an
     * `/AP`), which is why nothing noticed, and our own files were unaffected
     * because the embedded payload restores them; a payload-less copy lost the
     * markup outright, since nothing here imports a `/Stamp`.
     *
     * ⚠ `/Circle` + `/IT /CircleArc` + `/Angle1` / `/Angle2` is how Revu writes
     * its own Arc, and it is EXACT for our model: ours is a circle through
     * three points, which is the `rx == ry` case of what that form can express.
     */
    case "arc": return "Circle";
    /**
     * ⚠⚠ **An image was a `/Stamp` too**, by the same fall-through that made an
     * arc one. Revu writes its Image markup as a `/Square` carrying
     * `/IT /SquareImage` and the bitmap on a private `/Image` XObject key —
     * measured from Revu 20's own output, not guessed. As a `/Stamp` ours
     * reached Revu as a stamp with a picture on it, and a payload-less copy lost
     * the markup entirely, since nothing imports a `/Stamp`.
     */
    case "image": return "Square";
    case "line": return "Line";
    case "arrow": return "Line";
    case "length": return "Line";
    case "lengthdim": return "Line";
    case "polyline": return "PolyLine";
    case "polygon": return "Polygon";
    case "area": return "Polygon";
    case "polylength": return "PolyLine";
    case "pen": return "Ink";
    case "text": return "FreeText";
    case "callout": return "FreeText";
    case "note": return "Text";
    // ⚠ `spec_interop.md` §A1 — Revu writes its Flag tool as /FreeText with
    // /Subj (Flag), and our importer reads exactly that. Falling to /Stamp meant
    // a Revu flag round-tripped INTO a stamp and left the Flags workflow.
    case "flag": return "FreeText";
    // ⚠ §A4 — MEASURED from the fixture rather than reasoned from the standard,
    // which is what §A4 asked for: **Revu writes a Count Measurement as
    // /Polygon.** We wrote /Stamp and then set /IT /PolygonCount on it, where
    // /IT is inert — so the in-code claim that it preserved re-import identity
    // could never have been true.
    case "count": return "Polygon";
    default: return "Stamp"; // symbol · image · arc
  }
}

const rgbTriple = (hex: string): number[] => {
  const h = hex.replace("#", "");
  const s = h.length === 3 ? h.replace(/./g, (c) => c + c) : h;
  return [0, 2, 4].map((i) => {
    const v = parseInt(s.slice(i, i + 2), 16) / 255;
    return Number.isNaN(v) ? 0 : v;
  });
};

/** Annotation flags: bit 3 Print, bit 2 Hidden, bit 8 Locked (1-based bits). */
function flagsFor(m: Markup): number {
  let f = 4; // Print
  if (m.hidden) f |= 2;
  if (m.locked) f |= 128;
  return f;
}

/**
 * Build the appearance stream for one markup: a Form XObject whose BBox is the
 * markup's bounds, with the markup drawn at the XObject's origin.
 *
 * The markup is translated so its own min-corner sits at (0,0) — an appearance
 * stream's coordinates are its own space, mapped onto the annotation's /Rect —
 * and drawn through the SHARED `drawMarkup`.
 */
/**
 * How far a text-bearing markup's glyphs escape its own bounds.
 *
 * ⚠⚠ **The answer used to be "we don't ask", and that WAS the bug.** The
 * appearance stream's `/BBox` was sized to `markupBounds` alone, so a text box
 * holding more text than fits drew its overflow outside the BBox and the viewer
 * CLIPPED it — text plainly visible on screen simply absent from the file.
 * Measured on a 80×24 pt box holding five wrapped lines: `/BBox [0 0 81 25]`
 * around a 60 pt tall block, three lines gone.
 *
 * ⚠ The canvas overflows too — `layoutTextBlock`'s `max(TEXT_PAD, …)` floor
 * makes a block taller than its box hang downward rather than centre — so this
 * is the file catching up with the screen, not the screen being wrong.
 *
 * ⚠ Returns zeroes for every non-text type, and for text that fits, which is
 * almost all of them; nothing changes shape unless ink actually escaped.
 */
/**
 * How far an ARC's own circle extends past the arc itself.
 *
 * ⚠⚠ **`/Rect` on a `/Circle` is the box of the WHOLE ellipse, not of the piece
 * drawn** — measured on `BB_tools.pdf`, whose 90→180 arc occupies one quadrant
 * while its `/Rect` spans all four. A reader reconstructs the circle from that
 * box and then cuts it to the angles, so a `/Rect` sized to the arc's own
 * bounds describes a different, smaller circle and the arc comes back wrong.
 *
 * ⚠ Reported as an ESCAPE rather than by computing `/Rect` separately, because
 * the appearance BBox is sized from the same number — a BBox and a `/Rect` that
 * disagree make the viewer SCALE the appearance onto the wrong rectangle. That
 * is the failure `padFor`'s note warns about, and reusing the mechanism built
 * for overflowing text means the two cannot drift apart.
 */
function arcCircleEscape(
  m: Markup,
  bounds: { minX: number; minY: number; maxX: number; maxY: number },
): TextInkOverflow {
  if (m.type !== "arc") return NO_OVERFLOW;
  const c = arcCircle(m);
  if (!c) return NO_OVERFLOW;
  return {
    left: Math.max(0, bounds.minX - (c.cx - c.r)),
    bottom: Math.max(0, bounds.minY - (c.cy - c.r)),
    right: Math.max(0, c.cx + c.r - bounds.maxX),
    top: Math.max(0, c.cy + c.r - bounds.maxY),
  };
}

function textInkEscape(
  m: Markup,
  bounds: { minX: number; minY: number; maxX: number; maxY: number },
  fonts: TextFonts,
): TextInkOverflow {
  if (m.type !== "text" && m.type !== "callout") return NO_OVERFLOW;
  const box = m as unknown as TextLayoutBox & { fontFamily: string; bold: boolean; italic: boolean };
  // ⚠⚠ **PER RUN (§24) and PER FONT within each run (§62.3)**, matching
  // `exportPdf.bakeTextBlock` exactly — the same `fonts.measure` and the same
  // `dropControls` sanitiser. Measuring the whole box at the box's font would under-size
  // the `/Rect` around a run set in something larger (text visible on screen, clipped in
  // the file), and measuring without §62.3 would under-size it around a borrowed glyph.
  // ⚠ Merged 2026-09-21 from two branches that each fixed one of those and not the other.
  const lines = layoutTextBlock(
    box,
    (s, st) => fonts.measure(st.fontFamily, st.bold, st.italic)(s, st.fontSize),
    dropControls,
  );
  return inkOverflowPast(bounds, lines, box.fontSize);
}

async function buildAppearance(
  out: PDFDocument,
  m: Markup,
  pad: number,
  exportFonts?: ExportFonts,
): Promise<{ ref: PDFRef; rect: [number, number, number, number]; escape: TextInkOverflow } | null> {
  const b = markupBounds(m);
  // ⚠⚠ A markup type this build does not know returns NO bounds, and reading
  // `b.maxX` off that threw before the try/catch below could catch anything —
  // an earlier failure point than the empty page, and the same silent-whitelist
  // family: add a type to the model, forget `markupBounds`, and the symptom is
  // not a missing shape but that SAVING STOPS WORKING. Both are now the
  // documented degrade: no appearance, document still saves.
  if (!b || !Number.isFinite(b.minX) || !Number.isFinite(b.minY) || !Number.isFinite(b.maxX) || !Number.isFinite(b.maxY)) {
    return null;
  }
  const scratch = await PDFDocument.create();
  // ⚠ The SAME resolver the content path uses, so an /AP appearance stream and
  // a flattened page agree about the family and the italic flag. Built per
  // scratch document from this one markup, so it embeds only what this
  // appearance needs.
  // ⚠ Embedded BEFORE the page is added, because sizing the page now depends on
  // measuring text in these very fonts.
  const fonts = await embedTextFonts(scratch, [m], exportFonts);
  // ⚠⚠ The box GROWS around text that escapes it, rather than clipping it —
  // `HANDOFF.md` item 5, decided 2026-07-31. The inflation is reported back so
  // the caller can size `/Rect` to match and record it in `/RD`; a BBox and a
  // Rect that disagree scale the appearance onto the wrong rectangle, which is
  // the failure the `padFor` note above already warns about.
  const escape = m.type === "arc" ? arcCircleEscape(m, b) : textInkEscape(m, b, fonts);
  const w = Math.max(1, b.maxX - b.minX + pad * 2 + escape.left + escape.right);
  const h = Math.max(1, b.maxY - b.minY + pad * 2 + escape.bottom + escape.top);
  const page = scratch.addPage([w, h]);
  // Shift into the XObject's own space.
  const dx = pad + escape.left - b.minX;
  const dy = pad + escape.bottom - b.minY;
  let shifted = shiftMarkup(m, dx, dy);
  /*
   * ⚠⚠ §796 — a custom hatch is anchored to the PAGE origin, and this appearance is drawn in a
   * space shifted by (dx, dy). Shifting the markup alone anchored the pattern to the
   * appearance's corner instead (`shiftPatternOrigin` has the measurement), so its origin
   * moves by the same shift and the lines land where the screen and a flattened export put them.
   * ⚠ Not done inside `shiftMarkup` (`translateMarkup`): that is also the editor's MOVE, and a
   * moved markup must not drag its pattern along.
   * ⚠ The BUILT-IN pattern has the same offset inside an appearance (its tiling pattern
   * space is the form's), and is left as it was: a separate change, not made here.
   */
  {
    const ch = customHatchOf(shifted);
    if (ch) shifted = { ...shifted, customHatch: shiftPatternOrigin(ch, dx, dy, shifted.hatchScale ?? 1) } as Markup;
  }
  try {
    // ⚠⚠ **The image has to be embedded in the SCRATCH doc, not the output.**
    // `drawMarkup`'s image case is `images?.get(m.src)` — called without a map
    // it draws NOTHING, and a page with no drawing operations is written with no
    // `/Contents`, which `embedPdf` below rejects with "Can't embed page with
    // missing Contents". That threw the whole save. Measured on
    // `BB_test.pdf`, whose two `/Stamp` annotations import as `image`
    // markups: dropping just those two exported fine.
    // ⚠ A PDFImage belongs to the document it was embedded in, so this cannot
    // reuse the output document's map — it must be the scratch's own.
    await drawIntoScratch(scratch, page, shifted, fonts);
  } catch {
    // A markup the draw path can't handle must not sink the whole save — the
    // annotation is simply written without an appearance and the viewer
    // synthesizes one (standard types) or shows nothing (Stamp).
    return null;
  }
  // ⚠⚠ **An EMPTY scratch page is fatal, and it is the shape the catch above was
  // written for.** `drawMarkup` returning without drawing does not throw, so the
  // guard never fired; the failure landed one line later, outside it. Anything
  // that draws nothing — an unsupported type, a corrupt image, a zero-size
  // markup — now degrades to "no appearance" as intended, instead of taking the
  // document down with it.
  if (!page.node.get(PDFName.of("Contents"))) return null;
  const [embedded] = await out.embedPdf(await scratch.save());
  return { ref: embedded.ref, rect: [0, 0, w, h], escape };
}


/**
 * Draw one markup onto the scratch appearance page, embedding anything it needs
 * into that same document first.
 *
 * ⚠ Only `image` needs this today. It is a function rather than an inline
 * `if` so that the next markup type carrying a resource has an obvious place to
 * go — the last one silently produced a blank page and killed the save.
 */
async function drawIntoScratch(
  scratch: PDFDocument,
  page: PDFPage,
  m: Markup,
  fonts: TextFonts,
): Promise<void> {
  let images: Map<string, PDFImage> | undefined;
  if (m.type === "image" && typeof m.src === "string") {
    // Throws on a corrupt/unsupported image — caught by the caller, which then
    // writes the annotation with no appearance rather than failing the save.
    const comma = m.src.indexOf(",");
    const mime = /data:(.*?)[;,]/.exec(m.src.slice(0, comma))?.[1] ?? "image/png";
    const bin = atob(m.src.slice(comma + 1));
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const embedded = mime.includes("png") ? await scratch.embedPng(bytes) : await scratch.embedJpg(bytes);
    images = new Map([[m.src, embedded]]);
  }
  drawMarkup(page, m, fonts, images);
}

/**
 * Translate a markup into the appearance XObject's own space.
 *
 * ⚠⚠ **THIS USED TO BE A SECOND IMPLEMENTATION OF `translateMarkup`, AND THE
 * TWO DISAGREED IN BOTH DIRECTIONS.** It walked hand-listed field names
 * (`x`,`x1`,`cx`,`mx`, `points`, `waypoints`, `branches`, `leaders`,
 * `cutouts`) and therefore missed `branchOrigins`, `leaderOrigins` and a
 * highlight's `anchorX`/`anchorY` — all absolute canonical coordinates the
 * renderer reads (`scene/markup.ts`: `m.leaderOrigins?.[i] ?? calloutBoxAnchor(…)` and
 * `m.branchOrigins?.[i] ?? { x: m.x1, y: m.y1 }`). Missed here they stay in PAGE space
 * while everything around them moves into XObject space, so a callout with a
 * fixed leader origin drew its leader from somewhere else entirely.
 * Meanwhile `translateMarkup` was missing `cutouts`, which this one had.
 *
 * ⚠ **So neither list was right, and each was the other's proof.** The fix is
 * not a third list: `translateMarkup` is an exhaustive type SWITCH, so a new
 * markup type cannot compile without being handled, and a new geometry field
 * is caught by `transform.test.ts`'s deep-walk guard. A name-keyed loop can
 * only ever match the names somebody remembered.
 *
 * ⚠ Same reasoning `plotCamera.ts` states for `paperToDevice`: two copies of
 * the transform that decides where ink lands is a shape this repo has spent
 * whole sessions on.
 */
const shiftMarkup = translateMarkup;

/**
 * Why a markup did not come out of the ANNOTATIONS path intact.
 *
 * ⚠ The two are NOT the same severity, which is why this is a reason and not a
 * bare callback:
 * - `unmeasurable` — `markupBounds` does not know the type, so **no annotation
 *   is written at all**. The markup is absent from the output. Total loss.
 * - `no-appearance` — the annotation IS written, with its geometry, identity and
 *   subject, but carries no `/AP` stream. Standard subtypes are synthesized by
 *   the reader and usually look right; a `/Stamp` shows nothing. A fidelity
 *   degrade, not a loss.
 */
export type AnnotDegrade = "unmeasurable" | "no-appearance";

export interface AnnotOptions {
  /** Canonical→user matrix for the page (see pageTransform). */
  matrix: Matrix | null;
  /**
   * Called once per markup that did not survive intact.
   *
   * ⚠ This is the ANNOTATIONS-path counterpart to `exportAnnotatedPdf`'s
   * `onUndrawable`, which only ever saw the CONTENT path. Both degrades were
   * silent here: a type `markupBounds` does not know vanished from the output
   * with nothing said, and every `buildAppearance` failure — an unknown type, a
   * corrupt image, a draw that emitted no operators — wrote an annotation with
   * no `/AP` and said nothing either.
   *
   * ⚠ **Kept separate from `onUndrawable` rather than merged into it.** In
   * `"both"` mode a markup travels BOTH paths, so one sink would report the same
   * markup twice for two different reasons, and "not baked into the page" and
   * "written without an appearance" are not the same fact about a file.
   */
  onDegrade?: (m: Markup, reason: AnnotDegrade) => void;
  /** §62.3 — the computer's fonts, embedded into each appearance the SAME way the
   *  flattened page embeds them (`embedTextFonts`). */
  fonts?: ExportFonts;
  /**
   * `spec_interop.md` §5.1 — the shared `/Measure` writer for this export, and
   * the calibration cascade to resolve each markup's scale against.
   *
   * ⚠ Absent means no `/Measure` is written, which is the pre-§5.1 behaviour and
   * the right fallback for an UNCALIBRATED document: a measurement dictionary
   * asserting a scale nobody set would be worse than none.
   */
  measure?: { dicts: MeasureDicts; calibration: DocCalibration };
}

/**
 * How far the drawing extends beyond the markup's own geometry: half the stroke,
 * since a stroke straddles its path.
 *
 * This is also the PDF convention a reader uses to recover the true shape — a
 * Square/Circle is drawn INSET from `/Rect` by half the border width when no
 * `/RD` is given (ISO 32000-2 §12.5.6.8). Keeping the pad equal to that is what
 * lets the importer undo it exactly instead of guessing, and it must match the
 * appearance BBox or the AP would be scaled onto a differently-sized /Rect.
 */
/**
 * `/BS` for a markup: width, style, and the dash array when it is dashed.
 *
 * A "cloud" outline has no PDF border style of its own — the scallops live in
 * the appearance stream — so it is written solid, which is the right fallback
 * for a reader that can't draw clouds.
 */
/**
 * Types whose appearance IS an outline, so the stroke is drawn whatever
 * `noStroke` says.
 *
 * ⚠ This is the EXPORT side of `pdfAnnotImport`'s `drawnByOutline`, and the two
 * are the same statement seen from opposite ends: *"`/BS /W 0` cannot mean 'no
 * border': there would be nothing left."* An open path has no fill to fall back
 * on, so `drawMarkup` strokes it unconditionally — check the `line`, `polyline`,
 * `pen`, `arc` and measurement cases and none of them reads `noStroke`.
 */
const OUTLINE_IS_THE_DRAWING: ReadonlySet<string> = new Set([
  "line", "arrow", "polyline", "pen", "arc",
  "length", "lengthdim", "polylength", "area", "count",
]);

/**
 * The border width the appearance actually DREW.
 *
 * ⚠⚠ **`/BS` describes the drawing, not the model — `docs/INVISIBLE_MARKUPS.md`
 * Question 2, decided 2026-07-31.** It used to be `noStroke ? 0 : strokeWidth`
 * for every type, which was wrong in both directions at once:
 *
 *  - **An UNBOXED text markup said `/BS /W 3`** while drawing no frame at all.
 *    That is not merely untidy for a reader that regenerates appearances: our
 *    OWN importer reads `/BS /W > 0` as `boxed: true` (`pdfAnnotImport.ts`,
 *    *"a plain FreeText has /BS width 0. Only the framed ones draw a box"*), so
 *    an unboxed text markup round-tripped into a BOXED one. Measured before the
 *    change: boxed and unboxed exported identical `/BS` and both came back
 *    `boxed: true`.
 *  - **A `noStroke` open path said `/BS /W 0`** while being stroked anyway,
 *    and since a line carries no `/IC` the importer's fill-only rule does not
 *    fire — it simply read `strokeWidth: 0` back off the width.
 *
 * ⚠ **This was only safe once Question 1 shipped.** Until 2026-07-30 the
 * importer inferred `noStroke` from a bare width 0, so writing an honest zero
 * here would have made a text markup re-import as fill-only. That rule now
 * requires an `/IC` as well, which is what unblocked this.
 *
 * ⚠ **Deliberate gap:** an unboxed text's `strokeWidth` and `lineStyle` no
 * longer survive a round trip through the annotation. They are inert while the
 * box is off — nothing draws with them — so what is lost is a latent preference
 * that reappears as the default if the user ever ticks the box. Stated rather
 * than left to be discovered; `finishOpen` prefers the embedded markup JSON for
 * our own files, so the round trip that matters is unaffected either way.
 */
function drawnBorderWidth(m: Markup): number {
  if (OUTLINE_IS_THE_DRAWING.has(m.type)) return m.strokeWidth;
  // A text markup's frame is opt-in — `exportPdf`'s own `boxed` expression,
  // which is in turn the canvas's, verbatim.
  if (m.type === "text") return m.boxed && !m.noStroke && m.strokeWidth > 0 ? m.strokeWidth : 0;
  return m.noStroke ? 0 : m.strokeWidth;
}

/**
 * Model fields with no standard PDF home, written as private `/Amed*` keys —
 * the same device `/AmedStrokeOpacity` above already uses.
 *
 * ⚠⚠ **THE TWO EXPORT PATHS DISAGREED.** `export/xfdf.ts` has carried
 * `amed:depth`, `amed:checked` and `amed:dashScale` since it was written, and
 * gained conformance item 6's fifteen measurement-label properties on
 * 2026-08-04. The PDF path — which is the DEFAULT save — carried none of them.
 * A property worth preserving in one export is worth preserving in the other;
 * the split meant a takeoff kept its label styling through XFDF and lost it
 * through a save.
 *
 * ⚠ **What this is NOT.** Reopening our own document restores markups from the
 * `.amed` JSON envelope, not from these annotations, so nothing here was
 * "losing the user's work on reopen". It bites on the AEC round trip that
 * actually happens: send a marked-up PDF to a consultant, get it back, and
 * re-import. `depth` is the sharp one — it drives volume and wall-area takeoff,
 * so losing it loses a QUANTITY rather than a colour.
 *
 * ⚠ Gated by type where the model gates it. `tickStyle` on a rectangle is
 * meaningless, and writing a property onto a type that does not have it is the
 * mistake `exportPdf.ts`'s shared `case "line": case "length":` block made a
 * day before this landed.
 */
const LABELLED_TYPES = new Set(["length", "lengthdim", "polylength", "area", "count"]);

/**
 * `"<markup type>:<measureAs>"` → the `/IT` intent that says so.
 *
 * ⚠ Keyed on the TYPE as well as the mode, because the same word means
 * different intents on different shapes: a polygon's `radius` is
 * `/PolygonRadius` and a polyline's is `/PolyLineRadius`. The exact inverse of
 * `INTERPRETED_BY_INTENT` in `pdfAnnotImport.ts` — `interpreted.test.ts` checks
 * that they stay inverse rather than trusting this comment.
 */
const INTENT_BY_MEASURE_AS: Record<string, string> = {
  "ellipse:diameter": "CircleDimension",
  "polygon:radius": "PolygonRadius",
  "polyline:radius": "PolyLineRadius",
  "polyline:angle": "PolyLineAngle",
};

/**
 * The fifteen of conformance item 6, plus the three meta fields XFDF carries.
 *
 * ⚠⚠ **A STRING VALUE GOES OUT AS A `PDFString`, NEVER AS A NAME.** `ctx.obj()`
 * turns every JS string into a **name**, and a name escapes anything outside its
 * regular character set as `#xx`. Measured on a save/reopen: `labelColor`
 * `"#ff8800"` came back **`"#23ff8800"`** — the leading `#` re-encoded, so a
 * takeoff label's colour returned as a nine-character string that is not a
 * colour at all — and `labelComment` `"north wall run"` came back
 * **`"north#20wall#20run"`**, every space in a user's own comment. Both on every
 * PDF save, since these keys were first written.
 *
 * ⚠ It went unnoticed because the fields that HAD tests are enumerations —
 * `slash`, `arrow`, `above` — whose characters a name leaves alone. The two that
 * carry free text and the one that carries a `#` are the two that were wrong.
 * `measureDict.ts` records being bitten by the identical `ctx.obj()` trap on
 * `/U` and `/SS`; this is the same mistake in a different writer.
 *
 * ⚠ The reader has always accepted both (`amedStr` takes a `PDFString` or a
 * `PDFName`), so files written before this still open exactly as they did.
 */
function amedModelKeys(m: Markup): Record<string, number | boolean | string | PDFString | PDFHexString> {
  const k = m as unknown as Record<string, unknown>;
  const out: Record<string, number | boolean | string | PDFString | PDFHexString> = {};
  const put = (name: string, v: unknown) => {
    if (typeof v === "number" ? Number.isFinite(v) : typeof v === "boolean" || (typeof v === "string" && v !== "")) {
      out[`Amed${name[0].toUpperCase()}${name.slice(1)}`] =
        typeof v === "string" ? pdfText(v) : (v as number | boolean);
    }
  };
  put("depth", k.depth);
  put("riseDrop", k.riseDrop);
  /*
   * §"Hatch / fill patterns". ⚠⚠ Added because `pdfModelKeys.test.ts`
   * DEMANDED it: the field went into the model and this path did not carry
   * it, so a hatched markup saved and reopened came back solid. That guard
   * exists because Rise/Drop shipped carried by neither exporter and swept
   * by neither — the same hole, caught this time before it shipped.
   */
  put("hatch", k.hatch);
  put("hatchScale", k.hatchScale);
  /*
   * §796 — the custom pattern's SNAPSHOT, as JSON (the owner's "copied into each markup").
   * ⚠ Validated before it is written: a pattern that fails `normalizePattern` is not carried,
   * so a file never holds a pattern this app would refuse to draw.
   */
  {
    const ch = k.customHatch === undefined ? null : normalizePattern(k.customHatch);
    if (ch) put("customHatch", JSON.stringify(ch));
  }
  /* §725 — a custom LINE style's snapshot, on the same terms. */
  {
    const cl = k.customLine === undefined ? null : normalizeStyle(k.customLine);
    if (cl) put("customLine", JSON.stringify(cl));
  }
  /**
   * §966 declared slope, as TWO scalars rather than one encoded blob.
   *
   * ⚠⚠ **It was carried by XFDF and dropped by this path, which is the DEFAULT
   * SAVE.** `xfdf.ts` states the stake in as many words — "a declared slope
   * changes every quantity, so losing it on export would silently change the
   * numbers a reviewer reads back" — and a save/reopen did exactly that.
   * Measured 2026-08-27 by adding it to `pdfModelKeys.test.ts`, where it failed
   * on every type before this.
   *
   * ⚠ `SlopeSpec` is `{ unit, value }`, and `put` takes scalars only. Splitting
   * it into `/AmedSlopeUnit` and `/AmedSlopeValue` needs NO new encoding — both
   * ride the `AMED_STR` / `AMED_NUM` machinery that already exists, and a
   * reader that understands neither is unaffected. A JSON blob in one key would
   * have been a second serialisation format in a file that has none.
   */
  /**
   * The two COMPOSITE model fields, as JSON strings.
   *
   * ⚠⚠ Owner's decision 2026-08-27, after `slope` was fixed by splitting into
   * two scalars: a map and a variable-length array cannot be split that way, so
   * they ride as JSON — one key each, no termination rule, and the reader is a
   * `JSON.parse`. The alternative weighed and declined was indexed keys
   * (`/AmedEndAttach0`, …), which keeps this file JSON-free but makes the two
   * export paths encode the same field differently.
   *
   * ⚠ This IS the first embedded JSON on the PDF path — `xfdf.ts` already had
   * it for `amed:replies`, this writer had none. Contained deliberately to
   * composites, which is why `slope` above is still two scalars.
   *
   * ⚠ Empty is ABSENT for both: `put` drops an empty string, and neither an
   * empty map nor an empty array is meaningfully different from having none.
   */
  if (k.custom && typeof k.custom === "object" && Object.keys(k.custom).length) {
    put("custom", JSON.stringify(k.custom));
  }
  if (Array.isArray(k.endAttach) && k.endAttach.length) {
    put("endAttach", JSON.stringify(k.endAttach));
  }
  if (k.slope && typeof k.slope === "object") {
    const sp = k.slope as { unit?: unknown; value?: unknown };
    // ⚠ BOTH or NEITHER — a unit with no value is not a slope, and half of one
    // reassembles into a spec whose multiplier is silently wrong.
    if (typeof sp.unit === "string" && typeof sp.value === "number" && Number.isFinite(sp.value)) {
      put("slopeUnit", sp.unit);
      put("slopeValue", sp.value);
    }
  }
  if (k.checked === true) out.AmedChecked = true;
  put("dashScale", k.dashScale);
  /**
   * ⛔⛔ **THE STROKE WIDTH, WHENEVER `/BS /W` CANNOT CARRY IT.** `drawnBorderWidth`
   * writes 0 for a markup whose outline is off, so the number it had was not in the file
   * and a re-import gave it the model default, 2. For a fill-only shape that is the width
   * it gets when the outline is turned back on; **for a CALLOUT it is the width its LEADER
   * is drawn at right now** (`calloutDrawsLeaders`), so the leader visibly changed weight.
   * `xfdf.ts` has carried the same thing as `amed:strokeWidth` since 0.7.4 (`0795bee1`);
   * the PDF path — the default save — carried nothing.
   *
   * ⚠ ONLY when `/BS /W` is 0 and the real width is not. Written always, it would be a
   * second copy of a number `/BS` already states, and a foreign editor changing `/W`
   * would leave the two contradicting each other. The reader ignores it beside a drawn
   * outline for the same reason.
   * ⚠ Not for the types whose outline IS the drawing (`OUTLINE_IS_THE_DRAWING`):
   * `drawnBorderWidth` returns their real width, so this never fires for them.
   */
  if (drawnBorderWidth(m) === 0 && m.strokeWidth > 0) put("hiddenStrokeWidth", m.strokeWidth);
  /**
   * ⛔ A callout's LEADER colour — independent of the box outline (`strokeColor`), and
   * absent means "use the outline's". No annotation key carried it, so a leader drawn
   * deliberately in another colour came back matching the box: a silent RE-COLOURING,
   * `xfdf.ts`'s own words for the same loss on its path. ⚠ Absent stays absent — writing
   * the outline's colour in would freeze the leader when the box is recoloured later.
   */
  if (m.type === "callout") put("leaderColor", k.leaderColor);
  // A shaped callout's frame inset, so the import does not have to re-derive it
  // from our own appearance stream — see AMED_NUM in `annotDicts.ts` for the
  // drift that caused.
  if (m.type === "callout" && m.frameInset) {
    put("frameInsetLeft", m.frameInset.left);
    put("frameInsetBottom", m.frameInset.bottom);
    put("frameInsetRight", m.frameInset.right);
    put("frameInsetTop", m.frameInset.top);
  }
  // A dimension's own three fields. `offset` is what tells a re-import this is a
  // `lengthdim` and not a `length` — both go out as `/IT /LineDimension`, so
  // without it our own Dimension comes back as a Length measurement and joins
  // the takeoff. `manual` and `manualText` were preserved through XFDF and
  // through nothing here.
  if (m.type === "lengthdim") {
    put("offset", k.offset);
    if (k.manual === true) out.AmedManual = true;
    put("manualText", k.manualText);
  }
  if (!LABELLED_TYPES.has(m.type)) return out;
  for (const name of [
    "labelSize", "tickStyle", "dimEnd", "labelColor", "labelBgOpacity", "labelPos",
    "labelComment", "labelCommentPos", "labelDx", "labelDy",
  ]) {
    put(name, k[name]);
  }
  for (const name of ["labelRotate", "labelGap", "showSegmentLabels", "showCentroid"]) {
    if (k[name] === true) out[`Amed${name[0].toUpperCase()}${name.slice(1)}`] = true;
  }
  // ⚠ Defaults to SHOWN, so `false` is the value that has to survive.
  if (k.showTotalLabel === false) out.AmedShowTotalLabel = false;
  // ⚠ Three states: absent = use the stroke colour, null = no chip, a string =
  // that colour. `null` rides as a word so it cannot collapse into absent.
  if (k.labelBg === null) out.AmedLabelBg = pdfText("none");
  else if (typeof k.labelBg === "string" && k.labelBg !== "") out.AmedLabelBg = pdfText(k.labelBg);
  return out;
}

function borderStyle(m: Markup): { W: number; S: string; D?: number[] } {
  const W = drawnBorderWidth(m);
  // ⚠ The dash still rides along when there IS a border. `/S /S` for a dashed
  // markup made a re-import read it as solid, because the dashes live only in
  // the `/AP`; that finding is untouched by describing the WIDTH honestly.
  const d = W > 0 ? dashArrayFor(m) : undefined;
  return d ? { W, S: "D", D: d } : { W, S: "S" };
}

/** Our count marker shape → Revu's `/CountStyle` name. */
const COUNT_STYLE_OUT: Record<string, string> = {
  dot: "Dot",
  checkmark: "Checkmark",
  cross: "Cross",
  star: "Star",
  triangle: "Triangle",
  square: "Square",
};

/**
 * The PDF dash array for this markup, or undefined when the line is solid.
 *
 * ⚠⚠ **The five arrays lived here AND in `MarkupRenderer`.** One definition now
 * — `render/dash.ts` — and it is also where a CARRIED foreign array takes
 * precedence, so a Revu dash is re-emitted as the ink Revu wrote rather than the
 * nearest of ours.
 */
function dashArrayFor(m: Markup): number[] | undefined {
  return effectiveDash(m);
}

/**
 * How far `/Rect` is inflated past the markup's own geometry: half the stroke,
 * because a stroke straddles its path, with a floor so a hairline still has room.
 *
 * ⚠⚠ **A sticky note gets NO pad, and that is a fix rather than an exception.**
 * A `/Text` annotation has no border to make room for — ISO 32000-2 §12.5.6.4
 * says its `/Rect` sizes an ICON, and a viewer draws that icon at a fixed size
 * regardless. `/Text` also has no `/RD`, so unlike a FreeText there is nowhere
 * to record a pad we did add: `/Rect` IS the box, both ways.
 *
 * ⚠ Measured across five save/reopen cycles of `BB_test.pdf`: the one
 * sticky note went 18×20 → 19×21 → 20×22 → 21×23 → 22×24, drifting 0.5 pt left
 * and down each time — unbounded, because each generation re-read the padded
 * `/Rect` as the new box and padded THAT. Every other box-shaped type records
 * its pad in `/RD` and comes back exactly; this one could not.
 *
 * ⚠ `pad` also sizes the appearance BBox (`buildAppearance(out, m, pad)`), so
 * both move together and the AP is never scaled onto a differently-sized /Rect
 * — which is the failure the note on `/Rect` above warns about.
 */
/**
 * How far past `markupBounds` a markup's DECORATIONS reach — arrowheads,
 * dimension terminators, the count disc.
 *
 * ⚠⚠ **This is why a saved arrow had no head.** The appearance stream's `/BBox`
 * is sized from `markupBounds` inflated by `padFor`, and a viewer CLIPS the
 * appearance to it. `markupBounds` returns the geometry — for an arrow, the two
 * endpoints — while the arrowhead is drawn beyond the endpoint. Measured by
 * rasterising the 72 markups of `BB_test.pdf` twice, once as annotations
 * and once baked into page content, and comparing the pixels:
 *
 * - **an arrow lost its head entirely** — a plain line in the saved file;
 * - **a length measurement lost both end ticks**, the defect fixed in the bake
 *   a day earlier and still present here, because the tick was DRAWN and then
 *   clipped away;
 * - **a count came out a small square** — the middle 10 pt of an 18 pt disc.
 *
 * 34 of the 72 differed. `markupOutput: "annotations"` is the DEFAULT, so this
 * is what a saved file normally contains.
 *
 * ⚠ `textInkEscape` already existed for exactly this failure and covered only
 * TEXT. The lesson it recorded — "the BBox is sized to `markupBounds` alone, so
 * anything drawn outside is clipped" — was true of five more types.
 *
 * ⚠ Upper bounds, not exact extents. An arrowhead reaches `head × tan(30°)`
 * perpendicular and less along the shaft, but the direction varies per markup;
 * `head` bounds it in every direction and costs a slightly larger `/Rect`. Being
 * generous here is safe; being tight is what clipped the head off.
 */
function decorationReach(m: Markup): number {
  const sw = m.noStroke ? 0 : m.strokeWidth;
  const head = arrowHeadLength(sw || 1);
  /**
   * ⚠⚠ **A revision cloud is the worst case of this, and it applies to any
   * shape.** The scallops bulge OUTWARD from the polyline by `cloudRadius`, so
   * clipping to `markupBounds` left a saved cloud as a ring of disconnected
   * specks — the arcs' inner tips — with the whole outline gone. A cloud is a
   * primary AEC markup and `cloudRevu.test.ts` measures its scallop geometry
   * against Revu's byte for byte; every one of those measurements was of ink the
   * saved annotation then threw away.
   *
   * ⚠ Checked before the type switch because `lineStyle: "cloud"` rides on
   * rectangle, ellipse, polygon and polyline alike.
   *
   * ⚠⚠ **√2, and it is measured, not decorative.** One radius is how far a
   * scallop bulges from an EDGE; at a CORNER two adjacent arcs bulge along both
   * edges at once and the outermost point sits diagonally out, up to `r√2` from
   * the vertex. With a plain `r` the fixture's five clouds came back 195, 83 and
   * 32 differing pixels (two were already clean, being clouds whose corners
   * happened to fall inside the box); with `r√2` all five are pixel-identical to
   * the bake but one antialiased pixel. That is the difference between "mostly
   * right" and right, and the sliver it was cutting was a corner of the cloud.
   */
  if (m.lineStyle === "cloud") return cloudRadius(m.dashScale) * Math.SQRT2 + sw / 2;
  switch (m.type) {
    case "arrow":
      return head;
    // The disc is drawn at COUNT_MARKER_RADIUS; the bounds are COUNT_BOUND.
    case "count":
      return Math.max(0, COUNT_MARKER_RADIUS - COUNT_BOUND);
    case "length":
    case "polylength":
      return m.tickStyle === "none" ? 0 : dimTickHalfLength(sw || 1);
    case "lengthdim":
      return m.dimEnd === "none" ? 0 : head;
    // ⚠⚠ A caption that does not fit INSIDE the tab is drawn beside it, and was
    // clipped out of every saved file. `flagLabelOutsideReach` owns the
    // arithmetic, next to the two functions that decide where the caption goes.
    case "flag": {
      const estimate = flagLabelOutsideReach(m);
      if (estimate === 0 || !m.label) return 0;
      /*
       * ⚠⚠⚠ THE ESTIMATE CLIPPED CAPITALS OUT OF SAVED FILES — measured 2026-09-14.
       * `flagLabelOutsideReach` is a mean-glyph guess (0.55 of the size), and the
       * caption is DRAWN in Helvetica-Bold by the shared `drawMarkup`. On a 20 pt
       * tab: "HOLD" inks 43.8 pt against a 35.7 pt reach (8.1 pt cut off), "MW-01"
       * 5.2, "VOID" 1.8. Mixed-case and numeric labels fit, which is why the test
       * fixture "RFI-12" never showed it.
       * ⚠ Found because CI's Linux canvas rendered the caption in a WIDER font than
       * this Mac's — the canvas harness measures the host's `sans-serif`, never the
       * file's font, so on the Mac it passed with slack the file did not have.
       * ▶ The exact width, of exactly what is drawn (`winAnsiSafe`'d, bold, at
       * `flagLabelSize`), and never LESS than the estimate — `flagLabelInside`
       * still decides placement from the estimate, and shrinking a pad would move
       * every existing flag's /Rect.
       */
      const safe = winAnsiSafe(m.label);
      const exact = safe ? FLAG_LABEL_GAP + helveticaBold().widthOfTextAtSize(safe, flagLabelSize(m.height)) : 0;
      return Math.max(estimate, exact);
    }
    default:
      return 0;
  }
}

/** Helvetica-Bold's metrics, for measuring what `drawMarkup` draws — no document needed. */
let HELVETICA_BOLD: StandardFontEmbedder | undefined;
// ⚠ The cast: `for` is typed with pdf-lib's internal `FontNames`, whose values ARE the
// `StandardFonts` strings; importing that type means importing a transitive dependency.
const helveticaBold = (): StandardFontEmbedder =>
  (HELVETICA_BOLD ??= StandardFontEmbedder.for(StandardFonts.HelveticaBold as unknown as Parameters<typeof StandardFontEmbedder.for>[0]));

export const padFor = (m: Markup): number =>
  // ⚠ `styleReach` — a custom line style draws OUTSIDE the outline (rails, text, symbols), and
  // an appearance box that ignores it clips them in the default save (`lineStylePath.ts`).
  m.type === "note" ? 0 : Math.max((m.noStroke ? 0 : m.strokeWidth) / 2, 0.5, decorationReach(m), styleReach(m));

/**
 * Write a document's hyperlinks onto a page as real PDF `/Link` annotations.
 *
 * Without this a hyperlink works in Amalgative and nowhere else. A `/Link` with a
 * `/GoTo` or `/URI` action is understood by every viewer, which is what makes a
 * keynote or sheet reference actually navigable in Acrobat and Revu.
 *
 * `/Border [0 0 0]` because a visible link border is a 1996 aesthetic that would
 * print; the region is discoverable on screen through the viewport's own
 * highlight instead.
 */
export async function addHyperlinkAnnotations(
  out: PDFDocument,
  page: PDFPage,
  links: Hyperlink[],
  opts: { matrix: Matrix | null; pageRefFor: (index: number) => PDFRef | undefined; resolvePlace: (name: string) => { page: number; x: number; y: number } | undefined; resolveSpace: (name: string) => { page: number; rect: { minX: number; minY: number; maxX: number; maxY: number } } | undefined },
): Promise<number> {
  if (!links.length) return 0;
  const ctx = out.context;
  const mat = opts.matrix;
  const refs: PDFRef[] = [];
  for (const entry of page.node.Annots()?.asArray() ?? []) {
    if (entry instanceof PDFRef) refs.push(entry);
  }

  /** A /GoTo destination: page + top-left corner, keeping the reader's zoom. */
  const goTo = (pageIndex: number, x: number, y: number): PDFDict | undefined => {
    const ref = opts.pageRefFor(pageIndex);
    if (!ref) return undefined;
    const p = mat ? applyMatrix(mat, x, y) : { x, y };
    return ctx.obj({ S: "GoTo", D: [ref, PDFName.of("XYZ"), p.x, p.y, 0] as never }) as PDFDict;
  };

  let written = 0;
  for (const h of links) {
    const c0 = mat ? applyMatrix(mat, h.x, h.y) : { x: h.x, y: h.y };
    const c1 = mat ? applyMatrix(mat, h.x + h.width, h.y + h.height) : { x: h.x + h.width, y: h.y + h.height };
    const rect = [
      Math.min(c0.x, c1.x), Math.min(c0.y, c1.y),
      Math.max(c0.x, c1.x), Math.max(c0.y, c1.y),
    ];

    // Map our action model onto the standard PDF actions. Anything without a
    // faithful equivalent is skipped rather than written as something wrong.
    let action: PDFDict | undefined;
    const a = h.action;
    if (a.kind === "hyperlink" && a.url) {
      action = ctx.obj({ S: "URI", URI: pdfUri(a.url) }) as PDFDict;
    } else if (a.kind === "jumpPage") {
      action = goTo(a.page ?? h.page, 0, 0);
    } else if (a.kind === "jumpPlace" && a.place) {
      const p = opts.resolvePlace(a.place);
      if (p) action = goTo(p.page, p.x, p.y);
    } else if (a.kind === "jumpSpace" && a.space) {
      const sp = opts.resolveSpace(a.space);
      if (sp) action = goTo(sp.page, sp.rect.minX, sp.rect.maxY);
    } else if (a.kind === "snapshot" && a.rect) {
      action = goTo(a.page ?? h.page, a.rect.minX, a.rect.maxY);
    }
    if (!action) continue;

    refs.push(
      ctx.register(
        ctx.obj({
          Type: "Annot",
          Subtype: "Link",
          Rect: rect,
          // No printed border — the on-screen highlight is the affordance.
          Border: [0, 0, 0],
          F: 4,
          NM: pdfText(h.id),
          A: action,
        } as never),
      ),
    );
    written++;
  }

  page.node.set(PDFName.of("Annots"), ctx.obj(refs));
  return written;
}

/** An existing annotation's `/NM`, or undefined. How we tell "this is the same
 *  annotation, in an older form" from "someone else's annotation". */
function annotName(doc: PDFDocument, ref: PDFRef): string | undefined {
  const dict = doc.context.lookup(ref) as unknown as {
    get?(k: PDFName): { decodeText?(): string } | undefined;
  } | undefined;
  const v = dict?.get?.(PDFName.of("NM"));
  const s = v?.decodeText ? v.decodeText() : undefined;
  return s && s.length ? s : undefined;
}

/**
 * If `ref` is a review-state reply, the `/NM` of the markup it describes.
 *
 * Needed because R5 replaces an annotation by `/NM` and would otherwise KEEP the
 * old reply: clear a status, save, and the stale `/State` survives as an orphan —
 * which a re-import reads back, silently restoring the status the user just
 * cleared. The reply is ours to manage, so it is replaced with its parent.
 */
function stateReplyParent(doc: PDFDocument, ref: PDFRef): string | undefined {
  const dict = doc.context.lookup(ref) as unknown as { get?(k: PDFName): unknown } | undefined;
  const model = dict?.get?.(PDFName.of("StateModel"));
  const irt = dict?.get?.(PDFName.of("IRT"));
  if (!model || !(irt instanceof PDFRef)) return undefined;
  return annotName(doc, irt);
}

/**
 * The `/NM` of the MARKUP whose thread `ref` belongs to, if it is a reply.
 *
 * ⚠⚠ **The same rule as `stateReplyParent`, for comment replies — and without
 * it a save DUPLICATES the thread.** Once the exporter writes replies of its
 * own, the originals sitting on the page are no longer a third party's data: we
 * represent them, so they are ours to replace. Leaving them would rebuild the
 * exact defect this session opened with, from the other end.
 *
 * ⚠ Walks UP, because a reply may answer another reply (`38R → 32R`, measured in
 * Revu). ⚠ Bounded by `seen`: a looping `/IRT` chain would otherwise hang a save.
 *
 * ⚠ A reply to an annotation we are NOT replacing still returns that
 * annotation's `/NM`, and the caller keeps it — R5's *keep* half is untouched.
 */
function replyThreadOwner(doc: PDFDocument, ref: PDFRef): string | undefined {
  const irtOf = (r: PDFRef): PDFRef | undefined => {
    const dict = doc.context.lookup(r) as unknown as { get?(k: PDFName): unknown } | undefined;
    const rt = dict?.get?.(PDFName.of("RT"));
    // `/RT /Group` is Revu's grouping, not a reply — a stamp's parts must never
    // be pruned as though they answered something.
    if (rt instanceof PDFName && rt.asString() === "/Group") return undefined;
    const irt = dict?.get?.(PDFName.of("IRT"));
    return irt instanceof PDFRef ? irt : undefined;
  };
  let at = irtOf(ref);
  if (!at) return undefined;
  const seen = new Set<string>([String(ref)]);
  for (;;) {
    if (seen.has(String(at))) return undefined;
    seen.add(String(at));
    const up = irtOf(at);
    if (!up) return annotName(doc, at);
    at = up;
  }
}

const P = (mat: Matrix | null, x: number, y: number) =>
  mat ? applyMatrix(mat, x, y) : { x, y };

/** Flatten points to the `[x y x y …]` form PDF geometry arrays use. */
const flat = (mat: Matrix | null, pts: readonly { x: number; y: number }[]): number[] =>
  pts.flatMap((p) => { const q = P(mat, p.x, p.y); return [q.x, q.y]; });

/**
 * The subtype-specific geometry keys — what makes an annotation describe its own
 * shape rather than relying on the appearance stream. Empty for types whose
 * shape is fully given by /Rect (Square, Circle, FreeText, Text, Stamp).
 */
/**
 * The `/DA` default-appearance string.
 *
 * ⚠⚠ **`PDFString.of`, and the wrapper is the whole point.** A bare JS string in
 * one of these dicts becomes a pdf-lib **NAME**, so `/DA` was written as
 * `/1#200#200#20rg#20#2FHelv#2018#20Tf` — an escaped name where ISO 32000-1
 * §12.7.3.3 requires a text string. poppler refuses it outright ("Bad
 * appearance for annotation", 13 of them on page 1 of our re-write of a file
 * that is clean going in); pdf.js happens to be lenient and reads the name's
 * own text, which is exactly why our OWN round trip looked fine and nothing in
 * this repo noticed for as long as it did.
 *
 * ⚠ Every other string-valued key here already goes through `PDFString.of`
 * (`NM`, `T`, `Subj`, `Contents`, `DS`, `RC`). `/Type`, `/Subtype` and `/IT` are
 * NAMES and must stay bare — the difference is the PDF type, not the JS type.
 */
const da = (s: string) => pdfAscii(s);

function geometryEntries(m: Markup, mat: Matrix | null, pad: number): Record<string, unknown> {
  switch (m.type) {
    case "line": {
      const a = P(mat, m.x1, m.y1);
      const b = P(mat, m.x2, m.y2);
      return { L: [a.x, a.y, b.x, b.y], LE: ["None", "None"] };
    }
    case "arrow": {
      const a = P(mat, m.x1, m.y1);
      const b = P(mat, m.x2, m.y2);
      // Our arrowhead is at the SECOND point, so the ending goes on that end.
      return { L: [a.x, a.y, b.x, b.y], LE: ["None", LINE_END[m.arrowHead ?? "arrow"] ?? "ClosedArrow"] };
    }
    case "arc": {
      /**
       * The sweep, in the form Revu reads: two angles on the circle inscribed
       * in `/Rect` (inset by `/RD`), degrees counterclockwise from +x.
       *
       * ⚠ Re-fitted in USER space rather than converting canonical angles,
       * because `mat` can rotate and flip the page. Mapping the three points
       * first and fitting there means the angles describe the circle a reader
       * actually reconstructs from `/Rect`, whatever the page rotation.
       *
       * ⚠⚠ **`/Angle1` → `/Angle2` is always COUNTERCLOCKWISE, and our sweep is
       * signed.** A clockwise arc states the same curve by swapping its ends;
       * the shape is identical and only which endpoint is called "first"
       * changes, which nothing downstream reads.
       *
       * ⚠ Three collinear points are a chord, not an arc — there is no circle
       * to name, so no intent is claimed and it goes out as a plain `/Circle`
       * rather than as an arc whose angles would be invented.
       */
      const p1 = P(mat, m.x1, m.y1);
      const p2 = P(mat, m.x2, m.y2);
      const pm = P(mat, m.mx, m.my);
      const c = arcCircle({ ...m, x1: p1.x, y1: p1.y, x2: p2.x, y2: p2.y, mx: pm.x, my: pm.y });
      if (!c) return {};
      const deg = (t: number) => (((t * 180) / Math.PI) % 360 + 360) % 360;
      const from = c.sweep >= 0 ? c.start : c.start + c.sweep;
      const to = c.sweep >= 0 ? c.start + c.sweep : c.start;
      return { IT: "CircleArc", Angle1: deg(from), Angle2: deg(to) };
    }
    case "length": {
      const a = P(mat, m.x1, m.y1);
      const b = P(mat, m.x2, m.y2);
      return { L: [a.x, a.y, b.x, b.y], LE: ["None", "None"], IT: "LineDimension" };
    }
    case "lengthdim": {
      const a = P(mat, m.x1, m.y1);
      const b = P(mat, m.x2, m.y2);
      return { L: [a.x, a.y, b.x, b.y], LE: ["None", "None"], IT: "LineDimension" };
    }
    /**
     * §722: the FLATTENED chain, not the control vertices.
     *
     * ⚠⚠ The docstring at the top of this file is the reason: standard types
     * "get their real subtype, so a viewer understands them **even if it
     * ignores the AP**". A viewer that rebuilds a PolyLine from `/Vertices`
     * would then draw the straight-chord shape — the wrong picture, silently,
     * in a file we told it was a standard annotation.
     *
     * ⚠ Our OWN round trip loses nothing by this: `exportPdf` embeds the whole
     * scene as JSON (`amalgative-markups.json`) and `PdfJsRenderer` reads it
     * back, so the control vertices and their arc flags come home from there,
     * not from `/Vertices`. PDF has no per-vertex curvature to carry anyway.
     *
     * ⚠ `polyChain` is the identity for a poly with no arc vertex, so every
     * file this repo has written stays byte-identical.
     */
    case "polyline":
      return { Vertices: flat(mat, polyChain(m)) };
    case "polygon":
      return { Vertices: flat(mat, polyChain(m)) };
    case "polylength":
      return { Vertices: flat(mat, m.points), IT: "PolyLineDimension" };
    case "area":
      return { Vertices: flat(mat, m.points), IT: "PolygonDimension" };
    case "pen":
      // One stroke; our pen markup is a single path.
      return { InkList: [flat(mat, m.points)] };
    case "note":
      // /Open mirrors the note's expanded state; the icon is what a viewer draws
      // when it has no appearance to use.
      return { Name: "Comment", Open: !!m.expanded };
    case "flag": {
      // §A1 — the /DA a reader uses if it regenerates the caption. ⚠ It must be
      // the colour the BAKE draws, not a default: the importer's own note
      // records that Revu's /DA colours the caption WHITE to read on the banner,
      // and a caption in the wrong colour is invisible on its own tab.
      const tab = m.fillColor ?? m.strokeColor;
      const size = flagLabelSize(m.height);
      return {
        DA: da(`${rgbTriple(contrastText(tab)).join(" ")} rg /Helv ${size} Tf`),
      };
    }
    case "count": {
      // §A4 — Revu's own shape for a count. Ours is a POINT, so it is written as
      // the square its bounds already describe (COUNT_BOUND either side); the
      // importer reads a /PolygonCount back at the polygon's centre, which is
      // exactly the point it started from.
      const b = COUNT_BOUND;
      const square = [
        { x: m.x - b, y: m.y - b },
        { x: m.x + b, y: m.y - b },
        { x: m.x + b, y: m.y + b },
        { x: m.x - b, y: m.y + b },
      ];
      return { Vertices: flat(mat, square) };
    }
    case "text":
      return {
        DA: da(`${rgbTriple(m.textColor).join(" ")} rg /Helv ${m.fontSize} Tf`),
        Q: m.align === "center" ? 1 : m.align === "right" ? 2 : 0,
      };
    case "callout": {
      // A callout used to write no geometry at all, so it left here as a plain
      // FreeText: our own files re-opened correctly (the markup JSON rides
      // along), but in Revu or Acrobat the leader was picture-only and the
      // callout came back as a bare text box.
      const out: Record<string, unknown> = {
        IT: "FreeTextCallout",
        DA: da(`${rgbTriple(m.textColor).join(" ")} rg /Helv ${m.fontSize} Tf`),
        Q: m.align === "center" ? 1 : m.align === "right" ? 2 : 0,
      };
      // `/CL` runs tip → knee → box-attach (PDF 12.5.6.6); ours runs the other
      // way, and it takes 3 points or 2 — never the whole chain, so a
      // multi-bend leader contributes its ends and its last bend.
      const chain = calloutLeaderChain(m, 0);
      if (chain.length >= 2) {
        const tip = chain[chain.length - 1];
        out.CL = flat(
          mat,
          chain.length >= 3 ? [tip, chain[chain.length - 2], chain[0]] : [tip, chain[0]],
        );
      }
      /**
       * The ending drawn at the leader's TIP.
       *
       * ⚠⚠ **Read and never written.** `pdfAnnotImport.ts`'s `LEADER_END` turns
       * `/LE` into `leaderEnd` and defaults to `"none"` when the key is absent —
       * which it always was, because nothing here emitted it. So every callout
       * lost its arrowhead on a save/reopen: measured on `BB_test.pdf`,
       * `leaderEnd: "open"` came back `"none"`, and the leader went from an
       * arrow to a bare line in our own file as well as in Revu's view of it.
       *
       * ⚠ Its own note in `annotDicts.ts` says Revu's Cloud+ writes NO `/LE` at
       * all, meaning a plain line, and its ordinary Callout writes
       * `/OpenArrow` — so "absent means none" is right for READING, and exactly
       * why the writer has to be explicit rather than relying on the default.
       */
      if (m.leaderEnd) out.LE = PDFName.of(LINE_END[m.leaderEnd] ?? "None");
      // Revu's private frame-shape key, re-emitted with the name we read. A
      // shape we don't draw ourselves still goes home as what it was.
      if (m.frameShape) out.Shape = m.frameShape;
      return out;
    }
    default:
      void pad;
      return {};
  }
}

/** `/LE` line endings, shared with the XFDF writer's mapping. */
const LINE_END: Record<string, string> = {
  arrow: "ClosedArrow",
  open: "OpenArrow",
  dot: "Circle",
  bar: "Butt",
  none: "None",
};

/**
 * The page's existing annotations MINUS the ones `markups` represents.
 *
 * Rule R5, made deliberate: an annotation the page already carries is KEPT (we
 * must never destroy a third party's data) UNLESS one of the markups being
 * written represents it — same `/NM`, so it is the same annotation. Ours then
 * replaces it rather than joining it, which is what stops a reviewed sheet
 * gaining a duplicate of every markup on each save.
 *
 * ⚠ Shared with `removeReplacedAnnotations` rather than written twice: the
 * *keep* half of R5 is a judgement about someone else's data, and two copies of
 * it would drift into disagreeing about whose annotation may be destroyed.
 */
/**
 * ⚠⚠⚠ **THE SECOND LOCK ON A FILE-DESTROYING BUG, AND IT IS HERE BECAUSE HERE IS
 * WHERE THE DAMAGE WOULD HAPPEN.**
 *
 * A `model3d` markup is a PROXY for an annotation the FILE owns — its `id` is
 * that annotation's `/NM` (`engine/model3d/window.ts`). R5 says an existing
 * annotation whose `/NM` a markup claims is DROPPED, because we represent it
 * now. For a window that reasoning is inverted: we do not represent it, we point
 * at it. Left in, `keptAfterReplacing` would delete the real `/RichMedia` or
 * `/3D` annotation — asset name tree, model stream reference and all — and the
 * writer below, having no arm for `model3d`, would write nothing back.
 *
 * `exportAnnotatedPdf` already filters these out before either entry point is
 * reached. ⚠ This is deliberately a SECOND check rather than a comment trusting
 * the first: the cost of the upstream filter being removed or bypassed is a
 * silently destroyed model, and `window.export.test.ts` mutation-proves both
 * locks separately — one alone still saves the file, neither does not.
 */
const withoutModelWindows = (markups: Markup[]): Markup[] =>
  markups.some(isModel3DWindow) ? markups.filter((m) => !isModel3DWindow(m)) : markups;

function keptAfterReplacing(out: PDFDocument, page: PDFPage, markups: Markup[]): PDFRef[] {
  const replacing = new Set(markups.map((m) => m.id));
  const kept: PDFRef[] = [];
  for (const entry of page.node.Annots()?.asArray() ?? []) {
    if (!(entry instanceof PDFRef)) continue;
    const nm = annotName(out, entry);
    if (nm && replacing.has(nm)) continue;
    // A state reply belonging to a markup we're rewriting goes with it — see
    // `stateReplyParent`. Replies to annotations we are NOT replacing are a
    // third party's data and stay, per R5.
    const parent = stateReplyParent(out, entry);
    if (parent && replacing.has(parent)) continue;
    // …and a COMMENT reply belonging to a thread we are rewriting, for the same
    // reason: we represent it now, so leaving it would duplicate the thread.
    const owner = replyThreadOwner(out, entry);
    if (owner && replacing.has(owner)) continue;
    kept.push(entry);
  }
  return kept;
}

/**
 * Drop the source annotations that `markups` represents, WITHOUT writing any —
 * the FLATTEN case (`markupOutput: "content"`).
 *
 * ⚠⚠ **Why this exists as its own entry point.** Flatten bakes markups into the
 * page content stream and never calls `addMarkupAnnotations`, which was the only
 * code that pruned a replaced annotation. So a sheet whose markups were imported
 * from its own annotations came out of a flatten drawing every one of them
 * TWICE — once from the content, once from the annotation still sitting there.
 * Measured on `BB_test.pdf`: the title-block diamond read "A101 A101" and
 * three "#" bubbles read "# #". Every gate passed; only the sheet showed it.
 *
 * ⚠ The *keep* half of R5 is unchanged and load-bearing here: a Stamp or a
 * FileAttachment we cannot model is a third party's data and must survive the
 * bake untouched. Removing everything would fix the duplicate and destroy the
 * file — `passthrough.test.ts` pins both halves.
 *
 * Returns how many were removed.
 */
export function removeReplacedAnnotations(out: PDFDocument, page: PDFPage, markups: Markup[]): number {
  markups = withoutModelWindows(markups);
  if (!markups.length) return 0;
  const before = page.node.Annots()?.asArray().length ?? 0;
  if (!before) return 0;
  const kept = keptAfterReplacing(out, page, markups);
  page.node.set(PDFName.of("Annots"), out.context.obj(kept));
  return before - kept.length;
}

/**
 * Write `markups` onto `page` as PDF annotations, appending to any the page
 * already has. Returns how many were written.
 */
/**
 * **The appearance a REPLY draws with — our own comment bubble, 18×20.**
 *
 * ⚠⚠ **We wrote no `/AP` at all until 2026-08-20**, where Revu writes one on
 * every reply. Nothing was known to be broken — a `/Text` without an appearance
 * is the viewer's to synthesize from `/Name`, and `fixtures/BB_replies_ours.pdf`
 * is the evidence that Revu rendered ours and preserved them across its own save
 * — but `revuRoundTrip`'s *"everything we write carries an appearance stream"*
 * had never seen a reply, because it runs on `BB_test.pdf`, which has none.
 *
 * ⚠ **OUR artwork, not Revu's.** Revu draws an 899-byte yellow note glyph and
 * copying it out of their output was declined; this is a comment bubble in the
 * `#00a2ff` §543 already uses for the on-sheet reply badge, so the two reply
 * affordances read as the same feature. The owner chose this over both leaving
 * the gap and reproducing Bluebeam's icon.
 *
 * ⚠ **One XObject per document, referenced by every reply.** Revu repeats an
 * identical stream per annotation; sharing one object is the same appearance in
 * a fraction of the bytes, and a reply's `/Rect` is what places it.
 *
 * ⚠ The geometry matches Revu's: `BBox [0 0 18 20]`, no `/Matrix`, so the BBox
 * maps onto an 18×20 `/Rect` at the parent's anchor. A BBox and a Rect that
 * disagree scale the appearance onto the wrong rectangle.
 */
const REPLY_ICON = `q
0 0.635 1 rg
0.086 0.31 0.42 RG
0.8 w
1 j 1 J
4 6 m
6 6 l
5.5 1.5 l
10 6 l
14 6 l
15.657 6 17 7.343 17 9 c
17 16 l
17 17.657 15.657 19 14 19 c
4 19 l
2.343 19 1 17.657 1 16 c
1 9 l
1 7.343 2.343 6 4 6 c
h
B
1 1 1 rg
4.7 11.7 1.6 1.6 re
8.2 11.7 1.6 1.6 re
11.7 11.7 1.6 1.6 re
f
Q`;

/** Register {@link REPLY_ICON} once per output document. */
function replyIconRef(out: PDFDocument, memo: { ref?: PDFRef }): PDFRef {
  if (!memo.ref) {
    const stream = out.context.flateStream(REPLY_ICON, {
      Type: "XObject",
      Subtype: "Form",
      FormType: 1,
      BBox: [0, 0, 18, 20],
      Resources: out.context.obj({}),
    });
    memo.ref = out.context.register(stream);
  }
  return memo.ref;
}

export async function addMarkupAnnotations(
  out: PDFDocument,
  page: PDFPage,
  markups: Markup[],
  opts: AnnotOptions,
): Promise<number> {
  markups = withoutModelWindows(markups);
  if (!markups.length) return 0;
  const ctx = out.context;
  const kept = keptAfterReplacing(out, page, markups);
  const refs: PDFRef[] = kept;
  /** Members of each group, in write order — the first is the leader. */
  const written = new Map<string, { ref: PDFRef; dict: PDFDict }[]>();
  /** Markups carrying a review status, with the annotation they were written as. */
  const stateful: { m: Markup; ref: PDFRef }[] = [];
  /** Markups owning a comment thread — written after every parent has a ref. */
  const threaded: { m: Markup; ref: PDFRef; dict: PDFDict }[] = [];
  /**
   * One embedded XObject per distinct image, for the `/Image` key.
   *
   * ⚠ Keyed on the data URL, so the same picture placed twice is embedded once —
   * a sheet with a detail photo repeated down a column would otherwise carry it
   * once per markup.
   */
  const imageRefs = new Map<string, PDFRef | null>();

  for (const m of markups) {
    const pad = padFor(m);
    // ⚠⚠ SKIP a markup this build cannot MEASURE, before anything reads its
    // bounds. `markupBounds` returns nothing for a type it does not know, and
    // three separate places then read `.minX` off it — so a markup type added to
    // the model without updating `markupBounds` did not lose its shape, it made
    // SAVING THROW. Same silent-whitelist family as `markupPatch` / `TIER_A`,
    // with a louder symptom. Skipped here means the annotation is not written;
    // rule R5 still keeps whatever the source file had.
    const bounds = markupBounds(m);
    if (!bounds || !Number.isFinite(bounds.minX) || !Number.isFinite(bounds.minY) ||
        !Number.isFinite(bounds.maxX) || !Number.isFinite(bounds.maxY)) {
      opts.onDegrade?.(m, "unmeasurable");
      continue;
    }
    const ap = await buildAppearance(out, m, pad, opts.fonts);
    // ⚠ Reported HERE rather than inside `buildAppearance`, which returns null
    // from three separate places (no bounds, the draw threw, the draw emitted
    // nothing). One check at the single place that consumes the result cannot
    // fall out of step with them the way three call-site reports would.
    if (!ap) opts.onDegrade?.(m, "no-appearance");
    const b = bounds;
    // ⚠⚠ **/Rect grows with the appearance, and BOTH come from the same
    // number.** `buildAppearance` sized its BBox around any text that escaped
    // the markup's bounds; a /Rect computed independently here would be a
    // different size and the viewer would SCALE the appearance onto it —
    // stretched glyphs, which is worse than the clipping this fixes. When there
    // is no appearance there is nothing to keep in step, and no escape either.
    const esc = ap?.escape ?? NO_OVERFLOW;
    // /Rect is USER space; the appearance BBox maps onto it.
    const mat = opts.matrix;
    const lo = { x: b.minX - pad - esc.left, y: b.minY - pad - esc.bottom };
    const hi = { x: b.maxX + pad + esc.right, y: b.maxY + pad + esc.top };
    const c0 = mat ? applyMatrix(mat, lo.x, lo.y) : lo;
    const c1 = mat ? applyMatrix(mat, hi.x, hi.y) : hi;
    const rect = [
      Math.min(c0.x, c1.x), Math.min(c0.y, c1.y),
      Math.max(c0.x, c1.x), Math.max(c0.y, c1.y),
    ];

    const dict: Record<string, unknown> = {
      Type: "Annot",
      Subtype: subtypeFor(m),
      Rect: rect,
      // ⚠ A text markup is DEFINED by its quads, not its /Rect — a reader with
      // no /QuadPoints has nothing to draw and may drop the annotation entirely.
      // ⚠ ALL FOUR subtypes, not just /Highlight: see `TEXT_QUAD_SUBTYPES`.
      // ⚠ The order is the spec's: upper-left, upper-RIGHT, lower-left,
      // lower-right. It is not a polygon winding, and writing it as one is the
      // classic way to get an inverted or bow-tied highlight in Acrobat.
      ...(TEXT_QUAD_SUBTYPES.has(subtypeFor(m))
        ? {
            QuadPoints: [
              rect[0], rect[3], rect[2], rect[3],
              rect[0], rect[1], rect[2], rect[1],
            ],
          }
        : {}),
      // R4: the same identity XFDF puts in `name`, so a markup that leaves and
      // comes back is recognised rather than duplicated.
      NM: pdfText(m.id),
      T: pdfText(m.author || ""),
      // ⚠ §5.3 — a markup with no user Subject exported /Subj () and lost its
      // tool identity in Revu's Markups List, which is every markup drawn here
      // and sent out. `interopSubject` falls back to our tool's Revu name; the
      // user's own value always wins. ⚠ Read that module before editing the
      // table — it is NOT the §3 census by frequency, and it says why.
      Subj: pdfText(interopSubject(m)),
      CreationDate: pdfAscii(formatPdfDate(m.createdAt)),
      M: pdfAscii(formatPdfDate(m.createdAt)),
      C: rgbTriple(m.strokeColor),
      /**
       * ⚠⚠ NOT `/CA`, and that is a change from Revu parity work.
       * `export/opacityRevu.test.ts` measured it: **Revu writes no annotation
       * `/CA` at all** — its opacity lives in the appearance stream's ExtGState,
       * with `/FillOpacity` as its own private key beside it.
       *
       * We wrote `/CA = strokeOpacity` AND baked the same alpha into the AP.
       * The standard applies `/CA` to the WHOLE annotation, so that is a double
       * claim: pdf.js was measured on real pixels not to composite both, but a
       * reader that does would draw a 0.5 stroke at 0.25.
       *
       * ⚠ The private key is what keeps our own round trip working. `/CA` was
       * doing that job — `annotDicts` reads it back, which is what made
       * `strokeOpacity` survive at all — so dropping it without a replacement
       * would re-open the defect that test found. A reader that does not know
       * `/AmedStrokeOpacity` ignores it, which is the whole point.
       */
      AmedStrokeOpacity: m.strokeOpacity,
      ...amedModelKeys(m),
      F: flagsFor(m),
      // /BS says what the border IS, independently of the appearance stream that
      // draws it. Writing /S /S for a dashed markup made a re-import read it as
      // solid — the dashes lived only in the /AP and were lost on the way back.
      BS: ctx.obj(borderStyle(m)),
    };
    // ⚠ `spec_interop.md` §5.1 — the SCALE, beside the intent. `pdfAnnots`
    // already writes `/IT /LineDimension` and friends; an intent with no
    // `/Measure` is the "reader confidently displays a wrong number" state the
    // XFDF path refuses to enter, so this retires an unbacked claim rather than
    // adding a new one.
    // ⚠ Resolved at the markup's CENTRE through the same region → page → set
    // cascade the on-screen label uses (`resolveCalibration`), so a viewport
    // detail at its own scale gets its own dictionary rather than the sheet's.
    // ⚠ Tracked, because whether the scale was actually written is what decides
    // if the INTENT may be written — see the retirement below `geometryEntries`.
    let measureBacked = false;
    if (opts.measure && wantsMeasureDict(m)) {
      const cal = resolveCalibration(opts.measure.calibration, m.page, {
        x: (b.minX + b.maxX) / 2,
        y: (b.minY + b.maxY) / 2,
      });
      const ref = opts.measure.dicts.refFor(cal);
      if (ref) {
        dict.Measure = ref;
        measureBacked = true;
      }
    }
    // ⚠ §5.2 — /DS carries the alignment, line height, vertical alignment and
    // margin that /DA cannot, so a Revu user who nudges a text box gets it
    // regenerated the way we drew it. /DS pairs with /RC (ISO 32000-1
    // §12.7.3.4), so both go together or neither does.
    if (TEXT_BEARING.has(m.type)) {
      const ds = defaultStyle(m);
      const rc = richContent(m);
      if (ds !== undefined && rc !== undefined) {
        dict.DS = pdfText(ds);
        dict.RC = pdfText(rc);
      }
    }
    if (m.fillColor) dict.IC = rgbTriple(m.fillColor);
    // A revision cloud is a BORDER EFFECT, not a dash pattern. Writing it means
    // Revu reads the shape back as a cloud instead of a plain polygon — and it's
    // how our own clouds survive a round trip through any conforming reader.
    if (m.lineStyle === "cloud") dict.BE = ctx.obj({ S: "C", I: 2 });
    /**
     * `/BM` — the STANDARD key, not an `/Amed*` one.
     *
     * ⚠⚠ Written as `/BM` because that is what Revu reads: a highlight we
     * import from Revu and save back must still be a multiply marker to Revu,
     * and a private key would make it opaque on the way out exactly as the
     * missing read made it opaque on the way in. ⚠ `PDFName`, not a string —
     * `ctx.obj()` turns a JS string into a NAME with escapes, which is the
     * defect that corrupted `labelColor` into `#23ff8800` (HANDOFF).
     */
    if (m.blend === "multiply") dict.BM = PDFName.of("Multiply");
    // Revu's own keys for a count: what the marker looks like, and that the
    // shape IS a count rather than a polygon. Without /IT a re-import reads it
    // back as anonymous geometry and the takeoff is gone.
    if (m.type === "count") {
      dict.IT = PDFName.of("PolygonCount");
      if (m.countStyle) dict.CountStyle = PDFName.of(COUNT_STYLE_OUT[m.countStyle] ?? "Dot");
    }
    /**
     * A Diameter / Radius / Angle is an ORDINARY shape that means a
     * measurement, and `/IT` is the whole of how it says so.
     *
     * ⚠⚠ **We read this intent and never wrote it back.**
     * `INTERPRETED_BY_INTENT` in `pdfAnnotImport.ts` turns `/CircleDimension`,
     * `/PolygonRadius`, `/PolyLineRadius` and `/PolyLineAngle` into
     * `measureAs`, and nothing in the writer produced them — so a save/reopen
     * of `BB_test.pdf` demoted a diameter, an angle and two radii to
     * plain shapes. **That is a takeoff losing its quantity**, the same class of
     * defect as the `/NumCounts` tally loss, and it was invisible because the
     * shape still draws identically.
     *
     * ⚠ Written as the STANDARD intent rather than a private `/Amed` key, so
     * Revu and Acrobat recover the measurement too — the same reasoning as §A4
     * for Count. The map is the exact inverse of the importer's; the round-trip
     * test asserts they stay inverse.
     */
    const intentOut = INTENT_BY_MEASURE_AS[`${m.type}:${m.measureAs ?? ""}`];
    if (intentOut) dict.IT = PDFName.of(intentOut);
    // Revu's own key for the fill's opacity, so a translucent shape stays
    // translucent rather than snapping back to a default.
    /**
     * ⚠⚠ **Gated on `fillColor` this lost the opacity of every markup that has
     * one without one.** A Revu FreeText, callout, flag, area and polygon all
     * carry a `/FillOpacity` with no `/IC`: the colour comes from elsewhere (a
     * label background, a measurement's own fill) but the OPACITY is authored.
     * With no `/FillOpacity` written, re-import falls back to
     * `a.fillOpacity ?? 0.2` and every one of them snaps to 20%.
     *
     * ⚠ Measured across a save/reopen of `BB_test.pdf`: 0.4 → 0.2 on a
     * polygon, a callout and a text box, 0.6 → 0.2 on a flag, and **1 → 0.2 on
     * an area takeoff** — a fully opaque fill turned translucent. Revu writes
     * the key on exactly these annotations; withholding it was ours alone.
     */
    if (m.fillOpacity != null) dict.FillOpacity = m.fillOpacity;
    // Geometry entries. A /PolyLine with no /Vertices (or /Ink with no
    // /InkList, /Line with no /L) is an incomplete annotation: viewers can't
    // reason about its shape, and nothing can read it back. The appearance
    // stream alone is not enough — it only says what to draw, not what it IS.
    Object.assign(dict, geometryEntries(m, mat, pad));
    /**
     * ⚠⚠ **`spec_interop.md` §5.1 — an intent we cannot back with a scale is
     * retired to a private key rather than written.** The section is explicit
     * that this is the worse of the two failures: *"an intent WITHOUT a scale is
     * worse than neither: the reader recognises a dimension and confidently
     * displays a value computed in default units, i.e. a wrong number on a
     * takeoff."* `measureDict.ts` closed the calibrated half by writing
     * `/Measure`; this closes the uncalibrated half, where there is no scale to
     * write and so no honest way to claim a dimension.
     *
     * A reader that does not know `/AmedIntent` sees a plain `/Line`,
     * `/PolyLine` or `/Polygon` — geometry with no quantity attached, which is
     * exactly what an uncalibrated markup IS. Our own importer reads the private
     * key back, so the markup reopens as the measurement the user drew.
     *
     * ⚠⚠ **THIS MUST STAY BELOW `Object.assign(dict, geometryEntries(...))`.**
     * That call is itself an `/IT` writer — `geometryEntries` returns
     * `IT: "LineDimension"` / `"PolyLineDimension"` / `"PolygonDimension"` on
     * the shape object for length, lengthdim, polylength and area. An earlier
     * attempt guarded the `INTENT_BY_MEASURE_AS` line ABOVE this point and the
     * assign put the intent straight back: the code read correctly and the test
     * failed. `/IT` has five writers here, and this is the one place downstream
     * of all of them.
     *
     * ⚠ **TWO MEASUREMENTS ARE EXEMPT, and `quantityNeedsScale` is where the
     * reason lives**: a COUNT and an ANGLE. Neither has a value that depends on
     * a scale, so neither asserts anything it cannot back — Revu writes
     * `/IT /PolygonCount` in uncalibrated files too, and `measurement.ts` says
     * of an angle that *"it is a ratio of lengths, so it needs no
     * calibration"*. `revuAnnotDiff` catches the over-broad version that
     * retires a count as well.
     *
     * ⚠ A **diameter** and a **radius** ARE in scope, and were missed for
     * longer: they are `ellipse` / `polygon` / `polyline` carrying `measureAs`,
     * so a check on `MEASURED_TYPES` alone never reached them — and because the
     * `/Measure` writer was gated the same way, they asserted a dimension with
     * no scale behind it at EVERY calibration, not only an uncalibrated one.
     */
    if (quantityNeedsScale(m) && !measureBacked && dict.IT) {
      dict.AmedIntent = dict.IT;
      delete dict.IT;
    }
    // Tell a reader exactly how far /Rect is inflated past the shape, so the
    // geometry can be recovered without relying on the border-width convention.
    /**
     * Revu's own tool intents for a CLOUD and an ARROW.
     *
     * ⚠⚠ **`/IT /PolygonCloud` covers FOUR Revu tools** — Cloud, Cloud+, the
     * Revision Callout and the Architect stamp all arrive carrying it, and all
     * four went back with none, so Revu saw a plain `/Polygon` where its own
     * tool had been. §8 Gate 1 allowlisted that as five dropped intents.
     *
     * ⚠ **Both are BACKED, which is the §5.1 test.** The cloud intent names the
     * `/BE /S /C` border effect written just above, and the arrow intent names
     * the `/LE` endings `geometryEntries` writes — neither claims something the
     * file does not carry. That is the difference between this and the
     * measurement intent §5.1 had to retire.
     *
     * ⚠⚠ **A MEASUREMENT INTENT WINS.** An annotation has one `/IT`, and a
     * cloud-styled AREA already carries `/PolygonDimension` from
     * `geometryEntries`. Losing the takeoff's identity to record a border style
     * would trade a quantity for a decoration; the guard is `!dict.IT`, and it
     * is why this sits AFTER the assign rather than before it.
     */
    if (!dict.IT && m.lineStyle === "cloud") dict.IT = PDFName.of("PolygonCloud");
    if (!dict.IT && m.type === "arrow") dict.IT = PDFName.of("LineArrow");
    // ⚠ `arc` is here because its /Rect is the whole circle's box (see
    // `arcCircleEscape`), inflated by `pad` exactly like the other three — so
    // the same /RD is what recovers the circle the angles are measured on.
    // ⚠ `image` is a /Square now, and its box is recovered the same way.
    if (m.type === "rectangle" || m.type === "ellipse" || m.type === "highlight" || m.type === "arc" || m.type === "image")
      dict.RD = [pad, pad, pad, pad];
    /**
     * The picture itself, as Revu writes it: an image XObject on a private
     * `/Image` key, with `/IT /SquareImage` saying the `/Square` is one.
     *
     * ⚠⚠ **Written AFTER `geometryEntries`, like the §5.1 retirement**, because
     * that call is an `/IT` writer and anything set before it can be replaced.
     * It returns nothing for an image today; relying on that is how the arc bug
     * happened.
     *
     * ⚠ The intent is claimed ONLY when the bitmap actually embeds. An
     * `/IT /SquareImage` with no `/Image` behind it is the same shape of lie as
     * §5.1's unbacked measurement intent — a reader would recognise an image and
     * find no picture. A corrupt or unsupported `src` therefore goes out as a
     * plain `/Square`, which is what it looks like.
     */
    if (m.type === "image" && typeof m.src === "string") {
      let ref = imageRefs.get(m.src);
      if (ref === undefined) {
        ref = null;
        try {
          const comma = m.src.indexOf(",");
          const mime = /data:(.*?)[;,]/.exec(m.src.slice(0, comma))?.[1] ?? "image/png";
          const bin = atob(m.src.slice(comma + 1));
          const bytes = new Uint8Array(bin.length);
          for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
          const embedded = mime.includes("png") ? await out.embedPng(bytes) : await out.embedJpg(bytes);
          ref = embedded.ref;
        } catch {
          // Unsupported or corrupt bitmap — no intent is claimed below.
        }
        imageRefs.set(m.src, ref);
      }
      if (ref) {
        dict.IT = PDFName.of("SquareImage");
        dict.Image = ref;
      }
    }
    /**
     * A FreeText whose `/Rect` was grown around overflowing text says so.
     *
     * ⚠⚠ **Without this the box grows a little more on every save.** Our own
     * importer recovers a text markup's box as `/Rect` inset by `/RD` (or by
     * half the border width when `/RD` is absent), so an inflated `/Rect` with
     * no `/RD` re-imports as a BIGGER text box — which then holds the text, so
     * the next save inflates it again from a new baseline. `/RD` is what makes
     * the inflation a presentation detail rather than a model change.
     *
     * ⚠ **The order is `[left, bottom, right, top]` — insets from `/Rect`'s
     * x0, y0, x1, y1 — and that is MEASURED, not assumed.** ISO's prose names
     * them "left, top, right, bottom", which reads as the opposite. Revu's own
     * `BB_test.pdf` settles it: its overflowing FreeText carries
     * `Rect [35.06 581.82 172.06 666.92]`, `RD [5.5 5.5 5.5 59.598]`, and its
     * appearance stream draws the glyphs at `Tm … 594.00` — inside
     * `y ∈ [587.32, 607.32]`, the box the array gives under THIS reading and
     * not under the other. `pdfAnnotImport.ts` already reads it this way, and
     * the callout branch below already writes it this way.
     */
    /**
     * ⚠⚠ **`!fits(esc)` was the bug, and it was measured on Revu's own file.**
     * The comment above is exactly right about why `/RD` matters — and the
     * guard meant it was written ONLY when text overflowed. `/Rect` is padded
     * by `padFor(m)` unconditionally, and `padFor` has a FLOOR of 0.5, so a
     * FreeText with `/BS /W 0` — which is what Revu writes for a plain text box,
     * 21 of the 23 in `BB_test.pdf` — got a `/Rect` inflated by 0.5 per side and
     * nothing recording it. The importer then insets by half the border width,
     * which is 0, and the box comes back 1pt wider and 1pt taller, 0.5pt left
     * and down.
     *
     * ⚠ **It compounds without bound.** Five save/reopen cycles of the real
     * fixture: 36 → 37 → 38 → 39 → 40 pt wide, and the same again for height,
     * every generation, forever. It is not a rounding artefact and it does not
     * settle. `revuFixtureDrift.test.ts` runs those generations and fails on any
     * field that moves twice.
     *
     * So: write it ALWAYS. The pad is ours, therefore recording it is ours too,
     * and `[0.5, 0.5, 0.5, 0.5]` is a true statement about what we drew — which
     * also tells a foreign reader where the text box really is.
     */
    if (m.type === "text" || m.type === "flag")
      dict.RD = [pad + esc.left, pad + esc.bottom, pad + esc.right, pad + esc.top];
    // A callout's /Rect has to enclose its leader and its frame, so /RD is the
    // ONLY thing that says where the text box inside them is. Without it a
    // reader takes the whole callout area as the text box — several times its
    // real size — and any frame proportioned against that box comes out wrong.
    if (m.type === "callout") {
      const t0 = mat ? applyMatrix(mat, m.x, m.y) : { x: m.x, y: m.y };
      const t1 = mat
        ? applyMatrix(mat, m.x + m.width, m.y + m.height)
        : { x: m.x + m.width, y: m.y + m.height };
      dict.RD = [
        Math.min(t0.x, t1.x) - rect[0],
        Math.min(t0.y, t1.y) - rect[1],
        rect[2] - Math.max(t0.x, t1.x),
        rect[3] - Math.max(t0.y, t1.y),
      ];
    }
    if (m.comments) dict.Contents = pdfText(m.comments);
    else if ("content" in m && typeof m.content === "string") dict.Contents = pdfText(m.content);
    if (ap) dict.AP = ctx.obj({ N: ap.ref });

    // Keep the built PDFDict, not the plain object: ctx.obj() snapshots it, so a
    // later mutation of `dict` would be silently dropped.
    const built = ctx.obj(dict as Parameters<typeof ctx.obj>[0] & object) as unknown as PDFDict;
    const ref = ctx.register(built);
    refs.push(ref);
    /**
     * ⚠⚠ **A STATUS ALREADY CARRIED BY A REPLY MUST NOT BE WRITTEN TWICE.**
     * Since replies and states are one list (owner's call, `docs/REPLIES.md`),
     * an imported markup arrives with its state AS a reply — and `m.status` is
     * the derived view of it. Pushing here as well would write a second
     * `/StateModel` annotation on every save, which is the duplicate-on-save
     * defect this session already fixed once, in a different costume.
     */
    if (m.status && !m.replies?.some((r) => r.status === m.status)) stateful.push({ m, ref });
    if (m.replies?.length) threaded.push({ m, ref, dict: built });
    if (m.groupId) {
      const g = written.get(m.groupId);
      if (g) g.push({ ref, dict: built });
      else written.set(m.groupId, [{ ref, dict: built }]);
    }
  }

  /**
   * Write each review status as a `/Text` REPLY (PDF 32000-1 §12.5.6.4).
   *
   * ⚠ A review state is not a key on the annotation it describes. The spec puts
   * it on a separate Text annotation whose `/IRT` points at the parent, carrying
   * `/StateModel (Review)` and `/State`. So a status we only kept in our own
   * payload was invisible to Revu and Acrobat — the markup arrived with no
   * status at all, and a review cycle lost exactly the field it exists for.
   *
   * ⚠ **Hidden (`/F 2`), deliberately.** A `/Text` annotation with no appearance
   * is painted as a sticky-note icon by most viewers, so without this every
   * reviewed markup grows a note pinned over the drawing. The flag does not stop
   * a reader from seeing the state: it is dictionary data, and comment panes read
   * it regardless.
   *
   * ✅ ~~⚠ Whether Revu's Markups List shows a status written this way is an
   * OWNER CHECK — it can't be confirmed without Revu.~~ **CONFIRMED 2026-08-20.**
   * A file carrying exactly this — `/Text`, `/F 2`, `/RT /R`, `/StateModel
   * (Review)`, `/State (Accepted)` — was opened in Revu 20 on the reference VM,
   * and its Markups List shows **"Accepted set by Amalgative"** in the Status
   * column. ⚠ `/F 2` does not hide it from the list, which was the half most
   * likely to be wrong. `fixtures/BB_replies_ours.pdf`,
   * `import/replyThread.test.ts`.
   */
  /**
   * Write each markup's thread — one `/Text` per reply, `/IRT` at what it
   * answers (the markup, or another REPLY).
   *
   * ⚠⚠ **The shape is MEASURED, not chosen.** `fixtures/BB_replies.pdf`: Revu
   * writes `/Text` + `/IRT` with **no `/RT` at all**, relying on §12.5.6.4's
   * `/R` default, and `/F 28` (Print + NoZoom + NoRotate) rather than hidden.
   * ⚠ And it was validated the other way before this was written: a file in this
   * exact shape opened in Revu 20 showed the thread NESTED in its Markups List,
   * and Revu preserved every annotation on save (`fixtures/BB_replies_ours.pdf`,
   * `docs/REPLIES.md` §3).
   *
   * ⚠ A reply carrying a `status` gets the state keys instead of `/Contents`,
   * and `/F 2` — which is what a review state has always been written as, and
   * which Revu shows as *"Accepted set by …"* in its Status column. Measured.
   *
   * ⚠⚠ **Two passes, because `/IRT` may point at a REPLY.** A nested reply
   * needs the ref of the one it answers, which does not exist until that one is
   * registered — so every reply is registered first with `/IRT` at the markup,
   * then re-pointed. Writing them in file order and hoping the parent came first
   * would work on our own output and break on anyone else's.
   */
  // ⚠ One shared icon per SAVE, created on first use so a document with no
  // replies gains no object at all.
  const iconMemo: { ref?: PDFRef } = {};
  for (const { m, ref, dict: parent } of threaded) {
    /**
     * ⚠⚠ **ANCHORED ON THE PARENT ANNOTATION'S `/Rect`, NOT ON ITS GEOMETRY.**
     * Revu puts a reply's 18×20 icon at the min corner of the markup's `/Rect`:
     * its `/Square` is `[45.46 523.98 …]` and all three replies are
     * `[45.46 523.98 63.46 543.98]`, exactly.
     *
     * ⚠ This was `markupBounds(m)`, which is the geometry INSIDE the stroke, so
     * every reply icon sat **0.5 pt** up and right of where Revu puts it — half
     * a line width, measured on the round trip and found by rasterising it, not
     * by any assertion. Sub-pixel at 100%, and exactly the "one anchor computed
     * two ways" family that has paid out repeatedly here.
     */
    const pr = parent.lookup(PDFName.of("Rect"));
    const at =
      pr instanceof PDFArray && pr.size() >= 2
        ? {
            x: (pr.lookup(0) as unknown as { asNumber(): number }).asNumber(),
            y: (pr.lookup(1) as unknown as { asNumber(): number }).asNumber(),
          }
        : (() => {
            // ⚠ A parent with no readable /Rect keeps the old behaviour rather
            // than losing the icon — degrade, never drop.
            const b = markupBounds(m);
            return P(opts.matrix, b.minX, b.minY);
          })();
    const refOf = new Map<string, PDFRef>();
    const dicts = new Map<string, PDFDict>();
    for (const r of m.replies ?? []) {
      const dict = ctx.obj({
        Type: "Annot",
        Subtype: "Text",
        // An 18×20 icon box at the parent's anchor — Revu's own geometry.
        Rect: [at.x, at.y, at.x + 18, at.y + 20],
        // ⚠ NO `/RT`: Revu writes none, and §12.5.6.4's default is `/R`.
        F: r.status ? 2 : 28,
        IRT: ref,
        T: pdfText(r.author || m.author || "Amalgative"),
        Contents: pdfText(r.status ? "" : r.text),
        NM: pdfText(r.id),
        /**
         * ⚠⚠ **Both dates, and they may DIFFER.** This wrote neither, while
         * `annotDicts` read `/CreationDate`: a Revu thread imported with real
         * timestamps and came back from our own save with `createdAt: 0`, which
         * the Markups List renders as an EMPTY Date column. Every reply in every
         * file we saved lost its date, with the whole suite green — found by
         * driving `fixtures/BB_replies.pdf` through import → export → import,
         * not by reading.
         *
         * ⚠ Measured against Revu, which writes both on every reply and lets
         * them differ. ⚠⚠ That difference is NOT evidence of an edit — on every
         * Revu reply it is the seconds spent typing; see `Reply.modifiedAt`.
         * These are written for fidelity, and nothing reads them as a claim.
         *
         * ⚠ Omitted entirely when the date is unknown (`0`) — a file that told
         * us nothing must not come back stamped 1970.
         */
        ...(r.createdAt ? { CreationDate: pdfAscii(formatPdfDate(r.createdAt)) } : {}),
        ...(r.modifiedAt || r.createdAt
          ? { M: pdfAscii(formatPdfDate(r.modifiedAt || r.createdAt)) }
          : {}),
        ...(r.status
          ? { RT: PDFName.of("R"), StateModel: pdfText("Review"), State: pdfText(r.status) }
          : {
              Name: PDFName.of("Comment"),
              /**
               * ⚠ A review STATE gets none, deliberately: it is written `/F 2`
               * — hidden — precisely so a reviewed markup does not grow a note
               * pinned over the drawing, and an appearance on an annotation
               * nothing draws is bytes that can only mislead a reader who
               * ignores the flag.
               */
              AP: out.context.obj({ N: replyIconRef(out, iconMemo) }),
            }),
      }) as PDFDict;
      const rr = ctx.register(dict);
      refOf.set(r.id, rr);
      dicts.set(r.id, dict);
      refs.push(rr);
    }
    // Second pass: re-point the nested ones at the reply they answer.
    for (const r of m.replies ?? []) {
      if (!r.inReplyTo) continue;
      const parent = refOf.get(r.inReplyTo);
      if (parent) dicts.get(r.id)?.set(PDFName.of("IRT"), parent);
    }
  }

  for (const { m, ref } of stateful) {
    const b = markupBounds(m);
    const at = P(opts.matrix, b.minX, b.minY);
    refs.push(
      ctx.register(
        ctx.obj({
          Type: "Annot",
          Subtype: "Text",
          // Degenerate rect at the parent's anchor: the reply is metadata and
          // occupies no area of its own.
          Rect: [at.x, at.y, at.x, at.y],
          F: 2,
          IRT: ref,
          RT: PDFName.of("R"),
          StateModel: pdfText("Review"),
          State: pdfText(m.status as string),
          T: pdfText(m.author || "Amalgative"),
          Contents: pdfText(""),
        }),
      ),
    );
  }

  /**
   * Write grouping back the way Revu expresses it: `/RT /Group` on each member
   * with `/IRT` pointing at the group's leader (the first member written).
   *
   * Without this a grouped stamp survives one session and explodes on the next
   * open — the group would live only in our sidecar, and any other viewer, ours
   * included after a reload, would see loose shapes.
   *
   * A group of one is not written: `/IRT` pointing at yourself is meaningless,
   * and some readers treat it as a malformed reply thread.
   */
  for (const members of written.values()) {
    if (members.length < 2) continue;
    const leader = members[0].ref;
    for (const m of members.slice(1)) {
      m.dict.set(PDFName.of("RT"), PDFName.of("Group"));
      m.dict.set(PDFName.of("IRT"), leader);
    }
  }

  page.node.set(PDFName.of("Annots"), ctx.obj(refs));
  return markups.length;
}
