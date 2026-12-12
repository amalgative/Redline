import { test } from "node:test";
import assert from "node:assert/strict";
import { PDFDocument } from "pdf-lib";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import { exportAnnotatedPdf } from "./exportPdf.ts";
import { markupsFromAnnots } from "../import/pdfAnnotImport.ts";
import { readAnnotDicts } from "../import/annotDicts.ts";
import type { Markup } from "../scene/markup.ts";

/**
 * **`/BS` DESCRIBES WHAT THE APPEARANCE DREW** — `docs/INVISIBLE_MARKUPS.md`
 * Question 2, decided 2026-07-31 (its option C: Question 1 first, then this).
 *
 * ⚠⚠ **This is not only a courtesy to readers that regenerate appearances — it
 * was a live defect in OUR OWN round trip.** `pdfAnnotImport.ts` reads
 * `/BS /W > 0` as `boxed: true`, on Revu's convention that *"a plain FreeText
 * has /BS width 0. Only the framed ones draw a box."* We wrote `noStroke ?
 * 0 : strokeWidth` for every type, so an UNBOXED text markup exported
 * `/BS /W 3` and came back BOXED — measured, before the change, as boxed and
 * unboxed producing byte-identical `/BS` and both re-importing `boxed: true`.
 *
 * ⚠ It was wrong in the other direction too: a `noStroke` open path is stroked
 * anyway (`drawMarkup`'s line/polyline/pen/arc cases never read `noStroke`),
 * and wrote `/BS /W 0` — which, since a line carries no `/IC` to trigger the
 * fill-only rule, re-imported as `strokeWidth: 0`.
 *
 * ⚠ **Only safe because Question 1 shipped first.** While the importer still
 * inferred `noStroke` from a bare width 0, an honest zero here would have made
 * a text markup re-import as fill-only. That rule now needs an `/IC` too.
 *
 * ⚠ `import/revuRoundTrip.test.ts` on the real `BB_test.pdf` is the gate the
 * document names, not the synthetic cases below — the question is about what a
 * THIRD PARTY reads.
 */

const base = {
  page: 0, layerId: null, strokeColor: "#111111", strokeWidth: 3, strokeOpacity: 1,
  fillColor: null, fillOpacity: 1, lineStyle: "solid" as const, author: "t", createdAt: 0,
};

const text = (extra: Record<string, unknown> = {}): Markup =>
  ({ ...base, id: "t", type: "text", subject: "Text",
     x: 100, y: 100, width: 120, height: 40, content: "AB",
     fontFamily: "Helvetica", fontSize: 10, textColor: "#000000",
     bold: false, italic: false, underline: false, align: "left", lineHeight: 1.2,
     ...extra } as unknown as Markup);

async function blank(): Promise<ArrayBuffer> {
  const d = await PDFDocument.create();
  d.addPage([400, 300]);
  const b = await d.save();
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
}

/** Export one markup, then read the `/BS` width back the way a reader would. */
async function bsWidth(m: Markup): Promise<number | undefined> {
  const out = await exportAnnotatedPdf(await blank(), [m], { markupOutput: "annotations" });
  const doc = await pdfjs.getDocument({ data: out.slice() }).promise;
  const raw = await (await doc.getPage(1)).getAnnotations({ intent: "display" });
  await doc.loadingTask.destroy();
  return (raw[0] as { borderStyle?: { width?: number } }).borderStyle?.width;
}

/** Export one markup and import it straight back, as a foreign reader would. */
async function roundTrip(m: Markup): Promise<Record<string, unknown>> {
  const out = await exportAnnotatedPdf(await blank(), [m], { markupOutput: "annotations" });
  const ab = out.buffer.slice(out.byteOffset, out.byteOffset + out.byteLength) as ArrayBuffer;
  const doc = await pdfjs.getDocument({ data: out.slice() }).promise;
  const page = await doc.getPage(1);
  const raw = await page.getAnnotations({ intent: "display" });
  const view = page.view as number[];
  await doc.loadingTask.destroy();
  const dicts = await readAnnotDicts(ab).catch(() => new Map());
  const annots = raw.map((x: Record<string, unknown>) => ({ ...x, ...(dicts.get(x.id as string) ?? {}) }));
  const { markups } = markupsFromAnnots(annots as never, 0, {
    geometry: { box: { x0: view[0], y0: view[1], x1: view[2], y1: view[3] }, rotate: 0 },
    newId: () => "re",
    layerId: null,
  });
  return markups[0] as unknown as Record<string, unknown>;
}

test("⚠⚠ an UNBOXED text says /BS /W 0 — and a BOXED one still says 3", async () => {
  // The pair is the test. Either alone could pass on a change that zeroed every
  // width, or on one that changed nothing.
  assert.equal(await bsWidth(text()), 0, "an unboxed text draws no frame and must not claim one");
  assert.equal(await bsWidth(text({ boxed: true })), 3, "a boxed text's frame is real");
});

test("⚠⚠ …so `boxed` finally survives the round trip", async () => {
  // The defect this closes: before the change BOTH came back `boxed: true`.
  assert.ok(!(await roundTrip(text())).boxed, "an unboxed text re-imported as boxed");
  assert.equal((await roundTrip(text({ boxed: true }))).boxed, true, "a boxed text lost its frame");
});

test("⚠⚠ …and it is NOT read back as fill-only — the Question 1 fix is what allows this", async () => {
  // Writing an honest zero was unsafe until the importer stopped inferring
  // `noStroke` from a bare width 0. If that rule ever loses its `/IC` clause,
  // this is the test that says so.
  const back = await roundTrip(text());
  assert.ok(!back.noStroke, "width 0 was taken as fill-only again — check drawnByOutline's /IC clause");
});

test("⚠ a `noStroke` OPEN PATH reports the width it was actually stroked at", async () => {
  // The reverse direction. `drawMarkup`'s line case never reads `noStroke`, so
  // claiming width 0 described a border that IS drawn — and re-imported as a
  // zero-width line, because a line has no /IC to trigger the fill-only rule.
  const line = { ...base, id: "l", type: "line", subject: "Line",
                 x1: 50, y1: 50, x2: 200, y2: 120, noStroke: true } as unknown as Markup;
  assert.equal(await bsWidth(line), 3);
  assert.equal((await roundTrip(line)).strokeWidth, 3, "the line came back at width 0");
});

test("⚠ a fill-only SHAPE still says 0 — that meaning is untouched", async () => {
  // The control for the other half of `noStroke`: on a shape with a fill it is
  // the user's own choice, and honouring it is correct. A change that made
  // every type report its strokeWidth would pass every test above and fail this.
  const rect = { ...base, id: "r", type: "rectangle", subject: "R",
                 x: 50, y: 50, width: 100, height: 60,
                 fillColor: "#1e88e5", noStroke: true } as unknown as Markup;
  assert.equal(await bsWidth(rect), 0);
  const plain = { ...base, id: "r", type: "rectangle", subject: "R",
                  x: 50, y: 50, width: 100, height: 60 } as unknown as Markup;
  assert.equal(await bsWidth(plain), 3, "an ordinary rectangle's border is real");
});

test("⚠ the DASH only rides along when there is a border to dash", async () => {
  // `/S /S` on a dashed markup made a re-import read it as solid — that finding
  // stands, and this pins that describing the width honestly did not undo it.
  const dashed = { ...base, id: "r", type: "rectangle", subject: "R",
                   x: 50, y: 50, width: 100, height: 60, lineStyle: "dashed" } as unknown as Markup;
  const out = await exportAnnotatedPdf(await blank(), [dashed], { markupOutput: "annotations" });
  const doc = await pdfjs.getDocument({ data: out.slice() }).promise;
  const raw = await (await doc.getPage(1)).getAnnotations({ intent: "display" });
  await doc.loadingTask.destroy();
  // ⚠ pdf.js reports `/S` as its own numeric enum, not the PDF letter:
  // AnnotationBorderStyleType.DASHED === 2.
  const bs = (raw[0] as { borderStyle?: { style?: number; dashArray?: number[] } }).borderStyle;
  assert.equal(bs?.style, 2, "a dashed border must still say so");
  assert.ok(bs?.dashArray?.length, "and carry its pattern");
});
