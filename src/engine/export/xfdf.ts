import type { Markup, MarkupType, Point, PolyVertex } from "../scene/markup";
import { effectiveDash } from "../render/dash";
import { arcPoints, markupBounds, polyChain } from "../scene/markup";
import { TEXT_MARKUP_BY_TAG, TEXT_MARKUP_SUBTYPE } from "./pdfAnnots";
import { formatPdfDate, parsePdfDate } from "../pdfDate";
import { parseSpans, serializeSpans, type TextSpan } from "../scene/textSpan";
import {
  applyMatrix,
  canonicalToUser,
  userToCanonical,
  type Matrix,
  type PdfBox,
  type Quarter,
} from "./pageTransform";
import { normalizePattern } from "../palettes/hatchSets";
import { normalizeStyle } from "../palettes/lineStyleSets";

/**
 * XFDF markup interop — **Tier A** (docs/XFDF_CONFORMANCE.md §Type mapping).
 *
 * XFDF is the one exchange format Revu / Acrobat / Foxit / Apryse all speak, so
 * the rule from that document holds throughout: **we emit conformant XFDF and
 * never invent in the default namespace** (R1). Everything of ours the standard
 * can't express is `amed:`-prefixed, and a reader that ignores our namespace
 * still gets a valid, correct document.
 *
 * ## Coordinates
 *
 * XFDF geometry is PDF **user space**, exactly like `/Rect`. Our markups are
 * canonical. Those differ on any page with a non-origin CropBox or its own
 * `/Rotate`, so every coordinate goes through `pageTransform` on the way out and
 * back — the same transform the PDF exporter uses. Without it XFDF would inherit
 * and entrench the offset that bug was about (ROADMAP § EDITOR-OWNED
 * prerequisites for XFDF). Callers supply the per-page geometry via
 * {@link PageSpace}; pages with no entry fall back to identity, which is correct
 * for the common origin-CropBox, unrotated sheet.
 *
 * ## What this does NOT do yet
 *
 * - **No `<appearance>` AP streams** (R2). Tier A types are all standard
 *   annotations, so conforming readers render them from their own semantics —
 *   but our line styles, cloud borders and `image` stamps need AP to appear
 *   correctly elsewhere. That is the next step in the ROADMAP's XFDF order.
 * - **Tier B / Tier C types are not exported.** `exportXfdf` reports them rather
 *   than dropping them silently — see {@link XfdfExportResult.skipped}.
 * - ✅ **Passthrough vault** (R5): an annotation subtree we can't model is kept
 *   verbatim on import ({@link XfdfImportResult.foreign}) and re-emitted
 *   untouched on export, so a round trip never destroys a third party's data.
 *   It is still REPORTED as not-editable — preserved is not the same as
 *   understood. ⚠ The vault only survives if the caller carries it: import
 *   hands it back, export takes it, and the document payload persists it.
 */

export const XFDF_NS = "http://ns.adobe.com/xfdf/";
/**
 * ⚠⚠ **NEVER RENAME THIS, and the product rename is not a reason to.**
 *
 * It is written into every XFDF this app has ever exported. A consumer keyed on
 * the namespace — including a future version of us — would stop recognising
 * every file already in the field. It names the COMPANY, not the product, which
 * is exactly why the Editor → Redline rename left it alone.
 *
 * ⚠ The hazard is worth stating because a sibling product nearly shipped it:
 * `ics.ts` in the scheduling app writes `UID:…@manage.amalgative.com` into
 * every exported calendar, and renaming that domain would have made every
 * previously exported calendar DUPLICATE its events instead of updating them.
 * It survived only because the sweep was keyed to real registry entries.
 *
 * ⚠ Today this is WRITE-ONLY — `parseXfdf` matches `amed:` attributes by
 * prefix, not by resolving the namespace URI — so nothing breaks on import if
 * it changed. That is a property of the current reader, not a licence to move
 * it: the files outlive the reader.
 */
export const AMED_NS = "https://amalgative.com/ns/xfdf/1.0";

/** The Tier A markup types this module round-trips. */
export const TIER_A: readonly MarkupType[] = [
  "rectangle",
  "ellipse",
  "line",
  "arrow",
  "polyline",
  "polygon",
  "pen",
  "text",
  "note",
  "image",
] as const;

/**
 * Tier B — measurements. Emitted as their standard geometry (see the emitter),
 * WITHOUT a dimension intent until `<measure>` can be written correctly.
 */
export const TIER_B: readonly MarkupType[] = ["length", "polylength", "area", "lengthdim"];

/**
 * ⚠ This is the gate, not the emitter's switch. A type absent from these lists
 * never reaches the switch at all — adding a `case` without adding the type here
 * compiles, runs, and silently changes nothing, which is exactly what happened
 * when Tier B was first wired.
 */
/**
 * Tier C — app-semantic markers with no standard annotation type: a tally mark,
 * a tool-chest glyph, a follow-up pin. They go out as `<stamp>` with their
 * meaning in `amed:`.
 *
 * ⚠ Without an appearance stream a foreign reader shows a correctly-placed but
 * EMPTY stamp — exactly what `image` already does, and the same trade: a marker
 * in the right place that a reader cannot draw beats a marker that was silently
 * deleted. Counts especially: on a takeoff the count markers ARE the quantity,
 * so dropping them from an export loses the number itself.
 *
 * ⚠⚠ **`redaction` joined this tier on 2026-08-04** — conformance item 8, which
 * had listed two candidates and asked for a decision. The cost of the other one
 * decided it: the type was in NO tier, so every redaction was dropped from an
 * export, and the redaction QUEUE is the feature. A mark that says "remove this
 * before issuing", surviving as a `<stamp>` a foreign reader draws as an empty
 * box, beats one that silently is not there.
 *
 * ⚠ It is a MARK, not a removal. A mark only COVERS content until Apply
 * Redactions purges it (§179, shipped 2026-08-31) — and a mark exported through
 * XFDF is by definition one that was never applied, so nothing about carrying it
 * should be read as the content being gone. ⚠⚠ XFDF carries the MARK to another
 * reader; it can never carry a purge, because the purge is a rewrite of the
 * source document's bytes. The same warning the bake writes into the border
 * applies here.
 */
export const TIER_C: readonly MarkupType[] = ["count", "symbol", "flag", "redaction"];

/**
 * Types with a STANDARD element that only approximates them — items 2, 3 and 5
 * of `docs/XFDF_CONFORMANCE.md`, all resolved 2026-08-04.
 *
 * ⚠⚠ **All three were dropped from every export**, the same data loss redaction
 * had. Each doc entry already named its resolution and none had been done:
 *
 *   - `arc` → `<polyline>` flattened at a bounded chord tolerance, with the
 *     exact three-point definition kept in `amed:arc` so OUR round trip is
 *     lossless while a foreign reader still gets the right curve and hit area.
 *   - `callout` → `<freetext>`, since that is what it is; the leaders ride in
 *     `amed:` because the standard `callout` attribute is ONE leader of at most
 *     three points and our model allows N with arbitrary bends.
 *   - `highlight` → `<square>` when it is a REGION, `<highlight>` only when it
 *     is text-anchored. Fabricating QuadPoints for a dragged box would claim a
 *     text selection that does not exist.
 *
 * ⚠ The last of those is the PDF path's rule already (`pdfAnnots.ts`'s
 * `isTextAnchored`). The two export paths disagreeing about the same markup is
 * a theme this repo has now paid for three times.
 */
export const TIER_D: readonly MarkupType[] = ["arc", "callout", "highlight"];

/**
 * Types that are outside every tier **by decision**, so the absence is a record
 * rather than an oversight.
 *
 * ⚠⚠ `model3d` is a 3D model WINDOW — the frame an existing `/3D` or
 * `/RichMedia` annotation occupies, proxied into the scene by
 * `engine/model3d/window.ts` and never authored by us. XFDF is an interchange
 * format for MARKUP, and a window is not markup: it is a part of the host
 * document that happens to be selectable. Emitting one would tell another reader
 * that a markup exists where none does, and importing that back would mint a
 * phantom window with no annotation behind it — a frame that cannot be moved
 * because there is nothing to move.
 *
 * ⚠ It is reported as skipped with `reasonFor`'s truthful no-tier sentence, so a
 * user who exports a sheet carrying one is told. The window itself is untouched
 * in the PDF either way; XFDF never carried it and never could.
 */
/*
 * ⚠⚠ `legend` (§141, placed 2026-10-02) is a SUMMARY of the other markups, recomputed from them
 * on every draw — its rows are never stored. XFDF carries markups between programs, and no other
 * program has a legend markup to receive: it would arrive as a box with nothing in it, and coming
 * back it would carry only its settings. A legend travels in the PDF itself (drawn into its
 * appearance, and whole in Redline's own payload); in XFDF it is reported as skipped, by name.
 */
export const NOT_XFDF: readonly MarkupType[] = ["model3d", "legend"] as const;

/**
 * ⚠ `NOT_XFDF` is checked FIRST and is not merely "absent from every tier".
 * Absence is an accident waiting to be undone by someone adding a type to a
 * tier list without reading why it was outside them; an explicit refusal
 * survives that. It is also what makes `NOT_XFDF` load-bearing rather than
 * documentation — `doorCensus` correctly flagged it as reachable only from a
 * test when it was the latter.
 */
const isExportable = (t: MarkupType): boolean =>
  !NOT_XFDF.includes(t) &&
  (TIER_A.includes(t) || TIER_B.includes(t) || TIER_C.includes(t) || TIER_D.includes(t));

/**
 * A page's PDF geometry, so canonical coordinates can be mapped to user space.
 * Return null for a page whose geometry isn't known — that page's markups then
 * pass through unmapped (identity).
 */
export type PageSpace = (page: number) => { box: PdfBox; rotate: Quarter } | null;

export interface XfdfExportOptions {
  /** `<f href>` — the PDF this sidecar annotates. */
  href?: string;
  pageSpace?: PageSpace;
  /**
   * Rule R5's passthrough vault: foreign annotation subtrees captured on import
   * ({@link XfdfImportResult.foreign}), re-emitted verbatim.
   *
   * These are annotations from Revu, Acrobat or anything else that we have no
   * model for. Without this they are silently destroyed by an import→export
   * cycle — someone else's review comments, deleted by a tool that was only
   * asked to add ours. Re-emitting them untouched is also what makes XFDF a
   * MERGE path rather than a replace.
   */
  foreign?: readonly string[];
}

export interface XfdfExportResult {
  xml: string;
  /** Markups NOT written, by type, with why — never dropped silently. */
  skipped: { type: MarkupType; count: number; reason: string }[];
}

export interface XfdfImportResult {
  markups: Markup[];
  /** Elements we understood but could not turn into a markup. */
  skipped: { tag: string; count: number }[];
  /**
   * Rule R5's passthrough vault: the verbatim XML of every element we could not
   * model, in document order.
   *
   * These are still REPORTED in `skipped` — the user must know they aren't
   * editable — but they are no longer destroyed. Pass them back through
   * {@link XfdfExportOptions.foreign} and a round trip preserves a third
   * party's data instead of deleting it.
   */
  foreign: string[];
}

// ── XML helpers ──────────────────────────────────────────────────────────────

const esc = (s: string): string =>
  s.replace(/[&<>"']/g, (c) =>
    c === "&" ? "&amp;" : c === "<" ? "&lt;" : c === ">" ? "&gt;" : c === '"' ? "&quot;" : "&apos;",
  );

/** Trim float noise; XFDF is a text format and 17 digits helps nobody. */
const n = (v: number): string => {
  const r = Math.round(v * 1e4) / 1e4;
  return Object.is(r, -0) ? "0" : String(r);
};

const attr = (name: string, value: string | number | undefined | null): string =>
  value === undefined || value === null || value === "" ? "" : ` ${name}="${esc(String(value))}"`;

/** `#rrggbb`, lowercased — XFDF colours are hex triplets. */
function hex(color: string): string {
  const h = color.replace("#", "").trim();
  const full = h.length === 3 ? h.replace(/./g, (c) => c + c) : h;
  return `#${full.slice(0, 6).toLowerCase()}`;
}


/**
 * Dash array for a line style — the `dashes` attribute (`/BS /D`).
 *
 * ⚠⚠ **A FOURTH copy of the five arrays lived here.** Three were consolidated
 * into `render/dash.ts` an hour earlier — `pdfAnnots`, `exportPdf` and
 * `MarkupRenderer` — and this one was missed because it writes them as a
 * COMMA-JOINED STRING rather than an array, so the grep that found the others
 * did not match it. ⚠ The lesson is about the search, not the code: **a
 * duplicate in a different shape is invisible to a search for the shape.**
 *
 * ⚠ It also means the XFDF path now carries a foreign `dashArray`, which it
 * silently could not before: `dashesFor` read only `lineStyle`.
 */
function dashesFor(m: Markup): string | undefined {
  return effectiveDash(m)?.map(n).join(",");
}

/** `/LE` line endings for an arrowhead (conformance doc §Already standard). */
const LINE_END: Record<string, string> = {
  arrow: "ClosedArrow",
  open: "OpenArrow",
  dot: "Circle",
  bar: "Butt",
  none: "None",
};
const LINE_END_BACK: Record<string, string> = {
  ClosedArrow: "arrow",
  OpenArrow: "open",
  Circle: "dot",
  Butt: "bar",
  None: "none",
};

/** XFDF `flags`, a comma list. Locked/hidden are standard annotation flags. */
function flagsFor(m: Markup): string | undefined {
  const f: string[] = ["print"];
  if (m.hidden) f.push("hidden");
  if (m.locked) f.push("locked");
  return f.join(",");
}

// ── Export ───────────────────────────────────────────────────────────────────

/** The matrix for a page, or the identity when its geometry isn't known. */
function matrixFor(page: number, space: PageSpace | undefined, inverse: boolean): Matrix | null {
  const g = space?.(page);
  if (!g) return null;
  return inverse ? userToCanonical(g.box, g.rotate) : canonicalToUser(g.box, g.rotate);
}

const mapPt = (m: Matrix | null, p: Point): Point => (m ? applyMatrix(m, p.x, p.y) : p);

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

/** `labelBg: null` means "no chip", which is NOT the same as absent ("use the
 *  stroke colour"). Three states need three encodings, so null gets a word. */
const NO_CHIP = "none";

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

/** Reverses `measureLabelAttrs`. Absent stays absent — see that function. */
function readMeasureLabel(el: Element): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const get = (name: string) => el.getAttribute(`amed:${name}`);
  for (const name of ["tickStyle", "dimEnd", "labelColor", "labelPos", "labelComment", "labelCommentPos"]) {
    const v = get(name);
    if (v) out[name] = v;
  }
  for (const name of ["labelSize", "labelBgOpacity", "labelDx", "labelDy"]) {
    const v = get(name);
    if (v !== null && v !== "") out[name] = num(v);
  }
  for (const name of ["labelRotate", "labelGap", "showSegmentLabels", "showCentroid"]) {
    if (get(name) === "true") out[name] = true;
  }
  if (get("showTotalLabel") === "false") out.showTotalLabel = false;
  const bg = get("labelBg");
  if (bg === NO_CHIP) out.labelBg = null;
  else if (bg) out.labelBg = bg;
  return out;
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

// ── Import ───────────────────────────────────────────────────────────────────

const num = (s: string | null, fallback = 0): number => {
  const v = Number(s);
  return Number.isFinite(v) ? v : fallback;
};

/**
 * Geometry an `amed:type` may legitimately re-badge on import.
 *
 * ⚠ Deliberately a WHITELIST keyed on the element we actually parsed. A foreign
 * writer can put anything in an attribute, and trusting it blindly would let a
 * `<square amed:type="area">` become an area markup with no `points` — a markup
 * the renderer would then crash on. Only same-shape promotions are allowed.
 */
const AMED_TYPE_OK: Record<string, Set<string>> = {
  line: new Set(["length", "lengthdim"]),
  polyline: new Set(["polylength", "arc"]),
  // ⚠ `highlight` restores from `square` because a REGION highlight goes out as
  // one (item 5). A text-anchored highlight goes out as `<highlight>` and needs
  // no restoring — it is already itself.
  polygon: new Set(["area", "polylength"]),
  // ⚠⚠ KEYED ON THE BUILT MARKUP TYPE, NOT THE TAG. `<square>` builds a
  // `rectangle` and `<freetext>` builds a `text`, so keying these `square` /
  // `freetext` matched nothing and both silently came back demoted — a region
  // highlight as a rectangle, a callout as plain text. It compiled and ran.
  rectangle: new Set(["highlight"]),
  text: new Set(["callout"]),
};

/**
 * Restore the exact markup type our exporter recorded (Tier B).
 *
 * A measurement goes out as its standard geometry so foreign readers draw it;
 * `amed:type` is what tells OUR importer it was a measurement rather than a
 * plain polygon. Without this the round trip quietly demotes every takeoff.
 */
function restoreAmedType(m: Markup, el: Element, back: (p: Point) => Point): Markup {
  const want = el.getAttribute("amed:type");
  /**
   * ⚠⚠ **Restoration and FIELD recovery are two different questions**, and
   * folding them together was a real bug. The early return used to skip
   * everything below when the type had not changed — correct for a
   * `<polygon>` that is already a polygon, and wrong for a `<highlight>`,
   * which arrives already BEING a highlight and still needs its text anchor
   * read back. A text-anchored highlight round-tripped as a region one.
   */
  const restorable = !!want && want !== m.type && !!AMED_TYPE_OK[m.type]?.has(want);
  const next = (restorable ? { ...m, type: want } : m) as Markup;
  if (restorable) {
  // A polylength restored from a <polygon> was closed when it was written.
  if (want === "polylength" && m.type === "polygon") {
    (next as unknown as { closed: boolean }).closed = true;
  }
  /**
   * ⚠⚠ An arc's EXACT definition, not the flattening.
   *
   * The `<polyline>` is 64 chords so a foreign reader draws the right curve;
   * restoring from those points would give an arc whose three defining points
   * are two of the chords and a midpoint that is nearly-but-not the original.
   * Editing it afterwards would move the curve. `amed:arc` carries the six
   * numbers verbatim.
   */
  if (want === "arc") {
    const raw = (el.getAttribute("amed:arc") ?? "").split(",").map(Number);
    if (raw.length === 6 && raw.every(Number.isFinite)) {
      const [x1, y1, mx, my, x2, y2] = raw;
      Object.assign(next as unknown as Record<string, number>, { x1, y1, mx, my, x2, y2 });
      delete (next as unknown as { points?: unknown }).points;
    }
  }
  if (want === "callout") {
    const raw = el.getAttribute("amed:leaders");
    const leaders = (raw ?? "")
      .split("|")
      .map((L) => readVertices(L).map(back))
      .filter((L) => L.length > 0);
    if (leaders.length) (next as unknown as { leaders: Point[][] }).leaders = leaders;
    /**
     * ⚠⚠ **A callout at `width="0"` with NO recorded width is "outline off", not "no
     * leader"** — the PDF importer's rule (`calloutBorderOff`), which the XFDF importer
     * never had. A foreign sidecar, or one written before `amed:strokeWidth` existed,
     * carries the box's border and nothing about the leader; since 0.7.4 a callout at
     * width 0 draws NO leader, so reading that 0 literally would erase one the file's
     * author drew. It comes back at the model default, 2, as it does from a PDF.
     * ⚠ Only when the file never said: `amed:strokeWidth="0"` is an explicit zero and
     * stays one.
     * ⚠ No cloud exception here, unlike the PDF rule: nothing in XFDF tells a Cloud+
     * frame apart, and the PDF importer gives those a width of 1, which `width` carries.
     */
    const c = next as unknown as { strokeWidth: number; noStroke?: boolean };
    const recorded = el.getAttribute("amed:strokeWidth");
    if (c.strokeWidth === 0 && (recorded === null || recorded === "")) {
      c.noStroke = true;
      c.strokeWidth = 2;
    }
  }
  }
  if (next.type === "highlight") {
    /**
     * ⚠⚠ `Number(null)` is **0**, not NaN. Reading the attribute straight into
     * `Number` gave every REGION highlight `anchorX: 0` / `maxWidth: 0` on the
     * way back — and `pdfAnnots.ts`'s `isTextAnchored` tests for those keys
     * being defined, so the next PDF export would have written it as a
     * `/Highlight` with QuadPoints: a dragged box claiming a text selection,
     * through the very rule written to stop that. The absence check is the fix
     * and the reason it is spelled out.
     */
    const num6 = (k: string) => {
      const raw = el.getAttribute(k);
      if (raw === null || raw === "") return undefined;
      const v = Number(raw);
      return Number.isFinite(v) ? v : undefined;
    };
    const anchorX = num6("amed:anchorX");
    const anchorY = num6("amed:anchorY");
    const maxWidth = num6("amed:maxWidth");
    const t = next as unknown as Record<string, number | undefined>;
    if (anchorX !== undefined) t.anchorX = anchorX;
    if (anchorY !== undefined) t.anchorY = anchorY;
    if (maxWidth !== undefined) t.maxWidth = maxWidth;
  }
  return applySlope(next, el);
}

/** `amed:cutouts` → the §645/§647 rings, ignoring anything malformed. */
function applyCutouts(m: Markup, el: Element, back: (p: Point) => Point): Markup {
  if (m.type !== "area") return m;
  const raw = el.getAttribute("amed:cutouts");
  if (!raw) return m;
  const rings = raw
    .split("|")
    .map((r) => readVertices(r).map(back))
    .filter((r) => r.length >= 3);
  return rings.length ? ({ ...m, cutouts: rings } as Markup) : m;
}

/** `amed:slope` → the §966 spec, ignoring anything malformed. */
function applySlope(m: Markup, el: Element): Markup {
  const raw = el.getAttribute("amed:slope");
  if (!raw) return m;
  const [unit, value] = raw.split(":");
  if (unit !== "pitch" && unit !== "degree" && unit !== "grade") return m;
  const v = Number(value);
  if (!Number.isFinite(v)) return m;
  return { ...m, slope: { unit, value: v } } as Markup;
}

/**
 * A poly's CONTROL vertices, with §722 arc flags restored.
 *
 * ⚠⚠ `amed:poly` wins over `vertices` when present. `vertices` holds the
 * FLATTENED curve — correct for a foreign reader, wrong as a control set,
 * because rebuilding controls from a flattening gives a curve that is
 * nearly-but-not the original and moves the moment anyone edits it.
 *
 * ⚠ Absent `amed:poly` means a foreign file, or one written before §722, and
 * then `vertices` IS the control set. That fallback is the pre-§722 behaviour
 * unchanged, not an error path.
 *
 * ⚠ An index in `amed:arcs` that is out of range simply never matches, so a
 * truncated or hand-edited attribute degrades to a straight poly rather than
 * throwing on a file the user chose to open.
 */
function readPolyVertices(el: Element, back: (p: Point) => Point): PolyVertex[] {
  const sidecar = el.getAttribute("amed:poly");
  const pts = readVertices(sidecar ?? el.getAttribute("vertices")).map(back);
  // ⚠⚠ `.filter(Boolean)` BEFORE Number(), and it is not tidying: `Number("")`
  // is **0**, not NaN. Without it an absent or empty `amed:arcs` splits to
  // `[""]`, becomes `[0]`, and marks vertex 0 of EVERY foreign and pre-§722
  // poly as an arc — bending other people's files on import. Caught by the R6
  // stability test (export → import → export drifted) and by the foreign-poly
  // test below it.
  const arcs = new Set(
    (el.getAttribute("amed:arcs") ?? "")
      .split(";")
      .map((t) => t.trim())
      .filter(Boolean)
      .map(Number)
      .filter((i) => Number.isInteger(i) && i >= 0),
  );
  if (arcs.size === 0) return pts;
  return pts.map((p, i) => (arcs.has(i) ? { ...p, arc: true } : p));
}

/** "x,y;x,y" or the comma-only form some writers emit. */
function readVertices(s: string | null): Point[] {
  if (!s) return [];
  const parts = s.trim().split(/[;\s]+/).filter(Boolean);
  const out: Point[] = [];
  if (parts.length === 1) {
    const flat = parts[0].split(",").map(Number);
    for (let i = 0; i + 1 < flat.length; i += 2) out.push({ x: flat[i], y: flat[i + 1] });
    return out;
  }
  for (const p of parts) {
    const [x, y] = p.split(",").map(Number);
    if (Number.isFinite(x) && Number.isFinite(y)) out.push({ x, y });
  }
  return out;
}

const readPair = (s: string | null): Point => {
  const [x, y] = (s ?? "").split(",").map(Number);
  return { x: Number.isFinite(x) ? x : 0, y: Number.isFinite(y) ? y : 0 };
};

/** Reverse of `dashesFor` — recover our line style from the dash array. */
function lineStyleFrom(el: Element): Markup["lineStyle"] {
  const amed = el.getAttribute("amed:lineStyle");
  if (amed) return amed as Markup["lineStyle"];
  if ((el.getAttribute("style") ?? "").includes("dash")) return "dashed";
  return "solid";
}

/** Shared style/meta, reversing `commonAttrs` + `amedAttrs`. */
function readCommon(el: Element, id: string) {
  const flags = (el.getAttribute("flags") ?? "").split(",").map((s) => s.trim());
  const fill = el.getAttribute("interior-color");
  const created = parsePdfDate(el.getAttribute("creationdate") ?? el.getAttribute("date"));
  const width = num(el.getAttribute("width"), 2);
  const noStroke = el.getAttribute("amed:noStroke") === "true" || width === 0;
  /* ⚠⚠ `num(null, 2)` is **0**, not 2 — `Number(null)` and `Number("")` are both 0 and both
     finite, so the fallback never fired and every outline-off markup came back at width 0.
     The absence is tested for, not left to `num`. Absent → `width`, which is what a file
     that never recorded the real width has always given. */
  const hidden = el.getAttribute("amed:strokeWidth");
  const hiddenWidth = hidden === null || hidden === "" ? null : num(hidden, width);
  return {
    id,
    page: num(el.getAttribute("page"), 0),
    layerId: el.getAttribute("amed:layerId") || null,
    author: el.getAttribute("title") ?? "",
    subject: el.getAttribute("subject") ?? "",
    createdAt: created ?? Date.now(),
    strokeColor: el.getAttribute("color") ?? "#ff3b30",
    strokeWidth: noStroke ? (hiddenWidth ?? width) : width,
    strokeOpacity: num(el.getAttribute("opacity"), 1),
    fillColor: fill || null,
    fillOpacity: num(el.getAttribute("amed:fillOpacity"), 0.2),
    lineStyle: lineStyleFrom(el),
    ...(noStroke ? { noStroke: true } : {}),
    ...(el.getAttribute("amed:dashScale") ? { dashScale: num(el.getAttribute("amed:dashScale"), 1) } : {}),
    ...(el.getAttribute("amed:blend") === "multiply" ? { blend: "multiply" as const } : {}),
    ...(() => {
      const raw = el.getAttribute("amed:custom");
      if (!raw) return {};
      try {
        const v: unknown = JSON.parse(raw);
        // ⚠ A plain object of strings, or nothing. An array or a nested value
        // would put a shape on the model that `MarkupMeta.custom` does not
        // declare, and no whitelist downstream would catch it.
        if (!v || typeof v !== "object" || Array.isArray(v)) return {};
        const out: Record<string, string> = {};
        for (const [k, val] of Object.entries(v)) if (typeof val === "string") out[k] = val;
        return Object.keys(out).length ? { custom: out } : {};
      } catch {
        // ⚠ Same rule as the thread below: a malformed attribute loses the
        // column values, not the markup.
        return {};
      }
    })(),
    ...(() => {
      const raw = el.getAttribute("amed:replies");
      if (!raw) return {};
      try {
        const v: unknown = JSON.parse(raw);
        // ⚠ An empty array must not become `replies: []` — absent and empty are
        // different, and a markup that never had a thread must not gain one.
        return Array.isArray(v) && v.length ? { replies: v as Markup["replies"] } : {};
      } catch {
        // ⚠ A malformed attribute loses the thread, not the markup. Throwing
        // here would fail the whole import over one annotation's metadata.
        return {};
      }
    })(),
    ...(() => {
      const raw = el.getAttribute("amed:dashArray");
      if (!raw) return {};
      const d = raw.trim().split(/\s+/).map(Number).filter((n) => Number.isFinite(n));
      // ⚠ An empty or junk value must not become `dashArray: []` — that is
      // truthy-length-zero and would read as "solid" rather than "not set".
      return d.length && d.some((n) => n > 0) ? { dashArray: d } : {};
    })(),
    ...(el.getAttribute("amed:leaderColor") ? { leaderColor: el.getAttribute("amed:leaderColor")! } : {}),
    ...(el.getAttribute("amed:status") ? { status: el.getAttribute("amed:status")! } : {}),
    ...(el.getAttribute("amed:groupId") ? { groupId: el.getAttribute("amed:groupId")! } : {}),
    ...(el.getAttribute("amed:checked") === "true" ? { checked: true } : {}),
    ...(el.getAttribute("amed:comments") ? { comments: el.getAttribute("amed:comments")! } : {}),
    ...(el.getAttribute("amed:depth") ? { depth: num(el.getAttribute("amed:depth")) } : {}),
    ...(el.getAttribute("amed:riseDrop") ? { riseDrop: num(el.getAttribute("amed:riseDrop")) } : {}),
    ...(el.getAttribute("amed:hatch") ? { hatch: el.getAttribute("amed:hatch") as never } : {}),
    ...(el.getAttribute("amed:hatchScale") ? { hatchScale: num(el.getAttribute("amed:hatchScale")) } : {}),
    ...customHatchAttr(el.getAttribute("amed:customHatch")),
    ...customLineAttr(el.getAttribute("amed:customLine")),
    // ⚠ `offset` is read with `!== null`, not truthiness: "0" is the common
    // value for an imported dimension and would be dropped by a falsy check,
    // putting the field back to undefined and failing the type it belongs to.
    ...(el.getAttribute("amed:offset") !== null
      ? { offset: num(el.getAttribute("amed:offset")) }
      : {}),
    ...(el.getAttribute("amed:manual") === "true" ? { manual: true } : {}),
    ...(el.getAttribute("amed:manualText")
      ? { manualText: el.getAttribute("amed:manualText") }
      : {}),
    ...(el.getAttribute("amed:rotation") ? { rotation: num(el.getAttribute("amed:rotation")) } : {}),
    // ⚠ See `amedAttrs` — an ellipse's rotation lives in `angle`.
    ...(el.getAttribute("amed:angle") ? { angle: num(el.getAttribute("amed:angle")) } : {}),
    ...(flags.includes("locked") ? { locked: true } : {}),
    ...(flags.includes("hidden") ? { hidden: true } : {}),
    // Conformance item 6. Nothing is emitted for a non-measurement, so this
    // contributes nothing to those types rather than needing its own gate.
    ...readMeasureLabel(el),
    // ⚠⚠ The eight that reached the XML zero times — see `amedAttrs`. Read the
    // same way as everything above: absent stays absent, so a file that never
    // carried the property does not gain a value from being opened.
    ...(el.getAttribute("amed:vAlign") ? { vAlign: el.getAttribute("amed:vAlign")! } : {}),
    ...(el.getAttribute("amed:boxed") === "true" ? { boxed: true } : {}),
    ...(el.getAttribute("amed:closed") !== null ? { closed: el.getAttribute("amed:closed") === "true" } : {}),
    ...(el.getAttribute("amed:measureAs") ? { measureAs: el.getAttribute("amed:measureAs")! } : {}),
    ...(el.getAttribute("amed:leaderEnd") ? { leaderEnd: el.getAttribute("amed:leaderEnd")! } : {}),
    ...(el.getAttribute("amed:frameShape") ? { frameShape: el.getAttribute("amed:frameShape")! } : {}),
    ...readFrameInset(el),
    ...readAttach(el, "amed:leaderAttach", "leaderAttach"),
    ...readAttach(el, "amed:endAttach", "endAttach"),
  };
}

/** `amed:frameInset` → the four fractions, or nothing when it is absent or malformed. */
function readFrameInset(el: Element): Record<string, unknown> {
  const raw = el.getAttribute("amed:frameInset");
  if (!raw) return {};
  const v = raw.split(",").map(Number);
  if (v.length !== 4 || !v.every(Number.isFinite)) return {};
  return { frameInset: { left: v[0], bottom: v[1], right: v[2], top: v[3] } };
}

/**
 * An attachment list, with its holes.
 *
 * ⚠ An empty slot means "this end is attached to nothing" and is a REAL entry —
 * `["abc", null]` is a line bound at one end only. Filtering the empties would
 * shift the second entry into the first slot and bind the wrong end.
 */
function readAttach(el: Element, attrName: string, field: string): Record<string, unknown> {
  const raw = el.getAttribute(attrName);
  if (raw === null) return {};
  return { [field]: raw.split(",").map((x) => (x === "" ? null : x)) };
}

const textOf = (el: Element, tag: string): string =>
  el.getElementsByTagName(tag)[0]?.textContent ?? "";

/**
 * Parse an XFDF sidecar into markups. `newId` supplies ids for annotations with
 * no `name` (R4 says ours always carry one; foreign files may not).
 */
export function parseXfdf(
  xml: string,
  opts: { pageSpace?: PageSpace; newId?: () => string; parser?: { parseFromString(s: string, t: string): Document } } = {},
): XfdfImportResult {
  const parser = opts.parser ?? new (globalThis as { DOMParser: new () => DOMParser }).DOMParser();
  const doc = parser.parseFromString(xml, "application/xml");
  const annots = doc.getElementsByTagName("annots")[0];
  const markups: Markup[] = [];
  const skippedBy = new Map<string, number>();
  const foreign: string[] = [];
  let auto = 0;
  const nextId = opts.newId ?? (() => `xfdf-${++auto}`);
  if (!annots) return { markups, skipped: [], foreign };

  for (const el of Array.from(annots.children ?? [])) {
    const tag = el.tagName.replace(/^.*:/, "");
    const id = el.getAttribute("name") || nextId();
    const c = readCommon(el, id);
    const mat = matrixFor(c.page, opts.pageSpace, true);
    const back = (p: Point): Point => mapPt(mat, p);
    const rect = (el.getAttribute("rect") ?? "").split(",").map(Number);
    /**
     * `fringe` — XFDF's `/RD`: how far `rect` is inflated past the real box.
     *
     * ⚠⚠ Read here because a callout's `rect` encloses its LEADER, so without
     * this the text box is the whole callout area — measured on `BB_test.pdf`,
     * a 35×27 pt box came back 107×68 and 51 pt to the left. The PDF importer
     * has undone `/RD` all along; this is the same undo for the same reason,
     * and it is why the writer now emits `fringe`.
     */
    const fr = (el.getAttribute("fringe") ?? "").split(",").map(Number);
    const inset = fr.length === 4 && fr.every(Number.isFinite) ? fr : [0, 0, 0, 0];
    const boxOf = () => {
      const a = back({ x: (rect[0] ?? 0) + inset[0], y: (rect[1] ?? 0) + inset[1] });
      const b = back({ x: (rect[2] ?? 0) - inset[2], y: (rect[3] ?? 0) - inset[3] });
      return {
        x: Math.min(a.x, b.x),
        y: Math.min(a.y, b.y),
        width: Math.abs(b.x - a.x),
        height: Math.abs(b.y - a.y),
      };
    };
    // `amed:type` disambiguates the several markups that share one XFDF element.
    const declared = el.getAttribute("amed:type") as MarkupType | null;

    let m: Markup | null = null;
    switch (tag) {
      case "square":
        m = { ...c, type: "rectangle", ...boxOf() } as Markup;
        break;
      /**
       * ⚠⚠ A TEXT-ANCHORED highlight, which we now emit (item 5) and therefore
       * have to read. Without this case it was vaulted as foreign — preserved,
       * but not editable, and reported as something we do not understand when
       * we had just written it ourselves.
       *
       * ⚠ The box comes from `rect`, not from `coords`. The quads are what a
       * text-markup reader draws; our model is a box plus the anchor that locks
       * an endpoint edit to the text run, and `restoreAmedType` puts the anchor
       * back from `amed:`.
       */
      /**
       * §1426-1432 — the four text markups share one model type, and the TAG
       * carries which one it is.
       *
       * ⚠⚠ These three tags were previously unhandled, so a Revu file's
       * underlines, strikeouts and squigglies fell through to the default and
       * were reported as unmodellable. They now round-trip.
       *
       * ⚠ `textStyle` is only set for the three non-default tags: writing
       * `textStyle: "highlight"` explicitly would make every re-exported
       * highlight differ byte-wise from one this app has never touched, for no
       * behavioural gain.
       */
      case "highlight":
      case "underline":
      case "strikeout":
      case "squiggly": {
        // ⚠ Keyed on the lower-cased TAG. Capitalising back to a subtype name
        // breaks on `StrikeOut` — see `TEXT_MARKUP_BY_TAG`.
        const style = TEXT_MARKUP_BY_TAG[tag] ?? "highlight";
        m = {
          ...c,
          type: "highlight",
          ...(style === "highlight" ? {} : { textStyle: style }),
          ...boxOf(),
        } as Markup;
        break;
      }
      case "circle": {
        const b = boxOf();
        m = {
          ...c,
          type: "ellipse",
          cx: b.x + b.width / 2,
          cy: b.y + b.height / 2,
          rx: b.width / 2,
          ry: b.height / 2,
          angle: 0,
        } as Markup;
        break;
      }
      case "line": {
        const a = back(readPair(el.getAttribute("start")));
        const b = back(readPair(el.getAttribute("end")));
        const headed = declared === "arrow" || (el.getAttribute("tail") ?? "None") !== "None";
        if (headed) {
          const tail = el.getAttribute("tail") ?? "ClosedArrow";
          m = {
            ...c,
            type: "arrow",
            x1: a.x, y1: a.y, x2: b.x, y2: b.y,
            arrowHead: (LINE_END_BACK[tail] ?? "arrow") as Markup["arrowHead"],
            ...(el.getAttribute("amed:waypoints")
              ? { waypoints: readVertices(el.getAttribute("amed:waypoints")).map(back) }
              : {}),
            ...(el.getAttribute("amed:branches")
              ? {
                  branches: (el.getAttribute("amed:branches") ?? "")
                    .split("|")
                    .filter(Boolean)
                    .map((br) => readVertices(br).map(back)),
                }
              : {}),
          } as Markup;
        } else {
          m = { ...c, type: "line", x1: a.x, y1: a.y, x2: b.x, y2: b.y } as Markup;
        }
        break;
      }
      /**
       * §722. `amed:poly` wins over `vertices` when present: `vertices` is the
       * FLATTENED curve (right for foreign readers, wrong as a control set),
       * and `amed:poly` is what this markup actually is.
       *
       * ⚠ Absent `amed:poly` means a foreign file or a pre-§722 one, and then
       * `vertices` IS the control set — which is why the fallback is the old
       * behaviour unchanged rather than an error.
       */
      case "polyline":
      case "polygon":
        m = {
          ...c,
          type: tag === "polyline" ? "polyline" : "polygon",
          points: readPolyVertices(el, back),
        } as Markup;
        break;
      case "ink": {
        const gestures = Array.from(el.getElementsByTagName("gesture"));
        const pts = gestures.flatMap((g) => readVertices(g.textContent).map(back));
        m = { ...c, type: "pen", points: pts } as Markup;
        break;
      }
      case "freetext": {
        const da = textOf(el, "defaultappearance");
        const size = Number(/([\d.]+)\s+Tf/.exec(da)?.[1]);
        const q = num(el.getAttribute("justification"), 0);
        m = {
          ...c,
          type: "text",
          ...boxOf(),
          content: textOf(el, "contents"),
          fontFamily: el.getAttribute("amed:fontFamily") || "Helvetica",
          fontSize: Number.isFinite(size) && size > 0 ? size : 12,
          textColor: el.getAttribute("amed:textColor") || "#111111",
          bold: /Bold/.test(da),
          italic: /Oblique|Italic/.test(da),
          underline: el.getAttribute("amed:underline") === "true",
          align: q === 1 ? "center" : q === 2 ? "right" : "left",
          lineHeight: num(el.getAttribute("amed:lineHeight"), 1.2),
          ...(el.getAttribute("amed:autoSize") === "false" ? { autoSize: false } : {}),
          // ⚠ Fitted to the `<contents>` just read, which win — see `parseSpans`.
          ...(() => {
            const sp = parseSpans(el.getAttribute("amed:spans"), textOf(el, "contents"));
            return sp ? { spans: sp } : {};
          })(),
        } as Markup;
        break;
      }
      case "text":
        m = {
          ...c,
          type: "note",
          ...boxOf(),
          content: textOf(el, "contents"),
          ...(el.getAttribute("open") === "yes" ? { expanded: true } : {}),
        } as Markup;
        break;
      case "stamp": {
        // Tier C first: our markers say what they are in `amed:type`, and a
        // count in particular is a POINT, not a box — reading it as an image
        // would put a stamp where a tally mark belongs and lose the quantity.
        const kind = el.getAttribute("amed:type");
        const box = boxOf();
        if (kind === "count") {
          const style = el.getAttribute("amed:countStyle");
          const sw = Number(el.getAttribute("amed:symbolWidth"));
          const sh = Number(el.getAttribute("amed:symbolHeight"));
          m = {
            ...c,
            type: "count",
            // The centre of the exported rect is where the marker was.
            x: box.x + box.width / 2,
            y: box.y + box.height / 2,
            ...(style ? { countStyle: style } : {}),
            ...(el.getAttribute("amed:symbolSrc") ? { symbolSrc: el.getAttribute("amed:symbolSrc") } : {}),
            ...(Number.isFinite(sw) && sw > 0 ? { symbolWidth: sw } : {}),
            ...(Number.isFinite(sh) && sh > 0 ? { symbolHeight: sh } : {}),
          } as Markup;
          break;
        }
        if (kind === "symbol") {
          const symbolId = el.getAttribute("amed:symbolId");
          // Without an id there is no glyph to draw; fall through so it is
          // reported and vaulted rather than becoming a blank box.
          if (symbolId) {
            const label = el.getAttribute("amed:label");
            m = { ...c, type: "symbol", ...box, symbolId, ...(label ? { label } : {}) } as Markup;
            break;
          }
        }
        if (kind === "flag") {
          const label = el.getAttribute("amed:label");
          m = { ...c, type: "flag", ...box, ...(label ? { label } : {}) } as Markup;
          break;
        }
        if (kind === "redaction") {
          const overlayText = el.getAttribute("amed:overlayText");
          const coveredText = el.getAttribute("amed:coveredText");
          m = {
            ...c,
            type: "redaction",
            ...box,
            ...(overlayText ? { overlayText } : {}),
            ...(coveredText ? { coveredText } : {}),
          } as Markup;
          break;
        }
        const src = el.getAttribute("amed:src");
        // Only OUR stamps carry an image. A foreign stamp has no src we can
        // render, so it is reported rather than faked — and now also kept in the
        // passthrough vault, so declining to draw it no longer means deleting it.
        if (src) m = { ...c, type: "image", ...box, src } as Markup;
        break;
      }
    }

    if (m) {
      markups.push(applyCutouts(restoreAmedType(m, el, back), el, back));
    } else {
      skippedBy.set(tag, (skippedBy.get(tag) ?? 0) + 1);
      // R5: keep what we couldn't model, so exporting doesn't delete it. The
      // element is serialized rather than referenced because the DOM it came
      // from is not kept alive past this call.
      const raw = serializeElement(el);
      if (raw) foreign.push(raw);
    }
  }

  return {
    markups,
    skipped: [...skippedBy].map(([tag, count]) => ({ tag, count })),
    foreign,
  };
}

/**
 * An element back to XML text.
 *
 * `XMLSerializer` where there is one (the browser, and the tests' parser), and a
 * hand-rolled walk otherwise — the vault must not depend on a DOM API that a
 * headless caller might lack, because the failure mode is silent data loss
 * rather than an error.
 */
function serializeElement(el: Element): string | null {
  const S = (globalThis as { XMLSerializer?: new () => XMLSerializer }).XMLSerializer;
  if (S) {
    try {
      return new S().serializeToString(el);
    } catch {
      /* fall through to the manual walk */
    }
  }
  try {
    const attrs = Array.from(el.attributes ?? [])
      .map((a) => ` ${a.name}="${esc(a.value)}"`)
      .join("");
    const kids = Array.from(el.childNodes ?? [])
      .map((k) =>
        k.nodeType === 1
          ? serializeElement(k as Element) ?? ""
          : k.nodeType === 3
            ? esc(k.nodeValue ?? "")
            : "",
      )
      .join("");
    return kids ? `<${el.tagName}${attrs}>${kids}</${el.tagName}>` : `<${el.tagName}${attrs}/>`;
  } catch {
    return null;
  }
}

/** §796 — `amed:customHatch` decoded and RE-VALIDATED, or nothing: a broken value loses the field, never the markup. */
function customHatchAttr(raw: string | null): { customHatch?: ReturnType<typeof normalizePattern> & object } {
  if (!raw) return {};
  try {
    const p = normalizePattern(JSON.parse(raw));
    return p ? { customHatch: p } : {};
  } catch {
    return {};
  }
}

/** §725 — `amed:customLine` decoded and RE-VALIDATED, or nothing. */
function customLineAttr(raw: string | null): { customLine?: NonNullable<ReturnType<typeof normalizeStyle>> } {
  if (!raw) return {};
  try {
    const st = normalizeStyle(JSON.parse(raw));
    return st ? { customLine: st } : {};
  } catch {
    return {};
  }
}
