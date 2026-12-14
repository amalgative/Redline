import { arcCircleEscape } from "./geometry";
import { drawMarkup } from "../pdf/drawMarkup";
import { dropControls, embedTextFonts, type TextFonts } from "../pdf/fonts";
import { PDFDocument, PDFName, PDFRef, type PDFImage, type PDFPage } from "pdf-lib";
import { markupBounds, type Markup } from "../../scene/markup";
import { translateMarkup } from "../../scene/transform";
import { MeasureDicts } from "../measureDict";
import { inkOverflowPast, layoutTextBlock, NO_OVERFLOW, type TextInkOverflow, type TextLayoutBox } from "../textLayout";
import { type DocCalibration } from "../../measure/calibration";
import type { ExportFonts } from "../../fonts/prepareFace";
import { type Matrix } from "../pageTransform";
import { customHatchOf, shiftPatternOrigin } from "../../palettes/hatchSets";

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

export async function buildAppearance(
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
