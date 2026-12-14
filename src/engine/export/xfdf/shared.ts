import type { Markup, MarkupType, Point } from "../../scene/markup";
import { effectiveDash } from "../../render/dash";
import { canonicalToUser, userToCanonical, applyMatrix, type Matrix, type PdfBox, type Quarter } from "../pageTransform";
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
export const isExportable = (t: MarkupType): boolean =>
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


export const esc = (s: string): string =>
  s.replace(/[&<>"']/g, (c) =>
    c === "&" ? "&amp;" : c === "<" ? "&lt;" : c === ">" ? "&gt;" : c === '"' ? "&quot;" : "&apos;",
  );

/** Trim float noise; XFDF is a text format and 17 digits helps nobody. */
export const n = (v: number): string => {
  const r = Math.round(v * 1e4) / 1e4;
  return Object.is(r, -0) ? "0" : String(r);
};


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
export function dashesFor(m: Markup): string | undefined {
  return effectiveDash(m)?.map(n).join(",");
}

export const LINE_END_BACK: Record<string, string> = {
  ClosedArrow: "arrow",
  OpenArrow: "open",
  Circle: "dot",
  Butt: "bar",
  None: "none",
};

/** The matrix for a page, or the identity when its geometry isn't known. */
export function matrixFor(page: number, space: PageSpace | undefined, inverse: boolean): Matrix | null {
  const g = space?.(page);
  if (!g) return null;
  return inverse ? userToCanonical(g.box, g.rotate) : canonicalToUser(g.box, g.rotate);
}

export const mapPt = (m: Matrix | null, p: Point): Point => (m ? applyMatrix(m, p.x, p.y) : p);


/** `labelBg: null` means "no chip", which is NOT the same as absent ("use the
 *  stroke colour"). Three states need three encodings, so null gets a word. */
export const NO_CHIP = "none";
