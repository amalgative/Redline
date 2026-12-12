import { test } from "node:test";
import assert from "node:assert/strict";
import { PDFDocument, PDFName, PDFDict, PDFArray } from "pdf-lib";
import { exportAnnotatedPdf } from "./exportPdf.ts";
import type { AnnotDegrade } from "./pdfAnnots.ts";
import type { Markup } from "../scene/markup.ts";

/**
 * ⚠⚠ **THE ANNOTATIONS PATH FAILED SILENTLY, IN TWO DIFFERENT WAYS.**
 *
 * `exportAnnotatedPdf`'s `onUndrawable` sink only ever saw the CONTENT path —
 * its own comment said the annotations path "degrades separately … and is NOT
 * routed here yet". Both degrades were real and neither said anything:
 *
 *   - a markup type `markupBounds` does not know was **skipped entirely**, so
 *     the annotation never reached the file at all; and
 *   - every `buildAppearance` failure — unknown type, corrupt image, a draw that
 *     emitted no operators — wrote the annotation with **no `/AP`**.
 *
 * `imageAppearance.test.ts` already pinned that neither sinks the save. What was
 * missing is that a caller could not find out either had happened: flatten tells
 * the user which markups did not bake, and Save told them nothing.
 *
 * ⚠ The two reasons are NOT the same severity and the sink says which:
 * `unmeasurable` is a total loss, `no-appearance` is a fidelity degrade that
 * most readers synthesize past. Merging them would throw that away.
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

/** A rectangle — measurable, drawable, and must NEVER be reported. */
const healthy = (id = "ok-1"): Markup =>
  ({
    id, page: 0, layerId: null, type: "rectangle",
    x: 10, y: 10, width: 40, height: 30,
    strokeColor: "#e53935", strokeWidth: 2, strokeOpacity: 1, fillColor: null, fillOpacity: 0,
    lineStyle: "solid", author: "t", createdAt: 0, subject: "R",
  }) as unknown as Markup;

/**
 * A type nothing in this build knows. `markupBounds` returns nothing for it, so
 * it cannot be measured — the `unmeasurable` case.
 * ⚠ Same fixture shape as `imageAppearance.test.ts`'s, deliberately: that test
 * pins that this does not kill the save, this one pins that it is REPORTED.
 */
const exotic = (): Markup =>
  ({
    id: "x1", page: 0, layerId: null, type: "typeAddedLaterAndNotDrawn",
    x: 10, y: 10, width: 40, height: 30,
    strokeColor: "#00ff00", strokeWidth: 1, strokeOpacity: 1, fillColor: null, fillOpacity: 0,
    lineStyle: "solid", author: "t", createdAt: 0, subject: "X",
  }) as unknown as Markup;

async function blank(): Promise<ArrayBuffer> {
  const d = await PDFDocument.create();
  d.addPage([612, 792]);
  const b = await d.save();
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
}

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

/** Run an export, collecting whatever the annotations sink reports. */
async function degradesOf(markups: Markup[], markupOutput?: "annotations" | "content" | "both") {
  const seen: { id: string; reason: AnnotDegrade }[] = [];
  const out = await exportAnnotatedPdf(await blank(), markups, {
    ...(markupOutput ? { markupOutput } : {}),
    onAnnotationDegrade: (m, reason) => seen.push({ id: m.id, reason }),
  });
  return { seen, out };
}

test("⚠⚠ a markup that cannot be MEASURED is reported as `unmeasurable` — it never reaches the file", async () => {
  const { seen, out } = await degradesOf([healthy(), exotic()]);
  assert.deepEqual(seen, [{ id: "x1", reason: "unmeasurable" }]);
  // The severity the reason claims: the annotation genuinely is not there.
  const annots = await annotsOf(out);
  assert.equal(annots.length, 1, "only the healthy rectangle should have been written");
});

test("⚠⚠ a CORRUPT image is reported as `no-appearance` — written, but without an /AP", async () => {
  const { seen, out } = await degradesOf([
    imageMarkup({ src: "data:image/png;base64,Tk9UQVBORw==" }),
  ]);
  assert.deepEqual(seen, [{ id: "img-1", reason: "no-appearance" }]);
  // The severity the reason claims: the annotation IS there, and has no /AP.
  const annots = await annotsOf(out);
  assert.equal(annots.length, 1, "a no-appearance degrade must still write the annotation");
  assert.equal(annots[0].get(PDFName.of("AP")), undefined, "it should carry no /AP");
});

test("⚠ a healthy export reports NOTHING — the sink is not noise", async () => {
  const { seen } = await degradesOf([healthy("a"), imageMarkup(), healthy("b")]);
  assert.deepEqual(seen, []);
});

test("⚠ the sink is silent in `content` mode — that path never writes annotations", async () => {
  // Not a quibble: flatten runs in `content` mode and has its OWN sink
  // (`onUndrawable`). If this one fired there too, a flatten would report every
  // undrawable markup twice through two different callbacks.
  const { seen } = await degradesOf([exotic(), imageMarkup({ src: "data:image/png;base64,Tk9UQVBORw==" })], "content");
  assert.deepEqual(seen, []);
});

test("⚠⚠ `onUndrawable` and `onAnnotationDegrade` are SEPARATE sinks in `both` mode", async () => {
  // In `both` mode a markup travels both paths. One sink would report the same
  // markup twice for two unrelated reasons; two sinks keep the facts apart.
  const undrawable: string[] = [];
  const degraded: { id: string; reason: AnnotDegrade }[] = [];
  await exportAnnotatedPdf(await blank(), [exotic()], {
    markupOutput: "both",
    onUndrawable: (m) => undrawable.push(m.id),
    onAnnotationDegrade: (m, reason) => degraded.push({ id: m.id, reason }),
  });
  assert.deepEqual(degraded, [{ id: "x1", reason: "unmeasurable" }], "the annotations sink must name it");
  // ⚠ NOT asserted as empty: whether the CONTENT path also rejects this markup
  // is that path's business and is pinned by `flattenGuard.test.ts`. What
  // matters here is that the annotations degrade arrives on its OWN channel
  // rather than being folded into `onUndrawable`.
  assert.ok(
    !undrawable.length || undrawable.every((id) => id === "x1"),
    "the content sink must not report anything the annotations sink invented",
  );
});
