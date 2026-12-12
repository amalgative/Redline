import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
// ⚠⚠ ORDER MATTERS — see `links/importDocLinks.fhes.test.ts`.
import { PdfJsRenderer } from "../render/PdfJsRenderer.ts";
import * as pdfjsLib from "pdfjs-dist";
import { enrichAnnot, readAnnotDicts } from "./annotDicts.ts";
import { markupsFromAnnots } from "./pdfAnnotImport.ts";
import { importEachPage } from "./perPage.ts";
import { newId, type Markup } from "../scene/markup.ts";
import { fixtureAbsent, BB_TEST, FHES } from "../testing/fixtures.ts";

pdfjsLib.GlobalWorkerOptions.workerSrc = createRequire(import.meta.url).resolve(
  "pdfjs-dist/legacy/build/pdf.worker.min.mjs",
);

/**
 * The restructuring guard: walking pages one at a time and emitting per page must
 * import the SAME markups the old accumulate-then-insert-once loop did.
 *
 * `perPage.test.ts` proves the isolation with stubs. This proves the change is
 * behaviour-preserving on real Bluebeam Revu output, which stubs cannot — a
 * refactor that quietly dropped a page would satisfy every stub test in that file.
 */

const FIXTURES = [BB_TEST, FHES];

async function setup(path: string) {
  const buf = readFileSync(path);
  const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer;
  const r = new PdfJsRenderer();
  await r.load(ab);
  const dicts = await readAnnotDicts(ab);
  /** One page's markups — the body of `App.tsx`'s `importPage`, minus the
   *  rasterizing steps, which need a canvas. */
  const importPage = async (page: number): Promise<readonly Markup[]> => {
    const raw = await r.getPageAnnotations!(page);
    if (!raw.length) return [];
    const enriched = raw.map((a) => {
      const d = a.id ? dicts.get(a.id) : undefined;
      return d ? enrichAnnot(a, d) : a;
    });
    // ⚠ NO `.catch` — mirrors `App.tsx`'s `importPage`, where a failed geometry
    //   read must reach `importEachPage`'s `failedPages` rather than become an
    //   origin CropBox. `engine/batch/linkPieces.ts` has the measurement.
    const geometry = (await r.pageGeometry?.(page)) ?? null;
    return markupsFromAnnots(enriched as never, page, {
      geometry: geometry ?? null, newId, layerId: null, fallbackAuthor: "Imported",
    }).markups;
  };
  return { r, importPage };
}

for (const path of FIXTURES) {
  const name = path.split("/").pop();
  /** ⚠ SKIPPED, never passed, when the gitignored fixture is absent — `engine/testing/fixtures.ts`. */
  const skip = fixtureAbsent(path);

  test(`⚠ per-page emission imports exactly what one pass does — ${name}`, { skip }, async () => {
    const { r, importPage } = await setup(path);
    // The OLD shape: accumulate everything, then hand it over once.
    const onePass: Markup[] = [];
    for (let p = 0; p < r.pageCount(); p++) onePass.push(...(await importPage(p)));

    // The NEW shape.
    const perPage: Markup[] = [];
    const pagesEmitted: number[] = [];
    const res = await importEachPage(r.pageCount(), () => true, importPage, (page, items) => {
      pagesEmitted.push(page);
      perPage.push(...(items as Markup[]));
    });

    assert.deepEqual(res.failedPages, [], "a real page failed to import");
    assert.ok(onePass.length > 0, `${name} imported nothing — the comparison would be vacuous`);
    assert.equal(perPage.length, onePass.length, "per-page emission changed the markup count");
    assert.deepEqual(
      perPage.map((m) => `${m.page}:${m.type}`),
      onePass.map((m) => `${m.page}:${m.type}`),
      "per-page emission changed the markups or their order",
    );
    // Emission is per ANNOTATED page, not per page — an empty page must not
    // touch the scene, which is what keeps the store updates proportionate.
    assert.ok(
      pagesEmitted.length <= r.pageCount() && pagesEmitted.length > 0,
      `emitted for ${pagesEmitted.length} of ${r.pageCount()} pages`,
    );
    assert.deepEqual([...pagesEmitted].sort((a, b) => a - b), pagesEmitted, "pages emitted out of order");
  });

  test(`⚠⚠ a mid-document failure loses ONLY that page — ${name}`, { skip }, async () => {
    // The blast-radius claim, on the real file. With the old loop the count
    // below would be zero.
    const { r, importPage } = await setup(path);
    const all: Markup[] = [];
    for (let p = 0; p < r.pageCount(); p++) all.push(...(await importPage(p)));
    const annotated = [...new Set(all.map((m) => m.page))].sort((a, b) => a - b);
    assert.ok(annotated.length >= 2, `${name} has ${annotated.length} annotated page(s) — cannot test isolation`);
    const victim = annotated[Math.floor(annotated.length / 2)];

    const kept: Markup[] = [];
    const res = await importEachPage(
      r.pageCount(), () => true,
      async (p) => { if (p === victim) throw new Error("simulated bad annotation"); return importPage(p); },
      (_p, items) => kept.push(...(items as Markup[])),
    );
    assert.deepEqual(res.failedPages, [victim]);
    const lost = all.filter((m) => m.page === victim).length;
    assert.ok(lost > 0, "the victim page had no markups — pick another");
    assert.equal(kept.length, all.length - lost,
      `expected to keep everything but page ${victim}'s ${lost} markup(s)`);
  });
}
