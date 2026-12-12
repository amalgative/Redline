import type { ArcMarkup, CalloutMarkup, CountMarkup, Markup, MarkupType, Point } from "../scene/markup";
import { TEXT_MARKUP_STYLE } from "../export/pdfAnnots";
import { arcCircle, markupBounds } from "../scene/markup";
import { isNamedDash } from "../render/dash";
import { applyMatrix, userToCanonical, type Matrix, type PdfBox, type Quarter } from "../export/pageTransform";
import { parsePdfDate } from "../pdfDate";

/**
 * Import markups FROM a PDF's own annotations.
 *
 * We write markups as real annotations (engine/export/pdfAnnots.ts), but until
 * now nothing read them back — so a sheet marked up in Bluebeam Revu or Acrobat
 * opened here with its markups baked into the page image: visible, but not in
 * the Markups List, not selectable, not editable. That made the interop a
 * one-way street. This closes it.
 *
 * Geometry arrives in PDF **user space** and goes through `userToCanonical`, the
 * same transform the exporter uses in reverse, so cropped and rotated pages land
 * correctly rather than offset.
 *
 * What we can't model is REPORTED, not silently dropped — the caller surfaces it
 * (docs/XFDF_CONFORMANCE.md §Foreign-provenance: never degrade silently).
 */

/** One annotation as pdf.js hands it to us — only the fields we consume. */
export interface RawAnnot {
  subtype?: string;
  rect?: number[];
  /** `/RD` — how far /Rect is inflated beyond the actual shape, if given. */
  rectDifference?: number[] | null;
  color?: Uint8ClampedArray | number[] | null;
  interiorColor?: Uint8ClampedArray | number[] | null;
  borderStyle?: { width?: number; style?: number; dashArray?: number[] } | null;
  /** `/BS /W` read from the dictionary by `readAnnotDicts` — see {@link strokeWidthOf}. */
  borderWidth?: number;
  /** A shaped callout's frame inset, recorded by us as `/Amed*` keys rather than
   *  re-derived from the appearance stream. Absent on any foreign callout. */
  frameInsetLeft?: number;
  frameInsetBottom?: number;
  frameInsetRight?: number;
  frameInsetTop?: number;
  /** `/AmedHiddenStrokeWidth` — the width behind an outline that is OFF. Ours only. */
  hiddenStrokeWidth?: number;
  /** `/AmedLeaderColor` — a callout's leader colour when it is not the outline's. Ours only. */
  leaderColor?: string;
  contentsObj?: { str?: string } | null;
  contents?: string | null;
  titleObj?: { str?: string } | null;
  title?: string | null;
  subject?: string | null;
  creationDate?: string | null;
  modificationDate?: string | null;
  annotationFlags?: number;
  opacity?: number;
  /** Line/PolyLine/Polygon/Ink geometry, all in user space. */
  lineCoordinates?: number[];
  vertices?: number[] | { x: number; y: number }[];
  inkLists?: ({ x: number; y: number }[] | number[])[];
  lineEndings?: string[];
  /** `/DA` parsed by pdf.js — the text's real colour, size and font. `/C` is the
   *  annotation's BACKGROUND, not its text, so a FreeText's appearance must come
   *  from here or every imported label is the wrong colour and size. */
  defaultAppearanceData?: {
    fontSize?: number;
    fontName?: string;
    fontColor?: Uint8ClampedArray | number[] | Record<number, number> | null;
  } | null;
  /** `/Q` quadding: 0 left, 1 centre, 2 right. */
  textAlignment?: number | null;
  /** Text-markup quads: 8 numbers per quad (one quad per covered text LINE),
   *  in user space. A wrapped highlight has several. */
  quadPoints?: ArrayLike<number> | null;
  /** pdf.js sets this to the PDF OBJECT REFERENCE (e.g. "9R"), NOT /NM — it does
   *  not surface /NM at all. Never use it as a markup id: it isn't stable across
   *  saves and it isn't ours. See `name`. */
  id?: string;
  /** The annotation's /NM, if some caller managed to read it (pdf.js can't).
   *  When present it IS the stable identity and is used verbatim. */
  name?: string;
  /** The group this annotation belongs to (Revu's `/RT /Group` + `/IRT`), read
   *  by `annotDicts`. A tool-chest stamp is several annotations sharing one. */
  groupId?: string;
  /** The review state a `/Text` reply records for this annotation (§12.5.6.4),
   *  collected onto the PARENT by `annotDicts`. */
  reviewState?: string;
  /** This annotation IS a state reply — metadata about another markup, not a
   *  markup. Imported as one it would be a stray sticky note on every reviewed
   *  shape. */
  isStateReply?: boolean;
  /** `/IRT` and not a group member — a reply in a thread. See `annotDicts`. */
  isReply?: boolean;
  /** The thread this annotation OWNS, resolved by `annotDicts`. */
  replies?: { id: string; author: string; text: string; createdAt?: string; modifiedAt?: string; inReplyTo?: string; status?: string }[];
  /**
   * `/Widget` form-field keys (`engine/forms/forms.ts`). Present only on
   * annotations whose `subtype` is `Widget`, which are NOT markups — the importer
   * ignores them and the Forms panel reads them instead.
   */
  fieldName?: string | null;
  fieldValue?: string | string[] | null;
  readOnly?: boolean;
  required?: boolean;
  hidden?: boolean;
  /** The `/Btn` family split — pdf.js resolves the `/Ff` bits for us. */
  checkBox?: boolean;
  radioButton?: boolean;
  pushButton?: boolean;
  /** `/Ch` with the Combo flag is a dropdown; without it, a list box. */
  combo?: boolean;
  options?: { exportValue?: string; displayValue?: string }[];
  /** The annotation's OWN `/Contents`, read from the dictionary. Preferred over
   *  pdf.js's, which inherits the group leader's text for a grouped annotation
   *  (PDF 12.5.6.2) and so reports one caption for a whole tool stamp. */
  rawContents?: string;
  /** `/IC` read from the dictionary. pdf.js does not surface it for Polygon and
   *  friends, so without this every filled shape imports hollow. */
  rawInteriorColor?: number[];
  /** `/IT` — the annotation's intent. Revu uses it to say a Line is a Length
   *  measurement, a Polygon an Area, and so on. */
  intent?: string;
  /** `/NumCounts` — how many a Count annotation stands for. */
  numCounts?: number;
  /** `/CountStyle` — Revu's name for the marker shape. */
  countStyle?: string;
  /** `/CL` — a callout's leader, tip → knee → box-attach, in user space. */
  calloutLine?: number[];
  /** `/RD` read from the dictionary. pdf.js doesn't surface it, and a callout's
   *  `/Rect` encloses its leader, so without this the text box is the whole
   *  callout area rather than the text. */
  rawRectDifference?: number[];
  /** `/L` read from the dictionary — a Line's endpoints IN ORDER. pdf.js
   *  normalizes its `lineCoordinates` into min/max corners, losing the
   *  direction, so opposite diagonals arrive identical and arrows can point the
   *  wrong way. */
  rawLine?: number[];
  /** `/LE` read from the dictionary — the leader's tip ending. Revu's Cloud+
   *  omits it entirely, meaning a plain line with no head. */
  lineEnding?: string;
  /** `/Cap` — show the measurement's total label. */
  caption?: boolean;
  /** `/AlignOnSegment` — show a label on each SEGMENT of a multi-segment
   *  measurement, the "length of each part" option. */
  alignOnSegment?: boolean;
  /** `/Shape` — Revu's private name for a callout's frame shape ("Triangle"). */
  shape?: string;
  /** The frame's bounds recovered from the `/AP`, in user space. `/Shape` names
   *  the figure but carries no geometry (read by `annotDicts`). */
  frameBounds?: { x0: number; y0: number; x1: number; y1: number };
  /** `/BE /S /C` — a revision cloud (read by `annotDicts`; pdf.js drops `/BE`). */
  cloud?: boolean;
  /** Bluebeam's `/FillOpacity` (read by `annotDicts`). */
  fillOpacity?: number;
  /** From `/CA` via `readAnnotDicts` — pdf.js does not expose it. */
  strokeOpacity?: number;
  fieldType?: string;
  /** `/Measure` is present (from `readAnnotDicts`) — see the Line branch. */
  hasMeasure?: boolean;
  /** The intent came from our private `/AmedIntent` rather than `/IT` (from
   *  `readAnnotDicts`) — the "this file is ours" half of the Line branch. */
  intentPrivate?: boolean;
  /** `/BM /Multiply` — Revu's Highlight tool. See the common block below. */
  blend?: "multiply";
  /** `/AmedOffset` — a DIMENSION's stand-off, and the key that says the line is
   *  one of ours rather than a Length measurement. See the Line branch. */
  offset?: number;
  /** `/AmedManual` — the dimension's label is authored, not computed. */
  manual?: boolean;
  /** `/AmedManualText` — that authored label. */
  manualText?: string;
  /** The `/Image` XObject recovered as a data URL (from `readAnnotDicts`) — see
   *  the Square branch. Absent when the encoding is one we do not handle. */
  imageSrc?: string;
  /** `/Angle1` / `/Angle2` — an arc's sweep in degrees (from `readAnnotDicts`).
   *  See the Circle branch; without them a Revu arc is a closed ellipse. */
  angle1?: number;
  angle2?: number;
}

export interface AnnotImportResult {
  markups: Markup[];
  /** Subtypes we saw but could not model, with counts. */
  skipped: { subtype: string; count: number }[];
  /**
   * pdf.js `id`s (object references) of the annotations that BECAME markups.
   *
   * The caller must hide exactly these from the rendered page: pdf.js bakes
   * annotation appearances into the page raster, so an imported annotation would
   * otherwise be drawn twice — once by the renderer from its `/AP`, once by us as
   * an editable markup. The ones NOT in this list must keep rendering, because
   * they are all the user has of them.
   */
  consumed: string[];
}

export interface AnnotImportOptions {
  /** Page geometry, for the user→canonical mapping. */
  geometry?: { box: PdfBox; rotate: Quarter } | null;
  /** Mint an id for an annotation that carries none. */
  newId: () => string;
  /** Layer the imported markups land on. */
  layerId?: string | null;
  /** Author to use when the annotation has no /T. */
  fallbackAuthor?: string;
}

/**
 * A PDF colour array → hex.
 *
 * ⚠ **Two different scales arrive here.** pdf.js hands colours over as a
 * `Uint8ClampedArray` of 0..255 bytes; a colour read straight from the
 * dictionary with pdf-lib (`/IC`) is 0..1 REALS, as the PDF format stores them.
 * Treating `[1, 0, 0]` — pure red — as bytes yields `#010000`, near-black, which
 * is exactly how every imported fill came out grey.
 *
 * A plain array whose values are all ≤ 1 is therefore read as 0..1. The
 * ambiguity is real but harmless: an 8-bit colour of `rgb(1,1,1)` is
 * indistinguishable from black either way.
 */
const hex = (c: Uint8ClampedArray | number[] | null | undefined, fallback: string): string => {
  if (!c || c.length < 3) return fallback;
  const isUnit = !(c instanceof Uint8ClampedArray) && Array.from(c).every((v) => v >= 0 && v <= 1);
  const scale = isUnit ? 255 : 1;
  const h = (v: number) =>
    Math.max(0, Math.min(255, Math.round(v * scale))).toString(16).padStart(2, "0");
  return `#${h(c[0])}${h(c[1])}${h(c[2])}`;
};


/** Flat `[x,y,x,y,…]` or `[{x,y},…]` → points. */
function toPoints(v: number[] | { x: number; y: number }[] | undefined): Point[] {
  if (!v?.length) return [];
  if (typeof v[0] === "number") {
    const flat = v as number[];
    const out: Point[] = [];
    for (let i = 0; i + 1 < flat.length; i += 2) out.push({ x: flat[i], y: flat[i + 1] });
    return out;
  }
  return (v as { x: number; y: number }[]).map((p) => ({ x: p.x, y: p.y }));
}

/** A dash array present and non-trivial means the border is dashed. */
/**
 * `/BS` → our line style.
 *
 * ⚠ **`dashArray` alone is not the signal.** pdf.js's `AnnotationBorderStyle`
 * fills in a DEFAULT `dashArray` of `[3]` whatever the style is, so reading only
 * the array makes every solid annotation dashed. Every annotation in a real Revu
 * file arrives as `style=1 (SOLID), dashArray=[3]` — reading the array first
 * turned an entire drawing into dotted lines.
 *
 * `/S` is the authority; the array only refines a border that says it is dashed.
 */
/**
 * The annotation's real border width.
 *
 * ⚠⚠ **`a.borderStyle.width` is NOT it, and the difference destroys strokes.**
 * pdf.js's `AnnotationBorderStyle.setWidth` discards any width greater than HALF
 * the `/Rect`'s width or height and substitutes **1**, with only a `warn()`. For
 * a line or a pen stroke that is the normal case, not an edge case: our `/Rect`
 * is the geometry padded by `strokeWidth / 2`, so a horizontal line's `/Rect` is
 * exactly `strokeWidth` tall and the width always exceeds half of it.
 *
 * ⚠⚠ Measured across a save/reopen of `BB_test.pdf`: Revu strokes of
 * 8.61, 1.94, 1.94 and 1.23 pt, and a **12 pt pen**, all came back as 1 pt.
 * Revu's own file survives its first import only because Revu writes a much
 * looser `/Rect` than we do, so the clamp does not fire — an accident, and the
 * reason this went unseen until the whole file was round-tripped.
 *
 * `readAnnotDicts` reads `/BS /W` straight from the dictionary; that is the
 * authority, and pdf.js's value is the fallback for an annotation the dictionary
 * pass could not reach.
 */
function strokeWidthOf(a: RawAnnot): number | undefined {
  return a.borderWidth ?? a.borderStyle?.width;
}

/**
 * The file's dash array, when it is not what our named style would draw.
 *
 * ⚠ A `/BS /S` that is not DASHED carries no pattern whatever its `/D` says —
 * pdf.js fills in a default `[3]` for every annotation, which is the trap
 * `lineStyleOf` documents below.
 */
function carriedDash(a: RawAnnot): { dashArray?: number[] } {
  if (a.cloud || a.borderStyle?.style !== 2) return {};
  const d = a.borderStyle?.dashArray;
  if (!d?.length || !d.some((n) => n > 0)) return {};
  const style = lineStyleOf(a);
  return isNamedDash(style, d) ? {} : { dashArray: [...d] };
}

function lineStyleOf(a: RawAnnot): Markup["lineStyle"] {
  // pdf.js AnnotationBorderStyleType: 1 SOLID, 2 DASHED, 3 BEVELED, 4 INSET,
  // 5 UNDERLINE. Only DASHED carries a meaningful dash array.
  if (a.borderStyle?.style !== 2) return "solid";
  const d = a.borderStyle?.dashArray;
  if (!d?.length || !d.some((n) => n > 0)) return "dashed";

  /**
   * ⚠⚠ **THE ARRAY'S LENGTH, NOT JUST ITS FIRST ELEMENT.** This function used to
   * read `d[0]` alone, which made a FOUR-element pattern indistinguishable from
   * a two-element one — so `dashdot` and `longdashdot` were **unreachable from
   * import**: two of our five line styles that no file, from any application,
   * could ever produce.
   *
   * ⚠ Measured against Revu 20 on 2026-08-19 (`fixtures/BB_dashes.pdf`, and see
   * `REVU_INTEROP.md`). Revu offers six dash styles and three of them are
   * four-element:
   *
   *     Dashed 4  [4 3 2 3]     dash-dot
   *     Dashed 5  [4 3 16 3]    dash + long dash
   *     Dashed 6  [8 4 4 4]     long-short
   *
   * All three arrived as a plain `dashed`, so a Revu dash-dot opened here and
   * saved came back a plain dash — visibly different ink, silently. That is the
   * failure rule R5 exists to prevent: we must not eat what we can model.
   */
  const on = d[0];
  if (d.length >= 4) {
    /**
     * A 4-element pattern alternates on/off twice: two marks of different
     * lengths. Which of ours it is depends on whether EITHER mark is long —
     * Revu's `[4 3 16 3]` puts the long one second, ours puts it first, and the
     * structure is what survives rather than the order.
     *
     * ⚠⚠ **And on whether the SHORTER mark is a dot.** `dashdash` was added
     * 2026-08-20 for two substantial marks; before it, Revu's `[8 4 4 4]` — a
     * long-short with no dot in it — had to come back as a `dashdot`, naming a
     * dot the file does not contain.
     *
     * ⚠ This changes only the NAME the dropdown shows for an imported markup.
     * The ink is `dashArray`'s, carried verbatim, so a misclassification here is
     * cosmetic where before the fix it was the drawing.
     */
    if (Math.max(on, d[2]) >= 10) return "longdashdot";
    return Math.min(on, d[2]) >= 3 ? "dashdash" : "dashdot";
  }
  // A short on-length reads as dots; a long one as a long dash; between them,
  // a plain dash.
  if (on <= 2) return "dotted";
  if (on >= 10) return "longdash";
  return "dashed";
}

/**
 * Revu's `/IT` intent → our measurement markup type.
 *
 * A takeoff is the whole point of a construction drawing: without this a Line
 * marked `/LineDimension` imports as an anonymous line and the sheet loses every
 * quantity on it. The four we model map exactly; the rest (Diameter, Radius,
 * Angle) have no markup type here yet and stay as their base geometry, which is
 * still the right shape — just not yet a measurement.
 */
const MEASURE_BY_INTENT: Record<string, "length" | "polylength" | "area" | "count"> = {
  LineDimension: "length",
  PolyLineDimension: "polylength",
  PolygonDimension: "area",
  PolygonCount: "count",
};

/**
 * Intents that make an ORDINARY shape a measurement without changing what it is
 * (see `Markup.measureAs`). Revu models them exactly this way — `/IT` on a
 * Circle, Polygon or PolyLine — so we do too, and they inherit every tool, grip
 * and export path the base shape already has.
 */
const INTERPRETED_BY_INTENT: Record<string, "diameter" | "radius" | "angle"> = {
  CircleDimension: "diameter",
  PolygonRadius: "radius",
  PolyLineRadius: "radius",
  PolyLineAngle: "angle",
};

/**
 * Revu's `/CountStyle` → our marker shape.
 *
 * "Custom" is deliberately absent: it draws a tool-chest symbol from the
 * appearance stream, which we can't reproduce, so it falls back to the default
 * disc. A dot in the right place beats a wrong glyph in the right place.
 */
const COUNT_STYLE: Record<string, NonNullable<CountMarkup["countStyle"]>> = {
  Dot: "dot",
  Checkmark: "checkmark",
  Check: "checkmark",
  Cross: "cross",
  X: "cross",
  Star: "star",
  Triangle: "triangle",
  Square: "square",
};

/**
 * `/CL` → one of our leaders.
 *
 * PDF runs the callout line **tip → knee → box-attach**; ours runs box → … →
 * tip, with the box end implicit so the leader follows the box when it moves.
 * So: reverse, then drop the attach point. Reversing without dropping would put
 * the arrowhead ON the text box, pointing at nothing.
 */
function calloutLeader(cl: number[] | undefined, back: (p: Point) => Point): Point[] | null {
  if (!cl || (cl.length !== 4 && cl.length !== 6)) return null;
  const pts: Point[] = [];
  for (let i = 0; i < cl.length; i += 2) pts.push(back({ x: cl[i], y: cl[i + 1] }));
  pts.reverse();
  pts.shift();
  return pts.length ? pts : null;
}

/**
 * Is this annotation defined BY its outline — a cloud, a measurement, or an arc?
 *
 * For these, `/BS /W 0` cannot mean "no border": there would be nothing left.
 * Revu writes it anyway because the artwork is in the `/AP`, so we give them a
 * stroke rather than honouring a zero that would erase them.
 *
 * ⚠⚠ **`/IT /CircleArc` is here because an ARC HAS NO FILL TO FALL BACK ON.**
 * Revu writes no `/BS` at all on its arcs — measured on `BB_tools.pdf`, both of
 * them — while its own appearance stream strokes them at `1 w`. A `/Circle` that
 * imports as a closed ellipse survives that: the shape still has an interior. An
 * open curve does not, and once the intent is honoured this became a **`0 w`
 * hairline** on re-export: one device pixel, whatever the output resolution.
 *
 * ⚠ Found by RENDERING the round trip and comparing it against Revu's own page,
 * not by a test — every test passed. `pdfAnnots.ts` has always listed `arc` in
 * `OUTLINE_IS_THE_DRAWING` for exactly this reason, so the writer knew what the
 * reader did not. The two lists cannot be merged — that one is keyed on our
 * markup type and this one on a foreign annotation, before any markup exists —
 * but they describe one fact and are cross-referenced so they stay in step.
 */
function drawnByOutline(a: RawAnnot): boolean {
  if (a.cloud) return true;
  const it = a.intent ?? "";
  if (it === "CircleArc") return true;
  return !!MEASURE_BY_INTENT[it] || !!INTERPRETED_BY_INTENT[it];
}

/**
 * A callout's `/BS /W 0` is the box outline switched OFF — read as `noStroke`,
 * explicitly, rather than as a width of 0.
 *
 * ⚠⚠ **Why it has to be explicit.** `pdfAnnots.ts`'s `drawnBorderWidth` writes
 * 0 for a callout whose outline is off, so the round trip used to return
 * `noStroke` unset and `strokeWidth: 0`: "outline off" became "outline of width
 * 0", and until 2026-09-28 width 0 drew a HAIRLINE on the canvas and in the
 * bake. Width 0 now draws nothing too (`calloutDrawsBorder`), but a callout's
 * width ALSO sizes its leader, so a 0 kept here would erase the leader —
 * `calloutDrawsLeaders`. Border off and a drawn leader are what the file meant.
 *
 * ⚠ Not the generic fill-only rule in `common`: that one needs `a.interiorColor`,
 * which pdf.js never sets on a FreeText (our `/IC` arrives as
 * `rawInteriorColor`), and a callout with no fill but text and a leader is not
 * "nothing left" the way a bare shape would be.
 *
 * ⚠ A cloud frame is excluded (`drawnByOutline`): Revu's Cloud+ writes
 * `/W 0` and draws its scallops from the `/AP`, and `common` already gives it 1.
 *
 * ✅ **The leader's real width — closed 2026-10-02.** `/BS` describes the box, and
 * the box drew nothing, so the width was not in the file and came back as the model
 * default, 2. Our own exporter now records it (`/AmedHiddenStrokeWidth`), and
 * {@link widthBehindNoStroke} reads it. ⚠ A FOREIGN callout still has no such key
 * and still gets 2 — nothing in a standard FreeText says how wide its leader was.
 */
export function calloutBorderOff(a: RawAnnot): { noStroke: true; strokeWidth: number } | Record<string, never> {
  return strokeWidthOf(a) === 0 && !drawnByOutline(a) ? { noStroke: true, strokeWidth: widthBehindNoStroke(a) } : {};
}

/**
 * Whether the annotation has an interior (fill) colour — by EITHER route.
 *
 * ⚠ `rawInteriorColor` is the dictionary pass's `/IC` and is the one that actually
 * arrives; `interiorColor` is pdf.js's, which it fills in for almost nothing. Asking only
 * the second is how the fill-only rule in `common` was dead for every real file.
 */
function hasInterior(a: RawAnnot): boolean {
  return !!a.rawInteriorColor?.length || !!a.interiorColor;
}

/**
 * The subtypes whose border can be ABSENT: closed shapes, which have an interior to be
 * left with.
 *
 * ⛔⛔ **NOT `Line`, `PolyLine` or `Ink`, and the first version of the rule above forgot
 * them.** An open path IS its stroke: `drawMarkup` strokes `line`, `polyline`, `pen` and
 * `arc` unconditionally, none of them reads `noStroke`, and `pdfAnnots.ts`'s
 * `OUTLINE_IS_THE_DRAWING` therefore writes their real width into `/BS /W` whatever
 * `noStroke` says. So setting `noStroke` on an imported polyline is a field the next save
 * cannot write back: it came out `true` on the first import and `undefined` after one
 * save/reopen.
 * ⚠⚠ **Found by the LINUX host, on a real Revu file** — `revuFixtureDrift.test.ts`,
 * *"polyline.noStroke: true → undefined"* — the day the fill test started reading
 * `rawInteriorColor`. Revu writes `/IC` on a PolyLine (its interior fill) with `/BS /W 0`,
 * and no fixture the Mac holds has one. `calloutLeaderRoundTrip.test.ts` now has a
 * save/reopen FIXED-POINT test over every shape type, which needs no fixture.
 * ⚠ This is the import-side twin of `OUTLINE_IS_THE_DRAWING`: the same statement, that an
 * open path has no fill to fall back on. A `Polygon` that is really a measurement is
 * already excluded by `drawnByOutline`.
 */
const BORDER_CAN_BE_ABSENT: ReadonlySet<string> = new Set(["Square", "Circle", "Polygon"]);

/**
 * The stroke width of a markup whose outline is OFF: ours if we recorded it, else 2.
 *
 * ⚠⚠ **Callers decide that the outline is off FIRST, from `/BS /W`, and only then ask
 * this.** The key is ours and a foreign editor does not maintain it: turn the outline
 * back on in another tool and `/W` becomes real while this stays behind, stale. Reading
 * it unconditionally would let a leftover number override the file's own border.
 * ⚠ Anything that is not a usable width — 0, negative, non-finite, a string — is
 * ignored, and the model default stands: a width of 0 here would erase a callout's
 * leader (`calloutDrawsLeaders`), which is the defect this whole rule exists to avoid.
 */
export function widthBehindNoStroke(a: RawAnnot): number {
  const w = a.hiddenStrokeWidth;
  return typeof w === "number" && Number.isFinite(w) && w > 0 ? w : 2;
}

/**
 * A callout's own leader colour, when the file carries one of ours.
 *
 * ⚠ Absent stays ABSENT — that is the model's "use the outline's colour", and it is
 * what every foreign callout means. ⚠ Only a `#rrggbb` is accepted: this lands in a
 * canvas `strokeStyle` and a PDF colour operator, and a key is only ever as trustworthy
 * as the last program to write the file.
 */
function calloutLeaderColor(a: RawAnnot): { leaderColor: string } | Record<string, never> {
  const c = a.leaderColor;
  return typeof c === "string" && /^#[0-9a-f]{6}$/i.test(c) ? { leaderColor: c.toLowerCase() } : {};
}

/** `/Q` quadding → our alignment. */
const ALIGN_BY_Q: Record<number, "left" | "center" | "right"> = { 0: "left", 1: "center", 2: "right" };

/** A `/DA` font resource name → a family we can render. Revu writes the base-14
 *  short names ("Helv", "TiRo"); anything unknown falls back rather than
 *  rendering in a font the user never chose. */
function fontFamilyOf(name: string | undefined): string {
  const n = (name ?? "").toLowerCase();
  if (n.startsWith("ti") || n.includes("times")) return "Times New Roman";
  if (n.startsWith("co") || n.includes("courier")) return "Courier New";
  return "Helvetica";
}

/** `/LE` line endings → our arrowhead names. */
const ARROW_HEAD: Record<string, string> = {
  ClosedArrow: "arrow",
  OpenArrow: "open",
  Circle: "dot",
  Butt: "bar",
  None: "none",
};

/**
 * Split a text-markup annotation's QuadPoints into per-line boxes.
 *
 * One `/Highlight` covering three wrapped lines carries three quads, and its
 * `/Rect` is their union — which would paint over the gaps between lines and the
 * blank space at the ends. Our highlight is a box, so a faithful import is one
 * box PER QUAD, not one box for the annotation.
 */
function quadBoxes(q: ArrayLike<number> | null | undefined): { x: number; y: number; width: number; height: number }[] {
  if (!q || q.length < 8) return [];
  const out: { x: number; y: number; width: number; height: number }[] = [];
  for (let i = 0; i + 7 < q.length; i += 8) {
    const xs = [q[i], q[i + 2], q[i + 4], q[i + 6]];
    const ys = [q[i + 1], q[i + 3], q[i + 5], q[i + 7]];
    const minX = Math.min(...xs), maxX = Math.max(...xs);
    const minY = Math.min(...ys), maxY = Math.max(...ys);
    if (maxX - minX > 0.01 && maxY - minY > 0.01) {
      out.push({ x: minX, y: minY, width: maxX - minX, height: maxY - minY });
    }
  }
  return out;
}

/**
 * Convert one PDF annotation into the markup(s) that represent it. Usually one;
 * a multi-line highlight becomes one per line (see {@link quadBoxes}).
 */
export function markupsFromAnnot(a: RawAnnot, opts: AnnotImportOptions): Markup[] {
  // ⚠ All FOUR text markups wrap, not just Highlight (§1426-1432). An underline
  // over three wrapped lines carries three quads exactly as a highlight does,
  // and expanding only Highlight would have drawn one underline straight
  // through the gaps between the lines.
  if (a.subtype !== undefined && TEXT_MARKUP_STYLE[a.subtype] !== undefined) {
    const single = markupFromAnnot(a, opts);
    if (!single) return [];
    const mat: Matrix | null = opts.geometry
      ? userToCanonical(opts.geometry.box, opts.geometry.rotate)
      : null;
    const back = (p: Point): Point => (mat ? applyMatrix(mat, p.x, p.y) : p);
    const boxes = quadBoxes(a.quadPoints);
    if (boxes.length <= 1) return [single];
    // Only the first keeps the annotation's identity; the rest derive from it, so
    // re-saving doesn't hand several markups the same /NM.
    return boxes.map((b, i) => {
      const c0 = back({ x: b.x, y: b.y });
      const c1 = back({ x: b.x + b.width, y: b.y + b.height });
      return {
        ...single,
        id: i === 0 ? single.id : `${single.id}#${i + 1}`,
        x: Math.min(c0.x, c1.x),
        y: Math.min(c0.y, c1.y),
        width: Math.abs(c1.x - c0.x),
        height: Math.abs(c1.y - c0.y),
      } as Markup;
    });
  }
  /**
   * ⚠⚠ A REVU COUNT OF N IMPORTS AS N, and it used to import as ONE.
   *
   * Revu packs several count MARKS into a single /Polygon annotation and states
   * the tally in `/NumCounts`. `markupFromAnnot` took the centroid of ALL the
   * vertices and emitted one markup — so the fixture's two Count Measurements,
   * each `/NumCounts 2` with six vertices, arrived as two counts instead of
   * four, and neither sat where Revu had put it. On a takeoff the tally IS the
   * quantity, so that was a wrong number, not a cosmetic loss.
   *
   * ⚠ Each mark is `vertices.length / numCounts` vertices — the fixture's are
   * three-vertex marker shapes clustered around their own positions — so each
   * slice's own centroid is where that mark belongs.
   *
   * ⚠ The `#n` id convention is the multi-quad Highlight's, above: only the
   * first keeps the annotation's identity, so re-saving cannot hand several
   * markups the same /NM.
   * ⚠ Falls through to the single-markup path unless the split divides EXACTLY.
   * A tally that does not agree with the vertex count is a shape we have not
   * seen, and inventing marks from it would be worse than the old behaviour:
   * the count would be confidently wrong in a new way.
   */
  if (a.subtype === "Polygon" && (a.numCounts ?? 1) > 1) {
    const n = a.numCounts as number;
    const verts = a.vertices ?? [];
    // /Vertices is a flat [x,y,x,y,…] array or a point list, depending on the
    // reader; `toPoints` normalises both, so count in POINTS and slice in the
    // units the array actually holds.
    const perMark = toPoints(verts).length / n;
    if (Number.isInteger(perMark) && perMark >= 3) {
      const flat = Array.isArray(verts) && typeof verts[0] === "number";
      const stride = flat ? perMark * 2 : perMark;
      const marks: Markup[] = [];
      for (let i = 0; i < n; i++) {
        // ⚠ Re-enter `markupFromAnnot` with ONE mark's vertices rather than
        // re-deriving the centroid here. The canonical mapping, the intent
        // lookup, the count style and every other field then come from the one
        // code path that already knows how to build a count — a second copy of
        // that geometry is precisely the defect this codebase keeps finding.
        const slice = (verts as unknown[]).slice(i * stride, (i + 1) * stride);
        const one = markupFromAnnot({ ...a, vertices: slice as typeof verts }, opts);
        if (!one || one.type !== "count") break;
        // Only the first keeps the annotation's identity, so re-saving cannot
        // hand several markups the same /NM — the multi-quad Highlight's rule.
        marks.push(i === 0 ? one : ({ ...one, id: `${one.id}#${i + 1}` } as Markup));
      }
      if (marks.length === n) return marks;
    }
  }
  const m = markupFromAnnot(a, opts);
  return m ? [m] : [];
}

/** `/LE` names → our leader endings. Absent maps to "none" at the call site,
 *  because a callout with no /LE is a plain line in every writer we have seen. */
const LEADER_END: Record<string, NonNullable<CalloutMarkup["leaderEnd"]>> = {
  ClosedArrow: "arrow",
  OpenArrow: "open",
  Circle: "dot",
  Butt: "bar",
  None: "none",
};

/** How far outside a sibling's bounds an endpoint may sit and still count as
 *  ANCHORED to it. Revu's own leaders land on the edge, so this only absorbs
 *  stroke width and rounding. */
const ANCHOR_TOL = 6;

/** Distance from a point to a markup's bounding box; 0 when inside it. */
function distToBounds(m: Markup, p: Point): number {
  const b = markupBounds(m);
  const dx = Math.max(b.minX - p.x, p.x - b.maxX, 0);
  const dy = Math.max(b.minY - p.y, p.y - b.maxY, 0);
  return Math.hypot(dx, dy);
}

/**
 * Bind a grouped LINE's endpoints to the sibling(s) it connects.
 *
 * Revu's "detail callout" (`/GroupNesting [ (Section Detail) … ]`) is a bubble,
 * two captions and a plain `line` — a composite with **no callout markup in it**,
 * so nothing identified the line as the connector and stretching the group
 * deformed the bubble instead of the leader.
 *
 * ⚠ **A leader is anchored at ONE end, not two.** An earlier version of this
 * required BOTH ends to land on different siblings, and so bound nothing at all
 * on the real fixture: the Section Detail leader runs from the bubble's edge to
 * a point in empty space 115pt away, which is the whole point of a leader. Both
 * ends attached is kept as the second legal shape (a line joining two bubbles).
 *
 * The discriminator is anchored-at-one-end-AND-reaching-clear-at-the-other, and
 * it is checked against the fixture rather than assumed, because a group's lines
 * are usually NOT connectors:
 *
 * | `/GroupNesting` | shape | verdict |
 * |---|---|---|
 * | `(Section Detail)` | leader from the bubble out to empty space | connector |
 * | `(Blocking)` | an X across a rectangle — both ends ON it | not |
 * | `(Equipment Tag)` | a divider inside the tag polygon | not |
 *
 * A line whose ends are BOTH clear of every sibling (the Section Detail's second
 * line, a tick at the far end) is not a connector either — it is decoration that
 * travels with the group.
 */
function attachConnectorLines(markups: Markup[]): void {
  const byGroup = new Map<string, Markup[]>();
  for (const m of markups) {
    if (!m.groupId) continue;
    const list = byGroup.get(m.groupId);
    if (list) list.push(m);
    else byGroup.set(m.groupId, [m]);
  }

  for (const m of markups) {
    if (m.type !== "line" || !m.groupId) continue;
    // Lines are excluded as targets: a leader attaches to a SHAPE, and letting
    // two lines attach to each other invites a cycle.
    const siblings = (byGroup.get(m.groupId) ?? []).filter(
      (s) => s.id !== m.id && s.type !== "line",
    );
    if (!siblings.length) continue;

    /** The nearest sibling this end is anchored to, or null when it is clear of
     *  every one of them. */
    const anchor = (p: Point): Markup | null => {
      let best: Markup | null = null;
      let bestD = ANCHOR_TOL;
      for (const s of siblings) {
        const d = distToBounds(s, p);
        if (d <= bestD) { bestD = d; best = s; }
      }
      return best;
    };

    const p1 = { x: m.x1, y: m.y1 };
    const p2 = { x: m.x2, y: m.y2 };
    const a = anchor(p1);
    const b = anchor(p2);

    // Neither end anchored: decoration, not a connector.
    if (!a && !b) continue;
    // Both ends on the SAME sibling: a line drawn ACROSS one shape (the X in
    // `(Blocking)`), which must keep scaling with it rather than coming loose.
    if (a && b && a.id === b.id) continue;

    m.endAttach = [a?.id ?? null, b?.id ?? null];
  }
}

/**
 * A callout's frame shape, as fractions of its text box.
 *
 * `/Shape` names the figure and the `/AP` holds its geometry, so both are needed
 * to reconstruct it. Storing the result RELATIVE to the text box is what keeps
 * the callout parametric — resize it later and the frame follows, where absolute
 * vertices would have to be dragged along by every transform in the app.
 *
 * A frame smaller than the text it surrounds is not a thing to reproduce, so
 * negative insets clamp to zero rather than producing a frame the text spills
 * out of on all sides.
 */
function calloutFrame(
  a: RawAnnot,
  box: { x: number; y: number; width: number; height: number },
  back: (p: Point) => Point,
): Partial<CalloutMarkup> {
  const fb = a.frameBounds;
  if (!a.shape) return {};
  /**
   * ⚠⚠ **Our own record wins over re-deriving it.** The fractions below are
   * recovered from the appearance stream, and our appearance is not the one
   * they were measured from — so round-tripping a callout through our own
   * writer recomputed a different frame each time, drifting rather than
   * settling (`AMED_NUM` in `annotDicts.ts` has the numbers). A foreign callout
   * carries no `/Amed*` keys and still takes the recovery path, unchanged.
   */
  if (a.frameInsetLeft !== undefined) {
    return {
      frameShape: a.shape,
      frameInset: {
        left: a.frameInsetLeft,
        bottom: a.frameInsetBottom ?? 0,
        right: a.frameInsetRight ?? 0,
        top: a.frameInsetTop ?? 0,
      },
    };
  }
  if (!fb || !(box.width > 0) || !(box.height > 0)) return { frameShape: a.shape };

  // Through the same transform as the text box, so a rotated page needs no
  // special case: both end up in canonical space and the fractions follow.
  const f0 = back({ x: fb.x0, y: fb.y0 });
  const f1 = back({ x: fb.x1, y: fb.y1 });
  const fx0 = Math.min(f0.x, f1.x);
  const fy0 = Math.min(f0.y, f1.y);
  const fx1 = Math.max(f0.x, f1.x);
  const fy1 = Math.max(f0.y, f1.y);
  const clamp = (n: number) => (Number.isFinite(n) && n > 0 ? n : 0);

  return {
    frameShape: a.shape,
    frameInset: {
      left: clamp((box.x - fx0) / box.width),
      bottom: clamp((box.y - fy0) / box.height),
      right: clamp((fx1 - (box.x + box.width)) / box.width),
      top: clamp((fy1 - (box.y + box.height)) / box.height),
    },
  };
}

/**
 * Convert one PDF annotation into a markup, or null when we have no faithful
 * representation for it (the caller reports those).
 */
export function markupFromAnnot(a: RawAnnot, opts: AnnotImportOptions): Markup | null {
  const mat: Matrix | null = opts.geometry
    ? userToCanonical(opts.geometry.box, opts.geometry.rotate)
    : null;
  const back = (p: Point): Point => (mat ? applyMatrix(mat, p.x, p.y) : p);
  const pts = (v: number[] | { x: number; y: number }[] | undefined) => toPoints(v).map(back);

  // A Square/Circle is drawn INSET from /Rect — by /RD when given, else by half
  // the border width (ISO 32000-2 §12.5.6.8). Undoing that is what recovers the
  // shape the author actually drew rather than its padded bounding box.
  const rd = a.rawRectDifference ?? a.rectDifference;
  const inset = rd && rd.length === 4 ? rd : (() => { const h = (strokeWidthOf(a) ?? 0) / 2; return [h, h, h, h]; })();
  const r = a.rect ?? [0, 0, 0, 0];
  const c0 = back({ x: r[0] + inset[0], y: r[1] + inset[1] });
  const c1 = back({ x: r[2] - inset[2], y: r[3] - inset[3] });
  const box = {
    x: Math.min(c0.x, c1.x),
    y: Math.min(c0.y, c1.y),
    width: Math.abs(c1.x - c0.x),
    height: Math.abs(c1.y - c0.y),
  };

/**
 * The model fields `pdfAnnots.ts` writes as private `/Amed*` keys, lifted off
 * the enriched annotation.
 *
 * ⚠ `readAnnotDicts` has already decoded them onto `a` under their MODEL names,
 * so this is a whitelist copy rather than a second decode. It is a whitelist
 * and not a spread because `a` is a pdf.js annotation object with dozens of
 * keys of its own, and spreading it into a markup would put `annotationFlags`
 * and friends onto the model.
 */
const AMED_FIELDS = [
  /**
   * ⚠⚠ **THE THIRD WHITELIST `slope` HAD TO CROSS, and the one that made the
   * fix look broken.** Writing `/AmedSlopeUnit` + `/AmedSlopeValue` and
   * reassembling them in `annotDicts.ts` was not enough: this list is a
   * WHITELIST COPY, so a field decoded correctly one layer down still lands
   * nowhere. Two layers agreed and the third silently dropped it — the exact
   * shape `docs/TODO.md` warns about ("grep every whitelist it must cross").
   */
  "depth", "riseDrop", "slope", "custom", "endAttach", "dashScale", "checked",
  /* §"Hatch / fill patterns" — ⚠ BOTH keys. The scale without the pattern
     name reopens as a solid fill that remembers how big its stripes were. */
  "hatch", "hatchScale",
  /* §796 — the custom pattern's snapshot, already re-validated by `annotDicts.ts`. */
  "customHatch",
  /* §725 — the custom line style's snapshot, re-validated by `annotDicts.ts`. */
  "customLine",
  "labelSize", "tickStyle", "dimEnd", "labelColor", "labelBg", "labelBgOpacity",
  "labelPos", "labelComment", "labelCommentPos", "labelRotate", "labelDx",
  "labelDy", "labelGap", "showSegmentLabels", "showTotalLabel", "showCentroid",
] as const;

function amedModelFields(a: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const k of AMED_FIELDS) if (a[k] !== undefined) out[k] = a[k];
  return out;
}

  const flags = a.annotationFlags ?? 0;
  const common = {
    // A fresh id unless a caller supplied the annotation's real /NM. pdf.js
    // exposes `id` as the PDF object reference, which is neither stable nor
    // ours — using it would produce markup ids like "9R" that change on every
    // save.
    id: a.name || opts.newId(),
    page: 0, // set by the caller — it knows which page it asked for
    layerId: opts.layerId ?? null,
    author: a.titleObj?.str || a.title || opts.fallbackAuthor || "",
    subject: a.subject || "",
    createdAt: parsePdfDate(a.creationDate ?? a.modificationDate) ?? Date.now(),
    strokeColor: hex(a.color, "#ff3b30"),
    strokeWidth: strokeWidthOf(a) ?? 2,
    // ⚠ `a.opacity` is ALWAYS undefined — a pdf.js annotation object has no
    // such key — so this silently defaulted to 1 and lost every stroke opacity
    // we had exported. `/CA` now arrives via `readAnnotDicts`, the same route
    // `/FillOpacity` already used.
    strokeOpacity: a.strokeOpacity ?? a.opacity ?? 1,
    fillColor: a.rawInteriorColor
      ? hex(a.rawInteriorColor, "#ffffff")
      : a.interiorColor
        ? hex(a.interiorColor, "#ffffff")
        : null,
    // Revu records the FILL's own opacity in /FillOpacity; without it every
    // filled shape came in at a hardcoded 20% whatever the file said.
    fillOpacity: a.fillOpacity ?? 0.2,
    // A revision cloud is a /BE border effect, not a line style in /BS — reading
    // only /BS imports it as a plain polygon and loses what it IS.
    lineStyle: a.cloud ? "cloud" : lineStyleOf(a),
    /**
     * The markup's comment thread. ⚠ `annotDicts` has already walked the `/IRT`
     * graph and hung the whole tree on the OWNING markup, so this is a copy
     * rather than a second resolution — the dates are the only conversion.
     *
     * ⚠ Absent stays absent: a markup that never had replies must not gain an
     * empty array on every save.
     */
    ...(a.replies?.length
      ? {
          replies: a.replies.map((r) => ({
            id: r.id,
            author: r.author,
            text: r.text,
            createdAt: parsePdfDate(r.createdAt) ?? 0,
            // ⚠ Only when `/M` differed from `/CreationDate` — `annotDicts`
            // already dropped the equal case, so an untouched reply does not
            // come back claiming it was edited.
            ...(parsePdfDate(r.modifiedAt) ? { modifiedAt: parsePdfDate(r.modifiedAt)! } : {}),
            ...(r.inReplyTo ? { inReplyTo: r.inReplyTo } : {}),
            ...(r.status ? { status: r.status } : {}),
          })),
        }
      : {}),
    /**
     * ⚠⚠ **The file's OWN dash, kept, when it is not one of our five.**
     * `lineStyleOf` snaps a foreign array to the nearest name, and the exporter
     * then wrote OUR array — so a Revu drawing came back with different ink.
     * Measured on `fixtures/BB_dashes.pdf`: **all six** of Revu's dash styles
     * changed, and `[4,3,2,3]` and `[8,4,4,4]` — two visibly different lines —
     * collapsed onto the same array of ours.
     *
     * ⚠ Only when it DIFFERS from what the name would draw, so our own files
     * gain nothing: a key that repeats what the enum already says is one more
     * thing to keep in step. The named style is still set, so every tool, grip
     * and dropdown keeps working on an imported markup.
     */
    ...carriedDash(a),
    /**
     * ⚠⚠ **`/BM` is what makes Revu's Highlight tool a highlight.** It writes
     * `/Ink` + `/BS /W 12` + `/BM /Multiply` — a fat freehand marker — and we
     * imported the geometry and the width and dropped the blend, so it arrived
     * as an OPAQUE yellow band over the words it marks. In the COMMON block
     * because `/BM` is an annotation-level key: it is not `pen`'s to own, and
     * putting it in one type's branch is how the next tool Revu blends gets
     * missed.
     */
    ...(a.blend ? { blend: a.blend } : {}),
    // The drawing's own label choices.
    //
    // `/Cap` is "show the caption" → our total label.
    //
    // ⚠ `/AlignOnSegment` is NOT "show per-segment labels", which is what it
    // looks like at first: page 4's AREA carries it too and shows only its one
    // area value. It means ALIGN the label along its segment — which is why the
    // fixture's vertical run is captioned vertically. It maps to `labelRotate`.
    // Per-segment labels are simply how Revu draws a multi-segment length, so
    // they are turned on by TYPE below rather than read from a key that does not
    // exist.
    ...(a.caption === false ? { showTotalLabel: false } : {}),
    ...(a.alignOnSegment ? { labelRotate: true } : {}),
    /**
     * ⚠⚠ Our own model fields, read back from the private `/Amed*` keys
     * `pdfAnnots.ts` writes. **AFTER Revu's keys on purpose**: for a Revu file
     * only theirs exist, and for one of ours the explicit value is the more
     * specific answer. Nothing is written where the file had none — every one
     * of these has a meaningful default in `Markup`.
     *
     * ⚠ The comment further down is the honest scope of all of this: `finishOpen`
     * prefers the embedded markup JSON for our own files, so reopening your own
     * document was never affected. This is the consultant round trip — out as a
     * PDF, back from another tool, re-imported.
     */
    ...amedModelFields(a as unknown as Record<string, unknown>),
    // Border width 0 normally means "fill only" and we honour that — EXCEPT where
    // the outline IS the thing: a revision cloud, and any measurement. Revu
    // writes /BS /W 0 on these (the artwork lives in the /AP) and still draws
    // them, so taking the 0 literally made clouds vanish and measurements become
    // invisible — a takeoff you can't see is a takeoff you've lost.
    //
    // ⚠⚠ **"Fill only" needs a FILL, and that clause is new (2026-07-30).**
    // `drawnByOutline`'s own reasoning four hundred lines up is *"`/BS /W 0`
    // cannot mean 'no border': there would be nothing left"* — and that is just
    // as true of a shape with no `/IC` as it is of a cloud. Honouring the zero
    // on one leaves an annotation that draws NOTHING, which cannot be what a
    // file means by writing the annotation at all; the artwork is in the `/AP`.
    //
    // ⚠ This is not a style nicety. `noStroke` was carrying two meanings — the
    // user's fill-only choice, and this import-time zero — and the export could
    // not tell them apart. Honouring it uniformly made a Revu polygon bake as
    // nothing, so it shipped with no `/AP` and `import/revuRoundTrip.test.ts`
    // failed on the real `BB_test.pdf` while every synthetic test passed.
    // `docs/INVISIBLE_MARKUPS.md` has the full reasoning.
    //
    // ⚠ Deliberate gap: a markup that is genuinely `noStroke` with no fill —
    // invisible by construction — re-imports as a 1 pt stroked shape rather
    // than staying invisible. It is invisible either way, and `finishOpen`
    // prefers the embedded markup JSON for our own files, so the round trip
    // that matters is unaffected. Stated rather than left to be discovered.
    //
    // ⛔⛔ **"HAS A FILL" READ `a.interiorColor` ALONE UNTIL 2026-10-02, AND THAT FIELD IS
    // NEVER SET IN THE REAL PIPELINE.** pdf.js does not report `/IC` for these subtypes
    // (`annotDicts.ts` says so of a real Revu file; measured again on our OWN Square,
    // Circle and Polygon: `interiorColor` undefined on all three), so the fill arrives as
    // `rawInteriorColor` from the dictionary pass — which is what `fillColor` above reads,
    // and what this clause did not. The rule therefore NEVER FIRED outside
    // `noStrokeInference.test.ts`, whose synthetic annotation sets `interiorColor` by
    // hand: a user's fill-only shape went out as `/BS /W 0` and came back with `noStroke`
    // unset and `strokeWidth: 0` — which the canvas draws as a 0.5 px HAIRLINE and a PDF
    // viewer as its thinnest line. "Outline off" became "outline, very thin".
    // ⚠ The same shape as the trap this comment already describes: every synthetic test
    // passed. `calloutLeaderRoundTrip.test.ts` drives the real export → pdf.js →
    // dictionary pass → import chain instead.
    ...(strokeWidthOf(a) === 0 && !drawnByOutline(a) && hasInterior(a) && BORDER_CAN_BE_ABSENT.has(a.subtype ?? "")
      ? { noStroke: true, strokeWidth: widthBehindNoStroke(a) }
      : {}),
    ...(drawnByOutline(a) && !(strokeWidthOf(a) ?? 0) ? { strokeWidth: 1 } : {}),
    ...(flags & 2 ? { hidden: true } : {}),
    ...(flags & 128 ? { locked: true } : {}),
    ...(a.rawContents || a.contentsObj?.str || a.contents
      ? { comments: a.rawContents || a.contentsObj?.str || a.contents || "" }
      : {}),
    // Revu's tool-chest stamps are groups of annotations. Carrying the group
    // through is what stops a stamp arriving as its loose parts.
    ...(a.groupId ? { groupId: a.groupId } : {}),
    // A Diameter / Radius / Angle is an ordinary shape that MEANS a measurement.
    ...(INTERPRETED_BY_INTENT[a.intent ?? ""]
      ? { measureAs: INTERPRETED_BY_INTENT[a.intent ?? ""] }
      : {}),
  };

  // The dictionary's own /Contents wins: pdf.js hands a grouped annotation the
  // GROUP LEADER's text (PDF 12.5.6.2), which turns a section callout reading
  // "4 / A101 / 1 / 2 / 3" into "A101" five times.
  const text = a.rawContents || a.contentsObj?.str || a.contents || "";

  switch (a.subtype) {
    case "Square": {
      /**
       * ⚠⚠ **`/IT /SquareImage` is a PICTURE, and reading only the subtype threw
       * it away.** Revu writes its Image markup as a `/Square` carrying the
       * bitmap on a private `/Image` XObject key. We took the subtype, ignored
       * the intent and dropped the XObject — so a photograph on a consultant's
       * drawing arrived as a rectangle, and with `/BS /W 0` and no `/IC` that
       * rectangle had no stroke either. **It imported as nothing at all.**
       *
       * ⚠ Gated on the picture actually being recovered, not merely on the
       * intent: `annotDicts` returns no `imageSrc` for an encoding it cannot
       * turn into a data URL (CMYK JPEG, CCITT, an indexed palette). An `image`
       * markup with no `src` would draw nothing, which is the defect again with
       * a different type name — so those stay rectangles, visibly wrong rather
       * than invisibly empty.
       */
      if (a.intent === "SquareImage" && a.imageSrc) {
        return { ...common, type: "image", src: a.imageSrc, ...box } as Markup;
      }
      return { ...common, type: "rectangle", ...box } as Markup;
    }
    case "Circle": {
      /**
       * ⚠⚠ **`/IT /CircleArc` makes this an OPEN CURVE, and importing it as an
       * ellipse drew a closed loop where the author drew a quarter arc.** Revu
       * models its Arc tool exactly as ISO 32000 allows — a `/Circle` whose
       * inscribed ellipse is cut down to the sweep between `/Angle1` and
       * `/Angle2` — so the intent is not decoration here, it is the difference
       * between the shape drawn and a shape nobody drew.
       *
       * ⚠ The angle convention is MEASURED, not assumed. `BB_tools.pdf`'s
       * 180→270 arc has an appearance stream running from `(cx - rx, cy)` to
       * `(cx, cy - ry)` through the lower-left quadrant; its 90→180 arc runs
       * from `(cx, cy + ry)` to `(cx - rx, cy)` through the upper-left. Both fix
       * the same reading: degrees counterclockwise from +x, sweeping from
       * `/Angle1` to `/Angle2`.
       *
       * ⚠⚠ **REVU'S ARC IS ELLIPTICAL AND OURS IS CIRCULAR**, so this is lossy
       * and the loss is bounded rather than hidden: our arc is a circle through
       * three points, and the two fixtures' arcs are 3.04:1 and 1.30:1
       * ellipses. Measured deviation of the fitted circle from the true curve:
       * **2.95 pt** and **1.24 pt**, ~1–2% of each shape's own size. That is a
       * deliberate trade — an open curve slightly off beats a closed one badly
       * off — and `arcRevuGeometry.test.ts` pins the numbers so the trade
       * cannot quietly grow.
       */
      const a1 = a.angle1;
      const a2 = a.angle2;
      if (a.intent === "CircleArc" && a1 !== undefined && a2 !== undefined) {
        // ⚠ In USER space, then mapped back — the angles are stated in the
        // page's own coordinates, so rotating the page must rotate the arc with
        // it rather than reinterpreting its angles.
        const rr = a.rect ?? [0, 0, 0, 0];
        const ux0 = rr[0] + inset[0], uy0 = rr[1] + inset[1];
        const ux1 = rr[2] - inset[2], uy1 = rr[3] - inset[3];
        const ecx = (ux0 + ux1) / 2, ecy = (uy0 + uy1) / 2;
        const erx = Math.abs(ux1 - ux0) / 2, ery = Math.abs(uy1 - uy0) / 2;
        // ⚠ A sweep that wraps past 0° (e.g. 270→90) would otherwise give a
        // midpoint on the far side of the circle — the wrong half of the arc.
        const end = a2 > a1 ? a2 : a2 + 360;
        const at = (deg: number) => {
          const t = (deg * Math.PI) / 180;
          return back({ x: ecx + erx * Math.cos(t), y: ecy + ery * Math.sin(t) });
        };
        const p1 = at(a1);
        const pm = at((a1 + end) / 2);
        const p2 = at(end);
        const arc = {
          ...common, type: "arc",
          x1: p1.x, y1: p1.y, x2: p2.x, y2: p2.y, mx: pm.x, my: pm.y,
        } as Markup;
        /**
         * ⚠⚠ **The control point is moved to the fitted circle's APEX, and that
         * is what makes the round trip a fixed point.**
         *
         * Three points determine the circle, so replacing the middle one with
         * another point on the same arc changes NOTHING about the curve — the
         * centre, radius, start and sweep are identical. But the ellipse's
         * mid-angle point is not the circle's mid-sweep point, and the exporter
         * can only state two angles: a reader rebuilding from them takes the
         * apex. Without this the first save moved `mx`/`my` by ~4 pt along a
         * curve that had not changed at all, and `revuFixtureDrift` reported it
         * as a loss — correctly, since a field did move.
         *
         * ⚠ Verified rather than reasoned: with this, one save/reopen of
         * `BB_test.pdf`'s arc reproduces the same circle to every decimal and
         * `arcPoints` deviates by **0.000000 pt**.
         */
        const fit = arcCircle(arc as ArcMarkup);
        if (fit) {
          const apex = fit.start + fit.sweep / 2;
          (arc as ArcMarkup).mx = fit.cx + fit.r * Math.cos(apex);
          (arc as ArcMarkup).my = fit.cy + fit.r * Math.sin(apex);
        }
        return arc;
      }
      return {
        ...common, type: "ellipse",
        cx: box.x + box.width / 2, cy: box.y + box.height / 2,
        rx: box.width / 2, ry: box.height / 2, angle: 0,
      } as Markup;
    }
    case "Line": {
      // The dictionary's /L first: pdf.js's lineCoordinates are normalized into
      // min/max corners, which is not the line the author drew.
      const L = a.rawLine ?? a.lineCoordinates;
      if (!L || L.length < 4) return null;
      const s = back({ x: L[0], y: L[1] });
      const e = back({ x: L[2], y: L[3] });
      // A line with an end style is an arrow to us; a plain one stays a line.
      const endings = a.lineEndings ?? [];
      const headed = endings.some((x) => x && x !== "None");
      /**
       * `/IT /LineDimension` means this line IS a measurement — importing it as
       * a plain line throws the quantity away.
       *
       * ⚠⚠ **REVU WRITES THIS INTENT FOR TWO DIFFERENT TOOLS**, and `/Measure`
       * is the only discriminator. Measured on `BB_test.pdf` 2026-08-19: three
       * `/IT /LineDimension` annotations — two `/Subj (Dimension)` with NO
       * `/Measure`, one `/Subj (Length Measurement)` WITH one. Both Dimensions
       * imported as Length measurements and joined the takeoff quantities, and
       * had for months.
       *
       * ⚠⚠ **Branching on `/Measure` ALONE was built once and reverted, because
       * it makes things worse.** Our own exporter used to write
       * `/IT /LineDimension` with no `/Measure` on every uncalibrated save, so
       * an uncalibrated file of ours was byte-for-byte in the same state as a
       * Revu Dimension. `revuFixtureDrift` caught the result: `length →
       * lengthdim` by generation 1. Corrupting a quantity on every save of our
       * own file is worse than importing a foreign Dimension as a measurement.
       *
       * ⚠ **§5.1 is what made the discriminator real.** The exporter no longer
       * writes an intent it cannot back with a scale: an uncalibrated length of
       * ours now carries `/AmedIntent` and NO `/IT`, so `intentPrivate` says
       * "this file is ours" and the two cases are finally distinguishable.
       *
       *   `/IT` + `/Measure`   → Revu's Length Measurement  → `length`
       *   `/IT`, no `/Measure` → Revu's Dimension tool      → `lengthdim`
       *   `/AmedIntent`        → OUR uncalibrated export    → `length`
       */
      if (MEASURE_BY_INTENT[a.intent ?? ""] === "length") {
        // ⚠ `/AmedOffset` is ours and exists only on a dimension, so it settles
        // the case for our OWN files before the Revu heuristic is consulted.
        const ours = a.offset !== undefined;
        const dim = ours || !(a.hasMeasure || a.intentPrivate);
        if (!dim) return { ...common, type: "length", x1: s.x, y1: s.y, x2: e.x, y2: e.y } as Markup;
        return {
          ...common, type: "lengthdim",
          x1: s.x, y1: s.y, x2: e.x, y2: e.y,
          // ⚠ Zero for a FOREIGN dimension, and that is a statement about the
          // geometry rather than a default: Revu's Dimension draws its line
          // THROUGH the two points it measures, so the stand-off is nought.
          // `offset` is required on the type, and a `lengthdim` that arrived
          // without one failed its own interface — caught by the XFDF sweep,
          // which reported `offset: undefined → 0` the moment dimensions began
          // importing at all.
          offset: a.offset ?? 0,
          ...(a.manual ? { manual: true } : {}),
          ...(a.manualText ? { manualText: a.manualText } : {}),
        } as Markup;
      }
      if (!headed) return { ...common, type: "line", x1: s.x, y1: s.y, x2: e.x, y2: e.y } as Markup;
      const style = endings.find((x) => x && x !== "None") ?? "ClosedArrow";
      return {
        ...common, type: "arrow",
        x1: s.x, y1: s.y, x2: e.x, y2: e.y,
        arrowHead: (ARROW_HEAD[style] ?? "arrow") as Markup["arrowHead"],
      } as Markup;
    }
    case "PolyLine": {
      const p = pts(a.vertices);
      if (p.length < 2) return null;
      // /IT /PolyLineDimension is a Polylength (multi-segment) measurement.
      if (MEASURE_BY_INTENT[a.intent ?? ""] === "polylength")
        // Revu labels every segment of a multi-length as well as the total —
        // see `fixtures/BB_TEST_P2.png`, where the run reads 3'-7 1/2" · 0'-10 3/4"
        // · 3'-3 1/4" alongside a 7'-9 3/4" total. Ours defaults segments off, so
        // an imported takeoff lost the per-part breakdown entirely.
        return { ...common, type: "polylength", points: p, closed: false, showSegmentLabels: true } as Markup;
      return { ...common, type: "polyline", points: p } as Markup;
    }
    case "Polygon": {
      const p = pts(a.vertices);
      if (p.length < 3) return null;
      const intent = MEASURE_BY_INTENT[a.intent ?? ""];
      // /PolygonDimension = Area takeoff. /PolygonCount = a Count marker drawn as
      // a shape — ours is a point, so it lands at the shape's centre and keeps
      // the shape's own tally in `count`.
      if (intent === "area") return { ...common, type: "area", points: p } as Markup;
      if (intent === "count") {
        const cx = p.reduce((n, q) => n + q.x, 0) / p.length;
        const cy = p.reduce((n, q) => n + q.y, 0) / p.length;
        const style = COUNT_STYLE[a.countStyle ?? ""];
        return { ...common, type: "count", x: cx, y: cy, ...(style ? { countStyle: style } : {}) } as Markup;
      }
      return { ...common, type: "polygon", points: p } as Markup;
    }
    case "Ink": {
      // Every stroke of the ink is flattened into one pen path — our pen markup
      // is a single path, so a multi-stroke ink loses its stroke boundaries.
      const p = (a.inkLists ?? []).flatMap((l) => pts(l as number[]));
      return p.length >= 2 ? ({ ...common, type: "pen", points: p } as Markup) : null;
    }
    case "FreeText": {
      // Revu's FLAG tool is a FreeText whose /Subj is "Flag" — a filled banner
      // with its caption inside it, and no /CL. Imported as plain text it kept
      // the caption and lost the banner, which was worse than losing the whole
      // thing: /DA colours that caption WHITE to read on the banner, so what
      // reached the sheet was white text on nothing. We have a flag markup whose
      // glyph is the same family of shape, and it belongs in the Flags panel.
      if (/^flag$/i.test(a.subject ?? "")) {
        return { ...common, type: "flag", ...box, label: text } as Markup;
      }
      // A FreeText with /CL is a CALLOUT: the leader is what ties a cloud or a
      // detail to the comment about it. Importing it as a bare text box left the
      // cloud and its comment on the sheet with nothing joining them.
      const leader = calloutLeader(a.calloutLine, back);
      if (leader) {
        const da0 = a.defaultAppearanceData ?? null;
        const fc0 = da0?.fontColor ? Array.from(da0.fontColor as ArrayLike<number>) : null;
        return {
          ...common, type: "callout", ...box,
          content: text,
          fontFamily: fontFamilyOf(da0?.fontName),
          fontSize: da0?.fontSize && da0.fontSize > 0 ? da0.fontSize : 12,
          textColor: fc0 && fc0.length >= 3 ? hex(fc0, "#111111") : "#111111",
          bold: /bold/i.test(da0?.fontName ?? ""),
          italic: /italic|oblique/i.test(da0?.fontName ?? ""),
          underline: false,
          align: ALIGN_BY_Q[a.textAlignment ?? 0] ?? "left",
          lineHeight: 1.2,
          leaders: [leader],
          // No /LE means a plain line, NOT our default filled arrow — that is
          // exactly how Revu writes a Cloud+ leader.
          leaderEnd: LEADER_END[a.lineEnding ?? ""] ?? "none",
          ...calloutFrame(a, box, back),
          ...calloutBorderOff(a),
          ...calloutLeaderColor(a),
        } as Markup;
      }
      // Appearance comes from /DA, NOT /C. /C is the annotation's background
      // colour (usually absent), so using it made every Revu label near-black at
      // a fixed 12pt when the file said red at 18 / 10.4 / 9.15pt.
      const da = a.defaultAppearanceData ?? null;
      const fc = da?.fontColor ? Array.from(da.fontColor as ArrayLike<number>) : null;
      return {
        ...common, type: "text", ...box,
        content: text,
        fontFamily: fontFamilyOf(da?.fontName),
        fontSize: da?.fontSize && da.fontSize > 0 ? da.fontSize : 12,
        textColor: fc && fc.length >= 3 ? hex(fc, "#111111") : "#111111",
        bold: /bold/i.test(da?.fontName ?? ""),
        italic: /italic|oblique/i.test(da?.fontName ?? ""),
        underline: false,
        // A GROUPED FreeText is a tool-chest stamp's label — a bubble number, a
        // keynote — and Revu composes it centred in a box that FRAMES it. /Q
        // describes paragraph alignment, which is not what a one-character stamp
        // label is, so left-top placement put every bubble's digit in its corner.
        align: a.groupId ? "center" : ALIGN_BY_Q[a.textAlignment ?? 0] ?? "left",
        lineHeight: 1.2,
        ...(a.groupId ? { vAlign: "middle" as const } : {}),
        // Revu's Text Box / Keynote tools are a FreeText WITH a frame; a plain
        // FreeText has /BS width 0. Only the framed ones draw a box.
        ...((strokeWidthOf(a) ?? 0) > 0 ? { boxed: true } : {}),
      } as Markup;
    }
    case "Text":
      // Sticky note. Its body is the annotation's /Contents.
      return { ...common, type: "note", ...box, content: text } as Markup;
    /**
     * §1426-1432 — the four text markups. All carry `/QuadPoints` over the same
     * geometry and differ only in how they draw, so all four import to one model
     * type with a `textStyle`.
     *
     * ⚠⚠ `/Underline`, `/StrikeOut` and `/Squiggly` previously fell through to
     * the `default` below and were reported as unmodellable — so a Revu file's
     * underlines arrived as a skipped-subtype count rather than as markups. They
     * were never silently dropped (that reporting is why this was findable), but
     * they were not editable either.
     */
    case "Underline":
    case "StrikeOut":
    case "Squiggly":
    case "Highlight": {
      // A text highlight. The first quad if there is one — a wrapped highlight is
      // expanded per line by `markupsFromAnnot`; /Rect alone would cover the gaps
      // between lines.
      const q = quadBoxes(a.quadPoints);
      const b = q.length ? q[0] : null;
      const geom = b
        ? (() => {
            const c0 = back({ x: b.x, y: b.y });
            const c1 = back({ x: b.x + b.width, y: b.y + b.height });
            return {
              x: Math.min(c0.x, c1.x), y: Math.min(c0.y, c1.y),
              width: Math.abs(c1.x - c0.x), height: Math.abs(c1.y - c0.y),
            };
          })()
        : box;
      const style = TEXT_MARKUP_STYLE[a.subtype ?? "Highlight"] ?? "highlight";
      return {
        ...common,
        type: "highlight",
        // ⚠ Only for the three non-default styles — see the XFDF parser for why
        // an explicit `"highlight"` is deliberately not written.
        ...(style === "highlight" ? {} : { textStyle: style }),
        ...geom,
        /**
         * A highlighter reads as a translucent wash — the annotation's /C is the
         * wash colour, not an outline.
         *
         * ⚠⚠ The other three are LINES, not washes: an underline drawn as a
         * filled box would black out the text it underlines. Their `/C` is the
         * stroke colour, and the default is black rather than yellow because
         * that is what Revu and Acrobat write.
         */
        ...(style === "highlight"
          ? { fillColor: hex(a.color, "#ffff00"), fillOpacity: 1, noStroke: true }
          : { strokeColor: hex(a.color, "#000000"), fillColor: null, fillOpacity: 0 }),
      } as Markup;
    }
    default:
      // Stamp, Highlight, Widget, FileAttachment, … — no faithful mapping yet.
      // They stay in the file (we never rewrite the source page's own annots),
      // they're just not editable here.
      return null;
  }
}

/** Convert a page's annotations, reporting the subtypes we couldn't model. */
export function markupsFromAnnots(
  annots: RawAnnot[],
  page: number,
  opts: AnnotImportOptions,
): AnnotImportResult {
  const markups: Markup[] = [];
  const skipped = new Map<string, number>();
  const consumed: string[] = [];
  for (const a of annots) {
    // Form fields are the Forms subsystem's business, not markup.
    if (a.fieldType) continue;
    // A review-state reply is METADATA about another markup (§12.5.6.4). Its
    // subtype is /Text, so importing it would put a stray sticky note on top of
    // every markup anyone had reviewed. Consumed, not "skipped": we understood
    // it completely and applied it to the parent, so reporting it as
    // unsupported would be wrong.
    if (a.isStateReply) {
      if (a.id) consumed.push(a.id);
      continue;
    }
    /**
     * ⚠⚠ **A COMMENT REPLY IS NOT A MARKUP EITHER.** Measured 2026-08-20: a
     * markup with two replies imported as THREE markups — the shape plus two
     * stray sticky notes stacked at its corner, because a reply's `/Rect` is
     * degenerate — and a save then wrote those notes out AGAIN beside the
     * untouched originals, **pinning another duplicate pair onto the drawing
     * every time.** `docs/REPLIES.md`.
     *
     * ⚠ `consumed`, not `skipped`, and the distinction is deliberate: we
     * recognised it exactly, and reporting a reply as an unsupported subtype
     * would send the next reader looking for a missing `/Text` importer.
     *
     * ⚠⚠ **The thread is NOT destroyed.** We do not model replies yet, and the
     * originals pass through a save untouched, so the conversation survives in
     * the file — it is simply not shown here. Owner's call: keep it in the file
     * rather than folding it into `comments`, which is a different field and
     * could not be un-merged afterwards.
     */
    if (a.isReply) {
      if (a.id) consumed.push(a.id);
      continue;
    }
    const ms = markupsFromAnnot(a, opts);
    if (ms.length) {
      for (const m of ms) {
        // The state rides on the PARENT's dict entry, put there by annotDicts.
        markups.push({ ...m, page, ...(a.reviewState ? { status: a.reviewState } : {}) });
      }
      if (a.id) consumed.push(a.id);
    } else skipped.set(a.subtype ?? "Unknown", (skipped.get(a.subtype ?? "Unknown") ?? 0) + 1);
  }
  attachCalloutLeaders(markups);
  attachConnectorLines(markups);
  return { markups, skipped: [...skipped].map(([subtype, count]) => ({ subtype, count })), consumed };
}

/**
 * Bind each imported callout's leader to the markup it points at.
 *
 * Revu's Cloud+ is a cloud and a callout GROUPED together, and its leader is
 * attached to the cloud — move or stretch the cloud in Revu and the leader
 * follows. Imported without that link the leader ends at a fixed point, so the
 * first time the cloud moved the leader pointed at empty paper.
 *
 * The target is the callout's own group sibling: the group is Revu's statement
 * that these belong together, so no geometric guessing is needed. A shape is
 * preferred over text — a Cloud+ group holds the cloud and the callout, and the
 * leader points at the cloud, never at a caption. Groups with no sibling shape
 * (a plain callout) are left with a free tip.
 */
function attachCalloutLeaders(markups: Markup[]): void {
  const byGroup = new Map<string, Markup[]>();
  for (const m of markups) {
    if (!m.groupId) continue;
    const list = byGroup.get(m.groupId);
    if (list) list.push(m);
    else byGroup.set(m.groupId, [m]);
  }
  for (const m of markups) {
    if (m.type !== "callout" || !m.groupId) continue;
    const siblings = (byGroup.get(m.groupId) ?? []).filter((s) => s.id !== m.id);
    if (!siblings.length) continue;
    // A cloud/shape over a text sibling: the leader points at the marked-up
    // area, not at another label.
    const target =
      siblings.find((s) => s.type === "polygon" || s.type === "area") ??
      siblings.find((s) => s.type !== "text" && s.type !== "callout") ??
      siblings[0];
    if (target) m.leaderAttach = m.leaders.map(() => target.id);
  }
}

/** Types this importer can produce — for tests and for the import report. */
export const IMPORTABLE: readonly MarkupType[] = [
  "rectangle", "ellipse", "line", "arrow", "polyline", "polygon", "pen", "text", "note", "highlight",
] as const;
