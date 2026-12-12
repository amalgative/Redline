import { test } from "node:test";
import assert from "node:assert/strict";
import { PDFDocument, rgb } from "pdf-lib";
import { runBatchOverlay, summarizeOverlay } from "./batchOverlay.ts";
import { readLayerNames } from "../pages/overlay.ts";
import type { BatchInput } from "./batch.ts";

/**
 * Batch Overlay (§382) — "an overlay comparison for multiple files **or a
 * multi-page file**".
 *
 * ⚠ That "or" is the feature, and it is what these tests are mostly about. The
 * two input shapes produce genuinely different overlays, and building only the
 * first would ship half of §382 while reading as done — which is the exact
 * failure this repo has recorded against Flag.
 */

async function pdf(pages: number, tint = 0): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  for (let i = 0; i < pages; i++) {
    doc
      .addPage([300, 300])
      // ⚠ Must draw: pdf-lib refuses to embed a page with no /Contents.
      .drawRectangle({ x: 20 + i * 10, y: 20, width: 50, height: 50, color: rgb(tint, 0, 0) });
  }
  return doc.save();
}

const file = async (name: string, pages: number, tint = 0): Promise<BatchInput> => ({
  name,
  bytes: await pdf(pages, tint),
});

/* ── Multiple files: a layer per FILE ────────────────────────────────────── */

test("several files become one layer each, overlaid page by page", async () => {
  const res = await runBatchOverlay([
    await file("A-101_Rev A.pdf", 2),
    await file("A-101_Rev B.pdf", 2, 0.5),
  ]);
  assert.equal(res.mode, "files");
  assert.equal(res.pageCount, 2, "output page 1 holds page 1 of each file, and so on");
  assert.deepEqual(res.layers, ["A-101_Rev A.pdf", "A-101_Rev B.pdf"]);
  assert.equal(res.files.length, 1, "an overlay is ONE document by definition");
  assert.deepEqual(await readLayerNames(res.files[0].bytes), res.layers);
});

test("three files overlay just as well as two", async () => {
  const res = await runBatchOverlay([
    await file("A.pdf", 1),
    await file("B.pdf", 1, 0.4),
    await file("C.pdf", 1, 0.8),
  ]);
  assert.equal(res.layers.length, 3);
  assert.equal(res.pageCount, 1);
});

test("⚠ a file shorter than the others is REPORTED, never silently padded", async () => {
  const res = await runBatchOverlay([await file("Long.pdf", 3), await file("Short.pdf", 1)]);
  assert.equal(res.pageCount, 3, "the output runs to the longest");
  assert.deepEqual(res.shortLayers, [{ layer: "Short.pdf", missingPages: 2 }]);
  assert.match(summarizeOverlay(res), /1 layer short of 3 pages/);
});

/* ── One multi-page file: a layer per PAGE ───────────────────────────────── */

test("⚠ ONE multi-page file overlays its own PAGES — the other half of §382", async () => {
  // Not the same operation as the above, and reading "multiple files or a
  // multi-page file" as one thing would drop this entirely.
  const res = await runBatchOverlay([await file("Revisions bound together.pdf", 3)]);
  assert.equal(res.mode, "pages");
  assert.equal(res.pageCount, 1, "every page lands on ONE output page");
  assert.equal(res.layers.length, 3, "one layer per source page");
  assert.deepEqual(res.layers, [
    "Revisions bound together — page 1",
    "Revisions bound together — page 2",
    "Revisions bound together — page 3",
  ]);
  // ⚠ Named per PAGE: the file name alone would give three identical rows in a
  // Layers panel, which is indistinguishable from a broken export.
  assert.deepEqual(await readLayerNames(res.files[0].bytes), res.layers);
});

test("a single ONE-page file is not an overlay, and says so", async () => {
  // An empty output folder with no explanation is the worst possible answer.
  const res = await runBatchOverlay([await file("solo.pdf", 1)]);
  assert.deepEqual(res.files, []);
  assert.equal(res.failed.length, 1);
  assert.match(res.failed[0].error, /two files or one file with two or more pages/);
  assert.match(summarizeOverlay(res), /No overlay produced/);
});

/* ── Failure handling ────────────────────────────────────────────────────── */

test("⚠ an unreadable file is reported, and the rest still overlay", async () => {
  const res = await runBatchOverlay([
    await file("good1.pdf", 1),
    { name: "broken.pdf", bytes: new Uint8Array([1, 2, 3]) },
    await file("good2.pdf", 1, 0.6),
  ]);
  assert.deepEqual(res.layers, ["good1.pdf", "good2.pdf"]);
  assert.equal(res.failed.length, 1);
  assert.equal(res.failed[0].input, "broken.pdf");
  // ⚠ Stated in the summary too: an overlay of three issues with one unreadable
  // is an overlay of TWO, and that is a different answer, not a smaller one.
  assert.match(summarizeOverlay(res), /1 unreadable/);
});

test("⚠ the mode follows what could be READ, not what was picked", async () => {
  // Two files where one is corrupt is a ONE-file run. Deciding the mode from the
  // input list would then fail with "needs at least two sources" — an error
  // about the wrong thing entirely.
  const res = await runBatchOverlay([
    await file("multi.pdf", 3),
    { name: "broken.pdf", bytes: new Uint8Array([9, 9]) },
  ]);
  assert.equal(res.mode, "pages", "it falls back to overlaying the good file's pages");
  assert.equal(res.layers.length, 3);
  assert.equal(res.failed.length, 1);
});

test("nothing readable produces nothing, and reports why", async () => {
  const res = await runBatchOverlay([{ name: "broken.pdf", bytes: new Uint8Array([0]) }]);
  assert.deepEqual(res.files, []);
  assert.equal(res.failed.length, 1);
});

/* ── Naming ──────────────────────────────────────────────────────────────── */

test("⚠ the output is named after its INPUTS, not something generic", async () => {
  // A folder accumulating overlay.pdf / overlay (1).pdf from three runs is
  // unusable a week later, and this is an artefact people keep.
  const two = await runBatchOverlay([await file("A-101.pdf", 1), await file("A-102.pdf", 1)]);
  assert.equal(two.files[0].name, "A-101 + A-102 (overlay).pdf");

  const many = await runBatchOverlay([
    await file("A.pdf", 1),
    await file("B.pdf", 1),
    await file("C.pdf", 1),
  ]);
  assert.equal(many.files[0].name, "A + 2 more (overlay).pdf");

  const pages = await runBatchOverlay([await file("bound.pdf", 2)]);
  assert.equal(pages.files[0].name, "bound (pages overlay).pdf");
});

test("an explicit name wins", async () => {
  const res = await runBatchOverlay([await file("A.pdf", 1), await file("B.pdf", 1)], {
    name: "Level 2 coordination",
  });
  assert.equal(res.files[0].name, "Level 2 coordination.pdf");
});
