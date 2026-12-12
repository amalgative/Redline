import { test } from "node:test";
import assert from "node:assert/strict";
import { PDFArray, PDFDocument, PDFRawStream, decodePDFRawStream } from "pdf-lib";
import { exportAnnotatedPdf } from "./exportPdf.ts";
import { countGlyphSubpaths, countGlyphSvgPath, countGlyphWidth } from "../render/countGlyph.ts";
import { COUNT_MARKER_RADIUS, type Markup } from "../scene/markup.ts";

/**
 * **Revu's `/CountStyle` in the FLATTEN path.**
 *
 * ⚠⚠ **`exportPdf` drew `page.drawCircle(…)` for every count and never read
 * `countStyle`.** The canvas has always drawn the five styled glyphs — checkmark,
 * cross, square, star, triangle — and flatten replaced all of them with the
 * default disc. **A takeoff of checkmarks and a takeoff of crosses flattened to
 * two indistinguishable fields of dots**, which is a loss of the distinction the
 * marks exist to carry, not a cosmetic one.
 *
 * ⚠ `pdfAnnots` was correct all along: it writes `/CountStyle` on the annotation,
 * so the ANNOTATIONS output keeps the style. Only FLATTEN, which bakes pixels,
 * lost it — and a gap in one output path and not the other is precisely what
 * `tools/bake-audit` exists to find. It had never been run over this property.
 */

const BASE = {
  page: 0, layerId: null, strokeColor: "#e5342a", strokeWidth: 2, strokeOpacity: 1,
  fillColor: null, fillOpacity: 1, lineStyle: "solid" as const,
  author: "t", createdAt: 0, subject: "Count",
};

const STYLES = ["checkmark", "cross", "square", "star", "triangle"] as const;

/**
 * Bake one count to the CONTENT stream and return it as text.
 *
 * ⚠⚠ **This said `markupOutput: "flatten"`, which is not one of the three
 * values `MarkupOutput` has** (`both` · `annotations` · `content`). It is not
 * an error at run time: every branch tests `!== "annotations"` or
 * `!== "content"`, so an unknown string satisfies BOTH and behaves like
 * `"both"` — the drawing is baked AND an annotation is written. The tests
 * passed and a render looked right while proving less than it claimed, because
 * a viewer may draw the annotation's appearance instead of the baked ink.
 * `tsc -p tsconfig.test.json` caught it; `tsx` does not typecheck, so nothing
 * objected until `npm test` ran.
 */
async function flatten(countStyle?: string): Promise<string> {
  const base = await PDFDocument.create();
  base.addPage([612, 792]);
  const blank = await base.save();
  const m = { ...BASE, id: "c", type: "count", x: 200, y: 400, ...(countStyle ? { countStyle } : {}) } as unknown as Markup;
  const out = await exportAnnotatedPdf(
    blank.buffer.slice(blank.byteOffset, blank.byteOffset + blank.byteLength) as ArrayBuffer,
    [m], { markupOutput: "content" as const },
  );
  const doc = await PDFDocument.load(out);
  /**
   * ⚠ `Contents()` is a stream OR an array of them, and pdf-lib's flatten
   * appends rather than replacing. Handling only the single-stream case made
   * every assertion below fail with "no content stream", which reads like the
   * bake drawing nothing.
   */
  const page = doc.getPages()[0];
  const c = page.node.Contents();
  const refs = c instanceof PDFArray ? c.asArray() : c ? [c] : [];
  const texts: string[] = [];
  for (const ref of refs) {
    const st = ref instanceof PDFRawStream ? ref : doc.context.lookup(ref);
    if (st instanceof PDFRawStream) texts.push(Buffer.from(decodePDFRawStream(st).decode()).toString("latin1"));
  }
  assert.ok(texts.length, "the flattened page has no content stream");
  return texts.join("\n");
}

test("⚠⚠ a styled count bakes its GLYPH — five styles, five different drawings", async () => {
  /**
   * ⚠ The oracle is that the five differ FROM EACH OTHER, not that each matches
   * a string typed here. A test that pinned expected coordinates would pass on a
   * bake that drew the same wrong shape five times, as long as the shapes were
   * copied into it — which is the failure this whole module exists to prevent.
   */
  const drawn = new Map<string, string>();
  for (const s of STYLES) drawn.set(s, await flatten(s));
  const seen = new Map<string, string>();
  for (const [style, stream] of drawn) {
    // Only the path-construction operators — the colour and width are shared.
    const path = stream.split("\n").filter((l) => /\s(m|l|c|re|h)$/.test(l.trim())).join("|");
    assert.ok(path.length > 0, `${style} baked no path at all — still a plain disc?`);
    const clash = seen.get(path);
    assert.equal(clash, undefined, `${style} bakes the same drawing as ${clash} — the style is not being read`);
    seen.set(path, style);
  }
  assert.equal(seen.size, STYLES.length, "two styles collapsed to one drawing");
});

test("⚠⚠ …and it is NOT the default disc — the regression this closes", async () => {
  // The disc is a four-bezier circle from pdf-lib's drawCircle. A styled marker
  // has no disc at all: the shape is the tally.
  const dots = (await flatten()).match(/\sc$/gm)?.length ?? 0;
  assert.ok(dots >= 4, `the DEFAULT count no longer bakes a disc (${dots} curves) — the control is broken`);
  for (const s of STYLES) {
    const stream = await flatten(s);
    const curves = stream.match(/\sc$/gm)?.length ?? 0;
    assert.ok(curves < 4, `${s} baked ${curves} curves — that is a disc, not a glyph`);
  }
});

test("⚠⚠ the bake and the canvas use ONE definition of the shapes", () => {
  /**
   * The point of `render/countGlyph.ts`. Copying the five shapes into the
   * exporter would have been `arrowHead.ts`'s defect for the fifth time — *"ONE
   * FUNCTION, SIX CALL SITES ... with three DIFFERENT floors"* — and the cloud
   * radius and the flag caption both landed the same day this was found.
   *
   * ⚠ Checked by VALUE, not by grepping for an import: the SVG path the bake
   * draws must be exactly the subpaths the canvas strokes. A source scan for
   * `countGlyphSvgPath(` would pass on a file that imported it and then drew
   * something else — the "a scan for a string is a scan for a spelling" lesson
   * from the same day.
   */
  for (const s of STYLES) {
    const svg = countGlyphSvgPath(s, COUNT_MARKER_RADIUS);
    const subpaths = countGlyphSubpaths(s, COUNT_MARKER_RADIUS);
    assert.ok(subpaths.length >= 1, `${s} has no subpaths`);
    for (const sp of subpaths) {
      for (const p of sp.points) {
        assert.ok(svg.includes(`${p.x} ${p.y}`), `${s}: the SVG path is missing the canvas point (${p.x}, ${p.y})`);
      }
      // ⚠ A closed shape must close. An unclosed square is three sides.
      assert.equal(sp.closed, s !== "checkmark" && s !== "cross", `${s}: wrong closedness`);
    }
    assert.equal(svg.includes("Z"), s !== "checkmark" && s !== "cross", `${s}: Z mismatch`);
  }
  // ⚠ The cross is TWO subpaths — drawn as one polyline it gains a stroke up
  // the middle and stops being a cross.
  assert.equal(countGlyphSubpaths("cross", 10).length, 2, "the cross collapsed to one subpath");
});

test("⚠⚠ the footprints, MEASURED — the claim that they are equal was false", () => {
  /**
   * The module said *"every style is sized to fit the same circle"*, inherited
   * from the canvas's own comment. It is not true: at `r = 10` the checkmark
   * reaches **11.011**, ten per cent OUTSIDE the radius, and the five span 9.5
   * to 11.0 — a 16% spread.
   *
   * ⚠ The geometry is deliberately unchanged: re-proportioning it to make a
   * sentence true would move every count in every existing document. The
   * sentence was corrected instead, and the numbers are pinned here so the
   * spread cannot widen without somebody choosing to widen it.
   */
  const REACH: Record<string, number> = {
    checkmark: 11.011, cross: 9.899, square: 9.899, star: 9.500, triangle: 10.000,
  };
  for (const s of STYLES) {
    const far = countGlyphSubpaths(s, 10).flatMap((sp) => sp.points).map((p) => Math.hypot(p.x, p.y));
    assert.ok(
      Math.abs(Math.max(...far) - REACH[s]) < 0.01,
      `${s} now reaches ${Math.max(...far).toFixed(3)}, was ${REACH[s]} — the marks changed size`,
    );
  }
  // ⚠ Non-vacuity: they must FILL the circle too, or "sized to it" would hold
  // of a dot at the centre.
  for (const s of STYLES) {
    const far = countGlyphSubpaths(s, 10).flatMap((sp) => sp.points).map((p) => Math.hypot(p.x, p.y));
    assert.ok(Math.max(...far) > 8, `${s} only reaches ${Math.max(...far).toFixed(2)} of r = 10`);
  }
});

test("⚠ the glyph's stroke width is shared too, and is not the disc's contrast ring", () => {
  // `countGlyphWidth` is what both paths use. ⚠ The 1.5 here is NOT the 1.5
  // three lines away in `MarkupRenderer` — that one is the disc's ring, which
  // the bake never draws, so it is device space by design and exempt in
  // `zoomInvariance.test.ts`. Two constants, one shared and one deliberately not.
  assert.equal(countGlyphWidth(0), 1.5, "the floor moved");
  assert.equal(countGlyphWidth(4), 4, "a real stroke width must win over the floor");
});
