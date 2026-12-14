import type { ArcMarkup, Markup, MarkupType, Point } from "../scene/markup";
import { arcCircle } from "../scene/markup";
import { TEXT_MARKUP_STYLE } from "../export/pdfAnnots";
import { applyMatrix, userToCanonical, type Matrix } from "../export/pageTransform";
import { parsePdfDate } from "../pdfDate";
import {
  ALIGN_BY_Q,
  amedModelFields,
  ARROW_HEAD,
  attachCalloutLeaders,
  attachConnectorLines,
  BORDER_CAN_BE_ABSENT,
  calloutBorderOff,
  calloutFrame,
  calloutLeader,
  calloutLeaderColor,
  carriedDash,
  COUNT_STYLE,
  drawnByOutline,
  fontFamilyOf,
  hasInterior,
  hex,
  INTERPRETED_BY_INTENT,
  LEADER_END,
  lineStyleOf,
  MEASURE_BY_INTENT,
  quadBoxes,
  strokeWidthOf,
  toPoints,
  widthBehindNoStroke,
  type AnnotImportOptions,
  type AnnotImportResult,
  type RawAnnot,
} from "./pdfAnnotHelpers";

export { calloutBorderOff, widthBehindNoStroke };
export type { AnnotImportOptions, AnnotImportResult, RawAnnot } from "./pdfAnnotHelpers";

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


/** Types this importer can produce — for tests and for the import report. */
export const IMPORTABLE: readonly MarkupType[] = [
  "rectangle", "ellipse", "line", "arrow", "polyline", "polygon", "pen", "text", "note", "highlight",
] as const;
