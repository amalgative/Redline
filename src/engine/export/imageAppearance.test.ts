import { test } from "node:test";
import assert from "node:assert/strict";
import { PDFDocument, PDFName, PDFDict, PDFArray } from "pdf-lib";
import { exportAnnotatedPdf } from "./exportPdf.ts";
import type { Markup } from "../scene/markup.ts";

/**
 * ⚠⚠ **An image markup made the whole SAVE throw.**
 *
 * Found by driving the app on `BB_test.pdf` (real Bluebeam Revu output):
 * its two `/Stamp` annotations import as `image` markups, and exporting that
 * scene died with pdf-lib's *"Can't embed page with missing Contents"*. Dropping
 * just those two markups exported fine, which is what isolated it.
 *
 * The chain:
 *   1. `buildAppearance` (pdfAnnots.ts) draws each markup onto a scratch page to
 *      make its `/AP` stream — and calls `drawMarkup` **without an images map**.
 *   2. `drawMarkup`'s `image` case is `const img = images?.get(m.src); if (img)`,
 *      so with no map it draws **nothing**.
 *   3. A page with no drawing operations is written with **no `/Contents`**.
 *   4. `out.embedPdf(...)` rejects exactly that — and it sits OUTSIDE the
 *      `try/catch` whose comment promises "a markup the draw path can't handle
 *      must not sink the whole save".
 *
 * So the guard existed, named the right risk, and did not cover the line that
 * actually failed. ⚠ Flatten was unaffected (`markupOutput: "content"` never
 * builds appearances), which is why this survived a session of flatten testing.
 */

/** A 1×1 PNG — valid, tiny, and enough for pdf-lib to embed. */
const PNG =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

const imageMarkup = (over: Partial<Record<string, unknown>> = {}): Markup =>
  ({
    id: "img-1", page: 0, layerId: null, type: "image", src: PNG,
    x: 50, y: 50, width: 100, height: 80,
    strokeColor: "#000000", strokeWidth: 0, strokeOpacity: 1, fillColor: null, fillOpacity: 0,
    lineStyle: "solid", author: "t", createdAt: 0, subject: "Image", ...over,
  }) as unknown as Markup;

async function blank(): Promise<ArrayBuffer> {
  const d = await PDFDocument.create();
  d.addPage([612, 792]);
  const b = await d.save();
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
}

/** The annotations on page 0, as dictionaries. */
async function annotsOf(bytes: Uint8Array): Promise<PDFDict[]> {
  const doc = await PDFDocument.load(bytes);
  const arr = doc.getPages()[0].node.lookup(PDFName.of("Annots"), PDFArray);
  if (!arr) return [];
  const out: PDFDict[] = [];
  for (let i = 0; i < arr.size(); i++) {
    const d = arr.lookup(i, PDFDict);
    if (d) out.push(d);
  }
  return out;
}

test("⚠⚠ an image markup does not sink the save — it exported as a THROWN error", async () => {
  const out = await exportAnnotatedPdf(await blank(), [imageMarkup()]);
  assert.ok(out.byteLength > 0, "the export produced nothing");
});

test("⚠ the image markup gets a real /AP appearance, not a silent blank", async () => {
  // Returning `null` from buildAppearance would stop the throw and quietly ship
  // an annotation with no appearance — the image would vanish from every other
  // viewer. Fixing the crash without this assertion buys a different silent
  // failure.
  const out = await exportAnnotatedPdf(await blank(), [imageMarkup()]);
  const annots = await annotsOf(out);
  assert.equal(annots.length, 1, "the markup did not round-trip as an annotation");
  assert.ok(annots[0].get(PDFName.of("AP")), "the annotation has NO appearance stream");
});

test("⚠ an image alongside ordinary markups still saves — the mixed case is the real one", async () => {
  // BB_test.pdf is 74 markups of which 2 are images. A fix that only handled a
  // lone image would still fail on every real file.
  const rect = {
    id: "r1", page: 0, layerId: null, type: "rectangle", x: 10, y: 10, width: 50, height: 40,
    strokeColor: "#ff0000", strokeWidth: 2, strokeOpacity: 1, fillColor: null, fillOpacity: 0,
    lineStyle: "solid", author: "t", createdAt: 0, subject: "R",
  } as unknown as Markup;
  const out = await exportAnnotatedPdf(await blank(), [rect, imageMarkup(), { ...rect, id: "r2" } as Markup]);
  assert.equal((await annotsOf(out)).length, 3);
});

test("⚠⚠ a CORRUPT image degrades to no appearance rather than throwing", async () => {
  // The failure mode the original try/catch was written for, now actually
  // covered: `embedPng` rejects the bytes, nothing is drawn, and the scratch
  // page is empty. The save must still complete.
  const out = await exportAnnotatedPdf(await blank(), [imageMarkup({ src: "data:image/png;base64,Tk9UQVBORw==" })]);
  assert.ok(out.byteLength > 0, "a corrupt image still sinks the save");
  const annots = await annotsOf(out);
  assert.equal(annots.length, 1, "the annotation was dropped entirely rather than written without an appearance");
});

test("⚠⚠ a markup type drawMarkup does not handle degrades to no appearance, not a dead save", async () => {
  // `drawMarkup`'s switch has NO `default:` — an unhandled type falls through
  // and draws nothing, WITHOUT throwing, so the try/catch above never fires and
  // the empty scratch page reaches `embedPdf`. That is the same silent-whitelist
  // family as `markupPatch` and `TIER_A`: add a markup type to the model, forget
  // one switch, and the symptom is not a missing shape — it is that saving the
  // document stops working at all.
  //
  // ⚠ This test exists because the empty-page guard SURVIVED mutation without
  // it: with images embedded properly, a corrupt image throws instead of drawing
  // nothing, so no other case reached the guard.
  const exotic = {
    id: "x1", page: 0, layerId: null, type: "typeAddedLaterAndNotDrawn",
    x: 10, y: 10, width: 40, height: 30,
    strokeColor: "#00ff00", strokeWidth: 1, strokeOpacity: 1, fillColor: null, fillOpacity: 0,
    lineStyle: "solid", author: "t", createdAt: 0, subject: "X",
  } as unknown as Markup;
  const out = await exportAnnotatedPdf(await blank(), [exotic]);
  assert.ok(out.byteLength > 0, "an unhandled markup type sank the whole save");
  // ⚠ It is SKIPPED, not written blank: without bounds there is no /Rect to
  // write, and an annotation at a guessed rectangle would be worse than none.
  // What matters is that the document still saves.
  assert.equal((await annotsOf(out)).length, 0);
});

test("⚠⚠ markupBounds and drawMarkup handle the SAME types — two whitelists, one model", async () => {
  // The empty-page guard in `buildAppearance` is currently UNREACHABLE, and this
  // test is why: a markup can only reach `embedPdf` having drawn nothing if its
  // type is known to `markupBounds` (so it is not skipped) and unknown to
  // `drawMarkup` (so it draws nothing). Today the two switches are identical —
  // 21 cases each — so that gap does not exist.
  //
  // ⚠ Recorded honestly: a mutant deleting that guard kills no test. It is kept
  // as defence in depth, and THIS is the guard with teeth — it fails at the
  // moment the two lists drift, which is the only way the other one starts to
  // matter. Adding a markup type means adding it to both.
  const { readFileSync } = await import("node:fs");
  const { fileURLToPath } = await import("node:url");
  const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");
  const casesIn = (src: string, decl: string): string[] => {
    const at = src.indexOf(decl);
    assert.notEqual(at, -1, `${decl} not found`);
    const sw = src.indexOf("switch (", at);
    const body = src.slice(sw, src.indexOf("\n}", sw));
    return [...body.matchAll(/case\s+"([a-z0-9]+)"/gi)].map((m) => m[1]).sort();
  };
  const draw = casesIn(read("./pdf/drawMarkup.ts"), "export function drawMarkup");
  const bounds = casesIn(read("../scene/markupGeometry.ts"), "export function markupBounds");
  /**
   * ⚠⚠ **ONE DELIBERATE ASYMMETRY, AND IT IS THE SAFE DIRECTION.**
   *
   * `model3d` is a 3D model WINDOW — the frame of a `/3D` or `/RichMedia`
   * annotation the FILE owns (`engine/model3d/window.ts`). It needs
   * `markupBounds` because grips, hit-testing, snapping and the selection
   * outline all go through it. It must NOT be in the BAKE renderer: a window is
   * not ink, and drawing one into the page content stream would burn a blue
   * frame permanently onto the sheet on every flatten.
   *
   * ⚠ The gap this test guards — "known to bounds, unknown to draw, therefore
   * embeds an empty appearance" — cannot be reached by it: `exportAnnotatedPdf`
   * filters model windows out before `drawPageMarkups` or `addMarkupAnnotations`
   * ever sees one, and `window.export.test.ts` mutation-proves that filter. So
   * the exemption costs nothing, and it is NAMED rather than achieved by
   * loosening the comparison — every other type is still compared exactly.
   */
  const EXEMPT = ["model3d"];
  assert.ok(
    EXEMPT.every((t) => bounds.includes(t) && !draw.includes(t)),
    `the exemption is stale: ${EXEMPT.join(", ")} must be in markupBounds and absent from the bake`,
  );
  const boundsAnnotated = bounds.filter((t) => !EXEMPT.includes(t));
  // ⚠ Non-vacuous: a regex that matched nothing would make the comparison of two
  // empty arrays pass and report the invariant holding.
  assert.ok(draw.length >= 20, `parsed only ${draw.length} drawMarkup cases`);
  assert.ok(bounds.length >= 20, `parsed only ${bounds.length} markupBounds cases`);
  assert.ok(draw.includes("image") && bounds.includes("image"), "the parse missed a known type");
  assert.deepEqual(
    draw,
    boundsAnnotated,
    "drawMarkup and markupBounds disagree about which markup types exist — the one in " +
      "bounds-but-not-draw will draw NOTHING, and an empty appearance page is what made saving throw",
  );
});
