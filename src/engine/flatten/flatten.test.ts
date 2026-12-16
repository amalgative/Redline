import { test } from "node:test";
import assert from "node:assert/strict";
import { PDFDocument } from "pdf-lib";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import { describeFlatten, partitionForFlatten, unflattenable, type FlattenRecovery } from "./flatten.ts";
import { FLATTENED_STREAM_KEY, readFlattenRecovery, unflattenPdfBytes } from "./flattenRecovery.ts";
import { exportAnnotatedPdf, readMarkupsPayload } from "../export/exportPdf.ts";
import { EMPTY_DOC_FLAGS } from "../flags/flags.ts";
import type { Markup } from "../scene/markup.ts";

/**
 * Flatten / Unflatten (§295, §297, §400).
 *
 * The claim that has to hold is narrow and testable: flattening puts markups in
 * the CONTENT stream and leaves no annotation behind. If both happened, a
 * flattened markup would still be selectable in Revu — which is the exact defect
 * `settings.pdfMarkupOutput` was introduced to avoid.
 */

const base = {
  page: 0, layerId: null, author: "t", createdAt: 0, subject: "s",
  strokeColor: "#ff0000", strokeWidth: 2, strokeOpacity: 1,
  fillColor: null, fillOpacity: 1, lineStyle: "solid" as const,
};

const rect = (id: string, page = 0): Markup =>
  ({ ...base, id, page, type: "rectangle", x: 50, y: 50, width: 100, height: 60 }) as Markup;

async function blank(pages = 2): Promise<ArrayBuffer> {
  const doc = await PDFDocument.create();
  for (let i = 0; i < pages; i++) doc.addPage([612, 792]);
  const b = await doc.save();
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
}

/** Annotation count per page, read the way a viewer would. */
async function annotCounts(bytes: Uint8Array): Promise<number[]> {
  const doc = await pdfjs.getDocument({ data: bytes.slice() }).promise;
  const out: number[] = [];
  for (let i = 1; i <= doc.numPages; i++) {
    out.push((await (await doc.getPage(i)).getAnnotations({ intent: "display" })).length);
  }
  await doc.loadingTask.destroy();
  return out;
}

/** Roughly how much drawing the page's content stream does. */
async function contentLength(bytes: Uint8Array, page = 0): Promise<number> {
  const doc = await PDFDocument.load(bytes);
  const c = doc.getPage(page).node.Contents();
  return c ? JSON.stringify(c).length : 0;
}

const bake = (pdf: ArrayBuffer, markups: Markup[], mode: "content" | "annotations") =>
  exportAnnotatedPdf(pdf, markups, { flags: EMPTY_DOC_FLAGS, markupOutput: mode });

test("flattening puts a markup in the CONTENT stream and leaves NO annotation", async () => {
  const pdf = await blank(1);
  const empty = await contentLength(await bake(pdf, [], "content"));

  const flattened = await bake(pdf, [rect("a")], "content");
  assert.deepEqual(await annotCounts(flattened), [0], "nothing selectable is left behind");
  assert.ok(
    (await contentLength(flattened)) > empty,
    "the markup was drawn into the page content",
  );
});

test("the annotations mode is the opposite, which is what makes flatten meaningful", async () => {
  const pdf = await blank(1);
  const editable = await bake(pdf, [rect("a")], "annotations");
  assert.deepEqual(await annotCounts(editable), [1], "still a real, selectable annotation");
});

/* ── what a Flatten consumes ─────────────────────────────────────────────── */

test("scope 'all' takes everything, on every page", () => {
  const ms = [rect("a", 0), rect("b", 1), rect("c", 0)];
  const { toFlatten, remaining } = partitionForFlatten(ms, { kind: "all" });
  assert.deepEqual(toFlatten.map((m) => m.id), ["a", "b", "c"]);
  assert.deepEqual(remaining, []);
});

test("scope 'page' leaves the other sheets editable", () => {
  const ms = [rect("a", 0), rect("b", 1), rect("c", 0)];
  const { toFlatten, remaining } = partitionForFlatten(ms, { kind: "page", page: 0 });
  assert.deepEqual(toFlatten.map((m) => m.id), ["a", "c"]);
  assert.deepEqual(remaining.map((m) => m.id), ["b"]);
});

test("scope 'selection' takes exactly the chosen ids", () => {
  const ms = [rect("a"), rect("b"), rect("c")];
  const { toFlatten, remaining } = partitionForFlatten(ms, { kind: "selection", ids: ["c", "a"] });
  assert.deepEqual(toFlatten.map((m) => m.id), ["a", "c"], "document order, not selection order");
  assert.deepEqual(remaining.map((m) => m.id), ["b"]);
});

test("both halves keep their relative z-order", () => {
  // Flattening is not an excuse to reshuffle the stack: `remaining` must not
  // change what sits in front of what, and `toFlatten` bakes bottom-up.
  const ms = ["a", "b", "c", "d", "e"].map((id) => rect(id));
  const { toFlatten, remaining } = partitionForFlatten(ms, { kind: "selection", ids: ["b", "d"] });
  assert.deepEqual(toFlatten.map((m) => m.id), ["b", "d"]);
  assert.deepEqual(remaining.map((m) => m.id), ["a", "c", "e"]);
});

/* ── recovery ────────────────────────────────────────────────────────────── */

test("unflattenable reports the count, or null when nothing can come back", () => {
  assert.equal(unflattenable(null), null);
  assert.equal(unflattenable(undefined), null);
  const rec = { bytes: new ArrayBuffer(0), markups: [], pageModel: [], count: 0 } as FlattenRecovery;
  assert.equal(unflattenable(rec), null, "a recovery with nothing in it is not offerable");
  assert.equal(unflattenable({ ...rec, markups: [rect("a")], count: 1 }), 1);
});

test("the confirmation says plainly when a flatten cannot be undone", () => {
  // §297 makes recovery opt-in, so the irreversible case is the DEFAULT one a
  // user hits — it has to say so in those words, not hedge.
  assert.match(describeFlatten(3, false), /CANNOT be undone/);
  assert.match(describeFlatten(3, false), /3 markups/);
  assert.match(describeFlatten(1, true), /1 markup\b/);
  assert.match(describeFlatten(1, true), /Unflatten can bring them back/);
});

test("recoverable flatten persists tagged streams & recovery JSON across save/reopen and unflattens cleanly", async () => {
  const pdf = await blank(1);
  const flat1 = await exportAnnotatedPdf(pdf, [rect("r1")], {
    flags: EMPTY_DOC_FLAGS,
    markupOutput: "content",
    recoverableFlatten: true,
    payloadMarkups: [],
  });
  const flat1Ab = flat1.buffer.slice(flat1.byteOffset, flat1.byteOffset + flat1.byteLength) as ArrayBuffer;
  const p1 = await readMarkupsPayload(flat1);
  assert.equal(p1?.markups.length ?? 0, 0, "flattened markup removed from editable payload");
  const rec1 = await readFlattenRecovery(flat1Ab);
  assert.equal(rec1?.count, 1);

  const doc1 = await PDFDocument.load(flat1Ab);
  assert.ok(JSON.stringify(doc1.getPage(0).node.Contents()).length > 0);
  const contentsArr = doc1.getPage(0).node.normalizedEntries().Contents?.asArray() ?? [];
  const hasTag = contentsArr.some((ref) => {
    const obj = doc1.context.lookup(ref) as { dict?: { get?: (k: unknown) => unknown } } | undefined;
    return Boolean(obj?.dict && obj.dict.toString().includes(FLATTENED_STREAM_KEY));
  });
  assert.equal(hasTag, true, "flattened content stream carries /AmalgativeFlattened");

  // Second sequential recoverable flatten accumulates recovery metadata cleanly.
  const flat2 = await exportAnnotatedPdf(flat1Ab, [rect("r2")], {
    flags: EMPTY_DOC_FLAGS,
    markupOutput: "content",
    recoverableFlatten: true,
    payloadMarkups: [],
  });
  const flat2Ab = flat2.buffer.slice(flat2.byteOffset, flat2.byteOffset + flat2.byteLength) as ArrayBuffer;
  const rec2 = await readFlattenRecovery(flat2Ab);
  assert.deepEqual(rec2?.markups.map((m) => m.id), ["r1", "r2"]);

  // Unflatten strips tagged streams and recovery attachment while restoring both markups.
  const unflat = await unflattenPdfBytes(flat2Ab);
  assert.ok(unflat);
  assert.deepEqual(unflat.markups.map((m) => m.id), ["r1", "r2"]);
  const unflatAb = unflat.bytes.buffer.slice(unflat.bytes.byteOffset, unflat.bytes.byteOffset + unflat.bytes.byteLength) as ArrayBuffer;
  assert.equal(await readFlattenRecovery(unflatAb), null);
  assert.equal((await annotCounts(unflat.bytes))[0], 0);

  // Permanent flatten (recoverableFlatten: false) leaves no recovery and clears prior recovery.
  const perm = await exportAnnotatedPdf(flat1Ab, [rect("r3")], {
    flags: EMPTY_DOC_FLAGS,
    markupOutput: "content",
    recoverableFlatten: false,
    payloadMarkups: [],
  });
  const permAb = perm.buffer.slice(perm.byteOffset, perm.byteOffset + perm.byteLength) as ArrayBuffer;
  assert.equal(await readFlattenRecovery(permAb), null);
  assert.equal(await unflattenPdfBytes(permAb), null);
});
