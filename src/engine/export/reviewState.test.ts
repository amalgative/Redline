import { test } from "node:test";
import assert from "node:assert/strict";
import { PDFDocument, PDFDict, PDFName, PDFRef, PDFString } from "pdf-lib";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import { exportAnnotatedPdf } from "./exportPdf.ts";
import { EMPTY_DOC_FLAGS } from "../flags/flags.ts";
import { enrichAnnot, readAnnotDicts } from "../import/annotDicts.ts";
import { markupsFromAnnots } from "../import/pdfAnnotImport.ts";
import type { Markup } from "../scene/markup.ts";

/**
 * Review status as a real PDF review state (§12.5.6.4).
 *
 * ⚠ **A review state is not a key on the annotation it describes.** The spec
 * puts it on a SEPARATE `/Text` annotation whose `/IRT` points at the parent,
 * carrying `/StateModel (Review)` and `/State`. So a status kept only in our own
 * payload was invisible to Revu and Acrobat, and a review cycle lost exactly the
 * field it exists for. These tests pin both halves of that round trip.
 */

const base = {
  page: 0, layerId: null, author: "Reviewer", createdAt: 0, subject: "s",
  strokeColor: "#ff0000", strokeWidth: 2, strokeOpacity: 1,
  fillColor: null, fillOpacity: 1, lineStyle: "solid" as const,
};

const rect = (id: string, status?: string): Markup =>
  ({ ...base, id, type: "rectangle", x: 50, y: 50, width: 100, height: 60, ...(status ? { status } : {}) }) as Markup;

async function blank(): Promise<ArrayBuffer> {
  const doc = await PDFDocument.create();
  doc.addPage([612, 792]);
  const b = await doc.save();
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
}

const save = (pdf: ArrayBuffer, markups: Markup[]) =>
  exportAnnotatedPdf(pdf, markups, { flags: EMPTY_DOC_FLAGS, markupOutput: "annotations" });

/** Re-import exactly as the app does: pdf.js plus the dictionary keys it drops. */
async function reimport(bytes: Uint8Array) {
  const ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  const doc = await pdfjs.getDocument({ data: bytes.slice() }).promise;
  const page = await doc.getPage(1);
  const raw = await page.getAnnotations({ intent: "display" });
  const view = page.view as number[];
  const dicts = await readAnnotDicts(ab).catch(() => new Map());
  const annots = raw.map((a: Record<string, unknown>) => {
    const d = a.id ? dicts.get(a.id as string) : undefined;
    return d
      ? enrichAnnot(a, d)
      : a;
  });
  let n = 0;
  const res = markupsFromAnnots(annots as never, 0, {
    geometry: { box: { x0: view[0], y0: view[1], x1: view[2], y1: view[3] }, rotate: 0 },
    newId: () => `r${n++}`,
    layerId: null,
  });
  await doc.loadingTask.destroy();
  return { ...res, rawCount: raw.length };
}

test("a status round-trips through a real PDF, not just our own payload", async () => {
  const out = await save(await blank(), [rect("a", "Accepted")]);
  const { markups } = await reimport(out);
  assert.equal(markups.length, 1, "the reply did not become a second markup");
  assert.equal(markups[0].status, "Accepted");
});

test("each of the four spec states survives", async () => {
  for (const state of ["Accepted", "Rejected", "Cancelled", "Completed"]) {
    const out = await save(await blank(), [rect("a", state)]);
    const { markups } = await reimport(out);
    assert.equal(markups[0].status, state, `${state} round-trips`);
  }
});

test("the state is written as a Text REPLY, not a key on the markup", async () => {
  const out = await save(await blank(), [rect("a", "Rejected")]);
  const doc = await PDFDocument.load(out);
  const entries = doc.getPage(0).node.Annots()!.asArray();
  assert.equal(entries.length, 2, "the markup plus its state reply");

  const dicts = entries.map((r) => doc.context.lookup(r) as PDFDict);
  const reply = dicts.find((d) => d.get(PDFName.of("StateModel")));
  assert.ok(reply, "one annotation carries /StateModel");
  assert.equal((reply.get(PDFName.of("StateModel")) as PDFString).decodeText(), "Review");
  assert.equal((reply.get(PDFName.of("State")) as PDFString).decodeText(), "Rejected");
  assert.equal((reply.get(PDFName.of("Subtype")) as PDFName).asString(), "/Text");
  assert.ok(reply.get(PDFName.of("IRT")) instanceof PDFRef, "points at its parent");

  // And the markup itself carries NO state key — that is the whole point.
  const parent = dicts.find((d) => !d.get(PDFName.of("StateModel")))!;
  assert.equal(parent.get(PDFName.of("State")), undefined);
});

test("⚠ the reply is HIDDEN, or every reviewed markup grows a sticky-note icon", async () => {
  // A /Text annotation with no appearance is painted as a note icon by most
  // viewers. /F 2 keeps the state as dictionary data without pinning a note over
  // the drawing.
  const out = await save(await blank(), [rect("a", "Completed")]);
  const doc = await pdfjs.getDocument({ data: out.slice() }).promise;
  const raw = await (await doc.getPage(1)).getAnnotations({ intent: "display" });
  const reply = raw.find((a: Record<string, unknown>) => a.subtype === "Text");
  assert.ok(reply, "the reply is present");
  // pdf.js exposes the flags verbatim; bit 2 (value 2) is Hidden.
  assert.equal(((reply as { annotationFlags?: number }).annotationFlags ?? 0) & 2, 2);
  await doc.loadingTask.destroy();
});

test("a markup with no status writes no reply at all", async () => {
  const out = await save(await blank(), [rect("a")]);
  const doc = await PDFDocument.load(out);
  assert.equal(doc.getPage(0).node.Annots()!.asArray().length, 1);
});

test("the reply is CONSUMED, not reported as an unsupported annotation", async () => {
  // Reporting it as skipped would tell the user we couldn't handle something we
  // understood completely and applied to the parent.
  const out = await save(await blank(), [rect("a", "Accepted")]);
  const { skipped, consumed, rawCount } = await reimport(out);
  assert.deepEqual(skipped, []);
  assert.equal(rawCount, 2, "two annotations arrived");
  assert.equal(consumed.length, 2, "both were accounted for");
});

test("clearing a status stops writing the reply on the next save", async () => {
  const once = await save(await blank(), [rect("a", "Accepted")]);
  const ab = once.buffer.slice(once.byteOffset, once.byteOffset + once.byteLength) as ArrayBuffer;
  // Re-save the same markup with its status removed — R5 replaces the annotation
  // by /NM, and the stale reply must not survive as an orphan.
  const twice = await save(ab, [rect("a")]);
  const doc = await PDFDocument.load(twice);
  const n = doc.getPage(0).node.Annots()!.asArray().length;
  assert.equal(n, 1, `expected just the markup, got ${n} annotations`);
});
