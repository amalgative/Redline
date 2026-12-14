import type { CalloutMarkup, CountMarkup, Markup, Point } from "../scene/markup";
import { markupBounds } from "../scene/markup";
import { isNamedDash } from "../render/dash";
import type { PdfBox, Quarter } from "../export/pageTransform";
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
  maxLen?: number | null;
  multiLine?: boolean;
  comb?: boolean;
  multiSelect?: boolean;
  fieldFlags?: number;
  defaultFieldValue?: string | string[] | null;
  buttonValue?: string | null;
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
export const hex = (c: Uint8ClampedArray | number[] | null | undefined, fallback: string): string => {
  if (!c || c.length < 3) return fallback;
  const isUnit = !(c instanceof Uint8ClampedArray) && Array.from(c).every((v) => v >= 0 && v <= 1);
  const scale = isUnit ? 255 : 1;
  const h = (v: number) =>
    Math.max(0, Math.min(255, Math.round(v * scale))).toString(16).padStart(2, "0");
  return `#${h(c[0])}${h(c[1])}${h(c[2])}`;
};


/** Flat `[x,y,x,y,…]` or `[{x,y},…]` → points. */
export function toPoints(v: number[] | { x: number; y: number }[] | undefined): Point[] {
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
export function strokeWidthOf(a: RawAnnot): number | undefined {
  return a.borderWidth ?? a.borderStyle?.width;
}

/**
 * The file's dash array, when it is not what our named style would draw.
 *
 * ⚠ A `/BS /S` that is not DASHED carries no pattern whatever its `/D` says —
 * pdf.js fills in a default `[3]` for every annotation, which is the trap
 * `lineStyleOf` documents below.
 */
export function carriedDash(a: RawAnnot): { dashArray?: number[] } {
  if (a.cloud || a.borderStyle?.style !== 2) return {};
  const d = a.borderStyle?.dashArray;
  if (!d?.length || !d.some((n) => n > 0)) return {};
  const style = lineStyleOf(a);
  return isNamedDash(style, d) ? {} : { dashArray: [...d] };
}

export function lineStyleOf(a: RawAnnot): Markup["lineStyle"] {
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
export const MEASURE_BY_INTENT: Record<string, "length" | "polylength" | "area" | "count"> = {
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
export const INTERPRETED_BY_INTENT: Record<string, "diameter" | "radius" | "angle"> = {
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
export const COUNT_STYLE: Record<string, NonNullable<CountMarkup["countStyle"]>> = {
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
export function calloutLeader(cl: number[] | undefined, back: (p: Point) => Point): Point[] | null {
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
export function drawnByOutline(a: RawAnnot): boolean {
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
export function hasInterior(a: RawAnnot): boolean {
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
export const BORDER_CAN_BE_ABSENT: ReadonlySet<string> = new Set(["Square", "Circle", "Polygon"]);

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
export function calloutLeaderColor(a: RawAnnot): { leaderColor: string } | Record<string, never> {
  const c = a.leaderColor;
  return typeof c === "string" && /^#[0-9a-f]{6}$/i.test(c) ? { leaderColor: c.toLowerCase() } : {};
}

/** `/Q` quadding → our alignment. */
export const ALIGN_BY_Q: Record<number, "left" | "center" | "right"> = { 0: "left", 1: "center", 2: "right" };

/** A `/DA` font resource name → a family we can render. Revu writes the base-14
 *  short names ("Helv", "TiRo"); anything unknown falls back rather than
 *  rendering in a font the user never chose. */
export function fontFamilyOf(name: string | undefined): string {
  const n = (name ?? "").toLowerCase();
  if (n.startsWith("ti") || n.includes("times")) return "Times New Roman";
  if (n.startsWith("co") || n.includes("courier")) return "Courier New";
  return "Helvetica";
}

/** `/LE` line endings → our arrowhead names. */
export const ARROW_HEAD: Record<string, string> = {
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
export function quadBoxes(q: ArrayLike<number> | null | undefined): { x: number; y: number; width: number; height: number }[] {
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


/** `/LE` names → our leader endings. Absent maps to "none" at the call site,
 *  because a callout with no /LE is a plain line in every writer we have seen. */
export const LEADER_END: Record<string, NonNullable<CalloutMarkup["leaderEnd"]>> = {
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
export function attachConnectorLines(markups: Markup[]): void {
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
export function calloutFrame(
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

export function amedModelFields(a: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const k of AMED_FIELDS) if (a[k] !== undefined) out[k] = a[k];
  return out;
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
export function attachCalloutLeaders(markups: Markup[]): void {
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
