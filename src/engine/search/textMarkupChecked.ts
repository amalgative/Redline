import type { Markup, TextMarkupStyle } from "../scene/markup";
import type { SearchHit } from "./textSearch";

/**
 * Highlight / Underline / Squiggly / Strikethrough **Checked**
 * (Feature_list.md §1426-1432) — *"Applies the markup to each result
 * selected."*
 *
 * ## One markup per RECT, not per hit
 *
 * ⚠⚠ A `SearchHit` carries `rects`, one per text run the match straddles — a
 * term broken across two lines, or across a font change, has several. Making
 * one markup per HIT would draw a single box over the union, which for a
 * wrapped match is a rectangle covering both lines **and the gap between
 * them**: it would underline the blank space and strike through text that was
 * never matched. `pdfAnnotImport` already expands a wrapped `/Highlight` into
 * one markup per quad for exactly this reason; this is the same rule on the way
 * in.
 *
 * ## They must be TEXT markups, not dragged boxes
 *
 * ⚠⚠ Each markup gets `anchorX` / `anchorY` / `maxWidth`. That is not a detail:
 * `isTextAnchored` in `pdfAnnots.ts` reads exactly those three to decide whether
 * a markup exports as `/Highlight` (a text markup) or `/Square` (a region), and
 * the XFDF writer splits on the same test. Without them these would leave the
 * app as squares — not grouped with text markups in a foreign reader, and
 * untouched by the tooling that applies to them. Which would make the feature
 * look right on screen and be wrong in every file it produced.
 *
 * ## Markup-sourced hits are skipped
 *
 * ⚠ A hit whose `source` is `"markup"` was found in a callout's or note's own
 * text, not in the page. Highlighting it would put a text markup over *another
 * markup's* glyphs, which drift the moment that markup is moved or edited.
 * They are counted and reported rather than silently ignored.
 *
 * ⚠ Nothing here reads a store or the clock — the id factory is injected, like
 * `hyperlinksForCheckedHits`, so the engine stays deterministic and testable.
 */

export interface TextMarkupCheckedResult {
  markups: Markup[];
  /** Hits found inside another markup's text, which cannot carry one. */
  skippedMarkupHits: number;
  /** Hits with no geometry at all — nothing to draw on. */
  skippedNoGeometry: number;
}

/**
 * How far below the baseline a text-markup quad reaches, as a fraction of the
 * run's em height. See the note at the push site for why a search rect needs it
 * and a search HIT does not.
 */
export const DESCENT_RATIO = 0.2;

/** The colour each style is drawn in when applied from a search. */
const DEFAULT_COLOR: Record<TextMarkupStyle, string> = {
  // A wash, so the page reads through it.
  highlight: "#ffff00",
  // ⚠ The other three are LINES over the glyphs. Yellow would be invisible on
  // white; these follow what Revu and Acrobat write.
  underline: "#000000",
  strikeout: "#ff3b30",
  squiggly: "#ff3b30",
};

export function textMarkupsForCheckedHits(
  hits: readonly SearchHit[],
  style: TextMarkupStyle,
  layerId: string | null,
  newId: (i: number) => string,
  now: number,
): TextMarkupCheckedResult {
  const markups: Markup[] = [];
  let skippedMarkupHits = 0;
  let skippedNoGeometry = 0;
  const color = DEFAULT_COLOR[style];

  for (const h of hits) {
    if (h.source === "markup") {
      skippedMarkupHits++;
      continue;
    }
    if (!h.rects.length) {
      skippedNoGeometry++;
      continue;
    }
    for (const r of h.rects) {
      const width = r.maxX - r.minX;
      const runHeight = r.maxY - r.minY;
      // A zero-width run is not a glyph box; drawing it puts an invisible
      // markup in the list that the user cannot select or find.
      if (!(width > 0) || !(runHeight > 0)) {
        skippedNoGeometry++;
        continue;
      }
      /**
       * ⚠⚠ A SEARCH RECT STOPS AT THE BASELINE. `getPageTextRuns` builds a run
       * from pdf.js as `y = transform[5]` — the BASELINE — with `height` the em,
       * so `r.minY` is the baseline and the run box holds no descender at all.
       *
       * That is right for a search rect, whose job is to reveal the hit. It is
       * wrong for a text-markup quad, and it made all three non-highlight styles
       * render through the letterforms: measured on canvas, the "underline" for
       * "Sheet" sat 6.5px above a baseline 50px below the cap line and read as a
       * strikethrough, and the squiggly rode across the glyph bottoms.
       *
       * ⚠ The renderer is NOT the thing that was wrong. It places the underline
       * at 0.92 of the box and the strikeout at 0.55 — both correct for a quad
       * that spans descender to ascender, which is what `/QuadPoints` means to
       * every other reader and what our own importer builds from a Revu file.
       * The two producers disagreed about the box, so fixing the fractions would
       * have made our own markups right and every imported one wrong.
       *
       * ⚠ DESCENT_RATIO is a CONSTANT, not a measurement: pdf.js hands us no
       * font metrics here. 0.2 em is the standard Latin descender (Helvetica
       * .207, Arial .212, Times .216). Verified on canvas rather than asserted —
       * with it, the rule clears the `g` of "Highlight" on sample.pdf p10, which
       * it did not before.
       */
      const height = runHeight * (1 + DESCENT_RATIO);
      const minY = r.maxY - height;
      const i = markups.length;
      markups.push({
        id: newId(i),
        page: h.page,
        layerId,
        type: "highlight",
        // ⚠ Absent for a plain highlight — the model's default — so a
        // highlight applied here is indistinguishable from one drawn by hand.
        ...(style === "highlight" ? {} : { textStyle: style }),
        x: r.minX,
        y: minY,
        width,
        height,
        // The text-markup anchor. See the header: these three are what make it
        // a text markup rather than a square.
        anchorX: (r.minX + r.maxX) / 2,
        anchorY: minY + height / 2,
        maxWidth: width,
        strokeColor: color,
        strokeWidth: 1,
        strokeOpacity: 1,
        fillColor: style === "highlight" ? color : null,
        fillOpacity: style === "highlight" ? 1 : 0,
        ...(style === "highlight" ? { noStroke: true } : {}),
        lineStyle: "solid",
        author: "",
        createdAt: now + i,
        subject: "Search",
      } as unknown as Markup);
    }
  }

  return { markups, skippedMarkupHits, skippedNoGeometry };
}
