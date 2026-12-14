import type { Markup, MarkupType, Point, PolyVertex } from "../scene/markup";
import { arcPoints, markupBounds, polyChain } from "../scene/markup";
import { TEXT_MARKUP_SUBTYPE } from "./pdfAnnots";
import { formatPdfDate } from "../pdfDate";
import { serializeSpans, type TextSpan } from "../scene/textSpan";
import { normalizePattern } from "../palettes/hatchSets";
import { normalizeStyle } from "../palettes/lineStyleSets";
import { type Matrix } from "./pageTransform";
import {
  AMED_NS,
  dashesFor,
  esc,
  isExportable,
  mapPt,
  matrixFor,
  n,
  NO_CHIP,
  NOT_XFDF,
  TIER_A,
  TIER_B,
  TIER_C,
  TIER_D,
  XFDF_NS,
  type XfdfExportOptions,
  type XfdfExportResult,
} from "./xfdf/shared";
import { parseXfdf } from "./xfdf/parse";

export { AMED_NS, NOT_XFDF, parseXfdf, TIER_A, TIER_B, TIER_C, TIER_D, XFDF_NS };
export type { PageSpace, XfdfExportOptions, XfdfExportResult, XfdfImportResult } from "./xfdf/shared";
const attr = (name: string, value: string | number | undefined | null): string =>
  value === undefined || value === null || value === "" ? "" : ` ${name}="${esc(String(value))}"`;

/** `#rrggbb`, lowercased — XFDF colours are hex triplets. */
function hex(color: string): string {
  const h = color.replace("#", "").trim();
  const full = h.length === 3 ? h.replace(/./g, (c) => c + c) : h;
  return `#${full.slice(0, 6).toLowerCase()}`;
}


/** `/LE` line endings for an arrowhead (conformance doc §Already standard). */
const LINE_END: Record<string, string> = {
  arrow: "ClosedArrow",
  open: "OpenArrow",
  dot: "Circle",
  bar: "Butt",
  none: "None",
};
/** XFDF `flags`, a comma list. Locked/hidden are standard annotation flags. */
function flagsFor(m: Markup): string | undefined {
  const f: string[] = ["print"];
  if (m.hidden) f.push("hidden");
  if (m.locked) f.push("locked");
  return f.join(",");
}

// ── Export ───────────────────────────────────────────────────────────────────
/** `rect` = the markup's bounds in user space, as XFDF wants it (x1,y1,x2,y2). */
function rectAttr(m: Markup, mat: Matrix | null): string {
  const b = markupBounds(m);
  const a = mapPt(mat, { x: b.minX, y: b.minY });
  const c = mapPt(mat, { x: b.maxX, y: b.maxY });
  return `${n(Math.min(a.x, c.x))},${n(Math.min(a.y, c.y))},${n(Math.max(a.x, c.x))},${n(Math.max(a.y, c.y))}`;
}

/**
 * `fringe` — XFDF's name for the PDF `/RD` array: how far `rect` is inflated
 * past the markup's own box, as `[left, bottom, right, top]`.
 *
 * ⚠⚠ **Never written, and it cost every callout its text box.** `rect` is
 * `markupBounds`, which for a callout encloses the LEADER as well as the frame —
 * so the importer, reading `rect` as the box, produced a text box several times
 * its real size and in the wrong place. Measured on `BB_test.pdf`'s callouts:
 * 35×27 pt came back **107×68**, having moved 51 pt left and 10 pt down. The PDF
 * path has recorded this in `/RD` all along; the XFDF path simply had no
 * equivalent, which is how the same markup survived one format and not the other.
 *
 * ⚠ Emitted only when it is non-zero, so an ordinary text box gains nothing.
 */
function fringeAttr(m: Markup, mat: Matrix | null): string {
  if (m.type !== "callout") return "";
  const b = markupBounds(m);
  const t0 = mapPt(mat, { x: m.x, y: m.y });
  const t1 = mapPt(mat, { x: m.x + m.width, y: m.y + m.height });
  const r0 = mapPt(mat, { x: b.minX, y: b.minY });
  const r1 = mapPt(mat, { x: b.maxX, y: b.maxY });
  const [rx0, ry0] = [Math.min(r0.x, r1.x), Math.min(r0.y, r1.y)];
  const [rx1, ry1] = [Math.max(r0.x, r1.x), Math.max(r0.y, r1.y)];
  const [tx0, ty0] = [Math.min(t0.x, t1.x), Math.min(t0.y, t1.y)];
  const [tx1, ty1] = [Math.max(t0.x, t1.x), Math.max(t0.y, t1.y)];
  const v = [tx0 - rx0, ty0 - ry0, rx1 - tx1, ry1 - ty1];
  if (v.every((k) => Math.abs(k) < 1e-6)) return "";
  return attr("fringe", v.map(n).join(","));
}

/** Attributes every markup annotation carries. R4: identity travels in `name`. */
function commonAttrs(m: Markup, mat: Matrix | null): string {
  return (
    attr("page", m.page) +
    attr("name", m.id) +
    attr("rect", rectAttr(m, mat)) +
    fringeAttr(m, mat) +
    attr("title", m.author) +
    attr("subject", m.subject) +
    attr("creationdate", formatPdfDate(m.createdAt)) +
    attr("date", formatPdfDate(m.createdAt)) +
    attr("color", hex(m.strokeColor)) +
    (m.fillColor ? attr("interior-color", hex(m.fillColor)) : "") +
    attr("opacity", n(m.strokeOpacity)) +
    attr("width", n(m.noStroke ? 0 : m.strokeWidth)) +
    (dashesFor(m) ? ` style="dash"${attr("dashes", dashesFor(m))}` : "") +
    attr("flags", flagsFor(m))
  );
}

/** Our fields with no standard home, all namespaced (R1). */
function amedAttrs(m: Markup): string {
  let s = attr("amed:type", m.type) + attr("amed:lineStyle", m.lineStyle);
  /**
   * ⚠⚠ **Gated on `fillColor`, this lost the opacity of everything that has one
   * without one** — the identical defect `pdfAnnots.ts` had, in the other
   * exporter. A Revu freetext, callout, flag, area and polygon all carry an
   * authored fill opacity with no fill colour of their own, and the importer
   * below defaults to 0.2, so 55 of the fixture's 72 markups changed opacity on
   * a round trip. An AREA takeoff went from **1 to 0**: fully opaque to
   * invisible.
   *
   * ⚠ Both exporters made the same assumption independently, which is the third
   * time this repo has paid for the two paths reasoning about a markup
   * separately. `xfdfSweep.test.ts` could not see it because its samples set a
   * fill colour whenever they set an opacity.
   */
  if (m.fillOpacity !== undefined) s += attr("amed:fillOpacity", n(m.fillOpacity));
  if (m.layerId) s += attr("amed:layerId", m.layerId);
  if (m.status) s += attr("amed:status", m.status);
  if (m.groupId) s += attr("amed:groupId", m.groupId);
  if (m.checked) s += attr("amed:checked", "true");
  if (m.comments) s += attr("amed:comments", m.comments);
  if (m.depth !== undefined) s += attr("amed:depth", n(m.depth));
  // §1061 — signed, so a drop survives as a negative rather than as an absence.
  if (m.riseDrop !== undefined) s += attr("amed:riseDrop", n(m.riseDrop));
  /* §"Hatch / fill patterns". ⚠ XFDF has no standard hatch, so this is our
     own namespaced attribute — the same treatment `riseDrop` above gets. */
  if (m.hatch !== undefined) s += attr("amed:hatch", String(m.hatch));
  if (m.hatchScale !== undefined) s += attr("amed:hatchScale", n(m.hatchScale));
  /* §796 — the custom pattern's snapshot, validated before it is written (`pdfAnnots.ts`'s rule). */
  {
    const ch = m.customHatch === undefined ? null : normalizePattern(m.customHatch);
    if (ch) s += attr("amed:customHatch", JSON.stringify(ch));
  }
  /* §725 — the custom line style's snapshot, on the same terms. */
  {
    const cl = m.customLine === undefined ? null : normalizeStyle(m.customLine);
    if (cl) s += attr("amed:customLine", JSON.stringify(cl));
  }
  /**
   * User-defined Markups List column values.
   *
   * ⚠⚠ **Lost on BOTH export paths until 2026-08-27** — this writer mentioned
   * `custom` zero times, and so did `pdfAnnots.ts`. Found by the completeness
   * guard added to `xfdfSweep.test.ts`, not by any gate.
   *
   * ⚠ JSON, matching `amed:replies` above rather than inventing a second shape
   * for composites in the same writer. Owner's call 2026-08-27: carry it. A
   * foreign reader cannot interpret our columns, but the trip that matters is
   * out to a consultant and BACK, and these are values the user typed.
   *
   * ⚠ Empty is ABSENT, not `{}` — a markup that never had column values must
   * not gain an empty map on a round trip.
   */
  if (m.custom && Object.keys(m.custom).length) s += attr("amed:custom", JSON.stringify(m.custom));
  // §966 — a declared slope changes every quantity, so losing it on export
  // would silently change the numbers a reviewer reads back.
  if (m.slope) s += attr("amed:slope", `${m.slope.unit}:${n(m.slope.value)}`);
  if (m.dashScale !== undefined) s += attr("amed:dashScale", n(m.dashScale));
  // ⚠ XFDF has no standard blend attribute, so this rides `amed:` like every
  // other model field the format cannot carry. The PDF path writes the real
  // `/BM`, which is what Revu reads.
  if (m.blend) s += attr("amed:blend", m.blend);
  // ⚠ A foreign file's own dash, carried verbatim. Space-separated like a PDF
  // `/D`, so the value reads the way the thing it records is written.
  if (m.dashArray?.length) s += attr("amed:dashArray", m.dashArray.join(" "));
  /**
   * The comment thread, as JSON in one attribute.
   *
   * ⚠⚠ **XFDF has no thread model we can use.** Adobe's format expresses a reply
   * as a sibling `<text>` element with `inreplyto`, which would mean emitting
   * replies as top-level markups — exactly the shape that made a reply import as
   * a stray sticky note, rebuilt in a second format. The `amed:` convention every
   * other unmappable field uses is the honest one here: a reader that does not
   * know the key ignores it, and ours round-trips exactly.
   *
   * ⚠ `esc` handles the quoting; the JSON is opaque to XFDF either way.
   */
  if (m.replies?.length) s += attr("amed:replies", JSON.stringify(m.replies));
  /**
   * ⚠⚠ A DIMENSION's own two fields, and neither is expressible in XFDF.
   *
   * `offset` is how far the dimension line sits from the measured points, and
   * `manual` says the label is authored rather than computed from a calibration.
   * A dimension that came back with `offset` undefined would fail its own type,
   * and one that lost `manual` would try to recompute its label from a
   * calibration the document may not have — silently changing what it reads.
   *
   * ⚠ Invisible until 2026-08-19: no IMPORT ever produced a `lengthdim`, so the
   * sweep that checks "nothing is lost through XFDF" had no dimension to lose
   * anything from. It failed the moment Revu's Dimension tool started importing
   * as one, which is the sweep working exactly as intended.
   */
  if (m.type === "lengthdim") {
    s += attr("amed:offset", n(m.offset));
    if (m.manual) s += attr("amed:manual", "true");
    if (m.manualText) s += attr("amed:manualText", m.manualText);
  }
  /**
   * ⚠ A callout's leader colour is independent of the box outline
   * (`strokeColor`), and absent means "fall back to it" — so this was not a
   * cosmetic loss but a silent RE-COLOURING: a leader drawn deliberately in a
   * different colour came back matching the box.
   *
   * ⚠⚠ Found by auditing an EXEMPTION I had written an hour earlier claiming
   * this was "covered by xfdf.test.ts". It appears in that file zero times. An
   * allow-list entry is a claim, and this one was never checked.
   */
  if (m.leaderColor) s += attr("amed:leaderColor", m.leaderColor);
  if (m.noStroke) s += attr("amed:noStroke", "true");
  /**
   * ⛔⛔ **THE REAL WIDTH, whenever the standard `width` cannot carry it.** `width` is
   * written as 0 for a markup whose outline is off, so the number it had was LOST — and
   * the reader's `amed:strokeWidth` slot had existed since Tier A with nothing ever
   * writing it.
   *
   * It stayed invisible until 2026-10-01, cutting 0.7.4: `e0604b5f` taught the PDF
   * importer that a callout's `/BS /W 0` is `{ noStroke: true, strokeWidth: 2 }` — the
   * outline off, the LEADER still drawn at the model default — and a callout's width
   * also sizes its leader (`calloutDrawsLeaders`). Through XFDF that 2 came back 0, so
   * the leader vanished. `xfdfFixtureSweep` caught it on the Linux host, over the four
   * real callouts in `BB_test.pdf`; it SKIPS on a machine without that fixture, which is
   * why every Mac run was green. `xfdfCalloutWidth.test.ts` needs no fixture.
   * ⚠ Also written for an explicit width of 0: on a callout that means "no leader", and
   * the reader must be able to tell it from a file that never recorded a width.
   */
  if (typeof m.strokeWidth === "number" && Number.isFinite(m.strokeWidth) && (m.noStroke || m.strokeWidth === 0)) {
    s += attr("amed:strokeWidth", n(m.strokeWidth));
  }
  const rot = (m as { rotation?: number }).rotation;
  if (rot) s += attr("amed:rotation", n(rot));
  /**
   * ⚠⚠ **AN ELLIPSE KEEPS ITS ROTATION IN `angle`, NOT `rotation`**, and this
   * line is why a rotated ellipse used to come back UPRIGHT. `markupRotation`
   * knows about the split — *"if (m.type === 'ellipse') return m.angle"* — but
   * the emitter above reads `.rotation` directly, which an ellipse never has.
   * So the value was silently dropped on every export.
   *
   * ⚠ It rides as its own key rather than being folded into `amed:rotation`,
   * because the model's two fields mean the same thing on different types and
   * collapsing them here would put `rotation` onto an ellipse on the way back —
   * a field `setMarkupRotation` and `markupRotation` would then disagree about.
   *
   * ⚠ Found while narrowing conformance item 1, by round-tripping an ellipse
   * rather than reasoning about it. `xfdfSweep.test.ts` had not covered `angle`
   * either, and now does.
   */
  if (m.type === "ellipse" && m.angle) s += attr("amed:angle", n(m.angle));
  /**
   * ⚠⚠ **Eight properties that reached the XML ZERO times**, found by sweeping
   * the round trip over the 72 REAL markups of `BB_test.pdf` rather than
   * over constructed samples. `xfdfSweep.test.ts` builds its own shapes, and a
   * synthetic sample only carries what its author set — so a field that only
   * ever arrives from a real file is invisible to it. Every one below is a
   * property a Revu drawing actually had and an export silently discarded.
   *
   * ⚠ Written as `amed:` because R1 forbids inventing in the default namespace
   * and none of these has a standard XFDF attribute. `vAlign` and `boxed` are
   * ours; `head` exists for line endings but not on `<freetext>`, so a callout's
   * leader ending has nowhere standard to go either.
   */
  const k = m as unknown as Record<string, unknown>;
  // Text box: vertical alignment (13 of the fixture's 17 text boxes had one)
  // and whether a frame is drawn round it.
  if (typeof k.vAlign === "string") s += attr("amed:vAlign", k.vAlign);
  if (k.boxed === true) s += attr("amed:boxed", "true");
  // A polylength that closes back on itself measures a PERIMETER, not a run.
  if (m.type === "polylength" && typeof k.closed === "boolean") s += attr("amed:closed", String(k.closed));
  /**
   * ⚠⚠ The same `measureAs` loss the PDF path had: a Diameter, an Angle and two
   * Radius measurements demoted to plain shapes, which is a takeoff losing its
   * QUANTITY. Fixed there by writing the standard `/IT` intent; XFDF's
   * `<circle>`/`<polygon>` carry no intent attribute at all, so it rides here.
   */
  if (typeof k.measureAs === "string") s += attr("amed:measureAs", k.measureAs);
  if (m.type === "callout") {
    // The leader's tip ending, its frame shape, and the frame's inset —
    // recorded rather than re-derived, exactly as the PDF path now does.
    if (typeof k.leaderEnd === "string") s += attr("amed:leaderEnd", k.leaderEnd);
    if (typeof k.frameShape === "string") s += attr("amed:frameShape", k.frameShape);
    const fi = k.frameInset as Record<string, number> | undefined;
    if (fi) s += attr("amed:frameInset", [fi.left, fi.bottom, fi.right, fi.top].map(n).join(","));
  }
  /**
   * ⚠ ATTACHMENT ids — which sibling markup an endpoint or leader is bound to.
   * Losing them does not move anything on export, so it looks harmless; what it
   * costs is that moving the target afterwards no longer drags the leader with
   * it, and the drawing quietly comes apart on the NEXT edit.
   *
   * ⚠ `null` is a real entry (that end is attached to nothing) and must survive
   * as a hole, so the list is joined on a separator with empty slots kept.
   */
  const attachOut = (v: unknown): string =>
    Array.isArray(v) ? v.map((x) => (typeof x === "string" ? x : "")).join(",") : "";
  if (Array.isArray(k.leaderAttach)) s += attr("amed:leaderAttach", attachOut(k.leaderAttach));
  if (Array.isArray(k.endAttach)) s += attr("amed:endAttach", attachOut(k.endAttach));
  s += measureLabelAttrs(m);
  return s;
}

/**
 * The types that carry measurement-label styling.
 *
 * ⚠⚠ **GATED BY TYPE, DELIBERATELY.** Emitting these wherever the field happens
 * to be set would put `tickStyle` on a plain `line` — the exact mistake made in
 * `exportPdf.ts` a day earlier, where `case "line": case "length":` shared a
 * block and every line markup silently gained end ticks in the saved file. A
 * property that belongs to five types is written for five types.
 */
const LABELLED = new Set(["length", "lengthdim", "polylength", "area", "count"]);

/**
 * `docs/XFDF_CONFORMANCE.md` item 6 — measurement label styling.
 *
 * ⚠⚠ **All fifteen used to be DROPPED**, which the doc recorded as a gap and
 * named the resolution for: *"entirely `amed:`, rendered via AP"*. Until this
 * landed, exporting a takeoff to XFDF and reading it back reset every label
 * style — and `labelComment` is text the user typed, so the round trip lost
 * CONTENT, not only formatting. Tier C had had the same treatment for
 * `countStyle` / `symbolId` / `label` since it was written; measurements never
 * got it.
 *
 * ⚠ Every one is written **only when defined**, because "absent" is a real
 * value for all of them and each has its own default — see `Markup`'s comments.
 * Two need more than the truthy test that suits the rest:
 *   - `showTotalLabel` defaults to SHOWN, so it is `false` that must survive.
 *     `if (m.showTotalLabel)` would have silently dropped the only setting the
 *     user can express here.
 *   - `labelBg` is `string | null | undefined`; see `NO_CHIP`.
 */
function measureLabelAttrs(m: Markup): string {
  if (!LABELLED.has(m.type)) return "";
  const k = m as unknown as Record<string, unknown>;
  let s = "";
  const str = (name: string) => {
    const v = k[name];
    if (typeof v === "string" && v !== "") s += attr(`amed:${name}`, v);
  };
  const numeric = (name: string) => {
    const v = k[name];
    if (typeof v === "number" && Number.isFinite(v)) s += attr(`amed:${name}`, n(v));
  };
  const flag = (name: string) => {
    if (k[name] === true) s += attr(`amed:${name}`, "true");
  };

  for (const name of ["tickStyle", "dimEnd", "labelColor", "labelPos", "labelComment", "labelCommentPos"]) {
    str(name);
  }
  for (const name of ["labelSize", "labelBgOpacity", "labelDx", "labelDy"]) numeric(name);
  for (const name of ["labelRotate", "labelGap", "showSegmentLabels", "showCentroid"]) flag(name);
  // ⚠ Defaults to true — the false case is the one worth carrying.
  if (k.showTotalLabel === false) s += attr("amed:showTotalLabel", "false");
  if (k.labelBg === null) s += attr("amed:labelBg", NO_CHIP);
  else if (typeof k.labelBg === "string" && k.labelBg !== "") s += attr("amed:labelBg", k.labelBg);
  return s;
}

/**
 * A `<freetext>` for either text-bearing type.
 *
 * ⚠ One definition of how our text becomes a FreeText — the font name carrying
 * bold/italic, `justification` carrying the alignment, and `amed:` carrying the
 * rest. Two copies is what let a callout lose its styling while a text box kept
 * it.
 */
function freeTextElement(
  m: Markup & { content: string; fontSize: number; textColor: string; fontFamily: string;
                lineHeight: number; bold: boolean; italic: boolean; underline: boolean;
                align: "left" | "center" | "right"; spans?: TextSpan[] },
  base: string,
  extra: string,
): string {
  const face = m.bold
    ? m.italic ? "HelveticaBoldOblique" : "HelveticaBold"
    : m.italic ? "HelveticaOblique" : "Helvetica";
  const da = `0 0 0 rg /${face} ${n(m.fontSize)} Tf`;
  const q = m.align === "center" ? 1 : m.align === "right" ? 2 : 0;
  return (
    `<freetext${base}${attr("amed:textColor", m.textColor)}${attr("amed:fontFamily", m.fontFamily)}` +
    `${attr("amed:lineHeight", n(m.lineHeight))}${attr("amed:underline", m.underline ? "true" : "")}` +
    // ⚠ Per-run typography (`scene/textSpan.ts`). `<contents>` keeps the
    // CHARACTERS — this is the paint over them — so a reader that ignores the
    // attribute still gets the whole text, in the box style, which is what it
    // got before spans existed. A uniform box writes no key at all.
    `${attr("amed:spans", serializeSpans(m.spans))}` +
    `${extra}${attr("justification", q)}>` +
    `<contents>${esc(m.content)}</contents>` +
    `<defaultappearance>${esc(da)}</defaultappearance>` +
    `</freetext>`
  );
}

const vertices = (pts: Point[], mat: Matrix | null): string =>
  pts.map((p) => { const q = mapPt(mat, p); return `${n(q.x)},${n(q.y)}`; }).join(";");

/**
 * §722 sidecar attributes for a poly whose `vertices` went out flattened:
 * `amed:poly` = the CONTROL vertices, `amed:arcs` = which of them are arcs.
 *
 * ⚠ Returns "" for a poly with no arc vertex, which is every poly written
 * before §722 — so existing output does not change by one byte.
 */
function polyArcAttrs(m: { points: PolyVertex[] }, mat: Matrix | null): string {
  const idx = m.points.map((v, i) => (v.arc ? i : -1)).filter((i) => i >= 0);
  if (idx.length === 0) return "";
  return attr("amed:poly", vertices(m.points, mat)) + attr("amed:arcs", idx.join(";"));
}

/** One markup → its XFDF element, or null when the type isn't Tier A. */
function elementFor(m: Markup, mat: Matrix | null): string | null {
  const base = commonAttrs(m, mat) + amedAttrs(m);
  const pt = (x: number, y: number) => mapPt(mat, { x, y });

  switch (m.type) {
    case "rectangle":
      return `<square${base}/>`;
    case "ellipse":
      return `<circle${base}/>`;
    case "line": {
      const a = pt(m.x1, m.y1);
      const b = pt(m.x2, m.y2);
      return `<line${base} start="${n(a.x)},${n(a.y)}" end="${n(b.x)},${n(b.y)}"/>`;
    }
    case "arrow": {
      // Standard <line> carries ONE segment with end styles; bends and extra
      // heads are ours, so the straight tail→head line is what foreign readers
      // see and the full geometry rides in amed: (rendered via AP once R2 lands).
      const a = pt(m.x1, m.y1);
      const b = pt(m.x2, m.y2);
      const head = LINE_END[m.arrowHead ?? "arrow"] ?? "ClosedArrow";
      let extra = "";
      if (m.waypoints?.length) extra += attr("amed:waypoints", vertices(m.waypoints, mat));
      if (m.branches?.length)
        extra += attr("amed:branches", m.branches.map((br) => vertices(br, mat)).join("|"));
      return (
        `<line${base}${extra} start="${n(a.x)},${n(a.y)}" end="${n(b.x)},${n(b.y)}" ` +
        `head="None" tail="${head}"/>`
      );
    }
    /**
     * §722 Convert Control Point. `vertices` carries the FLATTENED chain, so a
     * foreign reader draws the curve correctly — `/Polygon` and `/PolyLine`
     * have no per-vertex curvature concept, and a straight-chord polygon would
     * be the wrong SHAPE rather than a lossy one.
     *
     * ⚠⚠ Which means our own control vertices are no longer in `vertices`, so
     * they ride verbatim in `amed:poly`, with `amed:arcs` naming which of them
     * are arcs. Exactly the `amed:arc` pattern above, and for the same stated
     * reason: a curve reconstructed from its own flattening is
     * nearly-but-not the original, and editing it afterwards would move it.
     *
     * ⚠ Both attributes are emitted ONLY when a poly actually has an arc
     * vertex, so every file this repo has ever written stays byte-identical —
     * `polyChain` is the identity for a poly with no arcs.
     */
    case "polyline":
      return `<polyline${base}${polyArcAttrs(m, mat)} vertices="${vertices(polyChain(m), mat)}"/>`;
    case "polygon":
      return `<polygon${base}${polyArcAttrs(m, mat)} vertices="${vertices(polyChain(m), mat)}"/>`;
    case "pen":
      return `<ink${base}><inklist><gesture>${vertices(m.points, mat)}</gesture></inklist></ink>`;
    // ── Tier B: measurements ────────────────────────────────────────────────
    //
    // These were SKIPPED entirely until now, so exporting a takeoff to XFDF
    // silently dropped every measurement on the sheet. They go out as their
    // standard geometry element, which any reader draws correctly, with the
    // exact type in `amed:type` so our own round trip is lossless.
    //
    // ⚠ **The dimension INTENT is deliberately not emitted yet.**
    // docs/XFDF_CONFORMANCE.md pairs `/LineDimension` etc. with `/Measure`, and
    // the XFDF `<measure>` element's child schema is Adobe's, unverifiable from
    // here without Acrobat — the same caution the AP-stream note records, with
    // PDFBOX-4478 as the precedent. An intent WITHOUT a scale is worse than
    // neither: the reader recognises a dimension and confidently displays a
    // value computed in default units, i.e. a wrong number on a takeoff. So
    // until `<measure>` can be emitted correctly these read as plain shapes,
    // which is honest, and the real value rides in `amed:`.
    case "length":
    case "lengthdim": {
      const a = pt(m.x1, m.y1);
      const b = pt(m.x2, m.y2);
      return `<line${base} start="${n(a.x)},${n(a.y)}" end="${n(b.x)},${n(b.y)}"/>`;
    }
    case "polylength":
      return m.closed
        ? `<polygon${base} vertices="${vertices(m.points, mat)}"/>`
        : `<polyline${base} vertices="${vertices(m.points, mat)}"/>`;
    case "area": {
      // §645/§647 voids ride in amed: — no standard XFDF element expresses a
      // polygon with holes, and dropping them would silently INCREASE the
      // measured area on the way out.
      const holes = m.cutouts?.length
        ? attr("amed:cutouts", m.cutouts.map((c) => vertices(c, mat)).join("|"))
        : "";
      return `<polygon${base}${holes} vertices="${vertices(m.points, mat)}"/>`;
    }
    case "text":
      return freeTextElement(m, base, attr("amed:autoSize", m.autoSize === false ? "false" : ""));
    case "note":
      // `expanded` → /Open, per the conformance doc's Tier A row.
      return (
        `<text${base} icon="Comment"${attr("open", m.expanded ? "yes" : "no")}>` +
        `<contents>${esc(m.content)}</contents></text>`
      );
    case "image":
      // A stamp needs an AP stream to show anything (R2, next step). The data
      // rides in amed: so OUR round trip is lossless meanwhile; foreign readers
      // see a correctly-placed but empty stamp until appearance streams land.
      return `<stamp${base}${attr("amed:src", m.src)}/>`;
    // ── Tier C: app-semantic markers ────────────────────────────────────────
    //
    // Same bargain as `image`: a `<stamp>` in the right place, with the meaning
    // in `amed:` so our own round trip is lossless. Until this they were skipped
    // outright — and for a count that means an exported takeoff lost the tally
    // marks, i.e. the quantity itself.
    case "count":
      return (
        `<stamp${base}${attr("amed:countStyle", m.countStyle ?? "")}` +
        `${attr("amed:symbolSrc", m.symbolSrc ?? "")}` +
        `${attr("amed:symbolWidth", m.symbolWidth != null ? n(m.symbolWidth) : "")}` +
        `${attr("amed:symbolHeight", m.symbolHeight != null ? n(m.symbolHeight) : "")}/>`
      );
    case "symbol":
      return `<stamp${base}${attr("amed:symbolId", m.symbolId)}${attr("amed:label", m.label ?? "")}/>`;
    case "flag":
      return `<stamp${base}${attr("amed:label", m.label ?? "")}/>`;
    /**
     * ⚠ Item 5. A highlight made from a TEXT SELECTION carries `anchorX` /
     * `maxWidth` — the model's own record of which kind it is — and only that
     * kind is a text markup. A dragged box emitted as `<highlight>` would need
     * fabricated QuadPoints, claiming a selection that never happened.
     * `pdfAnnots.ts` splits them on exactly this test.
     */
    case "highlight": {
      const anchored = m.anchorX !== undefined && m.maxWidth !== undefined;
      const extra =
        attr("amed:anchorX", m.anchorX != null ? n(m.anchorX) : "") +
        attr("amed:anchorY", m.anchorY != null ? n(m.anchorY) : "") +
        attr("amed:maxWidth", m.maxWidth != null ? n(m.maxWidth) : "");
      if (!anchored) return `<square${base}${extra}/>`;
      const b = markupBounds(m);
      const p1 = pt(b.minX, b.maxY), p2 = pt(b.maxX, b.maxY);
      const p3 = pt(b.minX, b.minY), p4 = pt(b.maxX, b.minY);
      // UL, UR, LL, LR — the order §12.5.6.10 uses and the one Revu writes.
      const quads = [p1, p2, p3, p4].map((q) => `${n(q.x)},${n(q.y)}`).join(";");
      /**
       * §1426-1432 — the element name IS the text-markup style. XFDF names the
       * four `<highlight>`, `<underline>`, `<strikeout>`, `<squiggly>`.
       *
       * ⚠ Lower-cased from the SAME table `pdfAnnots.ts` uses, rather than a
       * second list written out here: the two export paths reasoning separately
       * about one markup has cost this branch four defects, and each was a pair
       * of lists that agreed until one was edited.
       */
      const tag = TEXT_MARKUP_SUBTYPE[m.textStyle ?? "highlight"].toLowerCase();
      return `<${tag}${base}${extra} coords="${quads}"/>`;
    }
    /**
     * ⚠ Item 2. Flattened so a foreign reader gets the right curve and hit
     * area; the exact three-point definition rides in `amed:arc` so OUR round
     * trip returns an ARC rather than a polyline that can no longer be edited
     * as one.
     */
    case "arc":
      return (
        `<polyline${base}${attr("amed:arc", [m.x1, m.y1, m.mx, m.my, m.x2, m.y2].map(n).join(","))}` +
        ` vertices="${vertices(arcPoints(m), mat)}"/>`
      );
    /**
     * ⚠ Item 3. A callout IS a free text with a leader, so it goes out as one.
     * The standard `callout` attribute holds ONE leader of at most three
     * points; ours allows N with arbitrary bends, so the full set rides in
     * `amed:leaders` and our own round trip keeps every bend.
     */
    case "callout": {
      const first = m.leaders?.[0] ?? [];
      const tail = first.slice(-3);
      /**
       * ⚠⚠ Through the SAME builder as `text`. The first version of this case
       * wrote its own simplified appearance — `/Helvetica` regardless, no
       * `justification`, no `amed:underline` — and `xfdfSweep.test.ts` reported
       * `callout bold`, `italic`, `underline` and `align` as lost the moment
       * TIER_D was added to its EXPORTABLE set. A callout IS a text box with a
       * leader; giving it a second, poorer definition of "text" is how the two
       * drift.
       */
      return freeTextElement(
        m,
        base,
        attr("amed:leaders", (m.leaders ?? []).map((L) => vertices(L, mat)).join("|")) +
          attr("callout", tail.length ? vertices(tail, mat).replace(/;/g, ",") : ""),
      );
    }
    case "redaction":
      // ⚠ `coveredText` rides too. It is what the panel shows a reviewer so
      // they can see WHAT is queued without hunting for it on the sheet, and a
      // queue that lost it would list boxes rather than findings.
      return (
        `<stamp${base}${attr("amed:overlayText", m.overlayText ?? "")}` +
        `${attr("amed:coveredText", m.coveredText ?? "")}/>`
      );
    default:
      return null;
  }
}

/** Serialize markups as an XFDF sidecar (Tier A only; the rest are reported). */
export function exportXfdf(markups: Markup[], opts: XfdfExportOptions = {}): XfdfExportResult {
  const skippedBy = new Map<MarkupType, number>();
  const body: string[] = [];

  for (const m of markups) {
    if (!isExportable(m.type)) {
      skippedBy.set(m.type, (skippedBy.get(m.type) ?? 0) + 1);
      continue;
    }
    const el = elementFor(m, matrixFor(m.page, opts.pageSpace, false));
    if (el) body.push("    " + el);
    else skippedBy.set(m.type, (skippedBy.get(m.type) ?? 0) + 1);
  }

  // R5: foreign subtrees go back out verbatim, AFTER ours so the diff of a
  // re-export stays readable. They are already XML — never escaped again.
  for (const raw of opts.foreign ?? []) if (raw.trim()) body.push("    " + raw.trim());

  const xml =
    `<?xml version="1.0" encoding="UTF-8"?>\n` +
    `<xfdf xmlns="${XFDF_NS}" xmlns:amed="${AMED_NS}" xml:space="preserve">\n` +
    (opts.href ? `  <f href="${esc(opts.href)}"/>\n` : "") +
    `  <annots>\n${body.join("\n")}${body.length ? "\n" : ""}  </annots>\n` +
    `</xfdf>\n`;

  return {
    xml,
    skipped: [...skippedBy].map(([type, count]) => ({ type, count, reason: reasonFor(type) })),
  };
}

/**
 * Why this type did not go out — and it has to be TRUE of the type it is
 * reported against.
 *
 * ⚠⚠ This was a two-branch ternary whose `else` said *"Tier C — needs an AP
 * stream (count / symbol / flag carry app semantics)"*. `redaction` is in no
 * tier at all, so it fell through and was reported with a sentence naming three
 * types that exclude it — a message that is wrong in 100% of the cases where it
 * fires, which is the same shape as the `MULTICORELINK` misdiagnosis. A
 * catch-all `else` in a message is a claim about every type you have not
 * thought of yet.
 */
function reasonFor(type: MarkupType): string {
  if (TIER_C.includes(type)) {
    return "Tier C — needs an AP stream (count / symbol / flag carry app semantics)";
  }
  return `Not exportable — "${type}" is in no XFDF tier (docs/XFDF_CONFORMANCE.md §Type mapping)`;
}
