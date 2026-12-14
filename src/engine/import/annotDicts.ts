import { PDFBool, PDFDict, PDFDocument, PDFName, PDFRef } from "pdf-lib";
import { readPdfText } from "../pdfText";
import { type CustomHatchPattern } from "../palettes/hatchSets";
import { type CustomLineStyle } from "../palettes/lineStyleSets";
import {
  decodeAmedComposites,
  readAnnotImageSrc,
  readBorderWidth,
  readFrameBounds,
  readMeasureScale,
  readNumberArray,
  resolveReplyThreads,
  type LookupDict,
  type RawReplyEntry,
} from "./annotDictHelpers.ts";

/**
 * The annotation-dictionary keys pdf.js doesn't surface.
 *
 * pdf.js parses annotations for DISPLAY, so it gives geometry, colour and flags
 * but drops `/NM` (stable identity) and `/Subj` (Subject) entirely — its `id` is
 * the PDF object reference, not `/NM`. Without those, importing a PDF's
 * annotations loses identity (so our own files would re-import their markups as
 * duplicates) and loses Subject (so takeoff grouping doesn't survive a round
 * trip). This reads them straight from the dictionaries with pdf-lib.
 *
 * The join back to pdf.js is by **object reference**, not array position:
 * pdf.js reports `id` as `"<num>R"` (plus the generation when non-zero), which
 * is exactly what {@link refKey} builds from a pdf-lib ref. Matching by index
 * would be wrong the moment either side filters an entry (popups, malformed
 * annots) — a silent off-by-one that would attach one markup's identity to
 * another's geometry.
 */

/**
 * Our own model fields, carried in a saved PDF as private `/Amed*` keys.
 *
 * ⚠⚠ **These lists ARE the decoder** — the loops below iterate them — and the
 * type of `AnnotDictInfo` is derived from them. Before this they were three
 * literal arrays inside the decode with no type at all: the record gained
 * eighteen fields the interface never declared, so no checker anywhere could
 * compare it against the hand-written merge in `App.tsx` that was quietly
 * dropping them. A property nothing declares is a property nothing can miss.
 */
export const AMED_NUM = [
  "depth", "riseDrop", "dashScale", "labelSize", "labelBgOpacity", "labelDx", "labelDy",
  /* §"Hatch / fill patterns" — the cell multiplier. The pattern NAME is a
     string and belongs to the string list, not here. */
  "hatchScale",
  /**
   * A shaped callout's frame inset, as four fractions of its text box.
   *
   * ⚠⚠ Recorded rather than re-derived because the import RECOVERS it from
   * the appearance stream (`closedSubpathBounds`), and our appearance is not
   * Revu's — so a save/reopen recomputed different fractions from our own
   * drawing, and kept recomputing: measured on `BB_test.pdf`, one triangle
   * callout's left inset went 0.62 → 6.61 → 7.44 over four cycles while its
   * right and top collapsed to 0. The AP recovery stays as the path for
   * FOREIGN callouts, which have no `/Amed*` keys; this simply stops us
   * re-deriving what we already knew.
   */
  "frameInsetLeft", "frameInsetBottom", "frameInsetRight", "frameInsetTop",
  /**
   * A DIMENSION's stand-off — how far its dimension line sits from the two
   * points it measures.
   *
   * ⚠⚠ **It is also how a re-import knows a `lengthdim` from a `length`.** Our
   * exporter writes `/IT /LineDimension` for BOTH, and Revu does the same for
   * its Dimension and its Length Measurement, so the standard keys cannot tell
   * them apart on a file of ours. `offset` exists only on a dimension, which
   * makes its presence the discriminator — and carrying it fixes a second loss
   * in the same stroke: `xfdf.ts` has preserved these three since dimensions
   * started importing, and the PDF path preserved none of them.
   */
  "offset",
  /** §966's slope MAGNITUDE — reassembled with `slopeUnit` into `slope`. */
  "slopeValue",
  /**
   * The stroke width a markup had while its OUTLINE WAS OFF — `/BS /W` says 0 then, so
   * the number is nowhere else in the file. For a callout it is the width its leader is
   * drawn at. ⚠ Read ONLY where the outline really is off (`widthBehindNoStroke` in
   * `pdfAnnotImport.ts`); it never reaches the model under this name.
   */
  "hiddenStrokeWidth",
] as const;
export const AMED_STR = [
  /* §"Hatch / fill patterns" — the pattern NAME. ⚠ It goes here and its
     multiplier goes in AMED_NUM; splitting them across the two lists is
     what the read-back needs, and putting both in one made `hatchScale`
     survive a save while `hatch` silently did not. */
  "hatch",
  "tickStyle", "dimEnd", "labelColor", "labelPos", "labelComment", "labelCommentPos",
  /** A manual dimension's authored label — see `manual`. */
  "manualText",
  /** §966's slope UNIT — reassembled with `slopeValue` into `slope`. */
  "slopeUnit",
  /** A callout's leader colour, when it is not the outline's. Applied by the callout
   *  branch of the importer only — no other type has a leader. */
  "leaderColor",
  /**
   * ⚠ The two COMPOSITE fields, arriving as JSON strings and decoded below.
   * They are listed here because the wire type is a string; the model type is
   * not, which is exactly why the decode cannot be skipped.
   */
  "custom", "endAttach",
  /** §796 — a custom hatch's SNAPSHOT, as JSON; decoded through `normalizePattern` below. */
  "customHatch",
  /** §725 — a custom line style's SNAPSHOT, as JSON; decoded through `normalizeStyle` below. */
  "customLine"] as const;
export const AMED_BOOL = ["checked", "labelRotate", "labelGap", "showSegmentLabels", "showTotalLabel",
  /** §978 Show Centroid — defaults OFF, so `true` is what must survive. */
  "showCentroid",
  /** The dimension's label is AUTHORED, not computed from a calibration. Losing
   *  it makes the label recompute against a scale the document may not have,
   *  silently changing what it reads. */
  "manual"] as const;

/**
 * Keys whose WIRE type is not their MODEL type.
 *
 * ⚠⚠ **Without this the exported type would lie.** `slopeValue`/`slopeUnit`,
 * `custom` and `endAttach` all ride as scalars because that is what a PDF
 * dictionary holds, and all four are transformed above before anyone sees
 * them — two reassembled into `slope`, two `JSON.parse`d. Mapping them
 * straight from `AMED_NUM`/`AMED_STR` would tell every consumer that
 * `custom` is a string and that `slopeUnit` exists on the result, neither of
 * which is true by the time this function returns.
 */
type WireOnly = "slopeValue" | "slopeUnit" | "custom" | "endAttach" | "customHatch" | "customLine";

type AmedFields =
  & { [K in Exclude<(typeof AMED_NUM)[number], WireOnly>]?: number }
  & { [K in Exclude<(typeof AMED_STR)[number], WireOnly>]?: string }
  & { [K in (typeof AMED_BOOL)[number]]?: boolean }
  /** Decoded from the wire keys above, in their MODEL shapes. */
  & { slope?: { unit: string; value: number } }
  & { custom?: Record<string, string> }
  & { endAttach?: (string | null)[] }
  & { customHatch?: CustomHatchPattern }
  & { customLine?: CustomLineStyle }
  /** ⚠ Three states: absent = use the stroke colour, `null` = no chip, a string = that colour. */
  & { labelBg?: string | null };

/** One reply as the dictionary pass reads it — dates still raw PDF strings. */
export interface ReplyInfo {
  id: string;
  author: string;
  text: string;
  createdAt?: string;
  /** `/M` — raw, and only when it DIFFERS from `/CreationDate`. See below. */
  modifiedAt?: string;
  inReplyTo?: string;
  status?: string;
}

export interface AnnotDictInfo extends AmedFields {
  /** `/NM` — the stable annotation name. Ours is the markup id. */
  nm?: string;
  /** `/Subj` — the Subject, which drives takeoff grouping and list roll-ups. */
  subj?: string;
  /**
   * `/BM` — the annotation's blend mode, when it is one we model.
   *
   * ⚠⚠ **This is how Revu's Highlight TOOL is recognised.** It is not a
   * `/Highlight` annotation: Revu writes `/Ink` with `/BS /W 12` and
   * `/BM /Multiply`, a fat freehand marker. Without this key the blend is lost
   * and the stroke imports OPAQUE, hiding the words it marks. Measured on
   * `fixtures/BB_tools.pdf`.
   *
   * ⚠ Only `multiply` is carried — the one Revu writes, and the one the
   * renderer implements. A field that reported every PDF blend mode would be a
   * promise nothing keeps.
   */
  blend?: "multiply";
  /**
   * The GROUP this annotation belongs to, if any.
   *
   * Revu builds a tool-chest stamp (a symbol made of several shapes and some
   * text) as a set of annotations tied together with `/RT /Group` and an `/IRT`
   * pointing at the group's leader. Without reading this, every such stamp
   * imports as its loose parts — which is exactly what a user sees as "my
   * stamps exploded".
   *
   * Stable across saves because it is keyed on the leader's `/NM`, falling back
   * to its object reference.
   */
  groupId?: string;
  /**
   * The **review state** another tool recorded for this markup
   * (Accepted / Rejected / Cancelled / Completed).
   *
   * ⚠ It does NOT live on the annotation. PDF 32000-1 §12.5.6.4 expresses a
   * state as a separate `/Text` annotation REPLY — `/IRT` at the parent,
   * `/RT /R`, `/StateModel (Review)`, `/State (…)` — so an importer that only
   * reads the markup's own dictionary can never see it. Collected here from the
   * reply and hung on the PARENT, which is where a reader wants it.
   */
  reviewState?: string;
  /**
   * This annotation IS a state reply, not a markup.
   *
   * Without it the reply imports as a stray sticky note sitting on top of every
   * markup someone reviewed — the `/Text` subtype maps to our `note`.
   */
  isStateReply?: boolean;
  /**
   * This annotation is a REPLY to another one — a comment in a thread.
   *
   * ⚠⚠ **Measured 2026-08-20: without this, a markup with two replies imported
   * as THREE markups** — the shape plus two stray sticky notes stacked at its
   * corner, because a reply's `/Rect` is degenerate. And a save then wrote them
   * out AGAIN as real notes beside the originals, so **every save pinned another
   * duplicate pair onto the drawing.** `docs/REPLIES.md` has the measurement.
   *
   * ⚠ We do not model a thread yet. The originals pass through a save untouched,
   * so the conversation survives in the file — it is simply not shown here. That
   * is the owner's call (2026-08-20): keep it in the file, do not fold it into
   * `comments`, which is a different field and cannot be un-merged later.
   */
  isReply?: boolean;
  /**
   * The replies whose thread this annotation OWNS, in file order.
   *
   * ⚠ Hung on the parent MARKUP, never on a reply — a reply to a reply carries
   * `inReplyTo` instead, so one markup owns the whole tree. That is what lets
   * the importer emit one markup with a thread rather than a markup and a pile
   * of notes.
   */
  replies?: ReplyInfo[];
  /**
   * `/BE` border effect with `/S /C` — a **revision cloud**. Revu draws the
   * scallops in the appearance stream, so without reading this a cloud imports
   * as a plain polygon and loses its whole identity. `/I` is the intensity.
   */
  cloud?: boolean;
  /** Bluebeam's `/FillOpacity`. Standard PDF has `/CA` for the whole annotation;
   *  Revu records the FILL's opacity separately, and ignoring it made every
   *  filled shape import at a hardcoded 20%. */
  fillOpacity?: number;
  /**
   * The standard `/CA`, which is what WE export a markup's `strokeOpacity` as.
   *
   * ⚠⚠ **Read here because pdf.js NEVER SURFACES IT.** `pdfAnnotImport` had
   * `strokeOpacity: a.opacity ?? 1`, and a pdf.js annotation object has no
   * `opacity` key at all — so the fallback fired every time and **a stroke
   * opacity we had just written came back as fully opaque.** Measured: exported
   * 0.5, re-imported 1. `/FillOpacity` was already read this way; `/CA` simply
   * never was, and the comment above it names `/CA` without implementing it.
   * ⚠ Revu writes no `/CA` at all (it puts opacity in the appearance stream), so
   * a Revu annotation still yields `undefined` and keeps today's default of 1 —
   * which is right, because Revu's strokes ARE opaque.
   */
  strokeOpacity?: number;
  /**
   * The annotation's OWN `/Contents`.
   *
   * ⚠ **pdf.js cannot be trusted for this on a grouped annotation.** PDF 12.5.6.2
   * says a group's members take their attributes from the primary annotation,
   * and pdf.js implements that literally — so every part of a Revu tool stamp
   * reports the LEADER's text. A section callout reading "4 / A101 / 1 / 2 / 3"
   * came through as "A101" five times.
   *
   * Revu uses groups to bind a stamp together, not to share one caption, so the
   * per-annotation value is the one a user recognises. Read here, preferred by
   * the importer.
   */
  contents?: string;
  /**
   * `/IC` — the interior (fill) colour, as 0..1 components.
   *
   * ⚠ pdf.js reports `interiorColor` for **none** of the annotations in a real
   * Revu file, though `/IC` is present on 16 of them: it only parses `/IC` for a
   * few subtypes, and not for Polygon/PolyLine at all. Every filled shape
   * therefore imported hollow.
   */
  interiorColor?: number[];
  /**
   * `/IT` — the annotation's INTENT, which is how Revu says what a shape means.
   * A Line with `/IT /LineDimension` is a Length measurement, not a line;
   * `/PolygonDimension` is an Area, `/PolyLineDimension` a Polylength,
   * `/PolygonCount` a Count. Without it a takeoff imports as anonymous geometry
   * and the drawing loses every quantity on it.
   */
  intent?: string;
  /**
   * The intent came from our PRIVATE `/AmedIntent`, not from `/IT`.
   *
   * ⚠⚠ **This is the discriminator that tells OUR uncalibrated file apart from
   * a Revu Dimension**, and until §5.1 landed there was none. Revu writes
   * `/IT /LineDimension` for BOTH its Dimension tool and its Length
   * measurement, with `/Measure` the only thing between them — so a Dimension
   * (no `/Measure`) imported as a Length and joined the takeoff quantities.
   * Branching on `/Measure` alone could not fix it, because our own
   * uncalibrated export looked identical to Revu's Dimension. Now it does not:
   * ours carries the intent HERE and Revu's carries it in `/IT`.
   */
  intentPrivate?: boolean;
  /**
   * `/Angle1` / `/Angle2` — an ARC's start and end angle, in DEGREES measured
   * counterclockwise from +x, on the ellipse inscribed in `/Rect` inset by
   * `/RD`. Revu writes them beside `/IT /CircleArc` on a `/Circle`, and they are
   * the whole of what makes the annotation an open curve rather than a closed
   * one: without them a reader has an ellipse and draws the lot.
   *
   * ⚠ MEASURED from `BB_tools.pdf`, not taken from the standard. Its 180→270
   * arc's own appearance stream starts at `(cx - rx, cy)` and ends at
   * `(cx, cy - ry)` through the lower-left quadrant, which is what fixes both
   * the origin and the direction; its 90→180 arc agrees.
   */
  angle1?: number;
  angle2?: number;
  /**
   * The picture from an `/Image` XObject, as a data URL ready for
   * `ImageMarkup.src`.
   *
   * ⚠⚠ Revu writes an Image markup as `/Square` + `/IT /SquareImage` with the
   * bitmap on a PRIVATE `/Image` key — so a reader that knows only the subtype
   * gets the rectangle and none of the picture. That is what made a photograph
   * on a consultant's drawing import as an empty box.
   *
   * ⚠ Absent when the XObject uses an encoding `recoverPdfImage` does not
   * handle. That is deliberate: the markup then stays whatever it was rather
   * than becoming an image with the wrong content.
   */
  imageSrc?: string;
  /** `/NumCounts` — how many a single Count annotation represents. */
  numCounts?: number;
  /** `/CountStyle` — the marker's shape ("Checkmark", "Custom", …). */
  countStyle?: string;
  /**
   * `/CL` — a FreeText's callout LEADER, as 4 or 6 numbers in user space.
   *
   * pdf.js doesn't surface it, so a Revu callout imported as a bare text box
   * with no leader: the cloud and its comment both appeared, with nothing
   * joining them. Order is tip → knee → box-attach (PDF 12.5.6.6).
   */
  calloutLine?: number[];
  /**
   * `/Cap` — Revu's "show the caption", i.e. the measurement's total label.
   * Maps to `showTotalLabel`.
   */
  caption?: boolean;
  /**
   * `/AlignOnSegment` — Revu's per-SEGMENT labels on a multi-segment
   * measurement, the option that shows the length of each part alongside the
   * total. Maps to `showSegmentLabels`.
   *
   * Both are recorded per measurement, and reading neither meant an imported
   * multi-length always fell back to our defaults (total on, segments off) no
   * matter what the drawing actually showed.
   */
  alignOnSegment?: boolean;
  /**
   * `/LE` — the line ending(s) drawn at a leader's tip.
   *
   * Revu's **Cloud+ writes NO `/LE` at all**, meaning a plain line: the leader
   * from the cloud to its comment has no arrowhead. Its ordinary Callout writes
   * `/OpenArrow`. We drew a filled arrowhead on every callout regardless, which
   * put a heavy solid head on cloud leaders that should have none — the single
   * most visible way our callouts differed from the file.
   *
   * An array in the spec (start, end); the tip is what a callout uses.
   */
  lineEnding?: string;
  /**
   * `/L` — a Line annotation's two endpoints, in the order the file gives them.
   *
   * ⚠ **pdf.js cannot be trusted for this.** It reports `lineCoordinates` after
   * running them through `normalizeRect`, which sorts them into min/max corners
   * and throws the DIRECTION away. Two lines drawn as opposite diagonals of the
   * same box come back byte-identical — which is why the X on page 1 of
   * `BB_test.pdf` drew as a single stroke, one diagonal on top of the
   * other. The same loss points an arrow the wrong way, since our arrowhead sits
   * at the second point.
   */
  line?: number[];
  /**
   * `/RD` — how far `/Rect` is inflated beyond the annotation's actual box.
   *
   * pdf.js doesn't surface it, and for a CALLOUT it matters enormously: `/Rect`
   * encloses the leader as well as the text, so without `/RD` the text box comes
   * out as the whole callout area — several times its real size, with the text
   * floating in the middle of it.
   */
  rectDifference?: number[];
  /**
   * `/BS /W` — the border width straight from the dictionary.
   *
   * ⚠ pdf.js's `borderStyle.width` is NOT this number: it substitutes 1 for any
   * width over half the `/Rect`, which is the normal case for a line or a pen
   * stroke. See where this is decoded for the measurement.
   */
  borderWidth?: number;
  /**
   * `/Shape` — Bluebeam's private key naming a callout's FRAME shape
   * ("Triangle", …). Standard PDF has no such concept: a `/FreeText` frame is a
   * rectangle and nothing else, so a viewer that reads only the standard keys
   * draws Revu's triangle callout as a box. That is exactly what we did.
   *
   * Kept as the RAW name rather than mapped to an enum, so a shape we don't draw
   * still survives a round trip back to Revu instead of being flattened into a
   * rectangle on the way out.
   */
  shape?: string;
  /**
   * The bounds of the frame drawn in the annotation's `/AP`, when `/Shape` says
   * the frame isn't a rectangle.
   *
   * `/Shape` names the figure but gives no geometry — the vertices exist only in
   * the appearance stream. `/Rect` is no substitute: it encloses the LEADER too,
   * which on the fixture reaches 29pt past the frame's left edge, so a triangle
   * built from `/Rect` would be far too wide and visibly off-centre.
   */
  frameBounds?: { x0: number; y0: number; x1: number; y1: number };
  /**
   * The page scale from `/Measure`: real-world units per PDF point, plus the
   * unit's symbol. Revu writes `/X [ << /C 0.01388889 /U (') >> ]` for 1"=1',
   * i.e. 1/72 foot per point — which is exactly our `ScaleCalibration.scaleX`.
   */
  /**
   * `/Measure` (or Revu's `/BBMeasure`) is present on this annotation.
   *
   * ⚠ Presence, not contents — see where it is set. It is the only thing that
   * separates Revu's Dimension tool from its Length measurement, both of which
   * are `/Line` with `/IT /LineDimension`.
   */
  hasMeasure?: boolean;
  scale?: {
    perPoint: number;
    unit: string;
    /** `/D` under a `/F /F` fractional format — the denominator the drawing was
     *  authored at (Revu writes 4). Absent when the format isn't fractional or
     *  the denominator isn't one we can render. */
    fractionalPrecision?: number;
  };
}

/** pdf.js's `Ref.toString()` form, so the two sides can be joined. */
export const refKey = (ref: PDFRef): string =>
  ref.generationNumber ? `${ref.objectNumber}R${ref.generationNumber}` : `${ref.objectNumber}R`;

/**
 * The six fields whose name on `RawAnnot` differs from their name here.
 *
 * ⚠ `raw*` marks a value the importer must PREFER over pdf.js's version of the
 * same thing — `/Contents` (pdf.js reports the group leader's), `/IC` (pdf.js
 * drops it for Polygon), `/L` (pdf.js normalizes away the direction), `/RD`
 * (pdf.js does not surface it). Renaming is what keeps both visible at the call
 * site instead of one silently winning.
 */
const RENAMED: Record<string, string> = {
  nm: "name",
  subj: "subject",
  contents: "rawContents",
  interiorColor: "rawInteriorColor",
  line: "rawLine",
  rectDifference: "rawRectDifference",
};

/** Read by the caller (the document's own scale), not by the markup importer. */
const NOT_AN_ANNOT_FIELD = new Set(["scale"]);

/**
 * Merge a dictionary record onto the pdf.js annotation it belongs to.
 *
 * ⚠⚠ **This exists because the merge used to be a hand-written spread, and it
 * had fallen five fields behind the thing it copies from.** `App.tsx` listed
 * eighteen keys by name; `AnnotDictInfo` had grown to carry the eighteen private
 * `/Amed*` model fields, `strokeOpacity` and `borderWidth` as well — so
 * `readAnnotDicts` decoded them correctly, `pdfAnnots.ts` wrote them correctly,
 * and **the join between the two threw them away.** Measured on a save/reopen of
 * `BB_test.pdf`: `/AmedLabelRotate` was written to the file and came back
 * `undefined`; every `/Amed*` key round-tripped to nothing.
 *
 * ⚠ The failure needs both halves to look right, which is why it survived. Each
 * end has a test and each end passes: the writer really does write the keys, the
 * reader really does decode them. Nothing tested the SPREAD in between, and a
 * missing key in a spread is not a type error — the field is optional on
 * `RawAnnot`, so dropping it compiles.
 *
 * So the list is derived now, not written: everything passes through, with the
 * six renames above named explicitly. A field added to `AnnotDictInfo` reaches
 * the importer without anyone remembering, and `annotEnrich.test.ts` fails if
 * this drifts from the interface again.
 */
export function enrichAnnot<T extends object>(a: T, d: AnnotDictInfo | undefined): T {
  if (!d) return a;
  const out: Record<string, unknown> = { ...(a as Record<string, unknown>) };
  for (const [k, v] of Object.entries(d)) {
    if (v === undefined || NOT_AN_ANNOT_FIELD.has(k)) continue;
    out[RENAMED[k] ?? k] = v;
  }
  // ⚠ `/Subj` falls back to pdf.js's, which reads the same key but is absent on
  // an annotation the dictionary pass could not reach.
  const prior = (a as Record<string, unknown>).subject;
  if (d.subj === undefined && prior !== undefined) out.subject = prior;
  return out as T;
}

/**
 * Read `/NM`, `/Subj` and group membership for every annotation in the document,
 * keyed by the object-reference string pdf.js uses as its annotation `id`.
 *
 * Returns an empty map (never throws) when the PDF can't be parsed — the caller
 * then simply mints ids as before, rather than failing the open.
 */
export async function readAnnotDicts(bytes: ArrayBuffer): Promise<Map<string, AnnotDictInfo>> {
  const out = new Map<string, AnnotDictInfo>();
  let doc: PDFDocument;
  try {
    // A copy: pdf.js may already have detached the caller's buffer.
    doc = await PDFDocument.load(bytes.slice(0), { throwOnInvalidObject: false });
  } catch {
    return out;
  }

  // Two passes: the first learns each annotation's /NM and who it points at, the
  // second resolves those pointers. A group's LEADER carries no /IRT of its own —
  // it is simply the annotation others point at — so it can't be identified until
  // every member has been seen.
  const nmOf = new Map<string, string | undefined>();
  const irtOf = new Map<string, string>();
  /** parent ref key → the review state its reply records. */
  const stateOf = new Map<string, string>();
  /** ref keys of the replies themselves, so they never become markups. */
  const stateReplies = new Set<string>();
  // Every /IRT that is not a /Group member — see `isReply`.
  const replies = new Set<string>();
  /** Each reply's own fields, keyed by its ref. Resolved into threads below. */
  const replyOf = new Map<string, RawReplyEntry>();

  for (const page of doc.getPages()) {
    const annots = page.node.Annots();
    if (!annots) continue;
    for (const entry of annots.asArray()) {
      // Only referenced annotations can be joined — an inline dictionary has no
      // object number for pdf.js to report.
      if (!(entry instanceof PDFRef)) continue;
      const dict = doc.context.lookup(entry) as unknown as {
        get?(k: PDFName): { decodeText?(): string } | undefined;
      } | undefined;
      if (!dict?.get) continue;
      const str = (k: string): string | undefined => {
        const v = dict.get!(PDFName.of(k));
        const s = v?.decodeText ? v.decodeText() : undefined;
        return s && s.length ? s : undefined;
      };
      const nm = str("NM");
      const subj = str("Subj");
      const key = refKey(entry);
      nmOf.set(key, nm);

      // `/RT /Group` + `/IRT` is Revu's grouping. `/RT /R` on the same keys is a
      // REPLY (a comment thread), which must NOT become a group — grouping those
      // would weld a reply onto the markup it answers.
      const raw = dict as unknown as { get?(k: PDFName): unknown };
      const rt = raw.get?.(PDFName.of("RT"));
      const irt = raw.get?.(PDFName.of("IRT"));
      if (irt instanceof PDFRef && rt instanceof PDFName && rt.asString() === "/Group") {
        irtOf.set(key, refKey(irt));
      }
      // A REVIEW STATE (PDF 32000-1 §12.5.6.4): a `/Text` reply carrying
      // `/StateModel (Review)` and `/State`. `/RT` is absent in some producers'
      // output, so the state keys are what identify it, not the reply type.
      const stateModel = str("StateModel");
      const state = str("State");
      if (irt instanceof PDFRef && state && (!stateModel || /review/i.test(stateModel))) {
        stateOf.set(refKey(irt), state);
        stateReplies.add(key);
      }
      /**
       * ⚠⚠ **ANY `/IRT` that is not a group member is a REPLY.** ISO 32000-1
       * §12.5.6.4 defines `/RT`'s default as `/R`, so an ABSENT `/RT` means
       * reply — which is what the state-reply branch above already relies on
       * ("`/RT` is absent in some producers' output"). Only `/Group` makes an
       * `/IRT` mean something else, and that case is handled ten lines up.
       *
       * ⚠ Recorded for EVERY reply, state or comment. A state reply is already
       * excluded by `isStateReply`; this is what stops a comment reply becoming
       * a sticky note.
       */
      if (irt instanceof PDFRef && !(rt instanceof PDFName && rt.asString() === "/Group")) {
        replies.add(key);
        /**
         * ⚠ Collected HERE, where the dictionary is open, rather than in a
         * second pass: `/T`, `/Contents` and `/CreationDate` are the reply's
         * own, and the parent has no way to reach them.
         *
         * ⚠⚠ `parent` is the annotation this answers, which may itself be a
         * REPLY — Revu's `38R → 32R`. Resolving that to the owning MARKUP is
         * done below, once every reply is known; doing it here would depend on
         * the order annotations happen to appear in.
         */
        /**
         * ⚠⚠ `/CreationDate` and `/M` are DIFFERENT FACTS and were being
         * collapsed into one. Revu writes both on every reply and lets them
         * diverge. Reading `CreationDate ?? M` threw `/M` away and, on a reply
         * with no `/CreationDate`, silently reported a modification time as the
         * creation time.
         *
         * ⚠ Kept for FIDELITY, not interpreted: a differing `/M` on a Revu reply
         * is typing time, not an edit — `Reply.modifiedAt` has the measurement.
         *
         * ⚠ `/M` is kept only when it differs: Revu writes `/M` equal to
         * `/CreationDate` on an untouched reply, and storing that would claim
         * every imported reply had been edited.
         */
        const created = str("CreationDate");
        const modified = str("M");
        replyOf.set(key, {
          parent: refKey(irt),
          author: str("T") ?? "",
          text: str("Contents") ?? "",
          createdAt: created ?? modified,
          // ⚠ `created &&` is load-bearing: with `/M` but no `/CreationDate`,
          // `createdAt` falls back to `/M`, so without this the reply reported
          // an edit at the very instant it was created. Caught by the test, not
          // by reading the three lines above it.
          ...(created && modified && modified !== created ? { modifiedAt: modified } : {}),
          state,
        });
      }

      // /BE (border effect) — /S /C is a revision cloud.
      const be = raw.get?.(PDFName.of("BE"));
      let cloud = false;
      if (be && typeof (be as { lookup?: unknown }).lookup === "function") {
        const style = (be as { lookup(k: PDFName): unknown }).lookup(PDFName.of("S"));
        cloud = style instanceof PDFName && style.asString() === "/C";
      }

      const contents = str("Contents");

      const icNums = readNumberArray(raw, "IC");
      const interiorColor = icNums && icNums.length >= 1 ? icNums : undefined;

      /**
       * ⚠ `/IT`, falling back to our private `/AmedIntent`.
       *
       * The exporter retires a measurement intent it cannot back with a
       * `/Measure` (§5.1) by moving it here, so an UNCALIBRATED file of ours
       * carries the intent under the private key and no `/IT` at all. Reading
       * only `/IT` would mean our own uncalibrated takeoff reopened as anonymous
       * geometry — the quantity loss the intent exists to prevent.
       *
       * ⚠⚠ **`/IT` WINS when both are present, and that ordering is the point.**
       * A file that has been through Revu carries the standard key, and Revu is
       * the authority on what it wrote; a stale `/AmedIntent` left behind from
       * an earlier save of ours must never override it.
       */
      const itStd = raw.get?.(PDFName.of("IT"));
      const itRaw = itStd ?? raw.get?.(PDFName.of("AmedIntent"));
      const intent = itRaw instanceof PDFName ? itRaw.asString().replace(/^\//, "") : undefined;
      const intentPrivate = intent !== undefined && !(itStd instanceof PDFName);

      /**
       * ⚠ `get`, not `lookup` — `/BM` is a direct name, and a `PDFName` compare
       * rather than a string one so `/Multiply` cannot be confused with a
       * `(Multiply)` string somebody wrote by hand.
       */
      const bmRaw = raw.get?.(PDFName.of("BM"));
      const blend =
        bmRaw instanceof PDFName && bmRaw.asString().replace(/^\//, "") === "Multiply"
          ? ("multiply" as const)
          : undefined;

      const ncRaw = raw.get?.(PDFName.of("NumCounts"));
      const numCounts =
        ncRaw && typeof (ncRaw as { asNumber?: unknown }).asNumber === "function"
          ? (ncRaw as { asNumber(): number }).asNumber()
          : undefined;

      const csRaw = raw.get?.(PDFName.of("CountStyle"));
      const countStyle =
        csRaw instanceof PDFName
          ? csRaw.asString().replace(/^\//, "")
          : csRaw && typeof (csRaw as { decodeText?: unknown }).decodeText === "function"
            ? (csRaw as { decodeText(): string }).decodeText()
            : undefined;

      const clNums = readNumberArray(raw, "CL");
      const calloutLine = clNums && (clNums.length === 4 || clNums.length === 6) ? clNums : undefined;

      const boolOf = (key: string): boolean | undefined => {
        const v = raw.get?.(PDFName.of(key));
        return typeof (v as { asBoolean?: unknown })?.asBoolean === "function"
          ? (v as { asBoolean(): boolean }).asBoolean()
          : undefined;
      };
      const caption = boolOf("Cap");
      const alignOnSegment = boolOf("AlignOnSegment");

      const leRaw = raw.get?.(PDFName.of("LE"));
      let lineEnding: string | undefined;
      if (leRaw instanceof PDFName) lineEnding = leRaw.asString().replace(/^\//, "");
      else if (leRaw && typeof (leRaw as { asArray?: unknown }).asArray === "function") {
        const parts = (leRaw as { asArray(): unknown[] }).asArray();
        const last = parts[parts.length - 1];
        if (last instanceof PDFName) lineEnding = last.asString().replace(/^\//, "");
      }

      const lNums = readNumberArray(raw, "L");
      const line = lNums && lNums.length === 4 ? lNums : undefined;

      const borderWidth = readBorderWidth(raw);

      const rdNums = readNumberArray(raw, "RD");
      const rectDifference = rdNums && rdNums.length === 4 ? rdNums : undefined;

      // `/Shape` + the frame geometry behind it. Only read when the shape is
      // something other than a rectangle: the rectangular path is long-tested,
      // and re-deriving its box from the appearance would risk regressing it for
      // no gain — a rectangle's frame IS the text box plus its border.
      const shapeRaw = raw.get?.(PDFName.of("Shape"));
      const shape =
        shapeRaw instanceof PDFName ? shapeRaw.asString().replace(/^\//, "") : undefined;
      const frameBounds =
        shape && !/^(rect|rectangle|square|none)$/i.test(shape)
          ? readFrameBounds(dict as unknown as PDFDict)
          : undefined;

      const scale = readMeasureScale(dict as unknown as LookupDict);

      /**
       * ⚠⚠ Whether a `/Measure` dictionary is PRESENT — distinct from `scale`,
       * which is the value read out of it and is deliberately kept from the
       * markup importer (`NOT_AN_ANNOT_FIELD`).
       *
       * Revu writes `/IT /LineDimension` for BOTH its Dimension tool and its
       * Length measurement, and `/Measure` is what tells them apart: the
       * measurement carries one, the dimension does not. Without this flag both
       * imported as a Length, so every Revu DIMENSION arrived as a measurement —
       * two of them sit in `BB_test.pdf` and did exactly that for months.
       */
      const hasMeasure = ["Measure", "BBMeasure"].some((k) => dict.get?.(PDFName.of(k)) !== undefined);

      const fillOpacity0 = raw.get?.(PDFName.of("FillOpacity"));
      const fillOpacity =
        fillOpacity0 && typeof (fillOpacity0 as { asNumber?: unknown }).asNumber === "function"
          ? (fillOpacity0 as { asNumber(): number }).asNumber()
          : undefined;
      // ⚠ OUR private key first, then `/CA` as a LEGACY fallback. We stopped
      // writing `/CA` to match Revu (which writes none — its opacity lives in
      // the AP's ExtGState), but every file we saved before that carries one,
      // and a reader that stopped looking would silently reset those markups to
      // fully opaque on the way back in.
      const num = (k: string) => {
        const v = raw.get?.(PDFName.of(k));
        return v && typeof (v as { asNumber?: unknown }).asNumber === "function"
          ? (v as { asNumber(): number }).asNumber()
          : undefined;
      };
      const strokeOpacity = num("AmedStrokeOpacity") ?? num("CA");
      // ⚠ An arc's two angles. Below `num`, deliberately — `const` is not
      // hoisted, and reading them beside `/IT` further up is a temporal dead
      // zone, i.e. a throw on every annotation rather than a missing arc.
      const angle1 = num("Angle1");
      const angle2 = num("Angle2");

      const imageSrc = await readAnnotImageSrc(doc, raw);

      /**
       * ⚠⚠ Our own model fields, written back by `pdfAnnots.ts` as private
       * `/Amed*` keys. Before 2026-08-04 the PDF path wrote NONE of them while
       * `export/xfdf.ts` had carried the same fields in `amed:` all along — so
       * a takeoff kept its label styling through an XFDF export and lost it
       * through a save. `depth` is the sharp one: it drives volume and
       * wall-area takeoff, so losing it loses a QUANTITY.
       *
       * ⚠ Absent stays absent. Every one of these has a meaningful default in
       * `Markup`, so writing a value in where the file had none would be a
       * different kind of wrong.
       */
      const bool = (k: string) => {
        const v = raw.get?.(PDFName.of(k));
        return v instanceof PDFBool ? v.asBoolean() : undefined;
      };
      const amedStr = (k: string) => {
        const v = raw.get?.(PDFName.of(k));
        // ⚠ `decodeText`, both kinds: `asString()` is the RAW literal — escapes unprocessed —
        // and a value outside ASCII is written as a hex string (`pdfText.ts`).
        const s = readPdfText(v);
        if (s !== null) return s;
        if (v instanceof PDFName) return v.asString().replace(/^\//, "");
        return undefined;
      };
      const amed: Record<string, unknown> = {};
      for (const k of AMED_NUM) {
        const v = num(`Amed${k[0].toUpperCase()}${k.slice(1)}`);
        if (v !== undefined) amed[k] = v;
      }
      for (const k of AMED_STR) {
        const v = amedStr(`Amed${k[0].toUpperCase()}${k.slice(1)}`);
        if (v) amed[k] = v;
      }
      for (const k of AMED_BOOL) {
        const v = bool(`Amed${k[0].toUpperCase()}${k.slice(1)}`);
        if (v !== undefined) amed[k] = v;
      }
      decodeAmedComposites(amed, amedStr("AmedLabelBg"));

      if (
        nm || subj || blend || cloud || contents || interiorColor || intent || scale || hasMeasure || countStyle ||
        calloutLine || rectDifference || shape || line || lineEnding ||
        borderWidth !== undefined ||
        caption !== undefined || alignOnSegment !== undefined ||
        numCounts !== undefined || fillOpacity !== undefined || strokeOpacity !== undefined ||
        Object.keys(amed).length
      ) {
        out.set(key, {
          nm, subj,
          ...(contents ? { contents } : {}),
          ...(cloud ? { cloud } : {}),
          ...(interiorColor ? { interiorColor } : {}),
          ...(intent ? { intent } : {}),
          ...(intentPrivate ? { intentPrivate } : {}),
          ...(blend ? { blend } : {}),
          ...(angle1 !== undefined ? { angle1 } : {}),
          ...(angle2 !== undefined ? { angle2 } : {}),
          ...(imageSrc ? { imageSrc } : {}),
          ...(numCounts !== undefined ? { numCounts } : {}),
          ...(countStyle ? { countStyle } : {}),
          ...(calloutLine ? { calloutLine } : {}),
          ...(line ? { line } : {}),
          ...(lineEnding ? { lineEnding } : {}),
          ...(caption !== undefined ? { caption } : {}),
          ...(alignOnSegment !== undefined ? { alignOnSegment } : {}),
          ...(rectDifference ? { rectDifference } : {}),
          ...(borderWidth !== undefined ? { borderWidth } : {}),
          ...(shape ? { shape } : {}),
          ...(frameBounds ? { frameBounds } : {}),
          ...(scale ? { scale } : {}),
          ...(hasMeasure ? { hasMeasure } : {}),
          ...(fillOpacity !== undefined ? { fillOpacity } : {}),
          ...(strokeOpacity !== undefined ? { strokeOpacity } : {}),
          ...amed,
        });
      }
    }
  }

  // Resolve group membership. The leader gets the same id as its members, so a
  // selection picks up the whole stamp rather than all-but-one of it.
  const leaders = new Set(irtOf.values());
  const groupIdFor = (leaderKey: string): string => nmOf.get(leaderKey) || leaderKey;
  for (const [member, leader] of irtOf) {
    const info = out.get(member) ?? {};
    out.set(member, { ...info, groupId: groupIdFor(leader) });
  }
  for (const leader of leaders) {
    const info = out.get(leader) ?? {};
    out.set(leader, { ...info, groupId: groupIdFor(leader) });
  }

  // Hang each state on its PARENT, and mark the replies so the importer skips
  // them. Both go through `out` even for annotations that had no other keys —
  // a plain rectangle someone accepted has nothing else worth recording.
  for (const [parent, state] of stateOf) {
    out.set(parent, { ...(out.get(parent) ?? {}), reviewState: state });
  }
  for (const reply of stateReplies) {
    out.set(reply, { ...(out.get(reply) ?? {}), isStateReply: true });
  }
  for (const reply of replies) {
    out.set(reply, { ...(out.get(reply) ?? {}), isReply: true });
  }

  const threads = resolveReplyThreads(replyOf, nmOf);
  for (const [owner, list] of threads) {
    out.set(owner, { ...(out.get(owner) ?? {}), replies: list });
  }

  return out;
}
