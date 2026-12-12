import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PDFDocument, PDFName, PDFArray, PDFDict, PDFNumber, PDFRawStream } from "pdf-lib";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import { createCanvas } from "@napi-rs/canvas";
import { createRequire } from "node:module";
import { exportAnnotatedPdf } from "./exportPdf.ts";
import { readAnnotDicts } from "../import/annotDicts.ts";
import { markupsFromAnnots } from "../import/pdfAnnotImport.ts";
import type { Markup } from "../scene/markup.ts";
import { fixtureAbsent, BB_TEST } from "../testing/fixtures.ts";

/** ⚠ SKIPPED, never passed, when the gitignored fixture is absent — `engine/testing/fixtures.ts`. */
const NO_BB = fixtureAbsent(BB_TEST);

/**
 * **`spec_interop.md` §6 / §9 step 7 — L3 #3: opacity.** §6 frames it as a
 * CORRECTNESS check rather than a measurement: *"`/FillOpacity` appears 7 times
 * as a separate key from `/CA`. We already write it; confirm the semantics
 * match."*
 *
 * **They do not match, and the difference is structural.**
 *
 * ⚠ **Revu writes NO annotation-level `/CA` at all.** All seven of its
 * `/FillOpacity` annotations have none. Opacity lives entirely INSIDE the
 * appearance stream, as an `ExtGState`: `/BBGS { CA 1, ca 0.4 }` — stroke fully
 * opaque, FILL at 0.4 — with text on a separate `/BBGS_TEXT { ca 1 }` so a
 * translucent box never dims its own caption.
 *
 * ⚠ **We write `/CA = strokeOpacity` on every annotation, AND bake the same
 * alphas into the AP's own `ExtGState`.** ISO 32000-1 §12.5.2: `/CA` is *"the
 * constant opacity value … applied to all visible elements of the annotation"*.
 * So a reader that honours it dims **the fill and any text as well**, by the
 * STROKE's opacity — which is not what the markup means.
 *
 * ⚠⚠ **MEASURED, NOT ASSUMED: pdf.js does NOT double-apply it** (below). The
 * risk is what the standard permits, not what every reader does — and Acrobat
 * and Revu are unverified. That is a §8 Gate 4 question.
 *
 * ⚠⚠⚠ **AND CHECKING THIS FOUND A REAL DEFECT, NOW FIXED.** `pdfAnnotImport`
 * read `strokeOpacity: a.opacity ?? 1` — but **a pdf.js annotation object has no
 * `opacity` key at all**, so the fallback fired every time and a stroke opacity
 * we had just written came back fully opaque (exported 0.5 → re-imported 1).
 * `/CA` was written and nobody read it. `annotDicts` now reads it, exactly as it
 * already read `/FillOpacity`.
 *
 * ⚠ **So `/CA` still cannot simply be DROPPED to match Revu** — it is now a live
 * channel, and removing it would re-break what was just fixed. Matching Revu
 * means MOVING stroke opacity into the appearance stream, not deleting a key.
 * **A decision, not a cleanup.**
 */

const FIXTURE = BB_TEST;
const STD_FONTS = createRequire(import.meta.url).resolve("pdfjs-dist/package.json").replace("package.json", "standard_fonts/");
const num = (d: PDFDict, k: string) => {
  const v = d.lookup(PDFName.of(k));
  return v instanceof PDFNumber ? v.asNumber() : undefined;
};

const rect = (over: Record<string, unknown> = {}): Markup =>
  ({
    id: "r1", page: 0, layerId: null, type: "rectangle",
    x: 40, y: 40, width: 120, height: 120,
    strokeColor: "#ff0000", strokeWidth: 10, strokeOpacity: 1,
    fillColor: "#0000ff", fillOpacity: 1,
    lineStyle: "solid", author: "t", createdAt: 0, subject: "R", ...over,
  }) as unknown as Markup;

async function blank(w = 200, h = 200): Promise<ArrayBuffer> {
  const d = await PDFDocument.create();
  d.addPage([w, h]);
  const b = await d.save();
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
}

/**
 * ⚠⚠ **THIS SCAN READS THE TOP-LEVEL `/AP /N` ONLY, AND SEES 4 OF 6 TRANSLUCENT
 * FILLS.** Recorded 2026-08-20, not fixed.
 *
 * Five of `BB_test.pdf`'s annotations draw nothing themselves — their appearance
 * stream is `/R0 gs /MWFOForm Do` and the geometry, with its own `ExtGState`,
 * lives in a nested Form XObject. Two of them carry a `/FillOpacity`, so the
 * loop below reaches the annotation, finds an `ExtGState` at the top level
 * (Revu puts the blend mode there), and never sees the `ca 0.4` inside.
 *
 * ⚠ **The conclusions here survive it.** Following the nested forms adds two
 * more fills, both 0.4 — values this test already sees — and **no nested
 * `ExtGState` has a stroking alpha other than 1**, which is the claim the loop
 * asserts. Measured, both.
 *
 * ⚠⚠ **But the guard could not have told us that.** `fillAlphas.length >= 3`
 * passes at 4, at 6 and at 3; `seen >= 7` sits exactly on the number the
 * fixture has. The same shape hid a fifth revision cloud from
 * `render/cloudRevu.test.ts` for eleven sessions — see
 * `render/cloudBumpCount.test.ts`, which follows the `Do` and pins the count at
 * exactly five rather than at "four or more".
 *
 * ⚠ Left alone deliberately: teaching every fixture scanner to follow a nested
 * `Do` is a change across six test files that four sessions share, and the
 * sweep found this to be the only one where the miss is material — every other
 * class those files target (`/Line`, `/Line /LineDimension`, `/FreeText`,
 * `/Circle /CircleArc`) has **zero** such annotations.
 */
test("⚠⚠ Revu writes NO annotation /CA — its opacity lives in the AP's ExtGState", { skip: NO_BB }, async () => {
  const b = new Uint8Array(readFileSync(FIXTURE));
  const doc = await PDFDocument.load(
    b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer,
    { updateMetadata: false, throwOnInvalidObject: false },
  );
  let seen = 0;
  const fillAlphas: number[] = [];
  for (const page of doc.getPages()) {
    const annots = page.node.lookup(PDFName.of("Annots"));
    if (!(annots instanceof PDFArray)) continue;
    for (let i = 0; i < annots.size(); i++) {
      const a: PDFDict | undefined = annots.lookup(i, PDFDict);
      if (!a || num(a, "FillOpacity") === undefined) continue;
      seen++;
      assert.equal(num(a, "CA"), undefined, "Revu wrote an annotation-level /CA — the premise here changed");
      const ap: unknown = a.lookup(PDFName.of("AP"));
      const n: unknown = ap instanceof PDFDict ? ap.lookup(PDFName.of("N")) : undefined;
      if (!(n instanceof PDFRawStream)) continue;
      const res: unknown = n.dict.lookup(PDFName.of("Resources"));
      const eg: unknown = res instanceof PDFDict ? res.lookup(PDFName.of("ExtGState")) : undefined;
      if (!(eg instanceof PDFDict)) continue;
      for (const k of eg.keys()) {
        const g: unknown = eg.lookup(k);
        if (!(g instanceof PDFDict)) continue;
        const ca = num(g, "CA");
        const ca_ = num(g, "ca");
        // ⚠ Revu's STROKE alpha is always 1; only the FILL is made translucent.
        if (ca !== undefined) assert.equal(ca, 1, `${k.asString()} has a stroking alpha below 1`);
        if (ca_ !== undefined && ca_ < 1) fillAlphas.push(ca_);
      }
    }
  }
  assert.ok(seen >= 7, `only ${seen} /FillOpacity annotations — the scan is vacuous`);
  assert.ok(fillAlphas.length >= 3, "no translucent fills found in the ExtGStates");
});

test("✅ CLOSED — we no longer write /CA either, so the double claim is gone", async () => {
  /**
   * ⚠⚠ THIS TEST USED TO ASSERT THE DIVERGENCE: "WE write /CA = strokeOpacity,
   * which the standard applies to the WHOLE annotation" — while the same alpha
   * was ALSO baked into the AP's ExtGState. pdf.js was measured not to
   * composite both (the test below still proves that), but a reader that did
   * would paint a 0.5 stroke at 0.25.
   *
   * Revu writes no `/CA`. Neither do we now. The alpha lives where Revu puts
   * it — in the appearance stream — and our own round trip rides on a PRIVATE
   * key, `/AmedStrokeOpacity`, which a foreign reader ignores. Dropping `/CA`
   * without that replacement would have re-opened the round-trip defect this
   * very file found.
   */
  const out = await exportAnnotatedPdf(await blank(), [rect({ strokeOpacity: 0.5, fillOpacity: 1 })], {
    markupOutput: "annotations",
  });
  const doc = await PDFDocument.load(out);
  const a = doc.getPages()[0].node.lookup(PDFName.of("Annots"), PDFArray)!.lookup(0, PDFDict)!;
  assert.equal(num(a, "CA"), undefined, "a whole-annotation /CA came back");
  assert.equal(num(a, "AmedStrokeOpacity"), 0.5, "the private key must carry it instead");
  // The alphas are in the AP, which is now the only claim.
  const ap = a.lookup(PDFName.of("AP")) as PDFDict;
  const n = ap.lookup(PDFName.of("N")) as PDFRawStream;
  const res = n.dict.lookup(PDFName.of("Resources")) as PDFDict;
  const eg = res.lookup(PDFName.of("ExtGState")) as PDFDict;
  const g = eg.lookup(eg.keys()[0]) as PDFDict;
  assert.equal(num(g, "CA"), 0.5, "the AP already carries the stroke alpha");
  assert.equal(num(g, "ca"), 1, "and the fill alpha, independently");
});

test("⚠⚠ pdf.js does NOT double-apply /CA — measured on real pixels, not assumed", async () => {
  // The whole reason this is recorded as a RISK rather than a defect. If /CA
  // were applied on top of the AP, a 0.5 stroke would paint at 0.25.
  async function painted(strokeOpacity: number, fillOpacity: number) {
    const out = await exportAnnotatedPdf(await blank(), [rect({ strokeOpacity, fillOpacity })], {
      markupOutput: "annotations",
    });
    const doc = await pdfjs.getDocument({ data: out.slice(), standardFontDataUrl: STD_FONTS }).promise;
    const page = await doc.getPage(1);
    const vp = page.getViewport({ scale: 2 });
    const c = createCanvas(Math.round(vp.width), Math.round(vp.height));
    const ctx = c.getContext("2d");
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, c.width, c.height);
    await page.render({ canvas: ctx.canvas as never, canvasContext: ctx as never, viewport: vp, annotationMode: 2 }).promise;
    await doc.loadingTask.destroy();
    // Well inside the shape: blue fill over white, so R falls as alpha rises.
    const px = ctx.getImageData(200, 200, 1, 1).data;
    return (255 - px[0]) / 255;
  }
  assert.ok(Math.abs((await painted(1, 1)) - 1) < 0.05, "an opaque fill did not paint opaque");
  // ⚠ THE DISCRIMINATING CASE. With /CA applied on top this would be 0.5.
  assert.ok(
    Math.abs((await painted(0.5, 1)) - 1) < 0.05,
    "the fill was dimmed by the STROKE's opacity — /CA is being applied to the whole annotation",
  );
  assert.ok(Math.abs((await painted(1, 0.5)) - 0.5) < 0.05, "a 0.5 fill did not paint at 0.5");
});

test("⚠⚠⚠ strokeOpacity now SURVIVES the annotation round trip — it did not before", async () => {
  // **THE DEFECT THIS FILE FOUND.** `pdfAnnotImport` read `a.opacity`, and a
  // pdf.js annotation object **has no `opacity` key at all** — the full key list
  // is annotationFlags…titleObj and `opacity` is not in it. So `?? 1` fired
  // every time: exported 0.5, re-imported **1**. `/CA` was written and nobody
  // read it. `/FillOpacity` was already recovered through `readAnnotDicts`;
  // `/CA` simply never was.
  const out = await exportAnnotatedPdf(
    await blank(),
    [rect({ strokeOpacity: 0.5, fillOpacity: 0.25 })],
    { markupOutput: "annotations" },
  );
  const ab = out.buffer.slice(out.byteOffset, out.byteOffset + out.byteLength) as ArrayBuffer;
  const dicts = await readAnnotDicts(ab);
  const doc = await pdfjs.getDocument({ data: out.slice(), standardFontDataUrl: STD_FONTS }).promise;
  const page = await doc.getPage(1);
  const raw = await page.getAnnotations({ intent: "display" });
  const v = page.view as number[];
  // The app's own enrichment, both keys.
  const enriched = raw.map((a: Record<string, unknown>) => {
    const d = a.id ? dicts.get(a.id as string) : undefined;
    return d ? { ...a, fillOpacity: d.fillOpacity, strokeOpacity: d.strokeOpacity } : a;
  });
  await doc.loadingTask.destroy();
  const { markups } = markupsFromAnnots(enriched as never, 0, {
    geometry: { box: { x0: v[0], y0: v[1], x1: v[2], y1: v[3] }, rotate: 0 },
    newId: () => "x",
  });
  const m = markups[0] as unknown as { strokeOpacity: number; fillOpacity: number };
  assert.equal(m.strokeOpacity, 0.5, "stroke opacity was lost — /CA is written but not read");
  assert.equal(m.fillOpacity, 0.25, "fill opacity regressed");
});

test("⚠ pdf.js exposes NO `opacity` key — the reason the old fallback always fired", async () => {
  // Pinned so the fix cannot be "simplified" back to `a.opacity`.
  const out = await exportAnnotatedPdf(await blank(), [rect({ strokeOpacity: 0.5 })], { markupOutput: "annotations" });
  const doc = await pdfjs.getDocument({ data: out.slice(), standardFontDataUrl: STD_FONTS }).promise;
  const annots = await (await doc.getPage(1)).getAnnotations({ intent: "display" });
  await doc.loadingTask.destroy();
  assert.equal((annots[0] as { opacity?: number }).opacity, undefined,
    "pdf.js now surfaces opacity — the importer could read it directly again");
});

test("⚠ a Revu annotation has no /CA, so it still defaults to an opaque stroke", { skip: NO_BB }, async () => {
  // Revu puts opacity in the appearance stream instead, and its strokes ARE
  // opaque — so `undefined` is the right answer there, not a gap.
  const b = new Uint8Array(readFileSync(FIXTURE));
  const dicts = await readAnnotDicts(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer);
  const withCA = [...dicts.values()].filter((d) => d.strokeOpacity !== undefined);
  assert.deepEqual(withCA, [], "Revu wrote a /CA — the premise of this whole file changed");
});
