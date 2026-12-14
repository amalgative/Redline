import { PDFName, type PDFHexString, type PDFString, StandardFontEmbedder, StandardFonts } from "pdf-lib";
import { arcCircle, calloutLeaderChain, polyChain, flagLabelSize, flagLabelOutsideReach, FLAG_LABEL_GAP, COUNT_BOUND, COUNT_MARKER_RADIUS, type Markup } from "../../scene/markup";
import { arrowHeadLength, dimTickHalfLength } from "../../scene/arrowHead";
import { cloudRadius } from "../../render/cloud";
import { effectiveDash } from "../../render/dash";
import { contrastText } from "../../render/smartInvert";
import { NO_OVERFLOW, type TextInkOverflow } from "../textLayout";
import { applyMatrix, type Matrix } from "../pageTransform";
import { pdfAscii, pdfText } from "../../pdfText";
import { winAnsiSafe } from "../winAnsi";
import { normalizePattern } from "../../palettes/hatchSets";
import { normalizeStyle } from "../../palettes/lineStyleSets";
import { styleReach } from "../../palettes/lineStylePath";

export const rgbTriple = (hex: string): number[] => {
  const h = hex.replace("#", "");
  const s = h.length === 3 ? h.replace(/./g, (c) => c + c) : h;
  return [0, 2, 4].map((i) => {
    const v = parseInt(s.slice(i, i + 2), 16) / 255;
    return Number.isNaN(v) ? 0 : v;
  });
};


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
export function arcCircleEscape(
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
export function amedModelKeys(m: Markup): Record<string, number | boolean | string | PDFString | PDFHexString> {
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

export function borderStyle(m: Markup): { W: number; S: string; D?: number[] } {
  const W = drawnBorderWidth(m);
  // ⚠ The dash still rides along when there IS a border. `/S /S` for a dashed
  // markup made a re-import read it as solid, because the dashes live only in
  // the `/AP`; that finding is untouched by describing the WIDTH honestly.
  const d = W > 0 ? dashArrayFor(m) : undefined;
  return d ? { W, S: "D", D: d } : { W, S: "S" };
}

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

export const P = (mat: Matrix | null, x: number, y: number) =>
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

export function geometryEntries(m: Markup, mat: Matrix | null, pad: number): Record<string, unknown> {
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
